import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { TextField } from '../../ui/core';
import { followPasted } from './pasted';

/**
 * A field for a link that somebody was sent or copied, and what follows it. That it is none is said
 * at the field, where the person is looking, and until it is changed.
 */
export function usePastedLink({
  label,
  placeholder,
  notOne,
  autoFocus,
  onGone,
}: {
  label: string;
  placeholder?: string;
  /** What is said of a text that is no link of ours. */
  notOne: string;
  autoFocus?: boolean;
  /** The link was followed: whoever shows the field may be done with it. */
  onGone?: () => void;
}): { field: ReactNode; problem: ReactNode; empty: boolean; go: () => void } {
  const [link, setLink] = useState('');
  const [refused, setRefused] = useState(false);
  const problem = useId();
  const busy = useRef(false);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => void (left.current = true);
  }, []);

  const go = async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    const followed = await followPasted(link, () => left.current);
    busy.current = false;
    if (left.current) return;
    if (followed === null) setRefused(true);
    else if (followed === 'here') onGone?.();
  };

  return {
    empty: !link.trim(),
    go: () => void go(),
    field: (
      <TextField
        value={link}
        onChange={(next) => {
          setLink(next);
          setRefused(false);
        }}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onEnter={() => void go()}
        ariaLabel={label}
        // Beside its button or in a column of its own: it takes the width, and keeps its height.
        style={{ flex: '1 1 auto', height: 32 }}
        invalid={refused}
        describedBy={refused ? problem : undefined}
      />
    ),
    problem: refused && (
      <p className="form__error" id={problem} role="alert">
        {notOne}
      </p>
    ),
  };
}
