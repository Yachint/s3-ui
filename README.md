# s3-ui

A minimal, view-only web UI for a private Cloudflare R2 bucket, plus an **agent-native upload API**. Humans log in with a username + 4-digit PIN to browse, view (PDF / markdown / images), and download files. AI agents upload programmatically with a bearer API key and get back a shareable `viewUrl`.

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

Prerequisites: Docker with an external `traefik` network and a traefik instance doing TLS.

1. Clone the repo on the VPS and create `.env` (see table below). **Never commit `.env`.**
2. Edit `docker-compose.yml`: set your domain in the ``Host(`files.example.com`)`` rule and make the `entrypoints` / `certresolver` names match your traefik config.
3. ```bash
   docker compose up -d --build
   ```

The container serves the SPA and API on port 8080 (traefik network only, no published ports) and has a `/healthz` healthcheck baked in.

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

`PUT /api/objects/<key>` with a bearer key. `Content-Length` is required (no chunked bodies — R2 rejects them); keys must not start with `/` or contain `..`.

```bash
curl -sS -X PUT "$FILES_BASE_URL/api/objects/papers/foo.pdf" \
  -H "Authorization: Bearer $FILES_API_KEY" \
  -H "Content-Type: application/pdf" \
  --data-binary @foo.pdf
# → {"key":"papers/foo.pdf","size":…,"viewUrl":"…/view/papers/foo.pdf"}
```

Or use the helper (auto-detects MIME, prints the `viewUrl`):

```bash
FILES_BASE_URL=https://files.example.com FILES_API_KEY=… \
  ./scripts/upload.sh foo.pdf papers/foo.pdf
```

Share the `viewUrl` — the human opens it after PIN login.

## Security notes

- **Private bucket:** the app never exposes the bucket publicly. PDFs/images are handed to the browser via 5-minute presigned R2 URLs; markdown/text is proxied through the server (2 MB cap).
- **PIN lockout:** login uses constant-time comparison, a fixed ~250 ms delay per attempt, and a global exponential lockout after 5 failures (429 + `retryAfterSeconds`).
- **Sessions:** stateless HMAC-signed cookie (`HttpOnly; Secure; SameSite=Strict`), 30-day expiry — no session store.
- **Upload API:** `Authorization: Bearer $API_KEY` on `/api/objects/*` only; the browser session cannot upload, the API key cannot browse.
- **TLS:** terminated by traefik; the container is reachable only over the internal traefik network.

## Final step: make the bucket private

If the R2 bucket is currently public (public development URL or custom domain enabled), turn that off once this app is deployed — Cloudflare dashboard → R2 → your bucket → Settings → disable public access. Everything the UI needs works against a fully private bucket.
