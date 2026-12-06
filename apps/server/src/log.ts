// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The only output channel of the server. Zero logging: no request data of any
// kind ever reaches it. Errors are reduced to their class name and a static
// message chosen by the caller; `err.message` and stacks are never printed,
// because they can carry URLs, headers, identifiers or codes.

/** Prints a static operational message (start-up, shutdown). Never pass request data. */
export function logStatic(message: string): void {
  process.stdout.write(`herodes: ${message}\n`);
}

/** Prints an error as `where: ErrorClass`. The error's message and stack are discarded. */
export function logError(where: string, err: unknown): void {
  const cls = err instanceof Error ? err.constructor.name || 'Error' : typeof err;
  process.stderr.write(`herodes: error in ${where}: ${cls}\n`);
}
