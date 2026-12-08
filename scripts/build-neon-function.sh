#!/usr/bin/env bash
set -euo pipefail

OUT_DIR="\${1:-/tmp/mantu-neon-function}"
mkdir -p "$OUT_DIR"

npm run bundle --workspace @mantu/storage-function
cp apps/storage-function/dist/bundle.cjs "$OUT_DIR/bundle.cjs"
cat > "$OUT_DIR/index.mjs" <<'EOF'
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const loaded = require("./bundle.cjs");
export default loaded.default ?? loaded;
EOF
printf '{"type":"module","main":"index.mjs"}\n' > "$OUT_DIR/package.json"

if command -v zip >/dev/null 2>&1; then
  (cd "$OUT_DIR" && zip -9 -q -j "$OUT_DIR/function.zip" package.json index.mjs bundle.cjs)
else
  python3 - "$OUT_DIR" <<'PY'
import os, sys, zipfile
directory = sys.argv[1]
with zipfile.ZipFile(os.path.join(directory, "function.zip"), "w", zipfile.ZIP_DEFLATED) as archive:
    archive.write(os.path.join(directory, "package.json"), "package.json")
    archive.write(os.path.join(directory, "index.mjs"), "index.mjs")
    archive.write(os.path.join(directory, "bundle.cjs"), "bundle.cjs")
PY
fi

echo "Neon function bundle ready: $OUT_DIR/function.zip ($(wc -c < "$OUT_DIR/function.zip") bytes)"

if [[ "\${2:-}" == "--emit-base64" ]]; then
  echo MANTU_BUNDLE_START
  base64 -w0 "$OUT_DIR/function.zip" | fold -w 2500 | sed 's/^/MANTU_BUNDLE_CHUNK:/'
  echo MANTU_BUNDLE_END
fi
