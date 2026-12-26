/** The drawer under the strips of the mixer: what is done to the sound of one track, or of all of it. */
import { X } from 'lucide-react';
import { useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import { IconButton, Switch } from '../../ui/core';
import { Withheld } from '../inspector/controls';

/**
 * One drawer is open at a time, and it stands under the strips so that every fader has the same
 * travel and the scales line up, whichever is being worked on. Escape and its button close it.
 */
export function MixerDrawer({
  tag,
  title,
  name,
  onClose,
  children,
}: {
  /** The short label of what it is about, as on the strip: `A1`, `MIX`. */
  tag: string;
  title: string;
  /** What it is called when read out. */
  name: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // In a short panel the drawer opens below the fold: bring it into view, so that pressing its button
  // visibly does something. One that is longer than the panel begins at the panel's top. Before the
  // effects of what is in it: a part of it can ask to be the one in view.
  useLayoutEffect(() => {
    const el = ref.current;
    const room = el?.closest('.mixer')?.clientHeight ?? 0;
    el?.scrollIntoView({ block: el.offsetHeight > room ? 'start' : 'nearest' });
  }, []);
  return (
    <div
      ref={ref}
      className="mixer__fx"
      role="group"
      aria-label={name}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="mixer__fxhead">
        <span className="th__tag mono">{tag}</span>
        <span>{title}</span>
        <IconButton small label="Close" onClick={onClose}>
          <X />
        </IconButton>
      </div>
      <div className="mixer__fxcols">{children}</div>
    </div>
  );
}

/** A part of a drawer that is switched on and off as a whole. What is in it is greyed while it is off. */
export function DrawerSection({
  title,
  on,
  onSwitch,
  label,
  wide,
  inert,
  children,
  beside,
  after,
  ref,
}: {
  title: string;
  on: boolean;
  onSwitch: (on: boolean) => void;
  /** What the switch is called. */
  label: string;
  /** Goes across the whole drawer, also where that has two columns. */
  wide?: boolean;
  /** Whoever is looking may not change it. */
  inert: boolean;
  children: ReactNode;
  /** What stands before the settings, next to them where there is room. It is not greyed while the part is off. */
  beside?: ReactNode;
  /** What stands under the settings. It is never greyed, and whoever may only look can read it. */
  after?: ReactNode;
  ref?: Ref<HTMLElement>;
}) {
  const settings = (
    <div className="mixer__rows" inert={inert}>
      <Withheld why={on || inert ? null : 'Switch it on first'} name={title}>
        {children}
      </Withheld>
    </div>
  );
  return (
    <section ref={ref} className={wide ? 'mixer__fxcol mixer__fxcol--wide' : 'mixer__fxcol'}>
      <div className="mixer__fxtitle" inert={inert}>
        <span>{title}</span>
        <Switch checked={on} onChange={onSwitch} label={label} />
      </div>
      {beside ? (
        <div className="mixer__beside">
          {beside}
          {settings}
        </div>
      ) : (
        settings
      )}
      {after}
    </section>
  );
}
