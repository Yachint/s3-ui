# AGENTS.md — operational notes for s3-ui

Guidance for AI agents (and humans) working on or with this project.

## What this is

A minimal, view-only web UI for a private Cloudflare R2 bucket (`discord-storage`) holding research papers and reports, plus an **agent-native upload API**. Humans browse/view/download via the web UI after a username + 4-digit PIN login; AI agents upload programmatically with a bearer API key and share the returned `viewUrl` in chat.

## Architecture (decided — don't relitigate)

- **Stack:** Hono (Node) server + React SPA (Vite), npm workspaces (`server/`, `web/`), one Docker container, deployed on the owner's VPS behind traefik (traefik terminates TLS).
- **S3 client:** `aws4fetch` (NOT `@aws-sdk/client-s3` — the AWS SDK has known R2 breakage with default `x-amz-checksum-*` headers, and is ~10 MB vs ~6 KB). ListObjectsV2 XML parsed with `fast-xml-parser`; normalize the single-item-not-array quirk.
- **Bucket access:** bucket is/becomes **private**. PDFs/images are served to the browser via 5-minute presigned R2 URLs (`<img>`/`<iframe>` are CORS-exempt → zero bucket CORS config, zero VPS egress for big files). Markdown, TXT, XML, and other text are proxied through `GET /api/raw/<key>` (2 MiB preview cap) because SPA `fetch()` to R2 would need bucket CORS.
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
| `GET /api/raw/<key…>` | cookie | Proxied text body, ≤2 MiB |
| `PUT /api/objects/<key…>` | bearer | Streaming create/overwrite → `201 {agentUploadId, requestedKey, key, size, contentType, viewUrl}` |
| `POST /api/objects/_index/rebuild` | bearer | Starts an asynchronous search-index reconciliation → `202 {status}` |
| `GET /llms.txt` · `GET /openapi.json` | — | Public agent instructions and OpenAPI 3.1 contract |
| `GET /upload` | — | Public human-readable automated-upload guide |
| `GET /healthz` | — | Healthcheck |

## Uploading as an agent

Provision `FILES_BASE_URL=https://files.example.com` and `FILES_API_KEY=<secret>` in the agent environment. The key must never appear in a URL or published output. A suitable prompt is: “Upload the completed report here: `<url>`. Use the API credential available as `FILES_API_KEY`, follow `<url>/llms.txt`, and return the `viewUrl`.”

```bash
curl --globoff -sS -X PUT "$FILES_BASE_URL/api/objects/papers/final-report.pdf" \
  -H "Authorization: Bearer $FILES_API_KEY" \
  -H "Content-Type: application/pdf" \
  --data-binary @final-report.pdf
# → {"agentUploadId":"A-K7M9Q2DX","requestedKey":"papers/final-report.pdf",
#    "key":"papers/A-K7M9Q2DX_final-report.pdf","size":…,"contentType":"application/pdf",
#    "viewUrl":"…/view/papers/A-K7M9Q2DX_final-report.pdf"}
```

Every ordinary upload gets a server-generated `A-XXXXXXXX` ID (eight Crockford Base32 characters, 40 random bits) inserted immediately before the filename. Creates send `If-None-Match: *`; a generated-key collision returns retryable `409` and never replaces content. Deliberate replacement is allowed only by sending `X-Allow-Overwrite: true` to the exact previously returned key, which must already have a valid agent prefix. The overwrite preserves `agentUploadId` and does not generate another prefix. The server first HEAD-verifies that exact actual key and requires its current ETag: nonexistent objects return `404` without a PUT, and an existing object without an ETag returns `409`. The replacement PUT sends `If-Match` with that ETag; a concurrent modification or deletion returns retryable `409`, preventing a stale overwrite.

`Content-Length` is required and uploads are capped at 100 MiB. Requested create keys may be at most 1,013 UTF-8 bytes because the stored key gains the 11-byte prefix; exact overwrite keys may be at most R2's 1,024-byte limit. Keys must be relative, end in a filename, and contain no control characters or `..` path segments.

Use `./scripts/upload.sh <local-file> <requested-key>` for creates or `./scripts/upload.sh --overwrite <local-file> <exact-agent-prefixed-key>` for deliberate replacement. It safely encodes path segments, auto-detects MIME, and prints only `viewUrl`.

PDF, Markdown, TXT, and XML are first-class formats; other types remain accepted. PDF uses inline presigning, Markdown renders sanitized HTML, and TXT/XML render as escaped plain text. Proxied text preview is limited to 2 MiB; larger objects remain downloadable. Agents should return `viewUrl` and may mention `agentUploadId` for search. Humans must log in to open the private link.

The deployed discovery contract is `/llms.txt` plus `/openapi.json`, with `/upload` as the public readable guide and a link from login. Do not add `AGENTS.txt`; this `AGENTS.md` is repository guidance, not the deployed discovery surface.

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
