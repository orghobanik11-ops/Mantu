#!/usr/bin/env bash
set -euo pipefail
bash scripts/test-api-staging.sh
bash scripts/test-web-staging.sh
