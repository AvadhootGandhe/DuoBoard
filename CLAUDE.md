# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

DuoBoard: a real-time two-person whiteboard. React/Vite client (`apps/web`) talks to a Django + Channels backend (`apps/django`) over HTTP (`/api`) and native WebSockets (`/ws`). The drawing model, geometry, limits and wire protocol live in a shared TypeScript package (`packages/shared`). Supabase accounts are optional and never gate board access.

## Commands

Setup: Node >=22.12, npm 11, Python 3.12.

```sh
npm ci
python3 -m venv .venv && source .venv/bin/activate
python -m pip install -r apps/django/requirements.txt
npm run dev          # builds shared+web, runs Django migrations, starts Vite (:5173) and Daphne (:3000)
```

```sh
npm run typecheck
npm run lint
npm test             # builds @duoboard/shared first, then vitest in each workspace
npm run build
npm run test:e2e     # Playwright; needs `npx playwright install` once

# single JS test
npx vitest run packages/shared/src/protocol.test.ts
npx vitest run -t "name" --root apps/web

# Django (from apps/django)
python manage.py check
python manage.py test
python manage.py test duoboard.tests.SomeTestCase.test_name
```

`npm run dev` loads `.env` (Supabase `VITE_*` vars) via `scripts/dev.mjs`. Optional Redis/Prometheus/Grafana/Jaeger: `docker compose up -d redis prometheus grafana jaeger`.

## Architecture

- **Server-ordered operations, no CRDT.** The browser sends schema-validated actions over WebSocket; Django (`consumers.py`, `state.py`, `protocol.py`) assigns participant identity and sequence numbers, applies them to the room document, and broadcasts canonical operations. Undo/redo is participant-scoped.
- **Protocol is defined twice**: `packages/shared/src/protocol.ts` (TypeScript) and `apps/django/duoboard/protocol.py` (Python validation). Changes to message shapes or limits (`limits.ts`) must be mirrored on both sides.
- **Persistence is ephemeral by design.** Room snapshots and hashed participant tokens live in in-memory SQLite and vanish on backend restart (see `models.py`, `settings.py`). Redis (`cache.py`) is only a versioned snapshot cache; SQLite stays authoritative, and Redis failures fall back to SQLite. The in-memory Channels layer means single-process only — don't assume horizontal scaling.
- **Client**: canvas drawing is kept separate from React/Zustand UI state (`apps/web/src/board/`). Local storage is validated before use; after join, offline strokes go into an outbox and are replayed as complete operations on reconnect (`realtimeSocket.ts`, `localDocument.ts`). Participant tokens are in per-tab sessionStorage. Server snapshots win on join/reconnect.
- **Observability** (`observability.py`, `middleware.py`): JSON logs with correlation IDs, OpenTelemetry spans, `/metrics`, optional Sentry. See `docs/OBSERVABILITY.md`.
- **Deployment**: frontend on Vercel (`vercel.json`), Django on Render (`docs/DEPLOY_RENDER.md`, `Dockerfile`).
- `apps/server` (Node/Express-style server with its own SQLite store) is not in the npm workspaces and is not part of `npm run dev`/`typecheck`/`test`; the Django app is the live backend.

More detail: `docs/ARCHITECTURE.md`, `docs/PRD.md`.
