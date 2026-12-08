#!/usr/bin/env bash
set -euo pipefail

BASE_URL="https://mantu-staging.orghobanik11.workers.dev"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

curl -fsS "$BASE_URL/health" -o "$TMP_DIR/health.json"
node -e 'const x=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(x.service!=="mantu-api" || x.status!=="ok") process.exit(1); console.log("MANTU_STAGING_HEALTH_OK database="+x.database+" task_queue="+x.bindings?.task_queue);' "$TMP_DIR/health.json"

expect_status() {
  local method="$1" path="$2" body="$3" expected="$4" actual
  if [[ -n "$body" ]]; then
    actual="$(curl -sS -o "$TMP_DIR/response.json" -w '%{http_code}' -X "$method" -H 'Content-Type: application/json' --data "$body" "$BASE_URL$path")"
  else
    actual="$(curl -sS -o "$TMP_DIR/response.json" -w '%{http_code}' -X "$method" "$BASE_URL$path")"
  fi
  [[ "$actual" == "$expected" ]] || { echo "$method $path expected HTTP $expected, got $actual"; cat "$TMP_DIR/response.json"; exit 1; }
}

expect_status GET /memories "" 401
expect_status GET /files "" 401
expect_status POST /chat '{"message":"unauthenticated smoke test"}' 401
expect_status POST /tasks '{"prompt":"unauthenticated smoke test"}' 401
expect_status GET /conversations "" 401

echo "MANTU_STAGING_AUTH_GUARDS_OK routes=5"
