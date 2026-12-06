// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Record storage, spec 4.3 (M2): MongoDB collection `records_<tenant>`, one
// document shape for every record: { _id: lookup_id, c: Binary(169), x: Date }.
// `x` carries a TTL index, so MongoDB deletes the record on its own.

import { Binary, type Collection, type Db } from 'mongodb';

interface RecordDoc {
  _id: Binary;
  c: Binary;
  x: Date;
}

export interface StoredRecord {
  c: Uint8Array;
  x: Date;
}

const TENANT = /^[a-z0-9-]{1,32}$/;

/** The records of one tenant. There is no way to reach another tenant's collection from here. */
export class RecordStore {
  readonly #col: Collection<RecordDoc>;

  constructor(db: Db, tenant: string) {
    if (!TENANT.test(tenant)) throw new TypeError('invalid tenant');
    this.#col = db.collection<RecordDoc>(`records_${tenant}`);
  }

  async init(): Promise<void> {
    await this.#col.createIndex({ x: 1 }, { expireAfterSeconds: 0 });
  }

  async read(lookupId: Uint8Array): Promise<StoredRecord | null> {
    const doc = await this.#col.findOne({ _id: new Binary(lookupId) });
    if (!doc) return null;
    return { c: new Uint8Array(doc.c.buffer), x: doc.x };
  }

  async write(lookupId: Uint8Array, c: Uint8Array, x: Date): Promise<void> {
    await this.#col.replaceOne(
      { _id: new Binary(lookupId) },
      { c: new Binary(c), x },
      { upsert: true },
    );
  }

  /** Moves the expiry only (spec 4.3 inactivity refresh). */
  async touch(lookupId: Uint8Array, x: Date): Promise<void> {
    await this.#col.updateOne({ _id: new Binary(lookupId) }, { $set: { x } });
  }

  async delete(lookupId: Uint8Array): Promise<void> {
    await this.#col.deleteOne({ _id: new Binary(lookupId) });
  }
}
