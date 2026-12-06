// SPDX-License-Identifier: MIT
//
// The result of a suite run: one line per check, each `pass`, `fail` or
// `skip`, with a short static detail on failure. Details never contain a key,
// a code, a token or a subject, so a report can be shared as it is.

export type CheckStatus = 'pass' | 'fail' | 'skip';

export interface CheckResult {
  /** Stable id, e.g. `par.reject.expired`. */
  id: string;
  /** What the check asserts, in one sentence. */
  title: string;
  /** The DAC section it checks. */
  section: string;
  status: CheckStatus;
  /** Why it failed or was skipped. */
  detail?: string;
}

export interface SuiteReport {
  suite: 'service' | 'client';
  /** True when no check failed. Skipped checks do not fail a run. */
  passed: boolean;
  checks: CheckResult[];
}

/** Thrown by a check to fail with a static message. */
export class CheckFailure extends Error {
  override name = 'CheckFailure';
}

/** Thrown by a check to skip itself. */
export class CheckSkipped extends Error {
  override name = 'CheckSkipped';
}

export function fail(detail: string): never {
  throw new CheckFailure(detail);
}

export function ensure(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new CheckFailure(detail);
}

export function skip(detail: string): never {
  throw new CheckSkipped(detail);
}

/** Collects check results in order. */
export class Recorder {
  readonly checks: CheckResult[] = [];

  /** Runs one check. Returns true when it passed. */
  async check(
    id: string,
    section: string,
    title: string,
    body: () => Promise<void> | void,
  ): Promise<boolean> {
    try {
      await body();
      this.checks.push({ id, section, title, status: 'pass' });
      return true;
    } catch (e) {
      if (e instanceof CheckSkipped) {
        this.checks.push({ id, section, title, status: 'skip', detail: e.message });
        return false;
      }
      const detail = e instanceof CheckFailure ? e.message : `unexpected error (${errorName(e)})`;
      this.checks.push({ id, section, title, status: 'fail', detail });
      return false;
    }
  }

  skipped(id: string, section: string, title: string, detail: string): void {
    this.checks.push({ id, section, title, status: 'skip', detail });
  }

  report(suite: SuiteReport['suite']): SuiteReport {
    return { suite, passed: this.checks.every((c) => c.status !== 'fail'), checks: this.checks };
  }
}

/** Only the error's class name: a message may carry what a service sent. */
function errorName(e: unknown): string {
  return e instanceof Error ? e.name : typeof e;
}

/** A plain-text rendering of a report, one check per line. */
export function formatReport(report: SuiteReport): string {
  const mark = { pass: 'ok  ', fail: 'FAIL', skip: 'skip' } as const;
  const lines = report.checks.map(
    (c) =>
      `${mark[c.status]}  ${c.id}  (DAC ${c.section})  ${c.title}${c.detail ? ` — ${c.detail}` : ''}`,
  );
  const count = (s: CheckStatus) => report.checks.filter((c) => c.status === s).length;
  lines.push(
    '',
    `${report.suite} suite: ${report.passed ? (count('skip') > 0 ? 'PASSED, INCOMPLETE' : 'PASSED') : 'FAILED'} — ${count('pass')} passed, ${count('fail')} failed, ${count('skip')} skipped`,
  );
  return `${lines.join('\n')}\n`;
}
