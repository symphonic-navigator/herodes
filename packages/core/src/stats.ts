// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Statistics instead of metrics, spec 5.6. MongoDB `stats` holds one document
// per tenant, app and UTC day with aggregate counts, nothing else: no
// identifier, no client address, no flow. Kept 400 days by a TTL index.
// `herodes stats` prints them; there is no metrics endpoint.

import { type Collection, type Db, MongoServerError } from 'mongodb';

export const STAT_EVENTS = [
  'flow_started',
  'confirmed',
  'not_confirmed',
  'lookup',
  'no_method',
  'cap_reached',
] as const;

export type StatEvent = (typeof STAT_EVENTS)[number];

interface StatDoc {
  _id: string;
  /** Tenant id. */
  t: string;
  /** App id. */
  a: string;
  /** The UTC day, at midnight. */
  d: Date;
  /** TTL. */
  x: Date;
  /** Counts by event. */
  n: Partial<Record<StatEvent, number>>;
}

export interface StatRow {
  tenant: string;
  app: string;
  /** YYYY-MM-DD, UTC. */
  day: string;
  counts: Record<StatEvent, number>;
}

const DAY_MS = 86_400_000;
export const STATS_KEEP_DAYS = 400;

function dayOf(now: number): Date {
  return new Date(Math.floor((now * 1000) / DAY_MS) * DAY_MS);
}

export class Stats {
  readonly #col: Collection<StatDoc>;

  constructor(db: Db) {
    this.#col = db.collection<StatDoc>('stats');
  }

  async init(): Promise<void> {
    await this.#col.createIndex({ x: 1 }, { expireAfterSeconds: 0 });
    await this.#col.createIndex({ d: 1, t: 1, a: 1 });
  }

  /** Adds one to the day's count of `event` for the tenant's app. */
  async count(tenant: string, app: string, event: StatEvent, now: number): Promise<void> {
    const d = dayOf(now);
    const id = `${tenant}:${app}:${d.toISOString().slice(0, 10)}`;
    const update = {
      $inc: { [`n.${event}`]: 1 },
      $setOnInsert: { t: tenant, a: app, d, x: new Date(d.getTime() + STATS_KEEP_DAYS * DAY_MS) },
    };
    try {
      await this.#col.updateOne({ _id: id }, update, { upsert: true });
    } catch (e) {
      // Two first counts of a day race to insert; the loser counts on the winner's document.
      if (!(e instanceof MongoServerError && e.code === 11000)) throw e;
      await this.#col.updateOne({ _id: id }, update, { upsert: true });
    }
  }

  /** The last `days` UTC days up to and including today, oldest first. */
  async read(tenant: string | undefined, days: number, now: number): Promise<StatRow[]> {
    const since = new Date(dayOf(now).getTime() - (days - 1) * DAY_MS);
    const docs = await this.#col
      .find({ d: { $gte: since }, ...(tenant !== undefined ? { t: tenant } : {}) })
      .sort({ d: 1, t: 1, a: 1 })
      .toArray();
    return docs.map((doc) => ({
      tenant: doc.t,
      app: doc.a,
      day: doc.d.toISOString().slice(0, 10),
      counts: Object.fromEntries(STAT_EVENTS.map((e) => [e, doc.n?.[e] ?? 0])) as Record<
        StatEvent,
        number
      >,
    }));
  }
}
