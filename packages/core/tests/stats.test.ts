// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Statistics, spec 5.6: daily counts per tenant and app in MongoDB `stats`,
// read back per tenant and day range; the documents hold counts and their
// keys only, never an identifier or a client address.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import { STAT_EVENTS, STATS_KEEP_DAYS, Stats } from '../src/stats.js';

const MONGO = process.env.TEST_MONGO_URL ?? 'mongodb://127.0.0.1:27017';
const DAY = 86_400;
/** 2026-12-06T12:00:00Z */
const NOW = 1_796_558_400;

let client: MongoClient;
let db: Db;
let stats: Stats;

beforeAll(async () => {
  client = new MongoClient(MONGO, { monitorCommands: false });
  await client.connect();
  db = client.db(`herodes_stats_${crypto.randomUUID().replace(/-/g, '')}`);
  stats = new Stats(db);
  await stats.init();
});
afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

describe('statistics (spec 5.6)', () => {
  test('counts per tenant, app and UTC day', async () => {
    await stats.count('acme', 'shop', 'flow_started', NOW);
    await stats.count('acme', 'shop', 'flow_started', NOW + 3600);
    await stats.count('acme', 'shop', 'confirmed', NOW);
    await stats.count('acme', 'blog', 'lookup', NOW);
    await stats.count('acme', 'shop', 'flow_started', NOW + DAY);
    await stats.count('other', 'shop', 'no_method', NOW);
    // Concurrent first counts of a new day all land.
    await Promise.all(
      Array.from({ length: 20 }, () => stats.count('acme', 'shop', 'cap_reached', NOW + 2 * DAY)),
    );

    const rows = await stats.read('acme', 3, NOW + 2 * DAY);
    expect(rows.map((r) => [r.day, r.app])).toEqual([
      ['2026-12-06', 'blog'],
      ['2026-12-06', 'shop'],
      ['2026-12-07', 'shop'],
      ['2026-12-08', 'shop'],
    ]);
    expect(rows[1]?.counts).toEqual({
      flow_started: 2,
      confirmed: 1,
      not_confirmed: 0,
      lookup: 0,
      no_method: 0,
      cap_reached: 0,
    });
    expect(rows[3]?.counts.cap_reached).toBe(20);
    // Day range and tenant filter.
    expect((await stats.read('acme', 1, NOW + 2 * DAY)).map((r) => r.day)).toEqual(['2026-12-08']);
    expect((await stats.read(undefined, 3, NOW + 2 * DAY)).some((r) => r.tenant === 'other')).toBe(
      true,
    );
    expect((await stats.read('nobody', 30, NOW)).length).toBe(0);
  });

  test('documents hold only the whitelisted keys, and expire after 400 days', async () => {
    const docs = await db.collection('stats').find({}).toArray();
    expect(docs.length).toBeGreaterThan(0);
    for (const doc of docs) {
      expect(Object.keys(doc).sort()).toEqual(['_id', 'a', 'd', 'n', 't', 'x']);
      for (const k of Object.keys(doc.n)) expect(STAT_EVENTS as readonly string[]).toContain(k);
      for (const v of Object.values(doc.n)) expect(typeof v).toBe('number');
      expect(doc.x.getTime() - doc.d.getTime()).toBe(STATS_KEEP_DAYS * DAY * 1000);
    }
    const indexes = await db.collection('stats').indexes();
    expect(indexes.some((i) => i.key.x === 1 && i.expireAfterSeconds === 0)).toBe(true);
  });
});
