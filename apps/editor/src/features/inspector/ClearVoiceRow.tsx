/** Clear voice in the section Audio: the switch, how strong it is, and what it does to these clips. */
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_CLEAR_VOICE, type Clip } from '@tandem/core';
import { useArriving, useProject, useSession, useSessionMeta } from '../../session/hooks';
import { useSpeech } from '../../session/useSpeech';
import { mayEdit } from '../../state/access';
import { clearVoiceAt } from '../../state/clearVoice';
import { cmd } from '../../state/commands';
import { listenToNoise, useNoiseWork } from '../../state/hearCommands';
import { useWork, useWorkHere, whyNoWork } from '../../state/working';
import { Button, Slider, Switch } from '../../ui/core';
import { Working } from '../../ui/Working';
import { NumberField, Row, Withheld } from './controls';

/** What it is for, for as long as it is off. Nobody has listened to the clip by then. */
const FOR = 'Takes out a fan, hiss and hum. Music, people and traffic stay.';

/** How far the listening is, with "Stop". While it stands here it is nowhere else. */
function Listening() {
  const work = useWorkHere();
  return work && <Working work={work} />;
}

/**
 * The row is about the sound of `clips`, which for a picture is what is linked to it. The noise is
 * listened to once it is on, and not for every clip that is looked at.
 */
export function ClearVoiceRow({ clips }: { clips: readonly Clip[] }) {
  const session = useSession();
  const p = useProject((now) => now);
  useSpeech();
  const may = mayEdit(useSessionMeta());
  const ids = clips.map((c) => c.id);
  const now = clearVoiceAt(session, ids);
  const strengths = now.clips.map((id) => p.clips[id].clearVoice);
  const on = strengths.length > 0 && strengths.every((strength) => strength > 0);
  // Where the slider is dragged to. Each change begins the sound of what plays anew, so the clip has
  // the strength when the slider is let go of, and not at every step on the way. The end comes in the
  // same moment as the last step, before anything is drawn again: it goes by what was noted.
  const [held, setHeld] = useState<number | null>(null);
  const last = useRef<number | null>(null);
  const drag = (to: number): void => {
    last.current = to;
    setHeld(to);
  };
  const letGo = (): void => {
    const to = last.current;
    last.current = null;
    setHeld(null);
    if (to !== null) cmd.setClearVoice(to, ids);
  };

  const work = useWork();
  const heard = useNoiseWork((listening) => listening.files);
  // A file that somebody is sending comes nearer.
  useArriving();
  const unknown = on && now.says === null;
  const begins = unknown && !now.left && !work;
  const asked = ids.join(' ');
  useEffect(() => {
    if (begins) void listenToNoise(session, asked.split(' '));
  }, [session, begins, asked]);

  if (now.refused !== null)
    return (
      <Withheld why={now.refused} name="Clear voice">
        <Row label="Clear voice">
          <Switch checked={false} onChange={() => {}} />
        </Row>
      </Withheld>
    );

  const strength = held ?? strengths[0];
  const how = {
    value: strength,
    min: 1,
    max: 100,
    step: 1,
    defaultValue: DEFAULT_CLEAR_VOICE,
    ariaLabel: 'Clear voice, how strong',
    onChange: drag,
    onEnd: letGo,
  };
  const all = now.clips.length + now.pieces.length;
  const takes = new Set(now.clips.map((id) => p.clips[id].assetId)).size;
  const hearing = now.unknown.some((id) => heard.includes(id));
  return (
    <>
      <Row label="Clear voice">
        <Switch checked={on} onChange={() => cmd.setClearVoice(on ? 0 : DEFAULT_CLEAR_VOICE, ids)} />
        {on && (
          <>
            <Slider {...how} />
            <NumberField {...how} mixed={held === null && now.strength === null} />
          </>
        )}
      </Row>
      {!unknown ? (
        <p className="insp__line">{on ? now.says : FOR}</p>
      ) : may && hearing ? (
        <Listening />
      ) : (
        <div className="insp__line insp__wait">
          <span>
            {now.left
              ? 'The noise is not taken out yet.'
              : (!hearing && whyNoWork()) || 'Listening to the noise…'}
          </span>
          {now.left && (
            <Button size="sm" off={whyNoWork()} onClick={() => void listenToNoise(session, ids, true)}>
              Listen to it
            </Button>
          )}
        </div>
      )}
      {now.strength !== null && now.pieces.length > 0 && (
        <div className="insp__acts">
          <Button size="sm" onClick={() => cmd.setClearVoice(now.strength!, ids, true)}>
            {on ? 'Use' : 'Switch it off'} for all {all} pieces of {takes === 1 ? 'this take' : 'these takes'}
          </Button>
        </div>
      )}
    </>
  );
}
