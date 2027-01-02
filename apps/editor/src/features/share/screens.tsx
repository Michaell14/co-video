/**
 * The screens that stand in the place of the editor or the home screen: on a phone, in a browser
 * that cannot edit video, and at the address of somebody's computer without a link to a project.
 */
import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { navigate } from '../../App';
import type { Route } from '../../session/links';
import { registry } from '../../session/registry';
import { Button } from '../../ui/core';
import { copyText } from './copy';
import { browserHere, canEditHere, isPhone } from './device';
import { Screen } from './parts';

/** `#/shared`: somebody opened the address of a server itself, without a link to a project. */
export function SharedScreen() {
  return (
    <Screen at="shared" title="Someone shares projects from here">
      <p className="steps__text">
        This is the address of someone’s computer, not a link to a project. Ask them for the link from Share.
      </p>
      <div className="sharing__actions">
        <Button size="lg" onClick={() => navigate(null)}>
          Back to projects
        </Button>
      </div>
    </Screen>
  );
}

const copyLink = (): void => void copyText(location.href, 'Link copied');

/** Hand an address on to another device of the same person: the phone knows how, or it is copied. */
export async function sendToMyself(url: string): Promise<void> {
  const copy = (): void => void copyText(url, 'Link copied. Send it to yourself.');
  if (!navigator.share) return copy();
  try {
    await navigator.share({ url });
  } catch (err) {
    // Closing the phone's own sheet is an answer too.
    if (!(err instanceof DOMException && err.name === 'AbortError')) copy();
  }
}

const LOOK_ANYWAY = 'tandem.look-anyway';

/** Somebody has asked to see the editor all the same. It holds for this tab, and over a reload. */
function useLookAnyway(): [boolean, () => void] {
  const [anyway, setAnyway] = useState(() => {
    try {
      return sessionStorage.getItem(LOOK_ANYWAY) === '1';
    } catch {
      return false;
    }
  });
  const look = (): void => {
    setAnyway(true);
    try {
      sessionStorage.setItem(LOOK_ANYWAY, '1');
    } catch {
      /* it holds until the page is loaded anew */
    }
  };
  return [anyway, look];
}

/** Whether a phone has something to show there: what somebody has sent it a link to, or has been here before. */
function opensOnPhone(route: Route): boolean {
  if (route.screen === 'project') return !!route.token || registry.has(route.projectId);
  return route.screen === 'home' && registry.list().length + registry.bin().length > 0;
}

/**
 * What stands in the way of the screen a route asks for on this device, or `null`. Nothing has been
 * opened or asked for by then, and the address keeps its key: a link can be handed on as it came.
 */
export function useInTheWay(route: Route): React.ReactNode {
  const [anyway, look] = useLookAnyway();
  const [phone] = useState(isPhone);
  const [able] = useState(canEditHere);
  if (anyway || (!phone && able)) return null;
  // A phone is for watching, comments and plain cuts, in a project that there is.
  if (phone && able && opensOnPhone(route)) return null;
  if (!phone)
    return (
      <Screen at="browser" title="This browser cannot edit video">
        <p className="steps__text">
          Tandem needs parts that this browser does not have. Chrome, Edge and Brave have them, in a recent
          version.
        </p>
        <div className="sharing__actions">
          <Button variant="primary" size="lg" onClick={copyLink}>
            Copy the link
          </Button>
        </div>
        <p className="screen__small">
          <button type="button" className="link" onClick={look}>
            Look at it here anyway
          </button>
        </p>
      </Screen>
    );
  if (route.screen === 'project' && route.token)
    return (
      <Screen at="phone-project" title="Open this on a computer">
        <p className="steps__text">
          {route.by ?? 'Someone'} shared a video project with you. This browser cannot show it.{' '}
          {/* Every browser on an iPhone is the same one under another name. */}
          {browserHere().kind === 'safari'
            ? 'Open the link on a computer.'
            : 'Open the link in Chrome on this phone, or on a computer.'}
        </p>
        <div className="sharing__actions sharing__actions--stacked">
          <Button variant="primary" size="lg" onClick={() => void sendToMyself(location.href)}>
            Send the link to myself
          </Button>
          <Button size="lg" onClick={copyLink}>
            Copy the link
          </Button>
        </div>
        <p className="screen__small">
          <button type="button" className="link" onClick={look}>
            Look at it here anyway
          </button>
        </p>
      </Screen>
    );
  return (
    <Screen at="phone" title="Tandem works on a computer">
      <p className="steps__text">
        It is a video editor for a wide screen and a mouse. It is free and runs in the browser.
      </p>
      <div className="sharing__actions sharing__actions--stacked">
        {/* The address of the editor and nothing behind it: what stands there on a connect page is
            the key to somebody's computer, and good on that computer only. */}
        <Button
          variant="primary"
          size="lg"
          onClick={() => void sendToMyself(location.origin + location.pathname)}
        >
          Send this page to myself
        </Button>
      </div>
      <p className="screen__small">
        <button type="button" className="link" onClick={look}>
          Look around anyway
        </button>
      </p>
    </Screen>
  );
}

const BAR_CLOSED = 'tandem.browser-bar.v1';

/** Said once, above every screen, in a browser that has the parts and that nobody has tried it in. */
export function UntestedBrowser() {
  const [open, setOpen] = useState(() => {
    if (browserHere().kind === 'chromium' || isPhone() || !canEditHere() || !window.isSecureContext)
      return false;
    try {
      return localStorage.getItem(BAR_CLOSED) !== '1';
    } catch {
      return true;
    }
  });
  if (!open) return null;
  const close = (): void => {
    setOpen(false);
    try {
      localStorage.setItem(BAR_CLOSED, '1');
    } catch {
      /* it is said again at the next visit */
    }
  };
  return (
    <div className="callout callout--warn untested" role="region" aria-label="About this browser">
      <TriangleAlert />
      <span>
        Tandem is tested in Chrome and Edge only. Some things may not work here.
        {browserHere().kind === 'safari' &&
          ' Safari also deletes what a website has stored after seven days without a visit: use Chrome or Edge for work you want to keep.'}
      </span>
      <Button size="sm" onClick={copyLink}>
        Copy the link
      </Button>
      <Button size="sm" onClick={close}>
        Go on here
      </Button>
    </div>
  );
}
