/** Site-specific env. `vite/client` (see tsconfig `types`) declares the base `ImportMetaEnv`. */
interface ImportMetaEnv {
  /** Where the editor app is served, when that is not where src/lib/links.ts expects it. */
  readonly VITE_EDITOR_URL?: string;
  /** The address the site is published at. Only a build for a host of its own has one. */
  readonly VITE_SHARE_SITE?: string;
}
