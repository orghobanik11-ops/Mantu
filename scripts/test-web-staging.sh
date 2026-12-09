#!/usr/bin/env bash
set -euo pipefail

WEB_URL="${MANTU_WEB_STAGING_URL:-https://mantu-web-staging.orghobanik11.workers.dev}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

for route in / /engineering /learning /learning/chat; do
  status="$(curl -sS -o "$TMP_DIR/page.html" -w '%{http_code}' "$WEB_URL$route")"
  [[ "$status" == "200" ]] || { echo "MANTU_WEB_SMOKE_FAILED route=$route status=$status"; head -c 1000 "$TMP_DIR/page.html"; exit 1; }
done
grep -qi "mantu" "$TMP_DIR/page.html"
echo "MANTU_WEB_STAGING_SMOKE_OK routes=4"

status="$(curl -sS -o "$TMP_DIR/auth-session.json" -w '%{http_code}' "$WEB_URL/api/auth/get-session")"
[[ "$status" == "200" ]] || { echo "MANTU_AUTH_PROXY_SMOKE_FAILED status=$status"; cat "$TMP_DIR/auth-session.json"; exit 1; }
echo "MANTU_AUTH_SAME_ORIGIN_PROXY_OK"
node --input-type=module -e '
const base = process.env.MANTU_WEB_STAGING_URL ?? "https://mantu-web-staging.orghobanik11.workers.dev";
const response = await fetch(base + "/api/auth/sign-in/social", {
  method: "POST",
  redirect: "follow",
  headers: { origin: base, "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify({ provider: "google", callbackURL: base + "/" }),
});
let authorizationUrl = response.url;
if (response.ok && response.headers.get("content-type")?.includes("application/json")) {
  const payload = await response.clone().json();
  authorizationUrl = payload.url ?? payload.data?.url ?? authorizationUrl;
}
if (!response.ok) throw new Error("Google OAuth initiation failed with HTTP " + response.status);
const finalHost = new URL(authorizationUrl).hostname;
if (finalHost !== "accounts.google.com") {
  throw new Error("Google OAuth redirect chain ended at " + finalHost);
}
console.log("MANTU_GOOGLE_OAUTH_INITIATION_OK");
'

expect_status() {
  local method="$1" path="$2" body="$3" expected="$4" actual
  if [[ -n "$body" ]]; then
    actual="$(curl -sS -o "$TMP_DIR/response.json" -w '%{http_code}' -X "$method" -H 'Content-Type: application/json' --data "$body" "$WEB_URL$path")"
  else
    actual="$(curl -sS -o "$TMP_DIR/response.json" -w '%{http_code}' -X "$method" "$WEB_URL$path")"
  fi
  [[ "$actual" == "$expected" ]] || { echo "$method $path expected HTTP $expected, got $actual"; cat "$TMP_DIR/response.json"; exit 1; }
}

expect_status GET /api/chat "" 401
expect_status GET /api/files "" 401
expect_status GET /api/memories "" 401
expect_status GET /api/workflows "" 401
expect_status GET /api/agents "" 401
expect_status POST /api/providers/verify "" 401

echo "MANTU_WEB_AUTH_PROXY_GUARDS_OK routes=6"
