#!/usr/bin/env bun
// SPDX-License-Identifier: MIT
//
// Runs the example app from the environment:
//
//   EXAMPLE_PUBLIC_URL        where the app is reachable (default http://localhost:3000)
//   DAC_ISSUER                the tenant's issuer, e.g. https://age.example.org/t/acme
//   DAC_SIGNUP_APP_ID         default example-signup
//   DAC_SIGNUP_KID            the kid of the sign-up app's key
//   DAC_SIGNUP_PRIVATE_JWK    its private JWK (JSON, from `dac-client generate-app-key`)
//   DAC_EXISTING_APP_ID       default example-existing
//   DAC_EXISTING_KID, DAC_EXISTING_PRIVATE_JWK
//   EXAMPLE_GRACE_DAYS        grace period for existing accounts (default 0)

import { createExampleApp, type ExampleAppKey } from './index';

function key(prefix: string, defaultAppId: string): ExampleAppKey {
  const kid = process.env[`${prefix}_KID`];
  const jwk = process.env[`${prefix}_PRIVATE_JWK`];
  if (!kid || !jwk) throw new Error(`${prefix}_KID and ${prefix}_PRIVATE_JWK are required`);
  return {
    appId: process.env[`${prefix}_APP_ID`] ?? defaultAppId,
    kid,
    privateJwk: JSON.parse(jwk),
  };
}

const publicUrl = process.env.EXAMPLE_PUBLIC_URL ?? 'http://localhost:3000';
const issuer = process.env.DAC_ISSUER;
if (!issuer) throw new Error('DAC_ISSUER is required');
const app = createExampleApp({
  publicUrl,
  issuer,
  signup: key('DAC_SIGNUP', 'example-signup'),
  existing: key('DAC_EXISTING', 'example-existing'),
  graceDays: Number(process.env.EXAMPLE_GRACE_DAYS ?? 0),
});
const url = new URL(publicUrl);
const server = Bun.serve({
  hostname: process.env.EXAMPLE_HOSTNAME ?? '127.0.0.1',
  port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
  fetch: app.fetch,
});
process.stdout.write(
  `example app on ${publicUrl} (listening on ${server.hostname}:${server.port})\n`,
);
