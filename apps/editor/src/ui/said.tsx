/**
 * What somebody has written, among the words of the editor. These are read from the left. A name in Arabic or
 * Hebrew is read from the right, and unless the browser is told where such a name begins and ends, its full stop
 * goes to the end that an English line has. A line that is nothing but a text of somebody has `dir="auto"`.
 */
import { Fragment, type ReactNode } from 'react';

/** Any letter of a script that is read from the right, some of them by the half of a pair that they begin with. */
const FROM_RIGHT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\ud802\ud803\ud83a\ud83b]/;
const LATIN = /\p{Script=Latin}/u;

/** Words for the screen, in which each name in quotes is read from its own side. Others come back as they are. */
export function said(words: ReactNode): ReactNode {
  if (typeof words !== 'string' || !FROM_RIGHT.test(words)) return words;
  // All of our own words have letters like these.
  if (!LATIN.test(words)) return <bdi>{words}</bdi>;
  return words.split(/(“[^”]*”)/).map((part, i) => (
    <Fragment key={i}>
      {i % 2 ? (
        <>
          “<bdi>{part.slice(1, -1)}</bdi>”
        </>
      ) : (
        part
      )}
    </Fragment>
  ));
}
