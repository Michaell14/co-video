/**
 * The compositor: draws one resolved frame.
 *
 *   for each layer (bottom → top)
 *     source texture ─► [input transform + grade] ─► [layer-space effects] ─► transform into frame
 *                    ─► [frame-space effects] ─► blend onto the accumulator
 *   accumulator ─► output transform ─► canvas (or packed YUV for HDR encode)
 *
 * The picture of a compound clip has no source texture: its layer carries the frame of the sequence
 * it shows, and that frame is drawn by these same steps onto an accumulator of its own, which then
 * is the layer's source.
 *
 * It is synchronous and never waits on media: whatever the SourceProvider has ready is what gets
 * drawn. Exporters call `provider.prepare()` first so that "ready" means "exact".
 */
import {
  animated,
  findClip,
  fxPath,
  gamutMatrix,
  getEffectDef,
  getTransitionDef,
  hasKeyframes,
  INPUT_COLOR_SPACES,
  isHdrMode,
  isHdrSpace,
  isLogSpace,
  lumaWeights,
  MAIN,
  resolveInputSpace,
  resolveParams,
  seedOf,
  toGlMat3,
  workingPrimaries,
  hexToRgb,
  linearToSrgb,
  type ClipLayer,
  type EffectDef,
  type FrameDesc,
  type Grade,
  type ID,
  type Layer,
  type Primaries,
  type Project,
  type ResolvedParams,
} from '@tandem/core';
import { runEffect, transitionProgram, type FxContext } from './effectRunner';
import { waitForFence } from './fence';
import { Glx, PRESENT_VS, type Program, type RenderTarget } from './glx';
import { layerMatrix, layoutLayer, withClipAtRest, type LayerBox } from './layout';
import { bakeCurves, gradeUniforms, hasHueCurves, hasRgbCurves, isNeutralGrade } from './grade';
import {
  BLEND_FS,
  BLEND_MODE_IDS,
  COPY_FS,
  GRADE_FS,
  LAYER_FS,
  LAYER_VS,
  OUTPUT_FS,
  REDUCE_FS,
  TONEMAP_IDS,
  TRANSFER_IDS,
  YUV_PACK_FS,
} from './shaders';

export interface TextureSource {
  tex: WebGLTexture;
  width: number;
  height: number;
  /** Quarter-turns clockwise needed to display the texture upright (container rotation metadata). */
  rotation?: 0 | 90 | 180 | 270;
  /**
   * Changes whenever new pixels are uploaded into `tex`, so that work derived from them (mipmaps)
   * is redone only then. Without it a video clip's texture is taken to change on every draw; any
   * other clip's texture is taken to be written once and replaced by a new one when its pixels change.
   */
  version?: number;
  /** Planar Y'CbCr textures for the high bit-depth decode path. */
  yuv?: {
    y: WebGLTexture;
    u: WebGLTexture;
    v: WebGLTexture;
    /** Column-major Y'CbCr → R'G'B' matrix, with range expansion folded in. */
    matrix: Float32Array;
    /** Black / neutral-chroma offsets as fractions of the full code range. */
    offset: [number, number, number];
    /** Weights that rebuild a 0…1 sample from its (low byte, high byte) texture channels. */
    pack: [number, number];
  };
}

export interface SourceProvider {
  /** Latest available picture for a clip, or null when nothing can be drawn yet. */
  getTexture(
    layer: ClipLayer,
    project: Project,
    frameWidth: number,
    frameHeight: number,
  ): TextureSource | null;
  getLut(assetId: string): { tex: WebGLTexture; size: number } | null;
}

export type OutputMode = 'display' | 'pq' | 'hlg';

export interface RenderOptions {
  /** `display`: SDR picture for the screen / 8-bit encode. `pq` / `hlg`: HDR code values. */
  output?: OutputMode;
  /** Show clipped highlights and crushed blacks. */
  falseColor?: boolean;
  /** Skip presenting to the canvas (used when only read-back is wanted). */
  skipPresent?: boolean;
  /**
   * Skip mipmapping of sources that are drawn much smaller than they are. Saves a little GPU time
   * per frame at the price of some shimmer in fine detail; the player uses it while playing.
   */
  fast?: boolean;
}

export interface RenderStats {
  layers: number;
  passes: number;
  /** Layers skipped because their source was not available. */
  missing: number;
}

interface Step {
  kind: 'grade' | 'fx';
  def?: EffectDef;
  params?: ResolvedParams;
  seed?: number;
}

type Img = { tex: WebGLTexture; width: number; height: number };

const DEG = Math.PI / 180;

/**
 * Whether a picture of `width` × `height` texels laid out as `box` puts every texel on one pixel
 * of the frame: at its own size, upright, and moved by whole pixels only. A thousandth of a pixel
 * either way is the arithmetic of the layout, and still the same texel under every pixel.
 */
function texelForTexel(box: LayerBox, width: number, height: number): boolean {
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-3;
  if (box.rotation !== 0 || box.sx !== 1 || box.sy !== 1) return false;
  if (!near(box.boxW, width) || !near(box.boxH, height)) return false;
  const left = box.px - box.boxW * box.anchorX;
  const top = box.py - box.boxH * box.anchorY;
  return near(left, Math.round(left)) && near(top, Math.round(top));
}

/**
 * A source that shrinks by more than this factor is filtered on the way down (mipmaps, or stepwise
 * reduction for packed planes); up to it, sampling the source once is sharp and aliases little.
 */
const MIP_SHRINK = 1.5;
/** Layer buffers of a clip whose scale is animated come in at least this many sizes per doubling. */
const LAYER_SIZE_STEPS = 8;
/**
 * How long a scope read waits to be told that its pixels are there. A GPU that keeps up says so
 * within a frame or two. One that is behind says so when it has caught up, which software
 * rendering has been seen to take two seconds and more over after a change of layout, and waiting
 * that out costs nothing; cutting it short does (see `readScope`), so the limit is a generous one.
 */
const SCOPE_FENCE_WAIT_MS = 2000;

export class Compositor {
  readonly glx: Glx;
  readonly gl: WebGL2RenderingContext;
  width = 2;
  height = 2;
  stats: RenderStats = { layers: 0, passes: 0, missing: 0 };
  /**
   * The clip that is drawn at rest, without the animation it comes and goes with: a title while it
   * is being typed into, so that all of its text is there and holds still under the caret.
   */
  atRest: ID | null = null;

  private readonly quadVao: WebGLVertexArrayObject;
  private readonly layerProgram: Program;
  private readonly blendProgram: Program;
  private readonly copyProgram: Program;
  private readonly reduceProgram: Program;
  private readonly gradeProgram: Program;
  private readonly outputProgram: Program;
  private readonly presentProgram: Program;
  private readonly yuvProgram: Program;
  private readonly curveCache = new Map<
    string,
    { tex: WebGLTexture; curves: object; hueSat: object; hueHue: object; lumSat: object }
  >();
  private readonly outMat = toGlMat3(gamutMatrix('rec2020', 'rec709'));
  private readonly dummy2d: WebGLTexture;
  private readonly dummy3d: WebGLTexture;
  private last: RenderTarget | null = null;
  private lumaW: [number, number, number] = [0.2126, 0.7152, 0.0722];
  /** The working primaries `lumaW` belongs to. */
  private lumaOf: Primaries | null = null;
  /**
   * Matrices from one set of primaries to another, as uniforms. They depend on nothing else, and
   * working one out anew for every pass of every frame costs more than the pass's other uniforms
   * together.
   */
  private readonly gamuts = new Map<string, Float32Array>();
  private project: Project | null = null;
  private provider: SourceProvider | null = null;
  private fast = false;
  /** Per source texture: whether it samples through mipmaps, and the pixels they were built from. */
  private readonly mips = new WeakMap<WebGLTexture, { on: boolean; version: number | undefined }>();
  private fps = 30;
  /** Targets and read-back buffers for `readYuv10`, kept from frame to frame of an export. */
  private pack: { y: RenderTarget; c: RenderTarget; yBytes: Uint8Array; cBytes: Uint8Array } | null = null;
  private scopeTarget: RenderTarget | null = null;
  private scopePbo: WebGLBuffer | null = null;
  private scopeBusy = false;
  /** Frames rendered so far: tells a scope read whether the picture it asked for is still the last. */
  private rendered = 0;
  private disposed = false;
  private lastOutput: OutputMode = 'display';

  constructor(
    readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    opts: { float?: boolean } = {},
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
      desynchronized: true,
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    if (gl.isContextLost()) throw new Error('The graphics context was lost. Reload the page to continue.');
    this.gl = gl;
    this.glx = new Glx(gl, opts.float !== false);

    this.quadVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.quadVao);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.layerProgram = this.glx.program('layer', LAYER_FS, LAYER_VS);
    this.blendProgram = this.glx.program('blend', BLEND_FS);
    this.copyProgram = this.glx.program('copy', COPY_FS);
    this.reduceProgram = this.glx.program('reduce', REDUCE_FS);
    this.gradeProgram = this.glx.program('grade', GRADE_FS);
    this.outputProgram = this.glx.program('output', OUTPUT_FS);
    this.presentProgram = this.glx.program('present', OUTPUT_FS, PRESENT_VS);
    this.yuvProgram = this.glx.program('yuvpack', YUV_PACK_FS);

    this.dummy2d = this.glx.createTexture();
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 0]),
    );
    this.dummy3d = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, this.dummy3d);
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.RGBA8,
      1,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 255]),
    );
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }

  /**
   * Set the render resolution. The canvas backing store normally matches it; pass a separate canvas
   * size to render smaller than the canvas and let the present pass scale up (used for dynamic
   * playback resolution, where resizing the canvas itself every time would be the expensive part).
   */
  setSize(width: number, height: number, canvasWidth = width, canvasHeight = height): void {
    const w = Math.max(2, Math.round(width));
    const h = Math.max(2, Math.round(height));
    const cw = Math.max(2, Math.round(canvasWidth));
    const ch = Math.max(2, Math.round(canvasHeight));
    if (this.canvas.width !== cw) this.canvas.width = cw;
    if (this.canvas.height !== ch) this.canvas.height = ch;
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.glx.release(this.last);
    this.last = null;
    this.releasePack();
    this.glx.trimPool();
  }

  private releasePack(): void {
    if (!this.pack) return;
    this.glx.release(this.pack.y);
    this.glx.release(this.pack.c);
    this.pack = null;
  }

  // ─────────────────────────────────────────────────────────────── render ──

  render(project: Project, desc: FrameDesc, provider: SourceProvider, opts: RenderOptions = {}): RenderStats {
    const { glx, gl } = this;
    this.stats = { layers: 0, passes: 0, missing: 0 };
    if (glx.contextLost) return this.stats;
    this.rendered++;
    this.project = project;
    this.provider = provider;
    this.fast = !!opts.fast;
    this.fps = project.settings.fpsNum / project.settings.fpsDen;
    const primaries = workingPrimaries(project.settings.colorMode);
    if (primaries !== this.lumaOf) {
      this.lumaW = lumaWeights(primaries);
      this.lumaOf = primaries;
    }

    gl.disable(gl.BLEND);
    const bg = hexToRgb(project.settings.background);
    let acc: RenderTarget;
    if (project.seq === MAIN) acc = this.compose(desc.layers, bg, true);
    else {
      // The timeline of a compound clip, opened: drawn the way a clip that shows it draws it, on
      // nothing, and only then put over the background. What is seen while working inside is
      // then what every such clip shows: a blend mode or an adjustment layer in it works on the
      // layers below it in the compound clip, and has no background to work on. It goes over the
      // background by the draw that puts such a clip, left as it is, on a timeline, so that the
      // two pictures are the same to the last bit.
      const own = this.compose(desc.layers, null, true);
      acc = glx.acquire(this.width, this.height);
      glx.clear(acc, bg[0], bg[1], bg[2], 1);
      this.drawQuad(acc, own, this.identityMatrix(), [this.width, this.height], null, 1, true, true);
      glx.release(own);
    }

    glx.release(this.last);
    this.last = acc;
    this.lastOutput = opts.output ?? 'display';
    if (!opts.skipPresent) this.present(acc, opts);
    glx.endFrame();
    return this.stats;
  }

  /** Re-present the last rendered frame (e.g. after toggling false colour). */
  represent(opts: RenderOptions = {}): void {
    if (this.last && this.project) this.present(this.last, opts);
  }

  private outputUniforms(
    mode: OutputMode,
    falseColor: boolean,
  ): Record<string, number | Float32Array | number[]> {
    const s = this.project!.settings;
    const hdr = isHdrMode(s.colorMode);
    let outMode = 0;
    if (hdr) outMode = mode === 'pq' ? 2 : mode === 'hlg' ? 3 : 1;
    return {
      u_outMode: outMode,
      u_toneMap: TONEMAP_IDS[s.toneMap] ?? 0,
      u_peak: Math.max(1, s.peakNits / s.refWhiteNits),
      u_refWhite: s.refWhiteNits,
      u_outMat: this.outMat,
      u_dither: this.glx.useFloat && mode === 'display' ? 1 / 255 : 0,
      u_falseColor: falseColor ? 1 : 0,
      u_lumaW: this.lumaW,
    };
  }

  private present(acc: RenderTarget, opts: RenderOptions): void {
    const { glx, gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    glx.pass(this.presentProgram, null, {
      u_tex: acc.tex,
      ...this.outputUniforms(opts.output ?? 'display', !!opts.falseColor),
    });
    this.stats.passes++;
  }

  // ─────────────────────────────────────────────────────────────── layers ──

  /**
   * Draw `layers`, bottom first, onto an accumulator of the render size and hand it over; the
   * caller releases it. It starts as the opaque colour `background`, or as nothing at all for
   * the frame a compound clip shows. `top` says that these are the layers of the timeline being
   * drawn, not layers inside a compound clip on it: only there does `atRest` apply.
   *
   * It is entered again from within itself, once for every compound clip in `layers` (see
   * `prepare`). Nothing it does is kept outside the targets it takes: each pass binds its own
   * target and sets its own state, so the accumulator of the frame around it is left as it was.
   */
  private compose(
    layers: readonly Layer[],
    background: readonly number[] | null,
    top: boolean,
  ): RenderTarget {
    const { glx } = this;
    let acc = glx.acquire(this.width, this.height);
    if (background) glx.clear(acc, background[0], background[1], background[2], 1);
    else glx.clear(acc);
    for (const layer of layers) {
      this.stats.layers++;
      acc = this.compositeLayer(
        top && this.atRest !== null ? withClipAtRest(layer, this.atRest) : layer,
        acc,
      );
    }
    return acc;
  }

  private compositeLayer(layer: Layer, acc: RenderTarget): RenderTarget {
    if (layer.kind === 'transition') return this.compositeTransition(layer, acc);
    const L = layer.layer;
    if (L.clip.type === 'adjustment') return this.compositeAdjustment(L, acc);
    const opacity = L.v.opacity * L.anim.opacity;
    if (opacity <= 0) return acc;
    // A compound clip that shows nothing has no picture, which is not a picture gone missing.
    if (L.inner === null) return acc;
    const prepared = this.prepare(L);
    if (!prepared) {
      this.stats.missing++;
      return acc;
    }
    const blend = BLEND_MODE_IDS[L.clip.blend] ?? 0;
    if (prepared.frameSteps.length === 0 && blend === 0) {
      // Fast path: draw straight onto the accumulator with fixed-function blending.
      this.drawLayer(prepared, acc, opacity, true);
      this.glx.release(prepared.owned);
      return acc;
    }
    let rt = this.glx.acquire(this.width, this.height);
    this.glx.clear(rt);
    this.drawLayer(prepared, rt, 1, false);
    this.glx.release(prepared.owned);
    rt = this.runSteps(rt, prepared.frameSteps, L, this.framePx());
    const out = this.blend(acc, rt, blend, opacity);
    this.glx.release(rt);
    return out;
  }

  /**
   * Render a layer into its own full-frame target with opacity baked in (for transitions). An
   * adjustment layer has no picture of its own; here it stands for what it makes of `below`, so a
   * transition brings its look in or out the way it would any other clip.
   */
  private renderIsolated(L: ClipLayer | null, below: RenderTarget): RenderTarget {
    const { glx } = this;
    let rt = glx.acquire(this.width, this.height);
    glx.clear(rt);
    if (!L) return rt;
    const opacity = L.v.opacity * L.anim.opacity;
    if (opacity <= 0 || L.inner === null) return rt;
    if (L.clip.type === 'adjustment') {
      const adjusted = this.adjust(L, below);
      if (!adjusted) return rt;
      this.drawQuad(rt, adjusted, this.identityMatrix(), [this.width, this.height], L, opacity, false);
      glx.release(adjusted);
      return rt;
    }
    const prepared = this.prepare(L);
    if (!prepared) {
      this.stats.missing++;
      return rt;
    }
    this.drawLayer(prepared, rt, opacity, false);
    glx.release(prepared.owned);
    rt = this.runSteps(rt, prepared.frameSteps, L, this.framePx());
    return rt;
  }

  private compositeTransition(
    layer: Extract<Layer, { kind: 'transition' }>,
    acc: RenderTarget,
  ): RenderTarget {
    const { glx } = this;
    const def = getTransitionDef(layer.transition.type);
    const program = def ? transitionProgram(glx, def) : null;
    const a = this.renderIsolated(layer.a, acc);
    const b = this.renderIsolated(layer.b, acc);
    let out: RenderTarget;
    if (!def || !program) {
      // Unknown transition (newer peer?) — fall back to a plain dissolve.
      const mixed = glx.acquire(this.width, this.height);
      glx.clear(mixed);
      glx.pass(this.copyProgram, mixed, { u_tex: a.tex, u_opacity: 1 - layer.progress }, true);
      glx.pass(this.copyProgram, mixed, { u_tex: b.tex, u_opacity: layer.progress }, true);
      out = this.blend(acc, mixed, 0, 1);
      glx.release(mixed);
    } else {
      const params = resolveParams(def.params, layer.transition.params);
      const uniforms: Record<string, number | number[] | WebGLTexture> = {};
      for (const k in params) uniforms[`u_${k}`] = params[k];
      const t = glx.acquire(this.width, this.height);
      glx.pass(program, t, {
        ...uniforms,
        u_a: a.tex,
        u_b: b.tex,
        u_progress: layer.progress,
        u_resolution: [this.width, this.height],
        u_texel: [1 / this.width, 1 / this.height],
        u_px: this.framePx(),
        u_aspect: this.width / this.height,
        u_seed: layer.seed,
        u_lumaW: this.lumaW,
      });
      this.stats.passes++;
      // A transition between clips with blend modes uses the incoming clip's mode. Adjustment
      // layers have none: they always replace what is below them.
      const blendClip = layer.b?.clip ?? layer.a?.clip;
      const mode = blendClip && blendClip.type !== 'adjustment' ? blendClip.blend : 'normal';
      out = this.blend(acc, t, BLEND_MODE_IDS[mode] ?? 0, 1);
      glx.release(t);
    }
    glx.release(a);
    glx.release(b);
    return out;
  }

  /** A processed copy of everything below an adjustment layer, or null when it changes nothing. */
  private adjust(L: ClipLayer, below: RenderTarget): RenderTarget | null {
    const steps = this.stepsFor(L, true);
    if (steps.length === 0) return null;
    const work = this.glx.acquire(this.width, this.height);
    this.glx.pass(this.copyProgram, work, { u_tex: below.tex, u_opacity: 1 });
    this.stats.passes++;
    return this.runSteps(work, steps, L, this.framePx());
  }

  private compositeAdjustment(L: ClipLayer, acc: RenderTarget): RenderTarget {
    const { glx } = this;
    const opacity = L.v.opacity * L.anim.opacity;
    if (opacity <= 0) return acc;
    const work = this.adjust(L, acc);
    if (!work) return acc;
    if (!L.clip.mask && opacity >= 1) {
      glx.release(acc);
      return work;
    }
    // Route through the layer shader so opacity and the clip mask apply.
    const masked = glx.acquire(this.width, this.height);
    glx.clear(masked);
    this.drawQuad(masked, work, this.identityMatrix(), [this.width, this.height], L, 1, false);
    glx.release(work);
    const out = this.blend(acc, masked, 0, opacity);
    glx.release(masked);
    return out;
  }

  private blend(acc: RenderTarget, layer: RenderTarget, mode: number, opacity: number): RenderTarget {
    const { glx } = this;
    this.stats.passes++;
    if (mode === 0) {
      glx.pass(this.copyProgram, acc, { u_tex: layer.tex, u_opacity: opacity }, true);
      return acc;
    }
    const out = glx.acquire(this.width, this.height);
    glx.pass(this.blendProgram, out, {
      u_dst: acc.tex,
      u_src: layer.tex,
      u_opacity: opacity,
      u_mode: mode,
      u_lumaW: this.lumaW,
    });
    glx.release(acc);
    return out;
  }

  // ───────────────────────────────────────────────────────── preparation ──

  private framePx(): number {
    return this.height / 1080;
  }

  private stepsFor(L: ClipLayer, frameSpace: boolean): Step[] {
    const clip = L.clip;
    const generator = clip.type !== 'video' && clip.type !== 'image';
    const steps: Step[] = [];
    // Grade first. Media clips grade in layer space, generators / adjustments in frame space.
    if (frameSpace === generator && !isNeutralGrade(clip.grade)) steps.push({ kind: 'grade' });
    for (const inst of clip.effects) {
      if (!inst.enabled) continue;
      const def = getEffectDef(inst.type);
      if (!def) continue;
      const inFrame = generator || def.space === 'frame';
      if (inFrame !== frameSpace) continue;
      const params = resolveParams(def.params, inst.params, (key, base) =>
        animated(clip, fxPath(inst.id, key), L.localFrame, base),
      );
      steps.push({ kind: 'fx', def, params, seed: seedOf(inst.id) });
    }
    if (frameSpace && L.anim.blur > 0.01) {
      const blur = getEffectDef('gaussianBlur');
      if (blur) steps.push({ kind: 'fx', def: blur, params: { radius: L.anim.blur }, seed: 0 });
    }
    return steps;
  }

  private fxContext(L: ClipLayer, px: number, seed: number): FxContext {
    return { px, time: L.localFrame / this.fps, frame: L.localFrame, seed, lumaW: this.lumaW };
  }

  /** Run processing steps over a render target, returning the (possibly new) target. */
  private runSteps(rt: RenderTarget, steps: Step[], L: ClipLayer, px: number): RenderTarget {
    const { glx } = this;
    let cur = rt;
    for (const step of steps) {
      let next: RenderTarget | null = null;
      if (step.kind === 'grade') {
        next = glx.acquire(cur.width, cur.height);
        this.gradePass(cur, next, L, false);
      } else if (step.def && step.params) {
        next = runEffect(glx, step.def, step.params, cur, this.fxContext(L, px, step.seed ?? 0), this.stats);
      }
      if (next) {
        glx.release(cur);
        cur = next;
      }
    }
    return cur;
  }

  private prepare(L: ClipLayer): {
    img: Img;
    owned: RenderTarget | null;
    matrix: Float32Array;
    boxPx: [number, number];
    /** The picture is drawn texel for texel (see `drawQuad`). */
    exact: boolean;
    frameSteps: Step[];
    L: ClipLayer;
  } | null {
    const project = this.project!;
    const W = this.width;
    const H = this.height;
    // The picture of a compound clip is the frame of its sequence, drawn here and now onto a
    // target of its own. It is as large as the frame being drawn and stands for the whole of it,
    // so its size in the project's pixels is the size of that frame in them.
    const nested = L.inner ? this.compose(L.inner.layers, null, false) : null;
    const unit = project.settings.height / H;
    const src: TextureSource | null = nested
      ? { tex: nested.tex, width: W * unit, height: H * unit }
      : this.provider!.getTexture(L, project, W, H);
    if (!src) return null;
    const clip = L.clip;
    const rot = src.rotation ?? 0;
    const srcW = rot === 90 || rot === 270 ? src.height : src.width;
    const srcH = rot === 90 || rot === 270 ? src.width : src.height;
    const media = clip.type === 'video' || clip.type === 'image';

    // Layout box in device pixels.
    const box = layoutLayer(L, srcW, srcH, W, H, H / project.settings.height);
    const { boxW, boxH, sx, sy } = box;
    const drawnW = Math.max(1, boxW * Math.abs(sx));
    const drawnH = Math.max(1, boxH * Math.abs(sy));
    // The size the source counts as having where its pixels are weighed against those it is drawn
    // on. A file counts by the size of the original; a compound clip has the pixels of its target.
    const fullW = nested ? nested.width : srcW;
    const fullH = nested ? nested.height : srcH;

    // A source drawn at less than about two thirds of its size needs mipmaps, or fine detail
    // aliases (a 4K clip in a small picture-in-picture, or any large still in a 1080p frame).
    const mip = !this.fast && Math.min(fullW / drawnW, fullH / drawnH) > MIP_SHRINK;
    // Packed planes cannot be mipmapped (see `unpackReduced`), and neither can a pooled target,
    // which has one level for good (see `reduced`). Of the rest, only a video decoder uploads into
    // a texture it has already handed out, so only video is assumed to have changed.
    if (!nested && !src.yuv)
      this.setMipmapped(src.tex, mip, src.version ?? (clip.type === 'video' ? undefined : 0));

    // Layer-space processing (media only).
    let img: Img = src;
    // The target of a compound clip's frame is the layer's to give back, whatever becomes of it.
    let owned: RenderTarget | null = nested;
    const hdrProject = isHdrMode(project.settings.colorMode);
    // Generators are authored in sRGB, so on an HDR timeline they need a gamut conversion too. The
    // frame of a compound clip was drawn in the working encoding, premultiplied and upright: it
    // needs none, on any timeline.
    const needsInput = nested
      ? false
      : media
        ? this.needsInputTransform(clip.assetId) || rot !== 0 || !!src.yuv
        : hdrProject;
    const layerSteps = media ? this.stepsFor(L, false) : [];
    if (needsInput || layerSteps.length || (nested && mip)) {
      const [pw, ph] = this.layerBufferSize(L, fullW, fullH, drawnW, drawnH);
      let cur: RenderTarget;
      let rest = layerSteps;
      const hasGrade = layerSteps[0]?.kind === 'grade';
      if (nested) {
        cur = mip ? this.reduced(nested, pw, ph) : nested;
        // Like a file's picture, it is graded and processed at the size it is drawn at.
        if (hasGrade || cur.width !== pw || cur.height !== ph) {
          const sized = this.glx.acquire(pw, ph);
          if (hasGrade) {
            this.gradePass(cur, sized, L, false);
            rest = layerSteps.slice(1);
          } else {
            this.glx.pass(this.copyProgram, sized, { u_tex: cur.tex, u_opacity: 1 });
            this.stats.passes++;
          }
          this.glx.release(cur);
          cur = sized;
        }
      } else if (src.yuv && mip) cur = this.unpackReduced(src, L, rot, srcW, srcH, pw, ph);
      else {
        // The input transform and the grade share a shader, so here they share a pass as well.
        cur = this.glx.acquire(pw, ph);
        this.gradePass(src, cur, L, true, hasGrade, rot);
        if (hasGrade) rest = layerSteps.slice(1);
      }
      // Reference pixels are defined on the frame; convert to this buffer's pixel density.
      const px = this.framePx() * (ph / Math.max(1, boxH));
      cur = this.runSteps(cur, rest, L, px);
      owned = cur;
      img = cur;
    }

    return {
      img,
      owned,
      matrix: layerMatrix(box, W, H),
      boxPx: [drawnW, drawnH],
      // By the texels of the target that is drawn: the size a compound clip's frame counts as
      // having for its layout is in the project's pixels, which are other pixels at any render
      // size but the project's own.
      exact: !!nested && !!owned && texelForTexel(box, owned.width, owned.height),
      frameSteps: this.stepsFor(L, true),
      L,
    };
  }

  /**
   * Size of the buffer a layer is processed in: the source's own size, or its size on screen when
   * that is smaller.
   */
  private layerBufferSize(
    L: ClipLayer,
    srcW: number,
    srcH: number,
    drawnW: number,
    drawnH: number,
  ): [number, number] {
    let k = Math.min(1, Math.max(drawnW / srcW, drawnH / srcH, 0.02));
    // A size that is being animated would otherwise ask for a different buffer on every frame.
    // Rounding it up to a coarse grid (at most an eighth too large, so still drawn close to 1:1)
    // lets a whole zoom run on a handful of pooled targets.
    const zooming = L.anim.scale !== 1 || hasKeyframes(L.clip, 'scaleX') || hasKeyframes(L.clip, 'scaleY');
    if (zooming) {
      const long = Math.max(srcW, srcH) * k;
      const step = 2 ** Math.max(1, Math.floor(Math.log2(long / LAYER_SIZE_STEPS)));
      k = Math.min(1, (k * Math.ceil(long / step) * step) / long);
    }
    const max = this.glx.caps.maxTextureSize;
    k = Math.min(k, max / srcW, max / srcH);
    return [Math.max(2, Math.round(srcW * k)), Math.max(2, Math.round(srcH * k))];
  }

  /**
   * High bit-depth planes store each sample as two bytes, and a mip level would average and
   * re-quantise the bytes separately: a high byte of 1.5 becomes 1 or 2, an error of ±128 codes. So
   * a planar source that has to shrink is first unpacked at its own size, into the working encoding,
   * and that picture is taken down to the `width` × `height` it is wanted at in steps of at most 2×.
   * No step goes below the wanted size: a copy that has to be enlarged again has lost detail the
   * layer has room for.
   */
  private unpackReduced(
    src: TextureSource,
    L: ClipLayer,
    rot: number,
    srcW: number,
    srcH: number,
    width: number,
    height: number,
  ): RenderTarget {
    const cur = this.glx.acquire(srcW, srcH);
    this.gradePass(src, cur, L, true, false, rot);
    return this.reduced(cur, width, height);
  }

  /**
   * The picture in `cur`, taken down to `width` × `height` in steps of at most 2×, each of which
   * averages all that lies under a pixel. `cur` is released, unless it is small enough already and
   * is what comes back. This is how a pooled target shrinks: it has a single level, so it cannot be
   * given mipmaps, and sampled once from far above the size it is drawn at it would alias.
   */
  private reduced(cur: RenderTarget, width: number, height: number): RenderTarget {
    const { glx } = this;
    while (cur.width > width || cur.height > height) {
      const next = glx.acquire(Math.max(width, cur.width >> 1), Math.max(height, cur.height >> 1));
      // Half of what an output pixel is larger than a source texel by, in texture coordinates.
      const spread = [(1 / next.width - 1 / cur.width) / 2, (1 / next.height - 1 / cur.height) / 2];
      glx.pass(this.reduceProgram, next, { u_tex: cur.tex, u_spread: spread });
      this.stats.passes++;
      glx.release(cur);
      cur = next;
    }
    return cur;
  }

  /**
   * Switch a source texture between plain bilinear and trilinear-mipmapped minification. `version`
   * identifies the pixels in level 0 (undefined: assume they changed), so the chain is rebuilt only
   * for new pixels.
   */
  private setMipmapped(tex: WebGLTexture, on: boolean, version: number | undefined): void {
    let state = this.mips.get(tex);
    if (!on && !state?.on) return;
    if (!state) this.mips.set(tex, (state = { on: false, version: NaN }));
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (on && (version === undefined || version !== state.version)) {
      gl.generateMipmap(gl.TEXTURE_2D);
      state.version = version;
    }
    if (on !== state.on) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, on ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      state.on = on;
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private needsInputTransform(assetId: string | null): boolean {
    const project = this.project!;
    const asset = assetId ? project.assets[assetId] : undefined;
    const space = resolveInputSpace(asset);
    const hdrProject = isHdrMode(project.settings.colorMode);
    if (hdrProject) return true; // gamut conversion into Rec.2020 working space
    return space !== 'rec709' && space !== 'srgb';
  }

  private gamut(from: Primaries, to: Primaries): Float32Array {
    const key = `${from}>${to}`;
    let m = this.gamuts.get(key);
    if (!m) this.gamuts.set(key, (m = toGlMat3(gamutMatrix(from, to))));
    return m;
  }

  private identityMatrix(): Float32Array {
    return new Float32Array([2, 0, 0, 0, 2, 0, -1, -1, 1]);
  }

  private drawLayer(
    p: { img: Img; matrix: Float32Array; boxPx: [number, number]; exact: boolean; L: ClipLayer },
    target: RenderTarget,
    opacity: number,
    blend: boolean,
  ): void {
    this.drawQuad(target, p.img, p.matrix, p.boxPx, p.L, opacity, blend, p.exact);
  }

  /**
   * Draw `img` as the quad `matrix` makes of the frame, cropped, flipped, masked and wiped as the
   * layer `L` says, or as it is when there is no layer to say so.
   *
   * `exact` says that every pixel drawn lies on one texel of `img`, which is then read as it is.
   * A bilinear tap there is that texel too, but only as nearly as the texture coordinate comes
   * out, and a trace of the texel next to it comes along; the frame of a compound clip, which has
   * been drawn once already, would gather a second trace that the clips in it do not have when
   * they lie on the timeline itself.
   */
  private drawQuad(
    target: RenderTarget,
    img: Img,
    matrix: Float32Array,
    boxPx: [number, number],
    L: ClipLayer | null,
    opacity: number,
    blend: boolean,
    exact = false,
  ): void {
    const { gl, glx } = this;
    const clip = L?.clip;
    const v = L?.v;
    const mask = clip?.mask;
    if (exact) this.setFilter(img.tex, gl.NEAREST);
    glx.bind(target);
    this.layerProgram.use();
    this.layerProgram.setAll({
      u_tex: img.tex,
      u_matrix: matrix,
      u_boxPx: boxPx,
      u_crop: v
        ? [clampCrop(v.cropL), clampCrop(v.cropT), clampCrop(v.cropR), clampCrop(v.cropB)]
        : [0, 0, 0, 0],
      u_flip: [clip?.flipH ? 1 : 0, clip?.flipV ? 1 : 0],
      u_opacity: opacity,
      u_maskType: mask ? (mask.type === 'rect' ? 1 : 2) : 0,
      u_maskRect: mask ? [mask.x, mask.y, mask.w, mask.h] : [0.5, 0.5, 1, 1],
      u_maskParams: mask
        ? [mask.rotation * DEG, mask.feather, mask.radius, mask.invert ? 1 : 0]
        : [0, 0, 0, 0],
      u_wipe: L ? L.anim.wipe : 1,
    });
    if (blend) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else gl.disable(gl.BLEND);
    gl.bindVertexArray(this.quadVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);
    // Pooled targets are bilinear, and go back to the pool as they came.
    if (exact) this.setFilter(img.tex, gl.LINEAR);
    this.stats.passes++;
  }

  /** How `tex`, a texture with a single level, is read between its texels. */
  private setFilter(tex: WebGLTexture, filter: number): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  // ──────────────────────────────────────────────────────── grade / input ──

  private curveTexture(clipId: string, g: Grade): WebGLTexture {
    // Curve arrays are replaced (never mutated) when edited, so identity is a cheap dirty check.
    const gl = this.gl;
    let entry = this.curveCache.get(clipId);
    if (
      entry &&
      entry.curves === g.curves &&
      entry.hueSat === g.hueSat &&
      entry.hueHue === g.hueHue &&
      entry.lumSat === g.lumSat
    ) {
      return entry.tex;
    }
    if (!entry) {
      if (this.curveCache.size > 400) {
        // Clips inside compound clips have curves too, and are not clips of the timeline drawn.
        for (const [id, e] of this.curveCache) {
          if (!this.project || !findClip(this.project, id)) {
            gl.deleteTexture(e.tex);
            this.curveCache.delete(id);
          }
        }
      }
      entry = {
        tex: this.glx.createTexture(),
        curves: g.curves,
        hueSat: g.hueSat,
        hueHue: g.hueHue,
        lumSat: g.lumSat,
      };
      this.curveCache.set(clipId, entry);
    }
    entry.curves = g.curves;
    entry.hueSat = g.hueSat;
    entry.hueHue = g.hueHue;
    entry.lumSat = g.lumSat;
    gl.bindTexture(gl.TEXTURE_2D, entry.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 256, 2, 0, gl.RGBA, gl.FLOAT, bakeCurves(g));
    return entry.tex;
  }

  /**
   * Input transform (optional) + grade (optional) from `src` into `dst`.
   * `rot` un-rotates container rotation metadata while we are at it.
   */
  private gradePass(
    src: TextureSource | Img,
    dst: RenderTarget,
    L: ClipLayer,
    input: boolean,
    grade = true,
    rot = 0,
  ): void {
    const { glx } = this;
    const project = this.project!;
    const s = project.settings;
    const clip = L.clip;
    const hdrProject = isHdrMode(s.colorMode);
    const u: Record<string, number | number[] | Float32Array | WebGLTexture> = {
      u_src: src.tex,
      u_lumaW: this.lumaW,
      u_uvRot: rot / 90,
      u_inEnabled: 0,
      u_yuvEnabled: 0,
      u_texY: this.dummy2d,
      u_texU: this.dummy2d,
      u_texV: this.dummy2d,
      u_gradeEnabled: 0,
      u_curves: this.dummy2d,
      u_lut: this.dummy3d,
      u_curvesEnabled: 0,
      u_hueCurvesEnabled: 0,
      u_lutEnabled: 0,
      u_encPeak: 1,
    };

    if (input) {
      const asset = clip.assetId ? project.assets[clip.assetId] : undefined;
      const space = resolveInputSpace(asset);
      const desc = INPUT_COLOR_SPACES[space];
      const yuv = (src as TextureSource).yuv;
      if (yuv) {
        u.u_yuvEnabled = 1;
        u.u_texY = yuv.y;
        u.u_texU = yuv.u;
        u.u_texV = yuv.v;
        u.u_yuvMat = yuv.matrix;
        u.u_yuvOffset = yuv.offset;
        u.u_yuvPack = yuv.pack;
      }
      // The 8-bit fast path hands us pixels the browser already converted to SDR sRGB, so HDR
      // sources only need their own transfer function when we decoded the raw planes ourselves.
      const rawHdr = isHdrSpace(space) && !!yuv;
      const effective = isHdrSpace(space) && !yuv ? INPUT_COLOR_SPACES.rec709 : desc;
      const needs = hdrProject || effective.transfer !== 'srgb' || effective.primaries !== 'rec709';
      if (needs) {
        u.u_inEnabled = 1;
        u.u_inTransfer = TRANSFER_IDS[effective.transfer] ?? 0;
        u.u_inMat = this.gamut(effective.primaries, workingPrimaries(s.colorMode));
        u.u_hlgGamma = 1.2;
        let scale = 1;
        if (effective.transfer === 'pq') scale = 10000 / s.refWhiteNits;
        else if (effective.transfer === 'hlg') scale = 1000 / s.refWhiteNits;
        u.u_inScale = scale;
        // Scene-referred or HDR material landing on an SDR timeline needs highlight roll-off.
        const wide = rawHdr || isLogSpace(space) || effective.transfer === 'linear';
        u.u_inToneMap = !hdrProject && wide ? (s.toneMap !== 'none' ? (TONEMAP_IDS[s.toneMap] ?? 2) : 2) : 0;
        u.u_inPeak = Math.max(1, s.peakNits / s.refWhiteNits);
      }
    }

    const g = clip.grade;
    if (grade && g && !isNeutralGrade(g)) {
      u.u_gradeEnabled = 1;
      Object.assign(u, gradeUniforms(g, this.lumaW));
      // In HDR projects the curves / wheels span the whole range up to mastering peak.
      u.u_encPeak = hdrProject ? linearToSrgb(Math.max(1, s.peakNits / s.refWhiteNits)) : 1;
      const rgb = hasRgbCurves(g);
      const hue = hasHueCurves(g);
      if (rgb || hue) {
        u.u_curves = this.curveTexture(clip.id, g);
        u.u_curvesEnabled = rgb ? 1 : 0;
        u.u_hueCurvesEnabled = hue ? 1 : 0;
      }
      if (g.lutId) {
        const lut = this.provider!.getLut(g.lutId);
        if (lut) {
          u.u_lut = lut.tex;
          u.u_lutSize = lut.size;
          u.u_lutIntensity = g.lutIntensity;
          u.u_lutEnabled = 1;
        }
      }
    }
    glx.pass(this.gradeProgram, dst, u);
    this.stats.passes++;
  }

  // ───────────────────────────────────────────────────────────── read-back ──

  /** RGBA8 pixels of the current canvas-space output, rows top-first. Blocks; export / stills only. */
  readPixels(): Uint8Array {
    const { gl, glx } = this;
    const out = new Uint8Array(this.width * this.height * 4);
    if (!this.last || !this.project) return out;
    const wasFloat = glx.useFloat;
    glx.useFloat = false;
    const rt = glx.acquire(this.width, this.height);
    glx.pass(this.outputProgram, rt, {
      u_tex: this.last.tex,
      ...this.outputUniforms(this.lastOutput, false),
      u_dither: wasFloat ? 1 / 255 : 0,
    });
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    glx.release(rt);
    glx.useFloat = wasFloat;
    return out;
  }

  /**
   * 10-bit 4:2:0 planar Y'CbCr (I420P10 layout, little-endian uint16) of the last frame, encoded with
   * the given HDR transfer. Used for HDR10 / HLG export.
   */
  readYuv10(mode: 'pq' | 'hlg'): Uint16Array {
    const { gl, glx } = this;
    const W = this.width;
    const H = this.height;
    const cw = W >> 1;
    const chH = H >> 1;
    const out = new Uint16Array(W * H + 2 * cw * chH);
    if (!this.last || !this.project) return out;
    const wasFloat = glx.useFloat;

    // 1. HDR code values in a float target.
    const rgb = glx.acquire(W, H);
    glx.pass(this.outputProgram, rgb, {
      u_tex: this.last.tex,
      ...this.outputUniforms(mode, false),
      u_dither: 0,
    });

    // 2. Pack to 8-bit pairs.
    glx.useFloat = false;
    this.pack ??= {
      y: glx.acquire(W, H),
      c: glx.acquire(cw, chH),
      yBytes: new Uint8Array(W * H * 4),
      cBytes: new Uint8Array(cw * chH * 4),
    };
    const kr = 0.2627;
    const kb = 0.0593;
    const k = [kr, 1 - kr - kb, kb];
    const { y, c, yBytes, cBytes } = this.pack;
    glx.pass(this.yuvProgram, y, { u_tex: rgb.tex, u_plane: 0, u_kr_kg_kb: k, u_texel: [1 / W, 1 / H] });
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, yBytes);
    glx.pass(this.yuvProgram, c, { u_tex: rgb.tex, u_plane: 1, u_kr_kg_kb: k, u_texel: [1 / W, 1 / H] });
    gl.readPixels(0, 0, cw, chH, gl.RGBA, gl.UNSIGNED_BYTE, cBytes);
    glx.useFloat = wasFloat;
    glx.release(rgb);

    // 3. Reassemble uint16 planes.
    const n = W * H;
    for (let i = 0, j = 0; i < n; i++, j += 4) out[i] = yBytes[j] | (yBytes[j + 1] << 8);
    const m = cw * chH;
    const uOff = n;
    const vOff = n + m;
    for (let i = 0, j = 0; i < m; i++, j += 4) {
      out[uOff + i] = cBytes[j] | (cBytes[j + 1] << 8);
      out[vOff + i] = cBytes[j + 2] | (cBytes[j + 3] << 8);
    }
    return out;
  }

  /**
   * Small display-referred copy of the last frame for scopes. Asynchronous (PBO + fence) so it does
   * not stall the render loop. Resolves null when a read is already in flight, and when the context
   * or this compositor went before the pixels could be had.
   *
   * It always resolves: a fence gets `SCOPE_FENCE_WAIT_MS` to signal, in case a driver never does.
   * What happens then depends on whether frames have been drawn meanwhile. If they have, the GPU is
   * busy with them and the picture asked for is no longer the last: the read is given up, null.
   * Fetching the pixels regardless would wait for the GPU to work off all it has been sent, with
   * the page at a standstill; during playback on a GPU that is behind that has been seen to take
   * seconds, the very stall the fence is there to prevent. If the picture has been at rest all the
   * while, there is nothing to hold up and nothing else that would bring the pixels: they are
   * fetched regardless, and that fetch waits for them.
   */
  async readScope(
    maxWidth = 320,
  ): Promise<{ data: Uint8Array; width: number; height: number; pq: boolean } | null> {
    const { gl, glx } = this;
    if (!this.last || !this.project || this.scopeBusy || glx.contextLost) return null;
    const w = Math.max(2, Math.min(maxWidth, this.width));
    const h = Math.max(2, Math.round((w * this.height) / this.width));
    const hdr = isHdrMode(this.project.settings.colorMode);
    const wasFloat = glx.useFloat;
    glx.useFloat = false;
    if (!this.scopeTarget || this.scopeTarget.width !== w || this.scopeTarget.height !== h) {
      glx.release(this.scopeTarget);
      this.scopeTarget = glx.acquire(w, h);
    }
    glx.useFloat = wasFloat;
    glx.pass(this.outputProgram, this.scopeTarget, {
      u_tex: this.last.tex,
      ...this.outputUniforms(hdr ? 'pq' : 'display', false),
      u_dither: 0,
    });
    if (!this.scopePbo) this.scopePbo = gl.createBuffer();
    const size = w * h * 4;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.scopePbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) return null;
    gl.flush();
    this.scopeBusy = true;
    const asked = this.rendered;
    try {
      const gone = (): boolean => this.disposed || glx.contextLost;
      const wait = await waitForFence(gl, sync, SCOPE_FENCE_WAIT_MS, gone);
      if (wait === 'abandoned' || (wait === 'overdue' && this.rendered !== asked)) return null;
      const data = new Uint8Array(size);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.scopePbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      // A context that is lost while it is being read hands back nothing, and does not say so.
      return glx.contextLost ? null : { data, width: w, height: h, pq: hdr };
    } finally {
      // What was made on a lost context went with it, and must not be named to the one that follows.
      if (!glx.contextLost) gl.deleteSync(sync);
      this.scopeBusy = false;
    }
  }

  dispose(): void {
    // A scope read that is still waiting sees this and ends without touching what goes here.
    this.disposed = true;
    this.glx.release(this.last);
    this.last = null;
    this.releasePack();
    this.glx.release(this.scopeTarget);
    this.scopeTarget = null;
    this.gl.deleteBuffer(this.scopePbo);
    this.scopePbo = null;
    this.glx.dispose();
    // Off-screen contexts are ours alone, so drop them now to return GPU memory promptly. An
    // on-screen canvas may be handed to a new Compositor (it would get this same context back),
    // so that one is left alive.
    if (typeof OffscreenCanvas !== 'undefined' && this.canvas instanceof OffscreenCanvas) {
      this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  }
}

const clampCrop = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
