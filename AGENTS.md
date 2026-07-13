# AGENTS.md — operational notes for s3-ui

Guidance for AI agents (and humans) working on or with this project.

## What this is

A minimal, view-only web UI for a private Cloudflare R2 bucket (`discord-storage`) holding research papers and reports, plus an **agent-native upload API**. Humans browse/view/download via the web UI after a username + 4-digit PIN login; AI agents upload programmatically with a bearer API key and share the returned `viewUrl` in chat.

## Architecture (decided — don't relitigate)

- **Stack:** Hono (Node) server + React SPA (Vite), npm workspaces (`server/`, `web/`), one Docker container, deployed on the owner's VPS behind traefik (traefik terminates TLS).
- **S3 client:** `aws4fetch` (NOT `@aws-sdk/client-s3` — the AWS SDK has known R2 breakage with default `x-amz-checksum-*` headers, and is ~10 MB vs ~6 KB). ListObjectsV2 XML parsed with `fast-xml-parser`; normalize the single-item-not-array quirk.
- **Bucket access:** bucket is/becomes **private**. PDFs/images are served to the browser via 5-minute presigned R2 URLs (`<img>`/`<iframe>` are CORS-exempt → zero bucket CORS config, zero VPS egress for big files). Markdown, TXT, XML, and other text are proxied through `GET /api/raw/<key>` (2 MiB preview cap) because SPA `fetch()` to R2 would need bucket CORS.
- **Auth (web):** stateless HMAC-signed session cookie (Hono signed cookies + `SESSION_SECRET`), 30-day expiry, `HttpOnly; Secure; SameSite=Strict`. PIN brute-force protection: constant-time compare, ~250 ms fixed delay per attempt, global exponential lockout after 5 failures.
- **Auth (agents):** `Authorization: Bearer $API_KEY` on `/api/uploads` and `/api/objects/*` only.
- **Bucket search:** bucket-wide fuzzy filename/path search uses a lazy in-memory index. The first authenticated search performs a no-delimiter ListObjectsV2 scan (1,000 objects/page); successful agent uploads update the active index immediately. A single unref'd in-process timer reconciles after 24 hours (+ jitter), with bounded retry backoff. Rebuilds are atomic and preserve uploads that complete while a scan is in flight. This assumes one running app container; revisit persistent/shared indexing before multiple replicas or around 100,000 objects.
- **Upload History:** successful agent creates and replacements are recorded prospectively in an append-only SQLite database. The default path is `./data/history.sqlite`; production sets `HISTORY_DB_PATH=/app/data/history.sqlite` on the named `s3-ui-data` volume. Events are retained indefinitely and existing R2 objects are not backfilled. R2 is the object source of truth and its write is not transactional with the subsequent History insert.
- **No** react-router, CSS/component/icon libraries, dotenv, or session stores. Keep it that way unless the owner says otherwise.

## API surface

| Endpoint | Auth | Purpose |
|---|---|---|
| `POST /api/auth/login` `{username, pin}` | — | Sets session cookie; 429 + `retryAfterSeconds` on lockout |
| `POST /api/auth/logout` · `GET /api/auth/session` | cookie | |
| `GET /api/list?prefix=&cursor=` | cookie | `{folders[], files[{key,size,lastModified}], cursor}` |
| `GET /api/search?q=&limit=` | cookie | Bucket-wide fuzzy search; query 1–200 chars, limit 1–100 (default 50) |
| `GET /api/history?cursor=&limit=` | cookie | Newest-first agent upload History; opaque keyset cursor, limit 1–100 (default 50) |
| `GET /api/presign?key=&disposition=inline\|attachment` | cookie | 5-min presigned URL |
| `GET /api/raw/<key…>` | cookie | Proxied text body, ≤2 MiB |
| `POST /api/uploads` | bearer | Preferred path-free streaming create → `201 {…, historyRecorded, historyWarning?}` |
| `PUT /api/objects/<key…>` | bearer | Streaming create/overwrite → `201 {…, historyRecorded, historyWarning?}` |
| `POST /api/objects/_index/rebuild` | bearer | Starts an asynchronous search-index reconciliation → `202 {status}` |
| `GET /api` | — | Public service manifest pointing to preferred upload and discovery resources |
| `GET /llms.txt` · `GET /openapi.json` | — | Public agent instructions and OpenAPI 3.1 contract |
| `GET /upload` | — | Public human-readable automated-upload guide |
| `GET /healthz` | — | Healthcheck |

## Uploading as an agent

Provision `FILES_BASE_URL=https://files.example.com` and `FILES_API_KEY=<secret>` through the agent platform's secure secret or environment mechanism. The key must never appear in a URL, published output, or the agent's returned answer. A suitable prompt is: “Upload the completed report here: `<url>`. Use the API credential available as `FILES_API_KEY`, follow `<url>/llms.txt`, do not invent a storage path, and return the `viewUrl`.”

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

For ordinary uploads, **do not choose or invent a bucket path**. `X-Filename` is required and must be one basename, not a path. Use plain ASCII when practical. Otherwise, encode the filename to UTF-8 bytes and percent-encode each non-ASCII or reserved byte exactly once (`résumé.pdf` → `r%C3%A9sum%C3%A9.pdf`); never encode an already encoded value again. The server decodes once and rejects malformed encoding, empty/dot names, slashes, backslashes, and controls. Filename failures include a stable `code` and corrective `hint`; this structured shape is not promised for every validation error. It stores the object as `agent-uploads/<UTC YYYY>/<UTC MM>/A-XXXXXXXX_<filename>` and returns `originalFilename` plus the actual key and link.

Every upload gets a server-generated `A-XXXXXXXX` ID (eight Crockford Base32 characters, 40 random bits). Automatic creates send `If-None-Match: *`, reject overwrite headers, and return retryable `409` on the extremely rare generated-key collision. Retry only a JSON response containing `retryable: true`, with exponential backoff and at most three retries after the initial attempt. Never retry authentication, filename-validation, or file-size failures; upload multiple files sequentially unless explicitly instructed otherwise. The application defines no upload rate limit, but upstream limits and HTTP responses still apply. `Content-Length` is required, uploads are capped at 100 MiB, and the final stored key is capped at 1,024 UTF-8 bytes.

Successful creates record `UPLOAD`; exact-key replacements record `OVERWRITE` with the existing upload ID. History contains filename, requested and stored keys, size, content type, and UTC completion time. Failed authentication, validation, R2 writes, and conflicts produce no event. If the object is stored but the SQLite insert fails, the upload still returns `201` with `historyRecorded: false` and `historyWarning: "Upload stored, but History could not be recorded."`; agents must not retry that upload. Humans inspect events through the authenticated `/history` tab or `GET /api/history`.

Agents running inside this repository may use `./scripts/upload.sh <local-file>` for an automatic upload with its basename, or `./scripts/upload.sh <local-file> <display-filename>` to supply another basename. Advanced modes are `./scripts/upload.sh --key <requested-key> <local-file>` and `./scripts/upload.sh --overwrite <exact-agent-prefixed-key> <local-file>`. It safely encodes names/segments, auto-detects MIME, and prints only `viewUrl`. Agents that only know the deployed website do not have this local script and should follow `/llms.txt` directly.

The existing `PUT /api/objects/<key>` remains the advanced placement API. Keyed creates insert the generated ID before the requested filename, allow requested keys up to 1,013 UTF-8 bytes, and require relative keys without controls or `..` segments. Replacement requires `X-Allow-Overwrite: true` and the exact previously returned prefixed key. The server HEAD-verifies its current ETag and sends `If-Match`; missing targets return `404`, while missing ETags or concurrent changes return retryable `409`.

PDF, Markdown, TXT, and XML are first-class formats; other types remain accepted. PDF uses inline presigning, Markdown renders sanitized HTML, and TXT/XML render as escaped plain text. Proxied text preview is limited to 2 MiB; larger objects remain downloadable. Agents should return `viewUrl` and may mention `agentUploadId` for search. Humans must log in to open the private link.

The public `/api` manifest points to the preferred endpoint and discovery resources. `/llms.txt` leads with path-free POST instructions, `/openapi.json` is the full contract, and `/upload` is the public readable guide; the initial HTML, response `Link` headers, login, and authenticated headers expose discovery. Do not add `AGENTS.txt`; this `AGENTS.md` is repository guidance, not the deployed discovery surface.

## Development

- `npm install` at root (workspaces). `npm run dev` runs tsx watch (`:8787`) + Vite (`:5173`, proxies `/api`).
- Server env comes from `.env` at repo root (see `.env.example`); tsx dev script loads it via `--env-file-if-exists`. **Never commit `.env`.**
- `HISTORY_DB_PATH` defaults to `./data/history.sqlite`. The local `data/` directory is ignored; Docker Compose uses `/app/data/history.sqlite` on the persistent `s3-ui-data` volume. Back up that volume separately at the VPS level.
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
