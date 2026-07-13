# s3-ui

A minimal, view-only web UI for a private Cloudflare R2 bucket, plus an **agent-native upload API**. Humans log in with a username + 4-digit PIN to browse, preview, and download files or review agent upload History. AI agents can discover the public upload contract, upload programmatically with a bearer API key, and get back a shareable `viewUrl`.

- **Server:** Hono on Node (single esbuild bundle, no runtime `node_modules`), talks to R2 via `aws4fetch`
- **Web:** React SPA (Vite), no router/CSS/component libraries
- **History:** append-only SQLite log of successful agent uploads and overwrites
- **Deploy:** one Docker container behind traefik (traefik terminates TLS), with a named volume for History

## Local development

```bash
npm install                # root — installs both workspaces
cp .env.example .env       # fill in R2 credentials + auth secrets
npm run dev                # server on :8787 (tsx watch) + Vite on :5173 (proxies /api)
```

Open http://localhost:5173. A production-style run without Vite:

```bash
npm run build
STATIC_DIR=web/dist PORT=8080 node --env-file=.env server/dist/server.js
```

## Production deploy (VPS + traefik)

Prerequisites: Docker and a traefik instance doing TLS with its docker provider enabled. Routing is label-based; a host-network traefik reaches the container on the compose project's default bridge network, so no shared docker network is needed.

1. Clone the repo on the VPS and create `.env` (see table below). **Never commit `.env`.**
2. Edit `docker-compose.yml`: set your domain in the ``Host(`files.example.com`)`` rule and make the `entrypoints` / `certresolver` names match your traefik config.
3. ```bash
   docker compose up -d --build
   ```

The container serves the SPA and API on port 8080 (no published ports — traefik proxies to it directly) and has a `/healthz` healthcheck baked in. Compose mounts the named `s3-ui-data` volume at `/app/data`, where the runtime `node` user owns the History database. Rebuilding or replacing the container preserves that volume; include it in VPS-level backups because a named volume is not itself disaster recovery.

### Environment variables (`.env`)

| Variable | Description |
|---|---|
| `R2_ACCOUNT_ID` | Cloudflare account ID |
| `R2_ACCESS_KEY_ID` | R2 API token access key |
| `R2_SECRET_ACCESS_KEY` | R2 API token secret |
| `R2_BUCKET` | Bucket name (e.g. `discord-storage`) |
| `AUTH_USERNAME` | Web login username |
| `AUTH_PIN` | Web login PIN — exactly 4 digits |
| `SESSION_SECRET` | ≥32 chars; `openssl rand -hex 32` |
| `API_KEY` | Bearer key for the upload API; `openssl rand -hex 32` |
| `PUBLIC_BASE_URL` | e.g. `https://files.example.com` (used to build `viewUrl`s) |
| `HISTORY_DB_PATH` | SQLite History path; defaults to `./data/history.sqlite` (Compose sets `/app/data/history.sqlite`) |
| `PORT` | Server port (compose sets `8080`; local default `8787`) |

## Agent upload History

After login, the **History** tab at `/history` lists successful bearer-authenticated creates and replacements newest first. Each entry shows the action (`UPLOAD` or `OVERWRITE`), original/requested filename, `A-XXXXXXXX` upload ID, completion timestamp, and a link to the stored object. The cookie-authenticated `GET /api/history?limit=50&cursor=...` endpoint exposes the same data with size, content type, key, and `viewUrl`; `limit` accepts 1–100 and the returned cursor is opaque.

History starts when this feature is enabled: existing R2 objects are not backfilled. Events are retained indefinitely, with no cleanup or deletion endpoint. R2 remains the source of truth for objects, while SQLite is an activity log; the two writes cannot be transactional. If R2 stores an upload but SQLite recording fails, the upload still returns HTTP 201 with `historyRecorded: false` and `historyWarning: "Upload stored, but History could not be recorded."`. Do not retry that successful upload, because doing so could create a duplicate object. Normal successful responses return `historyRecorded: true`.

## Uploading as an agent

Provision these variables through the agent platform's secure secret or environment mechanism:

```text
FILES_BASE_URL=https://files.example.com
FILES_API_KEY=<secret>
```

The deployed service publishes unauthenticated discovery resources at `/api` (a small service manifest), `/llms.txt` (agent-first instructions), `/openapi.json` (OpenAPI 3.1), and `/upload` (the readable guide). The initial HTML and HTML responses also advertise the discovery documents. Never place the API key in a URL, publish it, or include it in the agent's returned answer.

For an ordinary upload, **do not choose or invent a bucket path**. Send the file to `POST /api/uploads` with its basename in `X-Filename`; the server organizes it under a UTC monthly namespace and generates a 40-bit Crockford Base32 ID:

```text
filename: final-report.pdf
stored:   agent-uploads/2026/07/A-K7M9Q2DX_final-report.pdf
```

`X-Filename` is required and must be one basename, not a path. Use a normal ASCII filename for the simplest workflow. For Unicode or reserved characters, encode the filename to UTF-8 bytes and percent-encode each non-ASCII or reserved byte exactly once; for example, `résumé.pdf` becomes `r%C3%A9sum%C3%A9.pdf`. Do not encode an already encoded value again. The server decodes once and rejects malformed encoding, empty/dot names, slashes, backslashes, and control characters rather than silently rewriting them. Filename failures include a stable `code` and corrective `hint`; other request-validation errors retain the general error shape. `Content-Length` is required (curl supplies it for `--data-binary`), uploads may be at most 100 MiB, and the final stored key may be at most 1,024 UTF-8 bytes.

```bash
curl --globoff -sS -X POST "$FILES_BASE_URL/api/uploads" \
  -H "Authorization: Bearer $FILES_API_KEY" \
  -H "X-Filename: final-report.pdf" \
  -H "Content-Type: application/pdf" \
  --data-binary @final-report.pdf
# → {"agentUploadId":"A-K7M9Q2DX","originalFilename":"final-report.pdf",
#    "requestedKey":"agent-uploads/2026/07/final-report.pdf",
#    "key":"agent-uploads/2026/07/A-K7M9Q2DX_final-report.pdf","size":…,
#    "contentType":"application/pdf","viewUrl":"…/view/agent-uploads/2026/07/A-K7M9Q2DX_final-report.pdf",
#    "historyRecorded":true}
```

Automatic uploads use an atomic create-only R2 request, reject overwrite headers, and never replace existing content. A rare generated-ID collision returns retryable HTTP 409. Retry only when the JSON response contains `retryable: true`, using exponential backoff and at most three retries after the initial attempt. Never retry authentication, filename-validation, file-size, or History-recording failures, and upload multiple files sequentially unless the user explicitly requests otherwise. The application defines no upload rate limit, but agents must still respect upstream limits and HTTP responses. Return `viewUrl` to the user and optionally mention `agentUploadId` for search.

For an agent running inside this repository, the local helper auto-detects MIME, safely encodes names and keys, and prints only `viewUrl`. It is not available merely by visiting the deployed website; public agents should follow `/llms.txt`. Its four modes are:

```bash
# Automatic upload using the local basename:
FILES_BASE_URL=https://files.example.com FILES_API_KEY=… \
  ./scripts/upload.sh final-report.pdf

# Automatic upload with a different display filename:
./scripts/upload.sh final-report.pdf quarterly-report.pdf

# Advanced create at a requested path:
./scripts/upload.sh --key papers/quarterly-report.pdf final-report.pdf

# Advanced replacement using the exact previously returned key:
./scripts/upload.sh --overwrite papers/A-K7M9Q2DX_quarterly-report.pdf final-report.pdf
```

Advanced callers may choose a relative path with `PUT /api/objects/<requested-key>`. Keyed creates retain the existing rules: the server inserts `A-XXXXXXXX_` before the requested filename, the requested key is limited to 1,013 UTF-8 bytes, and it may contain no control characters or `..` segments. Deliberate replacement requires the exact previously returned agent-prefixed `key` plus `X-Allow-Overwrite: true`; overwrite keys may use all 1,024 bytes. The server HEAD-checks the object and conditionally replaces its current ETag, returning 404 for a missing target and retryable 409 when safe replacement cannot be guaranteed.

PDF, Markdown, TXT, and XML are first-class report formats; other types are also accepted. PDF is previewed inline, Markdown is rendered and sanitized, and TXT/XML use escaped plain-text previews. Text previews are capped at 2 MiB; larger files remain downloadable. Share the returned `viewUrl`—the human opens it after PIN login—and optionally mention `agentUploadId` for search.

A preferred agent prompt is:

> Upload the completed report here: `<url>`. Use the API credential available as `FILES_API_KEY`, follow `<url>/llms.txt`, do not invent a storage path, and return the `viewUrl`.

`AGENTS.md` remains the repository guidance for coding agents. There is intentionally no `AGENTS.txt`; deployed API discovery uses `/llms.txt` and `/openapi.json`.

## Security notes

- **Private bucket:** the app never exposes the bucket publicly. PDFs/images are handed to the browser via 5-minute presigned R2 URLs; Markdown, TXT, XML, and other text formats are proxied through the server (2 MiB preview cap).
- **PIN lockout:** login uses constant-time comparison, a fixed ~250 ms delay per attempt, and a global exponential lockout after 5 failures (429 + `retryAfterSeconds`).
- **Sessions:** stateless HMAC-signed cookie (`HttpOnly; Secure; SameSite=Strict`), 30-day expiry — no session store.
- **Upload API:** `Authorization: Bearer $API_KEY` on `/api/uploads` and `/api/objects/*`; the browser session cannot upload, and the API key cannot browse private files.
- **History:** `/history` and `GET /api/history` require the signed browser session; SQLite contains upload metadata, not object bodies.
- **TLS:** terminated by traefik; the container publishes no host ports and is reached only by traefik over its docker bridge network.

## Final step: make the bucket private

If the R2 bucket is currently public (public development URL or custom domain enabled), turn that off once this app is deployed — Cloudflare dashboard → R2 → your bucket → Settings → disable public access. Everything the UI needs works against a fully private bucket.
