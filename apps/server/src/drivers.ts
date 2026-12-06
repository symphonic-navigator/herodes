// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The composition file: the only place that lists drivers (spec 6.3). Adding a
// driver touches no core code. A driver is loaded for a tenant only when the
// tenant configures it.
//
// The mock driver confirms anyone who asks, so it is registered only when
// HERODES_ENABLE_MOCK_DRIVER is `true`; otherwise a configuration that names it
// is refused at start (fail closed).

import type { DriverRegistry } from '@herodes/core';
import { createEudiDriver } from '@herodes/driver-eudi';
import { createMockDriver } from '@herodes/driver-mock';

type Env = Record<string, string | undefined>;

export function mockEnabled(env: Env): boolean {
  return env.HERODES_ENABLE_MOCK_DRIVER === 'true';
}

export function driverRegistry(env: Env = process.env): DriverRegistry {
  const registry: DriverRegistry = new Map();
  registry.set('eudi', createEudiDriver);
  if (mockEnabled(env)) registry.set('mock', createMockDriver);
  return registry;
}
