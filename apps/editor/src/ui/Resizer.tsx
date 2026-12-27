import { useRef, useState, type CSSProperties } from 'react';
import { tip } from './core';

/** How far one press of an arrow key moves a splitter, in pixels, alone and with Shift. */
const STEPS = [16, 160] as const;

/**
 * The edge between two panels, or between the names of the tracks and what is on them: moved by the
 * pointer or with the keys of a slider, and put back with a double-click or Enter.
 */

export function Resizer({
  axis,
  area,
  style,
  after,
  label,
  size,
  limits,
  steps = STEPS,
  grows,
  onDrag,
  onReset,
}: {
  axis: 'x' | 'y';
  /** The area of the grid it stands at the edge of, or a place of its own. */
  area?: string;
  style?: CSSProperties;
  /** It stands after what it sizes, and not before it. */
  after: boolean;
  label: string;
  /** The size of the panel the splitter sizes, and how small and large it can be in this window. */
  size: number;
  limits: readonly [min: number, max: number];
  steps?: readonly [plain: number, shift: number];
  /** Whether the panel grows (1) or shrinks (-1) as the splitter moves right or down. */
  grows: 1 | -1;
  /** Moves the panel edge by up to `delta` pixels and returns how far it went. */
  onDrag: (delta: number) => number;
  /** Takes back the size it was given: the panel gets the one that suits the window. */
  onReset: () => void;
}) {
  const [least, most] = limits;
  const last = useRef(0);
  const name = tip('Drag to resize. Double-click for the size that suits the window.');
  const [active, setActive] = useState(false);
  /**
   * The distance a key moves the splitter. The arrows along its axis move it a step, Page Up and
   * Page Down change the panel by a tenth of its range, Home and End make it as small and as
   * large as it goes: the keys of a slider, on the size of the panel.
   */
  const keyed = (key: string, shift: boolean): number | undefined => {
    const [back, on] = axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    const step = steps[shift ? 1 : 0];
    const page = (most - least) / 10;
    const all = most - least;
    switch (key) {
      case back:
        return -step;
      case on:
        return step;
      case 'PageUp':
        return grows * page;
      case 'PageDown':
        return -grows * page;
      case 'Home':
        return -grows * all;
      case 'End':
        return grows * all;
      default:
        return undefined;
    }
  };
  return (
    <div
      className={`resizer resizer--${axis}`}
      data-active={active}
      data-after={after || undefined}
      style={{ gridArea: area, ...style }}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuemin={least}
      aria-valuemax={most}
      aria-valuenow={Math.round(size)}
      aria-valuetext={`${Math.round(size)} pixels`}
      onMouseDown={(e) => {
        // A drag does not leave the keyboard on the splitter, where the arrow keys would go on
        // sizing the panel for someone who means them for the playhead. Focus goes where a press
        // on any other gap between panels would send it: nowhere.
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          onReset();
          return;
        }
        const delta = keyed(e.key, e.shiftKey);
        if (delta === undefined) return;
        e.preventDefault();
        e.stopPropagation();
        onDrag(delta);
      }}
      onDoubleClick={onReset}
      {...name}
      onPointerDown={(e) => {
        name.onPointerDown();
        e.currentTarget.setPointerCapture(e.pointerId);
        last.current = axis === 'x' ? e.clientX : e.clientY;
        setActive(true);
      }}
      onPointerMove={(e) => {
        if (!active) return;
        const cur = axis === 'x' ? e.clientX : e.clientY;
        // Only the distance the edge really went counts as covered. A pointer that has overshot a
        // limit then has to come all the way back to the splitter before it moves again.
        if (cur !== last.current) last.current += onDrag(cur - last.current);
      }}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        setActive(false);
      }}
    />
  );
}
