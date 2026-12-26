/** What keeps the web address alive, with a clock of the test's own and a tunnel it plays itself. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keeper } from '../../src/share/keeper';
import type { Tunnel, TunnelEvents } from '../../src/share/tunnel';

const FIRST = 'https://first.example';
const SECOND = 'https://second.example';

beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => void vi.useRealTimers());

const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1000);

/** A keeper at work, and everything that happened, in order. */
function play({ restartable = true, settleMs = 0 }: Partial<Tunnel> = {}) {
  const happened: string[] = [];
  const world = { leadsHere: true, online: true, asked: 0, publicUrl: null as string | null };
  let events: TunnelEvents | null = null;
  const tunnel: Tunnel = {
    restartable,
    settleMs,
    start(given) {
      happened.push('start');
      events = given;
      return {
        stop() {
          happened.push('stop');
          return Promise.resolve();
        },
      };
    },
  };
  const keeper = new Keeper({
    tunnel,
    setPublicUrl: (address) => {
      // Said again at every attempt, which changes nothing.
      if (address !== world.publicUrl) happened.push(`public ${address}`);
      world.publicUrl = address;
    },
    leadsHere: () => {
      world.asked++;
      return Promise.resolve(world.leadsHere);
    },
    isOnline: () => Promise.resolve(world.online),
    onReady: (address) => happened.push(`ready ${address}`),
    onUnreached: (address) => happened.push(`unreached ${address}`),
    onTrouble: (kind, why) => happened.push(`trouble ${kind}${why === null ? '' : `, ${why}`}`),
    onAsks: (text) => happened.push(`asks ${text}`),
  });
  void keeper.run();
  return {
    keeper,
    world,
    /** The events of the tunnel that was started last. */
    get tunnel(): TunnelEvents {
      if (!events) throw new Error('no tunnel was started');
      return events;
    },
    /** What happened since this was asked last. */
    since: () => happened.splice(0),
  };
}

/** One whose address leads here already. */
async function playing(options?: Partial<Tunnel>) {
  const game = play(options);
  game.tunnel.address(FIRST);
  await seconds(0);
  expect(game.since()).toEqual(['start', `public ${FIRST}`, `ready ${FIRST}`]);
  return game;
}

describe('an address', () => {
  it('is told to the server, then asked, and only then announced', async () => {
    const game = play({ settleMs: 2000 });
    game.world.leadsHere = false;
    game.tunnel.address(FIRST);
    await seconds(1);
    expect(game.world.asked).toBe(0);
    await seconds(9);
    expect(game.world.asked).toBeGreaterThan(2);
    expect(game.since()).toEqual(['start', `public ${FIRST}`]);
    game.world.leadsHere = true;
    await seconds(2);
    expect(game.since()).toEqual([`ready ${FIRST}`]);
    // Once is enough.
    await seconds(120);
    expect(game.since()).toEqual([]);
  });

  it('that never leads here is taken back after a minute, and said once', async () => {
    const game = play();
    game.world.leadsHere = false;
    game.tunnel.address(FIRST);
    await seconds(59);
    expect(game.since()).toEqual(['start', `public ${FIRST}`]);
    await seconds(4);
    expect(game.since()).toEqual(['trouble none', 'public null', 'stop']);
    await seconds(1);
    expect(game.since()).toEqual(['start']);
    game.tunnel.address(SECOND);
    await seconds(64);
    // No second word about the trouble. It has not changed.
    expect(game.since()).toEqual([`public ${SECOND}`, 'public null', 'stop']);
    game.world.leadsHere = true;
    await seconds(5);
    expect(game.since()).toEqual(['start']);
    game.tunnel.address(SECOND);
    await seconds(0);
    expect(game.since()).toEqual([`public ${SECOND}`, `ready ${SECOND}`]);
  });

  it('that there is none of is said with what the tunnel blames for it', async () => {
    const game = play();
    game.tunnel.blames('the clock');
    game.tunnel.ended();
    await seconds(0);
    expect(game.since()).toEqual(['start', 'trouble none, the clock', 'stop']);
  });

  it('is waited for as long as the person is asked for something', async () => {
    const game = play();
    game.tunnel.asks('open this page');
    game.tunnel.asks('open this page');
    await seconds(600);
    expect(game.since()).toEqual(['start', 'asks open this page']);
    game.tunnel.address(FIRST);
    await seconds(0);
    expect(game.since()).toEqual([`public ${FIRST}`, `ready ${FIRST}`]);
  });

  it('may become another one while the tunnel runs', async () => {
    const game = await playing();
    game.tunnel.address(SECOND);
    await seconds(0);
    expect(game.since()).toEqual([`public ${SECOND}`, `ready ${SECOND}`]);
    game.tunnel.address(SECOND);
    await seconds(60);
    expect(game.since()).toEqual([]);
  });
});

describe('an address of the person’s own that never leads here', () => {
  /** After the minute it is given. */
  async function unreached() {
    const game = play({ restartable: false });
    game.world.leadsHere = false;
    game.tunnel.address(FIRST);
    await seconds(59);
    expect(game.since()).toEqual(['start', `public ${FIRST}`]);
    // An attempt every two seconds, and the first one after the minute ends the wait.
    await seconds(4);
    expect(game.since()).toEqual([`unreached ${FIRST}`]);
    return game;
  }

  it('stands after a minute, and that is said once', async () => {
    const game = await unreached();
    await seconds(3600);
    expect(game.since()).toEqual([]);
    expect(game.world.publicUrl).toBe(FIRST);
  });

  it('is asked all the same, and what comes after is as with any other', async () => {
    const game = await unreached();
    game.world.leadsHere = true;
    await seconds(15);
    expect(game.since()).toEqual([`ready ${FIRST}`]);
    game.world.leadsHere = false;
    await seconds(15 * 8);
    expect(game.since()).toEqual(['trouble lost']);
    game.world.leadsHere = true;
    await seconds(15);
    expect(game.since()).toEqual([`ready ${FIRST}`]);
  });
});

describe('a tunnel that ends', () => {
  it('is started again, each time after a longer wait', async () => {
    const game = play();
    const waits: number[] = [];
    game.since();
    for (let i = 0; i < 8; i++) {
      const from = Date.now();
      game.tunnel.ended();
      while (!game.since().includes('start')) await seconds(1);
      waits.push(Math.round((Date.now() - from) / 1000));
    }
    expect(waits).toEqual([2, 5, 15, 30, 60, 120, 120, 120]);
  });

  it('is started again after the shortest wait when it had held for long', async () => {
    const game = play();
    for (let i = 0; i < 5; i++) {
      game.tunnel.ended();
      await seconds(130);
    }
    game.tunnel.address(FIRST);
    await seconds(180);
    game.since();
    game.tunnel.ended();
    await seconds(2);
    expect(game.since()).toEqual(['trouble lost', 'public null', 'stop', 'start']);
  });

  it('has nothing more to say', async () => {
    const game = await playing();
    const old = game.tunnel;
    old.ended();
    await seconds(2);
    game.since();
    old.address('https://late.example');
    old.asks('something');
    await seconds(10);
    expect(game.since()).toEqual([]);
  });
});

describe('an address that stops answering', () => {
  it('has the tunnel started again after eight checks in a row, and not before', async () => {
    const game = await playing();
    await seconds(15 * 4);
    game.world.leadsHere = false;
    await seconds(15 * 7);
    // One answer in between, and the count begins again.
    game.world.leadsHere = true;
    await seconds(15);
    game.world.leadsHere = false;
    await seconds(15 * 7);
    expect(game.since()).toEqual([]);
    await seconds(15);
    expect(game.since()).toEqual(['trouble lost', 'public null', 'stop']);
    await seconds(2);
    expect(game.since()).toEqual(['start']);
  });

  it('is left alone while this computer is not on the internet', async () => {
    const game = await playing();
    game.world.leadsHere = false;
    game.world.online = false;
    await seconds(3600);
    expect(game.since()).toEqual([]);
    // Back online, the tunnel is given its time to come back.
    game.world.online = true;
    await seconds(15 * 7);
    expect(game.since()).toEqual([]);
    game.world.leadsHere = true;
    await seconds(60);
    expect(game.since()).toEqual([]);
  });

  it('is given its time again after the computer has slept', async () => {
    const game = await playing();
    game.world.leadsHere = false;
    await seconds(15 * 7);
    // The lid was closed for the night: the clock has moved on and no timer has run.
    vi.setSystemTime(Date.now() + 8 * 3600 * 1000);
    await seconds(15);
    // That was check eight. It says nothing about the tunnel, and neither do those before it.
    expect(game.since()).toEqual([]);
    await seconds(15 * 7);
    expect(game.since()).toEqual([]);
    await seconds(15);
    expect(game.since()).toEqual(['trouble lost', 'public null', 'stop']);
  });

  it('is watched as before when the clock of the computer is put back', async () => {
    const game = await playing();
    await seconds(20);
    vi.setSystemTime(Date.now() - 5 * 3600 * 1000);
    await seconds(25);
    const { asked } = game.world;
    await seconds(60);
    expect(game.world.asked).toBe(asked + 4);
    game.world.leadsHere = false;
    await seconds(15 * 8);
    expect(game.since()).toEqual(['trouble lost', 'public null', 'stop']);
    // Nor does it wait for hours before it tries again.
    vi.setSystemTime(Date.now() - 5 * 3600 * 1000);
    await seconds(2);
    expect(game.since()).toEqual(['start']);
    // The minute of an address that never leads here is a minute, too.
    game.tunnel.address(SECOND);
    await seconds(20);
    vi.setSystemTime(Date.now() - 5 * 3600 * 1000);
    await seconds(43);
    expect(game.since()).toEqual([`public ${SECOND}`, 'public null', 'stop']);
  });

  it('is only waited for when it is the person’s own', async () => {
    const game = await playing({ restartable: false });
    game.world.leadsHere = false;
    await seconds(15 * 8);
    expect(game.since()).toEqual(['trouble lost']);
    await seconds(3600);
    expect(game.since()).toEqual([]);
    game.world.leadsHere = true;
    await seconds(15);
    // The same address, announced again: what to say then is up to whoever listens.
    expect(game.since()).toEqual([`ready ${FIRST}`]);
  });
});

describe('stopping', () => {
  it('ends the tunnel and says nothing', async () => {
    const game = await playing();
    await game.keeper.stop();
    await seconds(600);
    expect(new Set(game.since())).toEqual(new Set(['stop', 'public null']));
  });

  it('starts nothing any more during a wait', async () => {
    const game = play();
    game.tunnel.ended();
    await seconds(1);
    game.since();
    await game.keeper.stop();
    await seconds(600);
    expect(game.since()).not.toContain('start');
  });
});
