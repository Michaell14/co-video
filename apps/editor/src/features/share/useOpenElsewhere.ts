import { useEffect, useState } from 'react';
import { openElsewhere } from '../../session/moves';

/** The projects that are open in other tabs of this browser, looked up whenever this one is looked at. */
export function useOpenElsewhere(): ReadonlySet<string> {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let left = false;
    const look = (): void => {
      if (!document.hidden) void openElsewhere().then((ids) => !left && setOpen(new Set(ids)));
    };
    look();
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      left = true;
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, []);
  return open;
}
