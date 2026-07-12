#!/usr/bin/env bash
# Usage:
#   upload.sh <local-file> [display-filename]
#   upload.sh --key <requested-key> <local-file>
#   upload.sh --overwrite <exact-agent-prefixed-key> <local-file>
# Env: FILES_BASE_URL (default http://localhost:8787), FILES_API_KEY (required)
set -euo pipefail

usage() {
  echo "usage: upload.sh <local-file> [display-filename] | --key <requested-key> <local-file> | --overwrite <exact-key> <local-file>" >&2
  exit 2
}

MODE=automatic
NAME=""
case "${1:-}" in
  --key)
    [[ $# -eq 3 ]] || usage
    MODE=keyed
    NAME=$2
    FILE=$3
    ;;
  --overwrite)
    [[ $# -eq 3 ]] || usage
    MODE=overwrite
    NAME=$2
    FILE=$3
    ;;
  --*) usage ;;
  *)
    [[ $# -ge 1 && $# -le 2 ]] || usage
    FILE=$1
    NAME=${2:-$(basename -- "$FILE")}
    ;;
esac

BASE_URL="${FILES_BASE_URL:-http://localhost:8787}"
BASE_URL="${BASE_URL%/}"
API_KEY="${FILES_API_KEY:?FILES_API_KEY env var is required}"

if [[ ! -f "$FILE" ]]; then
  echo "error: file not found: $FILE" >&2
  exit 1
fi

MIME="$(file --brief --mime-type "$FILE")"
CURL_ARGS=(--globoff -sS --fail-with-body)

if [[ "$MODE" == automatic ]]; then
  # Header values cannot safely contain arbitrary Unicode. Percent-encode once;
  # the upload endpoint decodes X-Filename once before validating it.
  ENCODED_NAME="$(python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe="-._~"))' "$NAME")"
  CURL_ARGS+=(
    -X POST "$BASE_URL/api/uploads"
    -H "Authorization: Bearer $API_KEY"
    -H "X-Filename: $ENCODED_NAME"
    -H "Content-Type: $MIME"
    --data-binary "@$FILE"
  )
else
  ENCODED_KEY="$(python3 -c 'import sys, urllib.parse; print("/".join(urllib.parse.quote(part, safe="") for part in sys.argv[1].split("/")))' "$NAME")"
  CURL_ARGS+=(
    -X PUT "$BASE_URL/api/objects/$ENCODED_KEY"
    -H "Authorization: Bearer $API_KEY"
    -H "Content-Type: $MIME"
    --data-binary "@$FILE"
  )
  if [[ "$MODE" == overwrite ]]; then
    CURL_ARGS+=(-H "X-Allow-Overwrite: true")
  fi
fi

RESPONSE=""
if ! RESPONSE="$(curl "${CURL_ARGS[@]}")"; then
  [[ -n "$RESPONSE" ]] && printf '%s\n' "$RESPONSE" >&2
  echo "error: upload failed" >&2
  exit 1
fi

if ! VIEW_URL="$(printf '%s' "$RESPONSE" | python3 -c 'import json,sys; value=json.load(sys.stdin).get("viewUrl"); value or (_ for _ in ()).throw(ValueError("response is missing viewUrl")); print(value)')"; then
  echo "error: upload response did not contain a valid viewUrl" >&2
  exit 1
fi
printf '%s\n' "$VIEW_URL"
