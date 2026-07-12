#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"

cat >"$TMP/bin/file" <<'EOF'
#!/usr/bin/env bash
printf 'application/pdf\n'
EOF
cat >"$TMP/bin/curl" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$@" >"$CURL_LOG"
case "${CURL_MODE:-ok}" in
  ok) printf '{"viewUrl":"https://files.test/view/result.pdf"}\n' ;;
  fail) printf '{"error":"upstream failed"}\n'; exit 22 ;;
  malformed) printf 'not json\n' ;;
  missing) printf '{"key":"x"}\n' ;;
esac
EOF
chmod +x "$TMP/bin/file" "$TMP/bin/curl"
printf 'report' >"$TMP/report.pdf"

export PATH="$TMP/bin:$PATH"
export FILES_BASE_URL="https://files.test/"
export FILES_API_KEY="test-secret"
export CURL_LOG="$TMP/curl.log"

OUTPUT="$($ROOT/scripts/upload.sh "$TMP/report.pdf")"
[[ "$OUTPUT" == "https://files.test/view/result.pdf" ]]
grep -Fx -- 'POST' "$CURL_LOG" >/dev/null
grep -Fx -- 'https://files.test/api/uploads' "$CURL_LOG" >/dev/null
grep -Fx -- 'X-Filename: report.pdf' "$CURL_LOG" >/dev/null

OUTPUT="$($ROOT/scripts/upload.sh "$TMP/report.pdf" 'हिंदी % # ? [x].pdf')"
[[ "$OUTPUT" == "https://files.test/view/result.pdf" ]]
grep -Fx -- 'X-Filename: %E0%A4%B9%E0%A4%BF%E0%A4%82%E0%A4%A6%E0%A5%80%20%25%20%23%20%3F%20%5Bx%5D.pdf' "$CURL_LOG" >/dev/null

OUTPUT="$($ROOT/scripts/upload.sh --key 'nested dir/हिंदी.pdf' "$TMP/report.pdf")"
[[ "$OUTPUT" == "https://files.test/view/result.pdf" ]]
grep -Fx -- 'PUT' "$CURL_LOG" >/dev/null
grep -Fx -- 'https://files.test/api/objects/nested%20dir/%E0%A4%B9%E0%A4%BF%E0%A4%82%E0%A4%A6%E0%A5%80.pdf' "$CURL_LOG" >/dev/null
if grep -Fx -- 'X-Allow-Overwrite: true' "$CURL_LOG" >/dev/null; then
  echo "keyed create unexpectedly enabled overwrite" >&2; exit 1
fi

OUTPUT="$($ROOT/scripts/upload.sh --overwrite 'reports/A-K7M9Q2DX_report.pdf' "$TMP/report.pdf")"
[[ "$OUTPUT" == "https://files.test/view/result.pdf" ]]
grep -Fx -- 'X-Allow-Overwrite: true' "$CURL_LOG" >/dev/null

for ARGS in "" "--key only" "--overwrite only" "--unknown x" "a b c"; do
  # shellcheck disable=SC2086
  if $ROOT/scripts/upload.sh $ARGS >"$TMP/args.out" 2>"$TMP/args.err"; then
    echo "ambiguous arguments unexpectedly succeeded: $ARGS" >&2; exit 1
  fi
  [[ ! -s "$TMP/args.out" ]]
done

for MODE in fail malformed missing; do
  export CURL_MODE="$MODE"
  if "$ROOT/scripts/upload.sh" "$TMP/report.pdf" >"$TMP/$MODE.out" 2>"$TMP/$MODE.err"; then
    echo "$MODE response unexpectedly succeeded" >&2; exit 1
  fi
  [[ ! -s "$TMP/$MODE.out" ]]
  [[ -s "$TMP/$MODE.err" ]]
done
grep -F 'upstream failed' "$TMP/fail.err" >/dev/null
grep -F 'valid viewUrl' "$TMP/malformed.err" >/dev/null
grep -F 'valid viewUrl' "$TMP/missing.err" >/dev/null
printf 'upload helper tests passed\n'
