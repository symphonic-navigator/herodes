// SPDX-License-Identifier: AGPL-3.0-or-later

import { type Db, MongoClient } from 'mongodb';

/** Connects to MongoDB; the database is the one the URL names. Command monitoring stays off (zero logging). */
export async function connectDb(url: string): Promise<{ client: MongoClient; db: Db }> {
  const client = new MongoClient(url, { monitorCommands: false });
  await client.connect();
  return { client, db: client.db() };
}
