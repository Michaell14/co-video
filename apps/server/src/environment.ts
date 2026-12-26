/** The options of the server as they are given in the environment (README.md, "Configuration"). */
import { resolve } from 'node:path';
import {
  DEFAULT_MAX_INCOMING_BYTES,
  DEFAULT_MAX_PRESENCE_BYTES,
  DEFAULT_MAX_PROJECT_DOC_BYTES,
  DEFAULT_MAX_REVIEW_DOC_BYTES,
  DEFAULT_MAX_SYNC_BACKLOG_BYTES,
  defaultMaxOpenDocBytes,
} from './limits';
import { DEFAULT_MAX_CONNECTIONS_PER_ROOM } from './rooms';
import {
  DEFAULT_CREATES_PER_HOUR,
  DEFAULT_MAX_CONNECTIONS_PER_IP,
  DEFAULT_UNUSED_MEDIA_EXPIRY_HOURS,
  DEFAULT_UPLOAD_EXPIRY_DAYS,
} from './server';
import type { TandemServerOptions } from './server';

export const DEFAULT_PORT = 8787;

/**
 * Reads every setting, or throws an error that names the one that is wrong. Relative directories
 * count from `cwd`, which is the server's package when it is started by `pnpm start`.
 */
export function optionsFromEnvironment(
  env: NodeJS.ProcessEnv,
  cwd: string,
): TandemServerOptions & { dataDir: string; port: number } {
  const text = (name: string): string | undefined => {
    const value = env[name]?.trim();
    return value ? value : undefined;
  };
  const integer = (name: string, fallback: number, min = 0): number => {
    const raw = text(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < min) {
      throw new Error(`${name} must be an integer ≥ ${min}, got "${raw}"`);
    }
    return value;
  };
  const size = (name: string): number | undefined =>
    text(name) === undefined ? undefined : integer(name, 0);
  const flag = (name: string, fallback: boolean): boolean => {
    const raw = text(name)?.toLowerCase();
    if (raw === undefined) return fallback;
    if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
    if (['0', 'false', 'no', 'off'].includes(raw)) return false;
    throw new Error(`${name} must be true or false, got "${raw}"`);
  };
  /** A setting whose value `none` means that there is to be no such thing, not even the default. */
  const orNone = (name: string): string | null | undefined => {
    const raw = text(name);
    return raw?.toLowerCase() === 'none' ? null : raw;
  };
  const hosts = (text('HOST') ?? '0.0.0.0')
    .split(',')
    .map((host) => host.trim())
    .filter((host) => host !== '');
  if (hosts.length === 0) throw new Error('HOST must name an address to listen on');

  return {
    dataDir: resolve(cwd, text('DATA_DIR') ?? './data'),
    port: integer('PORT', DEFAULT_PORT),
    hosts,
    publicUrl: text('PUBLIC_URL') ?? null,
    corsOrigin: orNone('CORS_ORIGIN'),
    editorDist: orNone('EDITOR_DIST'),
    siteDist: orNone('SITE_DIST'),
    editorUrl: text('EDITOR_URL') ?? null,
    maxUploadBytes: integer('MAX_UPLOAD_BYTES', 20 * 1024 ** 3, 1),
    keepFreeBytes: size('KEEP_FREE_BYTES'),
    uploadExpiryDays: integer('UPLOAD_EXPIRY_DAYS', DEFAULT_UPLOAD_EXPIRY_DAYS),
    unusedMediaExpiryHours: integer('UNUSED_MEDIA_EXPIRY_HOURS', DEFAULT_UNUSED_MEDIA_EXPIRY_HOURS),
    openCreate: flag('TANDEM_OPEN_CREATE', true),
    createKey: text('TANDEM_CREATE_KEY') ?? null,
    createsPerHour: integer('MAX_CREATES_PER_HOUR', DEFAULT_CREATES_PER_HOUR, 1),
    autoSnapshotMs: integer('AUTO_SNAPSHOT_MS', 10 * 60 * 1000),
    trustProxy: flag('TRUST_PROXY', false),
    maxConnectionsPerIp: integer('MAX_CONNECTIONS_PER_IP', DEFAULT_MAX_CONNECTIONS_PER_IP, 1),
    maxConnectionsPerRoom: integer('MAX_CONNECTIONS_PER_ROOM', DEFAULT_MAX_CONNECTIONS_PER_ROOM, 1),
    maxProjectDocBytes: integer('MAX_PROJECT_DOC_BYTES', DEFAULT_MAX_PROJECT_DOC_BYTES, 1),
    maxReviewDocBytes: integer('MAX_REVIEW_DOC_BYTES', DEFAULT_MAX_REVIEW_DOC_BYTES, 1),
    maxOpenDocBytes: integer('MAX_OPEN_DOC_BYTES', defaultMaxOpenDocBytes(), 1),
    maxPresenceBytes: integer('MAX_PRESENCE_BYTES', DEFAULT_MAX_PRESENCE_BYTES, 1),
    maxSyncBacklogBytes: integer('MAX_SYNC_BACKLOG_BYTES', DEFAULT_MAX_SYNC_BACKLOG_BYTES, 1),
    maxIncomingBytes: integer('MAX_INCOMING_BYTES', DEFAULT_MAX_INCOMING_BYTES, 1),
  };
}
