#!/usr/bin/env bash
set -euo pipefail

BASE_URL="https://mantu-staging.orghobanik11.workers.dev"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

curl -fsS "$BASE_URL/health" -o "$TMP_DIR/health.json"
node -e 'const x=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(x.service!=="mantu-api" || x.status!=="ok") process.exit(1);
const providers=x.provider_key_counts||{};
if((providers.gemini??0)<1 || (providers.openrouter??0)<1) {
 console.error("MANTU_STAGING_PROVIDER_KEYS_MISSING "+JSON.stringify(providers)); process.exit(1);
}
console.log("MANTU_STAGING_HEALTH_OK database="+x.database+" task_queue="+x.bindings?.task_queue+" gemini_keys="+providers.gemini+" openrouter_keys="+providers.openrouter);' "$TMP_DIR/health.json"

# Readiness is the real deployment gate: a configured secret name alone is not
# proof that the Worker can reach Neon or the private file-storage function.
READY_HTTP_STATUS="$(curl -sS -o "$TMP_DIR/ready.json" -w '%{http_code}' "$BASE_URL/ready")"
echo "MANTU_STAGING_READY_HTTP_STATUS $READY_HTTP_STATUS"
node -e '
const x=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
const checks = {
  service: x.service === "mantu-api",
  platform: x.platform_status === "ready" && x.status === "ready",
  database: x.database === "connected",
  file_storage: x.file_storage === "connected",
  task_queue: x.bindings?.task_queue === "configured",
  provider_health_kv: x.bindings?.provider_health_kv === "configured",
};
const failed = Object.entries(checks).filter(([,ok])=>!ok).map(([name])=>name);
if(failed.length) {
  console.error("MANTU_STAGING_READINESS_FAILED "+failed.join(","));
  console.error(JSON.stringify({database:x.database,file_storage:x.file_storage,platform_status:x.platform_status,bindings:x.bindings}));
  process.exit(1);
}
console.log("MANTU_STAGING_PLATFORM_READY database=connected file_storage=connected task_queue=configured provider_health_kv=configured");
' "$TMP_DIR/ready.json"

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
expect_status GET /workflows "" 401
expect_status GET /agents "" 401
expect_status GET /tasks "" 401
expect_status POST /providers/verify "" 401

echo "MANTU_STAGING_AUTH_GUARDS_OK routes=9"

WEB_URL="https://mantu-web.orghobanik11.workers.dev"
for route in / /engineering /learning /learning/chat; do
  status="$(curl -sS -o "$TMP_DIR/web.html" -w '%{http_code}' "$WEB_URL$route")"
  [[ "$status" == "200" ]] || { echo "MANTU_WEB_SMOKE_FAILED route=$route status=$status"; head -c 1000 "$TMP_DIR/web.html"; exit 1; }
done
grep -qi "mantu" "$TMP_DIR/web.html"
echo "MANTU_WEB_STAGING_SMOKE_OK routes=4"
