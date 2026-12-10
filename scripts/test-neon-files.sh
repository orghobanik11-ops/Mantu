#!/usr/bin/env bash
set -euo pipefail

AUTH_BASE="https://ep-nameless-glade-bi94yj4i.neonauth.c-5.ap-southeast-1.aws.neon.tech/mantu/auth"
FUNCTION_URL="https://br-ancient-bread-bixvpx2b-mantufiles.compute.c-5.ap-southeast-1.aws.neon.tech"
ORIGIN="http://localhost:3000"
TMP_DIR="$(mktemp -d)"
JWT_A=""
FILE_ID=""

cleanup() {
  if [[ -n "$JWT_A" && -n "$FILE_ID" ]]; then
    curl -sS -X DELETE -H "Authorization: Bearer $JWT_A" "$FUNCTION_URL/files/$FILE_ID" >/dev/null || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

status="$(curl -sS -o "$TMP_DIR/unauthorized.json" -w '%{http_code}' "$FUNCTION_URL/files")"
[[ "$status" == "401" ]] || { echo "Expected unauthenticated GET /files to return 401, got $status"; cat "$TMP_DIR/unauthorized.json"; exit 1; }

EMAIL_A="mantu-phase1-$(date +%s)-${RANDOM}-a@example.com"
PASSWORD_A="$(openssl rand -hex 24)"
EMAIL_B="mantu-phase1-$(date +%s)-${RANDOM}-b@example.com"
PASSWORD_B="$(openssl rand -hex 24)"

signup() {
  local email="$1" password="$2" name="$3" cookie="$4" body="$5"
  local code
  code="$(curl -sS -o "$body" -w '%{http_code}' -c "$cookie" \
    -H 'Content-Type: application/json' -H "Origin: $ORIGIN" \
    --data-binary "{\"name\":\"$name\",\"email\":\"$email\",\"password\":\"$password\"}" \
    "$AUTH_BASE/sign-up/email")"
  [[ "$code" == "200" || "$code" == "201" ]] || { echo "Sign-up failed ($code) for $email"; cat "$body"; exit 1; }
}

get_jwt() {
  local cookie="$1" headers="$2" body="$3"
  curl -sS -D "$headers" -o "$body" -b "$cookie" -c "$cookie" \
    -H "Origin: $ORIGIN" "$AUTH_BASE/get-session"
  awk 'tolower($1)=="set-auth-jwt:" {gsub(/\r/,"",$2); print $2; exit}' "$headers"
}

signup "$EMAIL_A" "$PASSWORD_A" "Mantu Phase 1 Test A" "$TMP_DIR/a.cookies" "$TMP_DIR/a.signup.json"
JWT_A="$(get_jwt "$TMP_DIR/a.cookies" "$TMP_DIR/a.headers" "$TMP_DIR/a.session.json")"
[[ -n "$JWT_A" ]] || { echo "Neon Auth did not return Set-Auth-Jwt for test user A"; cat "$TMP_DIR/a.session.json"; exit 1; }
USER_A_ID="$(node -e 'const x=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(x.user?.id || x.id || "")' "$TMP_DIR/a.signup.json")"

status="$(curl -sS -o "$TMP_DIR/a.signout.json" -w '%{http_code}' -X POST \
  -b "$TMP_DIR/a.cookies" -c "$TMP_DIR/a.cookies" -H "Origin: $ORIGIN" "$AUTH_BASE/sign-out")"
[[ "$status" == "200" || "$status" == "204" ]] || { echo "Sign-out failed ($status)"; cat "$TMP_DIR/a.signout.json"; exit 1; }
curl -sS -D "$TMP_DIR/a.signedout.headers" -o "$TMP_DIR/a.signedout.json" \
  -b "$TMP_DIR/a.cookies" -H "Origin: $ORIGIN" "$AUTH_BASE/get-session"
if grep -qi '^set-auth-jwt:' "$TMP_DIR/a.signedout.headers"; then
  echo "Session still active after sign-out"
  exit 1
fi
status="$(curl -sS -o "$TMP_DIR/a.signin.json" -w '%{http_code}' \
  -b "$TMP_DIR/a.cookies" -c "$TMP_DIR/a.cookies" -H 'Content-Type: application/json' -H "Origin: $ORIGIN" \
  --data-binary "{\"email\":\"$EMAIL_A\",\"password\":\"$PASSWORD_A\"}" "$AUTH_BASE/sign-in/email")"
[[ "$status" == "200" ]] || { echo "Sign-in failed ($status)"; cat "$TMP_DIR/a.signin.json"; exit 1; }
JWT_A="$(get_jwt "$TMP_DIR/a.cookies" "$TMP_DIR/a.headers" "$TMP_DIR/a.session.json")"
[[ -n "$JWT_A" ]] || { echo "Session restore after sign-in did not return Set-Auth-Jwt"; cat "$TMP_DIR/a.session.json"; exit 1; }

printf 'Mantu Phase 1 storage smoke test\n' > "$TMP_DIR/sample.txt"
status="$(curl -sS -o "$TMP_DIR/upload.json" -w '%{http_code}' \
  -H "Authorization: Bearer $JWT_A" \
  -F "file=@$TMP_DIR/sample.txt;type=text/plain" "$FUNCTION_URL/files")"
[[ "$status" == "201" ]] || { echo "Upload failed ($status)"; cat "$TMP_DIR/upload.json"; exit 1; }
FILE_ID="$(node -e 'const x=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(x.file?.id || "")' "$TMP_DIR/upload.json")"
[[ -n "$FILE_ID" ]] || { echo "Upload response did not include file id"; cat "$TMP_DIR/upload.json"; exit 1; }

curl -fsS -H "Authorization: Bearer $JWT_A" "$FUNCTION_URL/files/$FILE_ID/download" -o "$TMP_DIR/download.json"
DOWNLOAD_URL="$(node -e 'const x=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(x.download_url || "")' "$TMP_DIR/download.json")"
[[ -n "$DOWNLOAD_URL" ]] || { echo "Download response did not include signed URL"; cat "$TMP_DIR/download.json"; exit 1; }
curl -fsS "$DOWNLOAD_URL" -o "$TMP_DIR/downloaded.txt"
cmp "$TMP_DIR/sample.txt" "$TMP_DIR/downloaded.txt"

signup "$EMAIL_B" "$PASSWORD_B" "Mantu Phase 1 Test B" "$TMP_DIR/b.cookies" "$TMP_DIR/b.signup.json"
JWT_B="$(get_jwt "$TMP_DIR/b.cookies" "$TMP_DIR/b.headers" "$TMP_DIR/b.session.json")"
[[ -n "$JWT_B" ]] || { echo "Neon Auth did not return Set-Auth-Jwt for test user B"; cat "$TMP_DIR/b.session.json"; exit 1; }
USER_B_ID="$(node -e 'const x=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(x.user?.id || x.id || "")' "$TMP_DIR/b.signup.json")"

status="$(curl -sS -o "$TMP_DIR/foreign.json" -w '%{http_code}' \
  -H "Authorization: Bearer $JWT_B" "$FUNCTION_URL/files/$FILE_ID/download")"
[[ "$status" == "404" ]] || { echo "Owner isolation failed: user B got $status for user A file"; cat "$TMP_DIR/foreign.json"; exit 1; }

status="$(curl -sS -o /dev/null -w '%{http_code}' -X DELETE \
  -H "Authorization: Bearer $JWT_A" "$FUNCTION_URL/files/$FILE_ID")"
[[ "$status" == "204" ]] || { echo "Delete failed ($status)"; exit 1; }
FILE_ID=""

curl -fsS -H "Authorization: Bearer $JWT_A" "$FUNCTION_URL/files" -o "$TMP_DIR/list-a.json"
curl -fsS -H "Authorization: Bearer $JWT_B" "$FUNCTION_URL/files" -o "$TMP_DIR/list-b.json"
node -e 'const fs=require("fs"); for (const p of process.argv.slice(1)) { const x=JSON.parse(fs.readFileSync(p,"utf8")); if (!Array.isArray(x.files) || x.files.length !== 0) process.exit(1); }' "$TMP_DIR/list-a.json" "$TMP_DIR/list-b.json"

echo "MANTU_FILE_SMOKE_OK upload=201 download=verified owner_isolation=404 delete=204 unauthenticated=401"
echo "MANTU_TEST_USER_A_EMAIL=$EMAIL_A"
echo "MANTU_TEST_USER_A_ID=$USER_A_ID"
echo "MANTU_TEST_USER_B_EMAIL=$EMAIL_B"
echo "MANTU_TEST_USER_B_ID=$USER_B_ID"
