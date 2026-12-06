#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Smoke test of the Komodo stack (plan task 11.1), run by CI on a machine with
# Docker: checks that every combination of the stack files renders, then runs
# compose.yaml with the image given as $1 (default herodes:smoke), the mock
# driver and the example configuration, and asks the running server for its
# health, version and tenant metadata. Nothing here is a real deployment.
set -euo pipefail

IMAGE="${1:-herodes:smoke}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
WORK="$(mktemp -d)"
PROJECT="herodes-smoke"
trap 'docker compose -p "$PROJECT" --env-file "$WORK/.env" -f "$HERE/compose.yaml" down -v >/dev/null 2>&1 || true; docker network rm traefik-proxy >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

secret="$(docker run --rm "$IMAGE" generate-secret)"
keys="$(docker run --rm "$IMAGE" generate-signing-key --kid demo-1)"
mkdir -p "$WORK/config" "$WORK/eudi"
cp "$ROOT/config/herodes.example.yaml" "$WORK/config/herodes.yaml"
{
  echo "APP_HOST=age.example.org"
  echo "APP_CERT_DOMAIN=example.org"
  echo "HERODES_IMAGE=$IMAGE"
  echo "HERODES_CONFIG_DIR=$WORK/config"
  echo "HERODES_EUDI_DIR=$WORK/eudi"
  echo "HERODES_ENV_FILE=$WORK/.env"
  echo "HERODES_VERIFIER_KEYSTORE_PASSWORD=x"
  echo "HERODES_VERIFIER_KEY_PASSWORD=x"
  echo "HERODES_ENABLE_MOCK_DRIVER=true"
  echo "HERODES_DEMO_SECRET=$secret"
  echo "HERODES_DEMO_SIGNING_KEYS='$keys'"
  echo "HERODES_DEMO_SMTP_URL=smtp://mail.example.org:587"
} > "$WORK/.env"

compose() { docker compose -p "$PROJECT" --env-file "$WORK/.env" "$@"; }

echo "render: every combination of stack files"
compose -f "$HERE/compose.yaml" config -q
compose -f "$HERE/compose.yaml" -f "$HERE/compose.wildcard.yaml" config -q
compose -f "$HERE/compose.yaml" -f "$HERE/compose.eudi.yaml" config -q
compose -f "$HERE/compose.yaml" -f "$HERE/compose.eudi.yaml" -f "$HERE/compose.wildcard.yaml" config -q

echo "render: the verifier never runs without the trust validator, nor in always-accept mode"
rendered="$(compose -f "$HERE/compose.yaml" -f "$HERE/compose.eudi.yaml" config --format json)"
echo "$rendered" | jq -e '.services.verifier.environment.VERIFIER_TRUSTVALIDATOR_SERVICEURL == "http://trust-validator:8080/trust"' >/dev/null
echo "$rendered" | jq -e '.services.verifier.environment.VERIFIER_ALWAYSACCEPTWALLETRESPONSE == "false"' >/dev/null
echo "$rendered" | jq -e '[.services[] | select(.ports != null and (.ports | length) > 0)] | length == 0' >/dev/null
echo "$rendered" | jq -e '.networks.default.internal == true' >/dev/null

echo "run: compose.yaml with the mock driver"
docker network create traefik-proxy >/dev/null
compose -f "$HERE/compose.yaml" up -d --wait --wait-timeout 180
probe() {
  compose -f "$HERE/compose.yaml" exec -T herodes bun -e \
    "const r = await fetch('http://127.0.0.1:8080$1'); const t = await r.text(); if (!r.ok) process.exit(1); console.log(t.slice(0, 200));"
}
probe /healthz
probe /api/version
probe /.well-known/dac/t/demo
probe /.well-known/dac/t/demo/jwks.json

echo "run: herodes printed only static lines"
logs="$(compose -f "$HERE/compose.yaml" logs --no-color --no-log-prefix herodes)"
if echo "$logs" | grep -q -e "$secret" -e '/.well-known' -e 'age.example.org'; then
  echo "herodes logged request data"; exit 1
fi
echo "stack smoke test passed"
