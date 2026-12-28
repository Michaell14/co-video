/**
 * How the words of a title are shown while they are spoken: four samples that look as the title does, and
 * the colour of the word that is being said, or of its box. The film shows it as soon as one is chosen.
 */
import { DEFAULT_TEXT, SPOKEN_STYLES, type Clip, type SpokenStyle, type TextProps } from '@tandem/core';
import { useSession } from '../../session/hooks';
import { groundOf, lettersOf, showWordsIn, SPOKEN_NAMES, wordColor } from '../../state/spokenWords';
import { Chips, cx, tip, toast } from '../../ui/core';
import { Row } from './controls';
import { ColorSetting, shared } from './several';
import './words.css';

const HOW: Record<SpokenStyle, string> = {
  together: 'All words stand there the whole time.',
  light: 'The word being said has another colour.',
  box: 'The word being said stands in a box.',
  one: 'Each word comes when it is said.',
};

/** The words of a sample. The second is the one being said. */
const SAMPLE = ['Say', 'it', 'now'];
const SAID = 1;

export function WordsRow({
  clips,
  onColor,
}: {
  clips: Clip[];
  /** Give the word that is being said another colour: one undo step for as long as it is dragged. */
  onColor: (color: string) => void;
}) {
  const session = useSession();
  const texts = clips.map((c) => c.text ?? DEFAULT_TEXT);
  const now = shared(texts, (t) => t.spoken.style);
  // Those that show a word apart: the colour is theirs, and so is what is said of the times.
  const apart = texts.filter((t) => t.spoken.style !== 'together');
  const show = (style: SpokenStyle): void => {
    const done = showWordsIn(
      session,
      clips.map((c) => c.id),
      { style },
    );
    // What it does is seen in the picture. Only what was not done has to be said.
    if (!done.done && done.said) toast(done.said, 'info');
  };
  return (
    <>
      <Row label="Words" name="words" stack>
        <Chips label="Words" className="words">
          {SPOKEN_STYLES.map((style) => (
            <button
              key={style}
              type="button"
              className="words__way"
              aria-pressed={!now.mixed && now.value === style}
              onClick={() => show(style)}
              {...tip(HOW[style])}
            >
              <Sample style={style} of={texts[0]} />
              {SPOKEN_NAMES[style]}
            </button>
          ))}
        </Chips>
      </Row>
      {apart.length > 0 && (
        <>
          <ColorSetting
            label={apart.every((t) => t.spoken.style === 'box') ? 'Box colour' : 'Word colour'}
            of={shared(apart, (t) => t.spoken.color)}
            onChange={onColor}
          />
          {!apart.every((t) => t.words?.length) && (
            <p className="words__note">The words follow their length, not the voice.</p>
          )}
        </>
      )}
    </>
  );
}

/** Three words in the letters of the title, on a ground they can be read on. */
function Sample({ style, of: t }: { style: SpokenStyle; of: TextProps }) {
  const letters = lettersOf(t);
  // The colour it has once it is chosen: that of the title, where the title has this way already.
  const color = style === t.spoken.style ? t.spoken.color : wordColor(style, letters);
  return (
    <span
      className="words__sample"
      aria-hidden="true"
      style={{
        color: letters,
        fontFamily: `"${t.font}"`,
        fontWeight: t.weight,
        fontStyle: t.italic ? 'italic' : undefined,
        textTransform: t.uppercase ? 'uppercase' : undefined,
        background: groundOf(t),
      }}
    >
      {SAMPLE.map((word, i) => {
        if (style === 'one' && i > SAID) return null;
        const said = i === SAID && style !== 'together';
        const own = said ? (style === 'box' ? { background: color } : { color }) : undefined;
        return (
          <span key={word} className={cx(said && style === 'box' && 'words__box')} style={own}>
            {word}
          </span>
        );
      })}
    </span>
  );
}
