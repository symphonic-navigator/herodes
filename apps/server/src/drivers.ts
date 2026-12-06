// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The composition file: the only place that lists drivers (spec 6.3). Adding a
// driver touches no core code. A driver is loaded for a tenant only when the
// tenant configures it.

import type { DriverRegistry } from '@herodes/core';
import { createMockDriver } from '@herodes/driver-mock';

export function driverRegistry(): DriverRegistry {
  return new Map([['mock', createMockDriver]]);
}
