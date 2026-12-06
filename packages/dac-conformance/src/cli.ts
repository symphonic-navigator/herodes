#!/usr/bin/env bun
// SPDX-License-Identifier: MIT
//
// dac-conformance service <target.json> [--interactive]
//
// Runs the service suite against a running DAC service. The target file names
// the metadata URL and an app registered for the suite (see the README). The
// flow checks need someone to take a browser through each end of a flow:
// with --interactive the suite prints each start URL and waits for the URL the
// browser was sent back to; without it, those checks are skipped.
// Exits 0 when every check passed, 1 when one failed, 2 on a usage error, and
// 3 when none failed but some were skipped: such a run proves less than
// conformance.

import { readFileSync } from 'node:fs';
import { formatReport } from './report';
import { EXIT_KINDS, type ExitKind, runServiceSuite, type ServiceTarget } from './service';

const USAGE = 'usage: dac-conformance service <target.json> [--interactive]\n';

const HOW: Record<ExitKind, string> = {
  confirmed: 'confirm the age with a method that succeeds',
  not_old_enough: 'use a method that answers "not 18 or older", then go back',
  abort: 'go back from the first page',
  back: 'go on from the first page, then go back from the method choice',
  technical_failure: 'use a method that fails technically, then go back',
  outage: 'use a method whose proof source is unavailable, then go back',
  no_method: 'reach the page that offers no method, then go back',
  timeout: 'wait until the flow times out, then go back',
  blocked: 'go on from the first page (the subject is now blocked), then go back',
};

interface TargetFile {
  metadataUrl: string;
  app: ServiceTarget['app'];
  otherApp?: ServiceTarget['otherApp'];
  ends?: ExitKind[];
  profiles?: Partial<Record<ExitKind, string>>;
  timingToleranceMs?: number;
}

export async function main(argv: string[]): Promise<number> {
  const [command, file, ...flags] = argv;
  const interactive = flags.includes('--interactive');
  if (command !== 'service' || !file || flags.some((f) => f !== '--interactive')) {
    process.stderr.write(USAGE);
    return 2;
  }
  let t: TargetFile;
  try {
    t = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    process.stderr.write('the target file is not readable JSON\n');
    return 2;
  }
  const report = await runServiceSuite({
    metadataUrl: t.metadataUrl,
    app: t.app,
    otherApp: t.otherApp,
    ends: interactive ? (t.ends ?? EXIT_KINDS) : [],
    timingToleranceMs: t.timingToleranceMs,
    requestFor: (end) => (t.profiles?.[end] ? { profile: t.profiles[end] } : undefined),
    driveBrowser: async (startUrl, end) => {
      process.stdout.write(`\n[${end}] Open this URL and ${HOW[end]}:\n${startUrl}\n`);
      const back = prompt('Paste the URL the browser was sent back to:');
      if (!back) throw new Error('no URL');
      return back.trim();
    },
  });
  process.stdout.write(formatReport(report));
  if (!report.passed) return 1;
  return report.checks.some((c) => c.status === 'skip') ? 3 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
