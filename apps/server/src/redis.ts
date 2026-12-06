// SPDX-License-Identifier: AGPL-3.0-or-later

import { Redis } from 'ioredis';
import { logError } from './log.js';

/** Connects to Redis. Its errors go through the zero-logging channel, never with their message. */
export function connectRedis(url: string, keyPrefix?: string): Redis {
  const redis = new Redis(url, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    ...(keyPrefix ? { keyPrefix } : {}),
  });
  redis.on('error', (err) => logError('redis', err));
  return redis;
}
