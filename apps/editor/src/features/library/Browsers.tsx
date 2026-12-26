/** Titles, effects and transitions in the library. */
import { Layers, Square } from 'lucide-react';
import {
  EFFECT_CATEGORIES,
  EFFECTS,
  TRANSITION_CATEGORIES,
  TRANSITIONS,
  type EffectDef,
  type TransitionDef,
} from '@tandem/core';
import { cmd } from '../../state/commands';
import { useUI } from '../../state/ui';
import { tip } from '../../ui/core';
import { find } from '../search/find';
import { asEffect, asGenerator, asShape, asTitle, asTransition, noMatch } from '../search/things';
import { FoundStatus, KindChips, LeadsOn, SearchBar, useBrowser } from './Browser';
import { FxThumb } from './fxPreview';
import { tile, TileGrid } from './TileGrid';
import { GENERATORS, SHAPES, TEXT_PRESETS } from './titles';

// ──────────────────────────────────────────────────────────────── titles ──

export function Titles() {
  const query = useUI((s) => s.librarySearch);
  const titles = find(TEXT_PRESETS, query, asTitle);
  const shapes = find(SHAPES, query, asShape);
  const generators = find(GENERATORS, query, asGenerator);
  const n = titles.length + shapes.length + generators.length;
  return (
    <div className="pool">
      <SearchBar things="titles and shapes" />
      <div className="lib__scroll">
        {titles.length > 0 && (
          <>
            <div className="lib__heading">Text</div>
            <TileGrid className="presets">
              {titles.map((p) => (
                <button
                  key={p.name}
                  className="preset"
                  aria-label={p.name}
                  {...tip(`${p.name} — click to add, or drag to the timeline`)}
                  {...tile({ kind: 'text', text: p.text }, p.name, () =>
                    cmd.addTitle(p.text, p.y ? { y: p.y } : {}),
                  )}
                >
                  <span style={p.style}>{p.sample}</span>
                </button>
              ))}
            </TileGrid>
          </>
        )}
        {shapes.length > 0 && (
          <>
            <div className="lib__heading">Shapes</div>
            <TileGrid className="shapes">
              {shapes.map((s) => {
                const shape = {
                  kind: s.kind,
                  ...(s.kind === 'line' || s.kind === 'arrow'
                    ? { w: 0.4, h: 0.08, strokeWidth: 0.008, stroke: '#ffffff' }
                    : s.kind === 'rect'
                      ? { w: 0.4, h: 0.3 }
                      : { w: 0.25, h: 0.444 }),
                };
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
            <div className="lib__heading">Generators</div>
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
        {n === 0 && <div className="lib__none">{noMatch('titles', query)}</div>}
      </div>
      <LeadsOn tab="text" />
      <FoundStatus said={query.trim() ? `${n} ${n === 1 ? 'title or shape' : 'titles and shapes'}` : null} />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── effects ──

const effectKind = (e: EffectDef): string => e.category;
const transitionKind = (t: TransitionDef): string => t.category;

export function EffectsBrowser() {
  const { query, kind, setKind, list, narrowed } = useBrowser(EFFECTS, asEffect, effectKind);
  return (
    <div className="pool">
      <SearchBar things="effects" count={EFFECTS.length} />
      <KindChips kinds={EFFECT_CATEGORIES} value={kind} onChange={setKind} />
      <TileGrid className="fx-grid">
        {list.map((e) => (
          <button
            key={e.id}
            className="fx"
            {...tip(e.description)}
            {...tile({ kind: 'effect', type: e.id }, e.name, () => cmd.applyEffect(e.id))}
          >
            <FxThumb kind="effect" id={e.id} />
            <span>{e.name}</span>
          </button>
        ))}
        {list.length === 0 && <div className="lib__none">{noMatch('effects', query)}</div>}
      </TileGrid>
      <LeadsOn tab="effects" />
      <FoundStatus said={narrowed ? `${list.length} ${list.length === 1 ? 'effect' : 'effects'}` : null} />
    </div>
  );
}

export function TransitionsBrowser() {
  const { query, kind, setKind, list, narrowed } = useBrowser(TRANSITIONS, asTransition, transitionKind);
  return (
    <div className="pool">
      <SearchBar things="transitions" count={TRANSITIONS.length} />
      <KindChips kinds={TRANSITION_CATEGORIES} value={kind} onChange={setKind} />
      <TileGrid className="fx-grid">
        {list.map((t) => (
          <button
            key={t.id}
            className="fx"
            {...tip(`${t.description} Drag onto a cut.`)}
            {...tile({ kind: 'transition', type: t.id }, t.name, () => cmd.applyTransition(t.id))}
          >
            <FxThumb kind="transition" id={t.id} />
            <span>{t.name}</span>
          </button>
        ))}
        {list.length === 0 && <div className="lib__none">{noMatch('transitions', query)}</div>}
      </TileGrid>
      <LeadsOn tab="transitions" />
      <FoundStatus
        said={narrowed ? `${list.length} ${list.length === 1 ? 'transition' : 'transitions'}` : null}
      />
    </div>
  );
}
