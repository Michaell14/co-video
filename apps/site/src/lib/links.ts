/**
 * Where the editor's own dev server listens (`port` in apps/editor/vite.config.ts). It serves the
 * editor from its root, so in dev the site links there instead of to `app/` below itself.
 */
const EDITOR_DEV_URL = 'http://localhost:5173/';

/**
 * Where the editor app lives: `app/` below the site once built, wherever the site is, and the
 * editor's dev server in dev. Set VITE_EDITOR_URL when the editor is somewhere else, such as on
 * another dev port.
 */
export const EDITOR_URL: string =
  import.meta.env.VITE_EDITOR_URL ??
  (import.meta.env.DEV ? EDITOR_DEV_URL : `${import.meta.env.BASE_URL}app/`);

export const GITHUB_URL = 'https://github.com/michaell14/co-video';
/** `HEAD` follows the default branch, whatever it is called. */
export const LICENSE_URL = `${GITHUB_URL}/blob/HEAD/LICENSE`;
/** How everything is done, step by step and with pictures. */
export const GUIDE_URL = `${GITHUB_URL}/blob/HEAD/docs/GUIDE.md`;
/** The part of it for whoever wants to share a project. */
export const SHARE_GUIDE_URL = `${GUIDE_URL}#edit-with-friends`;
export const ISSUES_URL = `${GITHUB_URL}/issues`;
/**
 * The typefaces and libraries a build of the site contains, with their licences: a file of the
 * site itself (`public/`), so that a site hosted without the editor still carries it.
 */
export const NOTICES_URL = `${import.meta.env.BASE_URL}THIRD_PARTY_NOTICES.txt`;
