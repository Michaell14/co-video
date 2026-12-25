export const MINIMUM_NODE: number;
export const SHARE_END: string;
export function buildServer(outfile?: string): Promise<void>;
export function buildShare(options?: {
  outfile?: string;
  hostedEditor?: string | null;
  notice?: string;
}): Promise<void>;
