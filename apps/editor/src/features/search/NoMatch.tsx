/** What a list says that has nothing for what was typed, with the way back to all of it. */
import { Button } from '../../ui/core';
import { spendKeys } from '../../ui/layers';
import { noMatch } from './things';

export function NoMatch({
  things,
  query,
  onClear,
  className = 'lib__none',
}: {
  things: string;
  query: string;
  onClear: () => void;
  className?: string;
}) {
  return (
    <div className={className}>
      <p>{noMatch(things, query)}</p>
      {query.trim() && (
        <Button
          size="sm"
          onClick={(e) => {
            // The button goes with the words, and what comes next is other words: on in the field, where
            // a key that is still down has done its work.
            const field = e.currentTarget.closest('.lib, .palette, .dialog')?.querySelector('input');
            onClear();
            spendKeys();
            field?.focus();
          }}
        >
          Clear search
        </Button>
      )}
    </div>
  );
}
