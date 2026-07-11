# MEMORY.md — project changelog

Running record of changes made to s3-ui. Newest entries at the top. Every meaningful change gets an entry: date, who (builder/session), what, and anything the next contributor must know.

## 2026-07-11

- **B2 — Web UI** (Sonnet 5 builder, verified PASS by Opus 4.8 after one fix round): complete SPA under `web/src/` — hand-rolled router (`/login`, `/b/<prefix>`, `/view/<key>`, per-segment URI encoding), fetch wrapper with 401→login redirect (auth endpoints exempted — fix for a HIGH defect where a wrong PIN corrupted the `?next=` param), theme system (pre-paint script in `index.html`, system/light/dark cycle, both palettes as CSS vars), Login with 4 auto-advancing PIN boxes + 429 countdown, Browse (breadcrumb mono path, typeset-extension badge icons, humanized sizes/dates, load-more), Viewer (pdf→iframe presign, images→img presign, md→marked+DOMPurify, text→pre via /api/raw, 413 fallback, download). New `--tint-image` token for image badges. tsc + vite build clean; css 5.76 kB, js 74.9 kB gzipped.
- **Docs**: Added `AGENTS.md` (operational notes: architecture decisions, API surface, agent upload instructions, design tokens, process conventions), `CLAUDE.md` (pointer to AGENTS.md), and this `MEMORY.md` changelog. (main session)
- **B0 — Scaffold** (Sonnet 5 builder, commit `a1ed917`): npm workspaces (`server/`, `web/`); Hono stub server with `GET /healthz` on `:8787`; Vite React stub on `:5173` proxying `/api` and `/healthz` to the server; strict tsconfigs (NodeNext for server, bundler for web); `.env.example`, `.gitignore`; root scripts `dev`/`build`. Verified: install clean, healthz via both ports, web+server production builds succeed. Versions: hono 4.12.29, react 18.3.1, vite 6.4.3.
- **Plan approved**: Hono + React SPA, private bucket, presign-for-embeds/proxy-for-text previews, PIN auth with brute-force lockout, bearer-key agent upload API in v1. Full plan: `~/.claude/plans/i-want-to-build-sorted-hare.md`.
