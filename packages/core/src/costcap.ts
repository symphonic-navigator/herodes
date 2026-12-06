// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The cost cap, spec 5.4. Every paid driver has `perDay` and `perMonth`
// counts; a paid session is counted when Herodes creates it at the proof
// source, because that is what providers bill. The counters live in MongoDB
// (`costs`) so a restart does not reset the month, and hold counts only: no
// subject, no flow, no client. When a window is full, paid methods of that
// driver are left out for everyone until the window resets (UTC).

import { type Collection, type Db, MongoServerError } from 'mongodb';
import type { CostCapConfig } from './config/types.js';
import type { Tenant } from './tenant.js';

interface CostDoc {
  _id: string;
  n: number;
  /** TTL: the document goes some time after its window has closed. */
  x: Date;
}

const DAY_MS = 86_400_000;
/** Day windows are kept this long after they close, month windows a year. */
const KEEP_DAY_MS = 40 * DAY_MS;
const KEEP_MONTH_MS = 400 * DAY_MS;

export interface CostWindows {
  day: string;
  month: string;
  dayEnds: Date;
  monthEnds: Date;
}

/** The UTC day and month that hold the second `now`. */
export function costWindows(now: number): CostWindows {
  const d = new Date(now * 1000);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.toISOString().slice(0, 10);
  return {
    day,
    month: day.slice(0, 7),
    dayEnds: new Date(Date.UTC(y, m, d.getUTCDate() + 1)),
    monthEnds: new Date(Date.UTC(y, m + 1, 1)),
  };
}

function isDuplicateKey(e: unknown): boolean {
  return e instanceof MongoServerError && e.code === 11000;
}

export class CostCap {
  readonly #col: Collection<CostDoc>;

  constructor(db: Db) {
    this.#col = db.collection<CostDoc>('costs');
  }

  async init(): Promise<void> {
    await this.#col.createIndex({ x: 1 }, { expireAfterSeconds: 0 });
  }

  #cap(tenant: Tenant, driver: string): CostCapConfig | undefined {
    return tenant.config.drivers[driver]?.costCap;
  }

  #ids(tenant: Tenant, driver: string, w: CostWindows): { day: string; month: string } {
    return {
      day: `${tenant.id}:${driver}:d:${w.day}`,
      month: `${tenant.id}:${driver}:m:${w.month}`,
    };
  }

  /** Adds one to a window below its limit; false when the window is full. */
  async #take(id: string, limit: number, x: Date): Promise<boolean> {
    if (limit <= 0) return false;
    // A full window does not match the filter, so the upsert collides with it:
    // duplicate key means full. Two first takers of a new window collide too,
    // so a duplicate key is tried once more against the document that won.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const doc = await this.#col.findOneAndUpdate(
          { _id: id, n: { $lt: limit } },
          { $inc: { n: 1 }, $setOnInsert: { x } },
          { upsert: true, returnDocument: 'after' },
        );
        return doc !== null;
      } catch (e) {
        if (!isDuplicateKey(e)) throw e;
      }
    }
    return false;
  }

  /**
   * Counts one paid session for the driver if both windows have room.
   * A driver without a cap is free and always has room.
   */
  async tryReserve(tenant: Tenant, driver: string, now: number): Promise<boolean> {
    const cap = this.#cap(tenant, driver);
    if (!cap) return true;
    const w = costWindows(now);
    const ids = this.#ids(tenant, driver, w);
    if (!(await this.#take(ids.day, cap.perDay, new Date(w.dayEnds.getTime() + KEEP_DAY_MS)))) {
      return false;
    }
    const monthX = new Date(w.monthEnds.getTime() + KEEP_MONTH_MS);
    if (!(await this.#take(ids.month, cap.perMonth, monthX))) {
      await this.#col.updateOne({ _id: ids.day }, { $inc: { n: -1 } });
      return false;
    }
    return true;
  }

  /** Whether the driver's paid methods are out for everyone right now. */
  async reached(tenant: Tenant, driver: string, now: number): Promise<boolean> {
    const cap = this.#cap(tenant, driver);
    if (!cap) return false;
    const ids = this.#ids(tenant, driver, costWindows(now));
    const docs = await this.#col.find({ _id: { $in: [ids.day, ids.month] } }).toArray();
    const n = (id: string) => docs.find((d) => d._id === id)?.n ?? 0;
    return n(ids.day) >= cap.perDay || n(ids.month) >= cap.perMonth;
  }
}
