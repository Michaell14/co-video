/**
 * The bin, at the foot of the home screen: the projects that were deleted and were only on this
 * device, with how long each can still be brought back and how much room it takes. See `bin.ts`.
 */
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { ChevronRight, Film, Trash2 } from 'lucide-react';
import { formatBytes } from '@tandem/core';
import { navigate } from '../../App';
import { BIN_DAYS, daysLeft } from '../../session/bin';
import { projectMediaSize } from '../../session/mediaStore';
import { bringBack, deleteLocalProject } from '../../session/projects';
import { registry, type ProjectEntry } from '../../session/registry';
import { confirm } from '../../ui/confirm';
import { Button, toast } from '../../ui/core';
import { handFocus } from '../../ui/layers';
import { askedForDeletedProjects, askForDeletedProjects } from './deletion';
import { timeAgo } from './timeAgo';
import './deleted.css';

/** A project that takes less than this has no media to speak of, and nobody deletes it for its room. */
const SMALL = 1e6;
const room = (bytes: number): string => (bytes < SMALL ? 'Under 1 MB' : formatBytes(bytes));

/**
 * What deleting these for good means. A project whose link was refused may be on its server still, and
 * what goes with it here is the only way there that this device has.
 */
function forGoodMeans(projects: readonly ProjectEntry[]): string {
  const one = projects.length === 1;
  const what = `${one ? 'The project and its media are' : 'The projects and their media are'} deleted from this device`;
  if (projects.some(({ id }) => registry.linkAside(id)))
    return `${what}, and so is any link that was refused. This cannot be undone.`;
  return `${what}. ${one ? 'It exists' : 'They exist'} nowhere else, so this cannot be undone.`;
}

/** How much room each project takes, as far as that is known by now. */
function useSizes(projects: readonly ProjectEntry[]): ReadonlyMap<string, number> {
  const [sizes, setSizes] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    let here = true;
    for (const { id } of projects)
      void projectMediaSize(id).then((size) => {
        if (here) setSizes((known) => (known.get(id) === size ? known : new Map(known).set(id, size)));
      });
    return () => {
      here = false;
    };
  }, [projects]);
  return sizes;
}

export function DeletedProjects() {
  const bin = useSyncExternalStore(registry.subscribe, registry.bin);
  const projects = useMemo(() => bin.slice().sort((a, b) => b.binnedAt! - a.binnedAt!), [bin]);
  const sizes = useSizes(projects);
  const [open, setOpen] = useState(askedForDeletedProjects);
  const head = useRef<HTMLButtonElement>(null);
  const list = useId();

  // What is unfolded at the foot of the page lies under it: the page goes along as far as it has to.
  const section = useRef<HTMLElement>(null);
  const unfolded = useRef(open);
  useEffect(() => {
    if (open && !unfolded.current) section.current?.scrollIntoView({ block: 'nearest' });
    unfolded.current = open;
  }, [open]);

  // Asked for in the editor, it is unfolded and in view, and the keyboard is there.
  useEffect(() => {
    if (!askedForDeletedProjects()) return;
    askForDeletedProjects(false);
    head.current?.scrollIntoView({ block: 'start' });
    head.current?.focus({ preventScroll: true });
    if (!head.current) toast('There are no deleted projects.');
  }, []);

  if (!projects.length) return null;
  const all = projects.every(({ id }) => sizes.has(id))
    ? projects.reduce((sum, { id }) => sum + sizes.get(id)!, 0)
    : null;

  const deleteAll = async () => {
    const [{ name }] = projects;
    const one = projects.length === 1;
    const sure = await confirm({
      title: one ? `Delete “${name}” for good?` : `Delete all ${projects.length} projects for good?`,
      message: forGoodMeans(projects),
      confirmLabel: 'Delete for good',
      danger: true,
    });
    if (!sure) return;
    if (head.current) handFocus(head.current, firstStop);
    for (const { id } of projects) if (registry.binned(id)) void deleteLocalProject(id);
  };

  return (
    <section ref={section} className="bin" data-open={open}>
      <h2>
        <button
          ref={head}
          className="bin__head"
          aria-expanded={open}
          aria-controls={open ? list : undefined}
          onClick={() => setOpen(!open)}
        >
          <ChevronRight className="bin__arrow" />
          Deleted projects <span className="badge">{projects.length}</span>
          {all !== null && <span className="bin__room">{room(all)}</span>}
        </button>
      </h2>
      {open && (
        <div id={list}>
          <div className="bin__says">
            <p>
              You can bring them back for {BIN_DAYS} days. If this device runs out of room, the oldest go
              earlier.
            </p>
            <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={() => void deleteAll()}>
              Delete all for good…
            </Button>
          </div>
          <ul className="bin__list">
            {projects.map((p) => (
              <DeletedProject key={p.id} project={p} size={sizes.get(p.id)} head={head} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** Where somebody goes on when the bin is empty: at the projects, or at the first way of making one. */
const firstStop = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('.pcard__open') ?? document.querySelector<HTMLElement>('.starter');

function DeletedProject({
  project: p,
  size,
  head,
}: {
  project: ProjectEntry;
  size: number | undefined;
  head: RefObject<HTMLButtonElement | null>;
}) {
  const [busy, setBusy] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const name = useId();
  const left = daysLeft(p, Date.now());

  /** The keyboard goes on in the next row, with the button that does the same there. */
  const handOn = (button: string) => {
    const el = row.current;
    if (!el) return;
    const rows = Array.from(el.parentElement!.children);
    const next = rows[rows.indexOf(el) + 1] ?? rows[rows.indexOf(el) - 1];
    handFocus(el, () =>
      next?.isConnected
        ? next.querySelector<HTMLElement>(button)
        : head.current?.isConnected
          ? head.current
          : firstStop(),
    );
  };

  const back = async () => {
    if (busy) return;
    setBusy(true);
    handOn('.bin__back');
    if (await bringBack(p.id))
      toast(`“${p.name}” is back among your projects.`, 'success', {
        label: 'Open',
        run: () => navigate(p.id),
      });
    else toast(`“${p.name}” was already deleted for good.`, 'error');
    setBusy(false);
  };

  const forGood = async () => {
    const sure = await confirm({
      title: `Delete “${p.name}” for good?`,
      message: forGoodMeans([p]),
      confirmLabel: 'Delete for good',
      danger: true,
    });
    // Another tab may have brought it back while the question was up.
    if (!sure || !registry.binned(p.id)) return;
    handOn('.bin__gone');
    void deleteLocalProject(p.id);
  };

  return (
    <li ref={row} className="bin__row" aria-busy={busy}>
      <div className="bin__thumb">{p.thumb ? <img src={p.thumb} alt="" draggable={false} /> : <Film />}</div>
      <div className="bin__words">
        <div className="bin__name" id={name} dir="auto">
          {p.name}
        </div>
        <div className="bin__when">
          Deleted {timeAgo(p.binnedAt!)} · {left} {left === 1 ? 'day' : 'days'} left
          {size !== undefined && <> · {room(size)}</>}
        </div>
      </div>
      <div className="bin__does">
        <Button
          size="sm"
          className="bin__back"
          busy={busy}
          aria-describedby={name}
          onClick={() => void back()}
        >
          Bring back
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="bin__gone"
          disabled={busy}
          aria-describedby={name}
          onClick={() => void forGood()}
        >
          Delete for good…
        </Button>
      </div>
    </li>
  );
}
