/**
 * The marks of a project over a reload: the in and out point of its timeline, and what the source
 * monitor keeps of each file. They are each person's own, like the playhead. So they are kept on
 * this device and never in the project, where everyone would get them.
 *
 * Two tabs on one project: the last one to write wins. Each writes the entry of its own project
 * alone, and leaves all the others as it finds them.
 *
 * This is what is stored and how. It is asked by the list of projects too, so it knows nothing of the
 * editor. What puts the marks back and writes them while a project is open is in `keepMarks.ts`.
 */
import type { ID, MarkedRange } from '@tandem/core';
import { STORED_ID, type SourceMarks } from './ui';

const MARKS_KEY = 'tandem.marks.v1';
/** How many projects are remembered, and how many files of each. The ones used longest ago make room. */
const PROJECTS = 20;
const FILES = 200;

/** What is remembered of one project. */
export interface KeptMarks {
  /** The range of its main timeline, in frames at the rate `fps`. */
  line?: { in: number | null; out: number | null; fps: number };
  files?: Record<ID, SourceMarks>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** Two ends as they are stored, those that say something. Null when neither does. */
function readEnds(raw: Record<string, unknown>, whole: boolean): MarkedRange | null {
  const end = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && (!whole || Number.isInteger(value))
      ? value
      : null;
  const [from, to] = [end(raw.in), end(raw.out)];
  // An out point that is not behind the in point marks nothing.
  const out = to !== null && to > (from ?? 0) ? to : null;
  return from === null && out === null ? null : { in: from, out };
}

function readFiles(raw: unknown): Record<ID, SourceMarks> {
  const files: [ID, SourceMarks][] = [];
  for (const [id, entry] of Object.entries(isRecord(raw) ? raw : {})) {
    if (!STORED_ID.test(id) || !isRecord(entry)) continue;
    const ends = readEnds(entry, false);
    const at = typeof entry.at === 'number' && Number.isFinite(entry.at) && entry.at >= 0 ? entry.at : null;
    if (ends || at !== null) files.push([id, { in: null, out: null, ...ends, at }]);
  }
  return Object.fromEntries(files.slice(-FILES));
}

/** What is stored, by project. Whatever is not as this code writes it is left out, each part for itself. */
export function readMarks(stored: string | null): Record<ID, KeptMarks> {
  let raw: unknown;
  try {
    raw = JSON.parse(stored ?? '{}');
  } catch {
    /* not JSON: nothing is remembered */
  }
  const projects: [ID, KeptMarks][] = [];
  for (const [project, entry] of Object.entries(isRecord(raw) ? raw : {})) {
    if (!STORED_ID.test(project) || !isRecord(entry)) continue;
    const kept: KeptMarks = {};
    const line = isRecord(entry.line) ? entry.line : {};
    const ends = readEnds(line, true);
    if (ends && typeof line.fps === 'number' && line.fps > 0 && line.fps < 1000)
      kept.line = { ...ends, fps: line.fps };
    const files = readFiles(entry.files);
    if (Object.keys(files).length) kept.files = files;
    if (kept.line || kept.files) projects.push([project, kept]);
  }
  return Object.fromEntries(projects.slice(-PROJECTS));
}

/** What is stored with `kept` as the entry of `project`, which is then the one used last. */
export function marksToStore(stored: string | null, project: ID, kept: KeptMarks): string {
  const { [project]: _, ...others } = readMarks(stored);
  const files = Object.entries(kept.files ?? {}).slice(-FILES);
  const entry: KeptMarks = {
    ...(kept.line && { line: kept.line }),
    ...(files.length && { files: Object.fromEntries(files) }),
  };
  const all = Object.entries(others);
  if (Object.keys(entry).length) all.push([project, entry]);
  return JSON.stringify(Object.fromEntries(all.slice(-PROJECTS)));
}

/** What is remembered of `project`. */
export function storedMarks(project: ID): KeptMarks {
  try {
    const all = readMarks(localStorage.getItem(MARKS_KEY));
    return Object.hasOwn(all, project) ? all[project] : {};
  } catch {
    return {}; // Nothing can be read here.
  }
}

export function storeMarks(project: ID, kept: KeptMarks): void {
  try {
    localStorage.setItem(MARKS_KEY, marksToStore(localStorage.getItem(MARKS_KEY), project, kept));
  } catch {
    /* storage that is full or shut: the marks last as long as the page does */
  }
}

/** Let go of the marks kept for a project that has been deleted from this device. */
export function forgetMarks(project: ID): void {
  // What another tab keeps of its own is left alone when there is nothing to take out.
  if (Object.keys(storedMarks(project)).length) storeMarks(project, {});
}
