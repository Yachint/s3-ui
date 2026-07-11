#!/usr/bin/env bash
# Usage: upload.sh <local-file> <key>
# Env: FILES_BASE_URL (default http://localhost:8787), FILES_API_KEY (required)
set -euo pipefail

FILE="${1:?usage: upload.sh <local-file> <key>}"
KEY="${2:?usage: upload.sh <local-file> <key>}"
BASE_URL="${FILES_BASE_URL:-http://localhost:8787}"
API_KEY="${FILES_API_KEY:?FILES_API_KEY env var is required}"

if [[ ! -f "$FILE" ]]; then
  echo "error: file not found: $FILE" >&2
  exit 1
fi

MIME="$(file --brief --mime-type "$FILE")"

RESPONSE="$(curl -sS -f -X PUT "$BASE_URL/api/objects/$KEY" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: $MIME" \
  --data-binary "@$FILE")" || {
  echo "error: upload failed" >&2
  exit 1
}

echo "$RESPONSE" | python3 -c 'import json,sys; print(json.load(sys.stdin)["viewUrl"])'
