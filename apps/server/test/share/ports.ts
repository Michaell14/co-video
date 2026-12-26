import { createServer } from 'node:net';

/**
 * The systems hand out the ports from 32768 (Linux) or 49152 (macOS, Windows) up to every program
 * that opens a connection. One of those is free while it is looked at and may be somebody else's
 * before the test uses it, so a test looks below them.
 */
const LOWEST = 20_000;
const HIGHEST = 32_000;

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

/** A port nobody listens on at the moment, and that the system gives to nobody by itself. */
export async function freePort(): Promise<number> {
  for (let tries = 0; tries < 100; tries++) {
    const port = LOWEST + Math.floor(Math.random() * (HIGHEST - LOWEST));
    if (await isFree(port)) return port;
  }
  throw new Error(`No free port between ${LOWEST} and ${HIGHEST}`);
}
