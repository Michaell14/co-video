/** The drawer under the strips of the mixer: what is done to the sound of one track, or of all of it. */
import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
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
  // In a short panel the drawer opens below the fold: bring it into view, so that pressing its
  // button visibly does something.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <div
      ref={ref}
      className="mixer__fx"
      role="group"
      aria-label={name}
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
  after,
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
  /** What stands under the settings. It is never greyed, and whoever may only look can read it. */
  after?: ReactNode;
}) {
  return (
    <section className={wide ? 'mixer__fxcol mixer__fxcol--wide' : 'mixer__fxcol'}>
      <div className="mixer__rows" inert={inert}>
        <div className="mixer__fxtitle">
          <span>{title}</span>
          <Switch checked={on} onChange={onSwitch} label={label} />
        </div>
        <Withheld why={on || inert ? null : 'Switch it on first'} name={title}>
          {children}
        </Withheld>
      </div>
      {after}
    </section>
  );
}
