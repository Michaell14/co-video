/** Titles, effects and transitions in the library. */
import { Captions, FileText, Layers, Square } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_TEXT,
  EFFECT_CATEGORIES,
  EFFECTS,
  TRANSITION_CATEGORIES,
  type EffectDef,
} from '@tandem/core';
import { titleFonts, type FrameShape } from '@tandem/engine';
import { useProject } from '../../session/hooks';
import { cmd } from '../../state/commands';
import { CROSSFADE } from '../../state/crossfades';
import { useUI } from '../../state/ui';
import { tip } from '../../ui/core';
import { find } from '../search/find';
import { NoMatch } from '../search/NoMatch';
import {
  asCaptions,
  asEffect,
  asGenerator,
  asShape,
  asTitle,
  asTransition,
  TRANSITION_TILES,
  type TransitionTile,
} from '../search/things';
import {
  clearSearch,
  FoundStatus,
  KindChips,
  LeadsOn,
  Results,
  SearchBar,
  useBrowser,
  type Kind,
} from './Browser';
import { CrossfadeCurves } from './CrossfadeCurves';
import { FxThumb } from './fxPreview';
import { tile, TileGrid } from './TileGrid';
import {
  CAPTION_WAYS,
  GENERATORS,
  shapeFor,
  SHAPES,
  TEXT_PRESETS,
  titleFor,
  type CaptionWay,
  type TextPreset,
} from './titles';

// ──────────────────────────────────────────────────────────────── titles ──

/** The titles of the library as they go into the frame of this project. */
function useTitles(): { frame: FrameShape; ready: (preset: TextPreset) => ReturnType<typeof titleFor> } {
  const width = useProject((p) => p.settings.width);
  const height = useProject((p) => p.settings.height);
  // They are measured, and what is measured before its typeface is there is another title.
  const [fonts, setFonts] = useState(0);
  useEffect(() => {
    let here = true;
    const texts = TEXT_PRESETS.map((t) => ({ ...DEFAULT_TEXT, ...t.text }));
    void titleFonts(texts)?.then(() => here && setFonts(1));
    return () => {
      here = false;
    };
  }, []);
  return useMemo(() => {
    const frame = { width, height };
    const made = new Map(TEXT_PRESETS.map((t) => [t, titleFor(t, frame)]));
    return { frame, ready: (preset) => made.get(preset)! };
  }, [width, height, fonts]); // eslint-disable-line react-hooks/exhaustive-deps
}

const CAPTION_ICONS = { 'captions-from-text': <Captions />, 'import-captions': <FileText /> };
const captionsFrom = (id: CaptionWay['id']): void =>
  id === 'import-captions' ? void cmd.importCaptions() : useUI.getState().set({ dialog: 'captions' });

export function Titles() {
  const query = useUI((s) => s.librarySearch);
  const { frame, ready } = useTitles();
  const titles = find(TEXT_PRESETS, query, asTitle);
  const shapes = find(SHAPES, query, asShape);
  const generators = find(GENERATORS, query, asGenerator);
  const captions = find(CAPTION_WAYS, query, asCaptions);
  const n = titles.length + captions.length + shapes.length + generators.length;
  return (
    <div className="pool">
      <SearchBar things="titles and shapes" />
      <Results>
        {titles.length > 0 && (
          <>
            <h3 className="lib__heading">Titles</h3>
            <TileGrid className="presets">
              {titles.map((p) => (
                <button
                  key={p.name}
                  className="preset"
                  aria-label={p.name}
                  {...tip(`${p.name} — click to add, or drag to the timeline`)}
                  {...tile({ kind: 'text', ...ready(p) }, p.name, () => cmd.addPreset(p))}
                >
                  <span style={p.style}>{p.sample}</span>
                </button>
              ))}
            </TileGrid>
          </>
        )}
        {captions.length > 0 && (
          <>
            <h3 className="lib__heading">Captions</h3>
            <div className="presets">
              {captions.map((c) => (
                <button
                  key={c.id}
                  className="gen gen--does"
                  onClick={() => captionsFrom(c.id)}
                  {...tip(c.description)}
                >
                  {CAPTION_ICONS[c.id]}
                  <b>{c.name}</b>
                </button>
              ))}
            </div>
          </>
        )}
        {shapes.length > 0 && (
          <>
            <h3 className="lib__heading">Shapes</h3>
            <TileGrid className="shapes">
              {shapes.map((s) => {
                const shape = shapeFor(s.kind, frame);
                return (
                  <button
                    key={s.kind}
                    className="shape"
                    aria-label={s.label}
                    {...tip(s.label)}
                    {...tile({ kind: 'shape', shape }, s.label, () => cmd.addShape(shape))}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill={s.kind === 'line' || s.kind === 'arrow' ? 'none' : 'currentColor'}
                      stroke="currentColor"
                      strokeWidth={s.kind === 'line' || s.kind === 'arrow' ? 2 : 0}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d={s.path} />
                    </svg>
                  </button>
                );
              })}
            </TileGrid>
          </>
        )}
        {generators.length > 0 && (
          <>
            <h3 className="lib__heading">Generators</h3>
            <TileGrid className="gens">
              {generators.map((g) => (
                <button
                  key={g.type}
                  className="gen"
                  {...tile({ kind: 'generator', type: g.type }, g.name, () =>
                    g.type === 'solid' ? cmd.addSolid() : cmd.addAdjustment(),
                  )}
                >
                  {g.type === 'solid' ? <Square /> : <Layers />}
                  <div>
                    <b>{g.name}</b>
                    <span>{g.description}</span>
                  </div>
                </button>
              ))}
            </TileGrid>
          </>
        )}
        {n === 0 && <NoMatch things="titles" query={query} onClear={clearSearch} />}
      </Results>
      <LeadsOn tab="text" />
      <FoundStatus said={query.trim() ? `${n} ${n === 1 ? 'title or shape' : 'titles and shapes'}` : null} />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── effects ──

const effectKind = (e: EffectDef): string => e.category;
const transitionKind = (t: TransitionTile): string => t.category;
const TRANSITION_KINDS: readonly Kind[] = [...TRANSITION_CATEGORIES, { id: CROSSFADE, label: 'Sound' }];

export function EffectsBrowser() {
  const { query, kind, setKind, list, narrowed } = useBrowser(EFFECTS, asEffect, effectKind);
  return (
    <div className="pool">
      <SearchBar things="effects" count={EFFECTS.length} />
      <Results>
        <KindChips kinds={EFFECT_CATEGORIES} value={kind} onChange={setKind} />
        <TileGrid className="fx-grid">
          {list.map((e) => (
            <button
              key={e.id}
              className="fx"
              aria-description={e.description}
              {...tip(e.description)}
              {...tile({ kind: 'effect', type: e.id }, e.name, () => cmd.applyEffect(e.id))}
            >
              <FxThumb kind="effect" id={e.id} />
              <span>{e.name}</span>
            </button>
          ))}
          {list.length === 0 && <NoMatch things="effects" query={query} onClear={clearSearch} />}
        </TileGrid>
      </Results>
      <LeadsOn tab="effects" />
      <FoundStatus said={narrowed ? `${list.length} ${list.length === 1 ? 'effect' : 'effects'}` : null} />
    </div>
  );
}

export function TransitionsBrowser() {
  const { query, kind, setKind, list, narrowed } = useBrowser(TRANSITION_TILES, asTransition, transitionKind);
  return (
    <div className="pool">
      <SearchBar things="transitions" count={TRANSITION_TILES.length} />
      <Results>
        <KindChips kinds={TRANSITION_KINDS} value={kind} onChange={setKind} />
        <TileGrid className="fx-grid">
          {list.map((t) => (
            <button
              key={t.id}
              className="fx"
              aria-description={t.description}
              {...tip(`${t.description} Drag onto a cut${t.id === CROSSFADE ? ' between two sounds' : ''}.`)}
              {...tile({ kind: 'transition', type: t.id }, t.name, () => cmd.applyTransition(t.id))}
            >
              {t.id === CROSSFADE ? <CrossfadeCurves /> : <FxThumb kind="transition" id={t.id} />}
              <span>{t.name}</span>
            </button>
          ))}
          {list.length === 0 && <NoMatch things="transitions" query={query} onClear={clearSearch} />}
        </TileGrid>
      </Results>
      <LeadsOn tab="transitions" />
      <FoundStatus
        said={narrowed ? `${list.length} ${list.length === 1 ? 'transition' : 'transitions'}` : null}
      />
    </div>
  );
}
