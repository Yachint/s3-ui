# AGENTS.md — operational notes for s3-ui

Guidance for AI agents (and humans) working on or with this project.

## What this is

A minimal, view-only web UI for a private Cloudflare R2 bucket (`discord-storage`) holding research papers and reports, plus an **agent-native upload API**. Humans browse/view/download via the web UI after a username + 4-digit PIN login; AI agents upload programmatically with a bearer API key and share the returned `viewUrl` in chat.

## Architecture (decided — don't relitigate)

- **Stack:** Hono (Node) server + React SPA (Vite), npm workspaces (`server/`, `web/`), one Docker container, deployed on the owner's VPS behind traefik (traefik terminates TLS).
- **S3 client:** `aws4fetch` (NOT `@aws-sdk/client-s3` — the AWS SDK has known R2 breakage with default `x-amz-checksum-*` headers, and is ~10 MB vs ~6 KB). ListObjectsV2 XML parsed with `fast-xml-parser`; normalize the single-item-not-array quirk.
- **Bucket access:** bucket is/becomes **private**. PDFs/images are served to the browser via 5-minute presigned R2 URLs (`<img>`/`<iframe>` are CORS-exempt → zero bucket CORS config, zero VPS egress for big files). Markdown/text is proxied through `GET /api/raw/<key>` (2 MB cap) because SPA `fetch()` to R2 would need bucket CORS.
- **Auth (web):** stateless HMAC-signed session cookie (Hono signed cookies + `SESSION_SECRET`), 30-day expiry, `HttpOnly; Secure; SameSite=Strict`. PIN brute-force protection: constant-time compare, ~250 ms fixed delay per attempt, global exponential lockout after 5 failures.
- **Auth (agents):** `Authorization: Bearer $API_KEY` on `/api/objects/*` only.
- **Bucket search:** bucket-wide fuzzy filename/path search uses a lazy in-memory index. The first authenticated search performs a no-delimiter ListObjectsV2 scan (1,000 objects/page); successful agent uploads update the active index immediately. A single unref'd in-process timer reconciles after 24 hours (+ jitter), with bounded retry backoff. Rebuilds are atomic and preserve uploads that complete while a scan is in flight. This assumes one running app container; revisit persistent/shared indexing before multiple replicas or around 100,000 objects.
- **No** react-router, CSS/component/icon libraries, dotenv, or session stores. Keep it that way unless the owner says otherwise.

## API surface

| Endpoint | Auth | Purpose |
|---|---|---|
| `POST /api/auth/login` `{username, pin}` | — | Sets session cookie; 429 + `retryAfterSeconds` on lockout |
| `POST /api/auth/logout` · `GET /api/auth/session` | cookie | |
| `GET /api/list?prefix=&cursor=` | cookie | `{folders[], files[{key,size,lastModified}], cursor}` |
| `GET /api/search?q=&limit=` | cookie | Bucket-wide fuzzy search; query 1–200 chars, limit 1–100 (default 50) |
| `GET /api/presign?key=&disposition=inline\|attachment` | cookie | 5-min presigned URL |
| `GET /api/raw/<key…>` | cookie | Proxied text/markdown body, ≤2 MB |
| `PUT /api/objects/<key…>` | bearer | Streaming upload → `201 {key, size, viewUrl}` |
| `POST /api/objects/_index/rebuild` | bearer | Starts an asynchronous search-index reconciliation → `202 {status}` |
| `GET /healthz` | — | Healthcheck |

## Uploading as an agent

```bash
curl -sS -X PUT "$FILES_BASE_URL/api/objects/papers/foo.pdf" \
  -H "Authorization: Bearer $FILES_API_KEY" \
  -H "Content-Type: application/pdf" \
  --data-binary @foo.pdf
# → {"key":"papers/foo.pdf","size":…,"viewUrl":"…/view/papers/foo.pdf"}
```

Or `./scripts/upload.sh <local-file> <bucket-key>` (auto-detects MIME, prints the viewUrl). Share the `viewUrl` — the human opens it after PIN login. Keys must not start with `/` or contain `..`; `Content-Length` is required (no chunked bodies — R2 rejects them).

## Development

- `npm install` at root (workspaces). `npm run dev` runs tsx watch (`:8787`) + Vite (`:5173`, proxies `/api`).
- Server env comes from `.env` at repo root (see `.env.example`); tsx dev script loads it via `--env-file-if-exists`. **Never commit `.env`.**
- Dev/testing runs against the **real bucket** (no minio) — R2 quirks are the risk being tested. Don't delete or overwrite existing objects when testing; upload test files under `test/` prefix and note them in MEMORY.md.
- Production build: `npm run build` → `web/dist` static files + esbuild-bundled `server/dist/server.js` (no runtime node_modules).
- Docker is NOT installed on the dev Mac. Image builds happen on the VPS: `git pull && docker compose up -d --build`.

## Design system (web UI)

- System font stack for UI chrome; **monospace (`ui-monospace`) exclusively for machine-territory**: object keys, breadcrumb paths, sizes, dates, PIN boxes.
- Palette via CSS variables on `:root` / `[data-theme="dark"]`. Light: bg `#F7F7F4`, surface `#FFFFFF`, ink `#1A1D1F`, border `#E3E3DE`, accent petrol `#17706A`. Dark: bg `#141719`, surface `#1D2124`, ink `#E7E5E0`, border `#2B3033`, accent `#58C2B8`.
- Theme: `localStorage.theme ∈ light|dark|absent(=system)`, pre-paint inline script in `index.html` head, toggle cycles system→light→dark.
- Signature element: file icons are typeset extension badges (document SVG with `PDF`/`MD`/`PNG` in mono inside). No icon libraries, no animations, hairline dividers.

## Process conventions

- Implementation is delegated in waves to GPT-5.6 Luna builder subagents with **non-overlapping file ownership**, each gated by a GPT-5.6 Terra verifier before dependent waves start.
- Record every meaningful change in `MEMORY.md` (project changelog) as you make it.
- The approved plan lives at `~/.claude/plans/i-want-to-build-sorted-hare.md`.
