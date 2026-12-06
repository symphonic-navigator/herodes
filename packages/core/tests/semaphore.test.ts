// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from 'bun:test';
import { Busy, Semaphore } from '../src/index.js';

const gate = () => {
  let open!: () => void;
  const p = new Promise<void>((r) => {
    open = r;
  });
  return { p, open };
};

describe('Semaphore', () => {
  test('runs at most `limit` at once and queues the rest in order', async () => {
    const s = new Semaphore(2, 16);
    const g = gate();
    let running = 0;
    let peak = 0;
    const order: number[] = [];
    const jobs = [1, 2, 3, 4].map((n) =>
      s.run(async () => {
        running++;
        peak = Math.max(peak, running);
        await g.p;
        order.push(n);
        running--;
      }),
    );
    await Bun.sleep(5);
    expect(s.active).toBe(2);
    g.open();
    await Promise.all(jobs);
    expect(peak).toBe(2);
    expect(order).toEqual([1, 2, 3, 4]);
    expect(s.active).toBe(0);
  });

  test('beyond the queue it throws Busy', async () => {
    const s = new Semaphore(1, 0);
    const g = gate();
    const held = s.run(() => g.p);
    await expect(s.run(async () => 1)).rejects.toBeInstanceOf(Busy);
    g.open();
    await held;
    expect(await s.run(async () => 2)).toBe(2);
  });

  test('a failing job frees its slot', async () => {
    const s = new Semaphore(1, 0);
    await expect(s.run(async () => Promise.reject(new Error('x')))).rejects.toThrow();
    expect(await s.run(async () => 3)).toBe(3);
  });
});
