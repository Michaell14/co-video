/**
 * Reaching a server on this very computer from a page that did not come from it.
 *
 * Browsers have begun to ask the person before a page of the internet may talk to a program on
 * their computer. The question is put when the first such request is made, and holds the request
 * until it is answered. So a request like that belongs behind a button that says what it is for,
 * and whatever the editor asks by itself waits until the answer is known to be yes.
 */

/** What the browser says about programs on this computer; `unknown` where it cannot be asked. */
export type LocalPermission = 'granted' | 'denied' | 'prompt' | 'unknown';

/**
 * The name of the permission. An older one, `local-network-access`, brings down the versions of
 * Chrome that had it when a page asks about it, and is not to be tried.
 */
const PERMISSION = 'loopback-network';

/** How long a server has to answer who it is. */
export const ANSWER_MS = 5000;
/**
 * The same for a request made by a press where the browser does not say whether it is asking the
 * person at that moment: long enough to read a question and answer it.
 */
const UNSURE_MS = 60_000;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether `base` is the address of a program on this computer. */
export const isLocalAddress = (base: string): boolean => /^http:\/\/localhost(:\d+)?$/.test(base);

/** Whether a host name stands for this computer, whichever one it is read on. */
export const isLocalHost = (hostname: string): boolean => LOCAL_HOSTS.has(hostname);

/** Whether this page itself came from this computer: such a page may talk to its neighbours. */
export const pageIsLocal = (): boolean => isLocalHost(location.hostname);

function permissionStatus(): Promise<PermissionStatus | null> {
  // A browser that does not know the name throws, and so does one without the interface.
  return (async () => navigator.permissions.query({ name: PERMISSION as PermissionName }))().catch(
    () => null,
  );
}

export async function localPermission(): Promise<LocalPermission> {
  return (await permissionStatus())?.state ?? 'unknown';
}

/**
 * Why the editor is not to ask `base` by itself, or `null` when it may: the browser would put its
 * question to the person (`ask`), or has had a no for an answer (`refused`).
 */
export async function heldBack(base: string): Promise<'ask' | 'refused' | null> {
  if (!isLocalAddress(base) || pageIsLocal()) return null;
  const state = await localPermission();
  return state === 'prompt' ? 'ask' : state === 'denied' ? 'refused' : null;
}

/**
 * Wait until the person has given another answer to the browser's question than the one that holds
 * now, or `cancel` has it that nobody is waiting any more. Where the browser cannot be asked it
 * never ends.
 */
export async function answeredAnew(cancel: AbortSignal): Promise<void> {
  const status = await permissionStatus();
  await new Promise<void>((resolve) => {
    status?.addEventListener('change', () => resolve(), { once: true, signal: cancel });
  });
}

/** A time limit for one request, and the way to be done with it. */
export interface Limit {
  signal: AbortSignal;
  end(): void;
}

/**
 * The time limit of a request that a press has made. While the browser's question is on the screen
 * there is none, because the person is reading: the server's time starts when they have answered.
 * `onQuestion` hears when the question goes up and when it is answered.
 */
export async function limitForPress(
  base: string,
  cancel: AbortSignal,
  onQuestion: (asked: boolean) => void = () => {},
): Promise<Limit> {
  const over = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = (ms: number): void => {
    timer = setTimeout(() => over.abort(new DOMException('No answer in time', 'TimeoutError')), ms);
  };
  let stop = (): void => {};
  if (!isLocalAddress(base) || pageIsLocal()) start(ANSWER_MS);
  else {
    const status = await permissionStatus();
    if (!status) start(UNSURE_MS);
    else if (status.state !== 'prompt') start(ANSWER_MS);
    else {
      onQuestion(true);
      const answered = (): void => {
        stop();
        onQuestion(false);
        start(ANSWER_MS);
      };
      stop = () => status.removeEventListener('change', answered);
      status.addEventListener('change', answered);
    }
  }
  return {
    signal: AbortSignal.any([cancel, over.signal]),
    end() {
      clearTimeout(timer);
      stop();
    },
  };
}
