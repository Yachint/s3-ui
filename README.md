# s3-ui

A minimal, view-only web UI for a private Cloudflare R2 bucket, plus an **agent-native upload API**. Humans log in with a username + 4-digit PIN to browse, preview, and download files. AI agents can discover the public upload contract, upload programmatically with a bearer API key, and get back a shareable `viewUrl`.

- **Server:** Hono on Node (single esbuild bundle, no runtime `node_modules`), talks to R2 via `aws4fetch`
- **Web:** React SPA (Vite), no router/CSS/component libraries
- **Deploy:** one Docker container behind traefik (traefik terminates TLS)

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

The container serves the SPA and API on port 8080 (no published ports — traefik proxies to it directly) and has a `/healthz` healthcheck baked in.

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
| `PORT` | Server port (compose sets `8080`; local default `8787`) |

## Uploading as an agent

Provision these variables in the agent's secret environment:

```text
FILES_BASE_URL=https://files.example.com
FILES_API_KEY=<secret>
```

The deployed service publishes unauthenticated discovery resources at `/llms.txt`, `/openapi.json`, and `/upload`. The API key must never be placed in a URL or published output.

Create an object with `PUT /api/objects/<requested-key>`. The server generates a 40-bit Crockford Base32 ID and inserts it before the filename:

```text
requested: papers/final-report.pdf
stored:    papers/A-K7M9Q2DX_final-report.pdf
```

`Content-Length` is required (curl supplies it for `--data-binary`), and uploads may be at most 100 MiB. Requested keys must be relative, end in a filename, and contain no control characters or `..` path segments. R2's stored-key limit is 1,024 UTF-8 bytes, so create requests are limited to 1,013 bytes after reserving the generated 11-byte `A-XXXXXXXX_` prefix.

```bash
curl --globoff -sS -X PUT "$FILES_BASE_URL/api/objects/papers/final-report.pdf" \
  -H "Authorization: Bearer $FILES_API_KEY" \
  -H "Content-Type: application/pdf" \
  --data-binary @final-report.pdf
# → {"agentUploadId":"A-K7M9Q2DX","requestedKey":"papers/final-report.pdf",
#    "key":"papers/A-K7M9Q2DX_final-report.pdf","size":…,"contentType":"application/pdf",
#    "viewUrl":"…/view/papers/A-K7M9Q2DX_final-report.pdf"}
```

New uploads use an atomic create-only R2 request and never overwrite an existing object. A rare generated-ID collision returns retryable HTTP 409. Deliberate replacement requires the exact previously returned agent-prefixed `key` plus `X-Allow-Overwrite: true`; overwrite keys may use the full 1,024 UTF-8 bytes. Before replacement, the server HEAD-checks that exact object and reads its current ETag. A nonexistent key returns 404 without uploading, and an object without an ETag is refused with 409. The replacement PUT uses `If-Match` with the observed ETag, so a concurrent change or deletion returns a retryable 409 rather than overwriting newer state.

The helper safely encodes each key segment, auto-detects MIME, and prints only `viewUrl`:

```bash
FILES_BASE_URL=https://files.example.com FILES_API_KEY=… \
  ./scripts/upload.sh final-report.pdf papers/final-report.pdf

# Deliberately replace an earlier agent upload:
./scripts/upload.sh --overwrite final-report.pdf \
  papers/A-K7M9Q2DX_final-report.pdf
```

PDF, Markdown, TXT, and XML are first-class report formats; other types are also accepted. PDF is previewed inline, Markdown is rendered and sanitized, and TXT/XML use escaped plain-text previews. Text previews are capped at 2 MiB; larger files remain downloadable. Share the returned `viewUrl`—the human opens it after PIN login—and optionally mention `agentUploadId` for search.

A preferred agent prompt is:

> Upload the completed report here: `<url>`. Use the API credential available as `FILES_API_KEY`, follow `<url>/llms.txt`, and return the `viewUrl`.

`AGENTS.md` remains the repository guidance for coding agents. There is intentionally no `AGENTS.txt`; deployed API discovery uses `/llms.txt` and `/openapi.json`.

## Security notes

- **Private bucket:** the app never exposes the bucket publicly. PDFs/images are handed to the browser via 5-minute presigned R2 URLs; Markdown, TXT, XML, and other text formats are proxied through the server (2 MiB preview cap).
- **PIN lockout:** login uses constant-time comparison, a fixed ~250 ms delay per attempt, and a global exponential lockout after 5 failures (429 + `retryAfterSeconds`).
- **Sessions:** stateless HMAC-signed cookie (`HttpOnly; Secure; SameSite=Strict`), 30-day expiry — no session store.
- **Upload API:** `Authorization: Bearer $API_KEY` on `/api/objects/*` only; the browser session cannot upload, the API key cannot browse.
- **TLS:** terminated by traefik; the container publishes no host ports and is reached only by traefik over its docker bridge network.

## Final step: make the bucket private

If the R2 bucket is currently public (public development URL or custom domain enabled), turn that off once this app is deployed — Cloudflare dashboard → R2 → your bucket → Settings → disable public access. Everything the UI needs works against a fully private bucket.
