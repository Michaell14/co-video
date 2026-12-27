/** Which colour each person in a project has: never the same one twice while another is free. */
import { describe, expect, it } from 'vitest';
import { colorAmong, isAlike, USER_COLORS, type ColorClaim } from '../src';

const [RED, ORANGE] = USER_COLORS;
const claim = (id: string, color: string, since: number): ColorClaim => ({ id, color, since });

describe('the colours of people', () => {
  it('can be told apart, all ten of them', () => {
    for (const a of USER_COLORS) for (const b of USER_COLORS) expect(isAlike(a, b)).toBe(a === b);
    // Two of the ten there were before could not.
    expect(isAlike(ORANGE, '#fd7e14')).toBe(true);
    expect(isAlike('#51cf66', '#20c997')).toBe(true);
  });

  it('stay with whoever came first, and are another one for who comes to somebody with the same', () => {
    const [ada, bo] = [claim('ada', RED, 100), claim('bo', RED, 200)];
    expect(colorAmong(ada, [bo])).toBe(RED);
    const other = colorAmong(bo, [ada]);
    expect(other).not.toBe(RED);
    expect(USER_COLORS).toContain(other);
    // One that has it already by the clock of another computer, or says nothing of when it came.
    expect(colorAmong(claim('ada', RED, 200), [bo])).toBe(RED);
    expect(colorAmong(ada, [claim('old', RED, 0)])).not.toBe(RED);
    // One that only looks the same will not do either.
    expect(isAlike(colorAmong(claim('bo', '#fd7e14', 200), [claim('ada', ORANGE, 100)]), ORANGE)).toBe(false);
  });

  it('are left alone where nobody has the same, and shared where there are more people than colours', () => {
    expect(colorAmong(claim('bo', '#123456', 5), [claim('ada', RED, 1)])).toBe('#123456');
    const all = USER_COLORS.map((color, i) => claim(`p${i}`, color, i + 1));
    expect(colorAmong(claim('late', RED, 99), all)).toBe(RED);
    const [, ...more] = all;
    expect(colorAmong(claim('late', ORANGE, 99), more)).toBe(RED);
  });

  it('are one for a person in all their tabs, that of the first', () => {
    const tabs = [claim('ada', '#4dabf7', 3), claim('ada', RED, 2)];
    expect(colorAmong(claim('ada', ORANGE, 5), tabs)).toBe(RED);
    expect(colorAmong(claim('ada', ORANGE, 1), tabs)).toBe(ORANGE);
  });

  it('come out the same for everybody, however people come and go and whatever is heard when', () => {
    let seed = 7;
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % n;
    };
    for (let round = 0; round < 300; round++) {
      const people = new Map<string, { own: ColorClaim; hears: Map<string, ColorClaim>; first: string }>();
      const wire: { to: string; from: string; says: ColorClaim | null }[] = [];
      const tell = (from: string, says: ColorClaim | null): void => {
        for (const to of people.keys()) if (to !== from) wire.push({ to, from, says });
      };
      const settle = (): void => {
        for (let steps = 0; wire.length; steps++) {
          expect(steps).toBeLessThan(5000);
          // What one person says arrives in the order it was said, and between two people anyhow.
          const at = random(wire.length);
          const { to, from } = wire[at];
          const [{ says }] = wire.splice(
            wire.findIndex((m) => m.to === to && m.from === from),
            1,
          );
          const who = people.get(to);
          if (!who) continue;
          if (says) who.hears.set(from, says);
          else who.hears.delete(from);
          const color = colorAmong(who.own, [...who.hears.values()]);
          if (color === who.own.color) continue;
          who.own = { ...who.own, color };
          tell(to, who.own);
        }
      };
      let came = 0;
      for (let i = 0; i < 14; i++) {
        const here = [...people.keys()];
        if (here.length && (here.length === 10 || random(4) === 0)) {
          const gone = here[random(here.length)];
          people.delete(gone);
          tell(gone, null);
        }
        const settled = new Map([...people].map(([id, p]) => [id, p.own.color]));
        // Sometimes two at the same moment.
        for (let two = random(3) === 0 && people.size < 9 ? 2 : 1; two; two--) {
          const id = `p${came++}`;
          const own = claim(id, USER_COLORS[random(3)], 1000 + i);
          for (const p of people.values()) wire.push({ to: id, from: p.own.id, says: p.own });
          people.set(id, { own, hears: new Map(), first: own.color });
          tell(id, own);
        }
        settle();
        const colors = [...people.values()].map((p) => p.own.color);
        expect(new Set(colors).size).toBe(colors.length);
        // Nobody who was there is another colour for it.
        for (const [id, color] of settled) expect(people.get(id)!.own.color).toBe(color);
        // And what each of them has heard of the others is what these have.
        for (const p of people.values())
          for (const q of people.values()) if (p !== q) expect(p.hears.get(q.own.id)).toEqual(q.own);
      }
    }
  });
});
