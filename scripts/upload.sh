#!/usr/bin/env bash
# Usage: upload.sh [--overwrite] <local-file> <key>
# Env: FILES_BASE_URL (default http://localhost:8787), FILES_API_KEY (required)
set -euo pipefail

OVERWRITE=false
if [[ "${1:-}" == "--overwrite" ]]; then
  OVERWRITE=true
  shift
fi

FILE="${1:?usage: upload.sh [--overwrite] <local-file> <key>}"
KEY="${2:?usage: upload.sh [--overwrite] <local-file> <key>}"
BASE_URL="${FILES_BASE_URL:-http://localhost:8787}"
BASE_URL="${BASE_URL%/}"
API_KEY="${FILES_API_KEY:?FILES_API_KEY env var is required}"

if [[ ! -f "$FILE" ]]; then
  echo "error: file not found: $FILE" >&2
  exit 1
fi

MIME="$(file --brief --mime-type "$FILE")"
ENCODED_KEY="$(python3 -c 'import sys, urllib.parse; print("/".join(urllib.parse.quote(part, safe="") for part in sys.argv[1].split("/")))' "$KEY")"

CURL_ARGS=(
  --globoff -sS --fail-with-body -X PUT
  "$BASE_URL/api/objects/$ENCODED_KEY"
  -H "Authorization: Bearer $API_KEY"
  -H "Content-Type: $MIME"
  --data-binary "@$FILE"
)

if [[ "$OVERWRITE" == true ]]; then
  CURL_ARGS+=( -H "X-Allow-Overwrite: true" )
fi

RESPONSE="$(curl "${CURL_ARGS[@]}")" || {
  [[ -n "${RESPONSE:-}" ]] && echo "$RESPONSE" >&2
  echo "error: upload failed" >&2
  exit 1
}

echo "$RESPONSE" | python3 -c 'import json,sys; print(json.load(sys.stdin)["viewUrl"])'
