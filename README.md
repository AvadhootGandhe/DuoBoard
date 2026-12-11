# DuoBoard

> A shared canvas for ideas that are easier to draw.

DuoBoard is a lightweight, real-time whiteboard for two people. Create a board,
share its link, and start sketching together—no account is needed to join.

## What you can do

- **Collaborate live:** see strokes, presence, and cursors update as you work.
- **Get drawing quickly:** use the pencil, eraser, line, rectangle, and circle
  tools, with adjustable colors and widths.
- **Stay in control:** undo and redo your own work without affecting
  other participants' changes.
- **Recover smoothly:** after joining, completed strokes are queued during
  disconnects and synced after reconnecting.
- **Join without friction:** share a board link or code; each board supports
  two participants.
- **Sign in if you want:** optional Supabase accounts use a username and email.
  Accounts are not required to create or join boards.

## How it works

```mermaid
flowchart LR
  A[Browser · React and Vite] -->|HTTP API| B[Django and Channels]
  A <-->|WebSocket · live board events| B
  B --> C[(SQLite · ephemeral room state)]
  B -. optional cache .-> D[(Redis)]
  A -. optional accounts .-> E[Supabase Auth]
```

The backend validates operations and orders changes before broadcasting them.
Board snapshots and hashed participant tokens are stored in process-memory
SQLite, so they disappear when the backend restarts. Redis is an optional
cache; process-memory SQLite remains authoritative for the current instance.

## Built with

| Area | Technologies |
| --- | --- |
| Web | React, TypeScript, Vite, Tailwind CSS |
| Realtime API | Django, Django Channels, Daphne |
| Shared drawing model | TypeScript workspace package |
| Persistence | In-memory SQLite; optional Redis cache |
| Optional accounts | Supabase Auth and a row-level-secured profile table |
| Observability | Prometheus, Grafana, OpenTelemetry, optional Sentry |

## Run locally

### Requirements

- Node.js 22.12 or newer and npm 11
- Python 3.12

### Install and start

From the repository root:

```sh
npm ci
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r apps/django/requirements.txt
npm run dev
```

The development runner builds the web and shared workspaces, applies Django
migrations, then starts Vite and Daphne:

- Web app: <http://127.0.0.1:5173>
- Django API and WebSockets: <http://127.0.0.1:3000>

The local Vite proxy forwards `/api` and `/ws` to Django. Redis is optional;
the backend falls back to in-memory SQLite when the cache is unavailable.

### Optional Supabase accounts

Copy `.example.env` to `.env`, then set these Supabase values:

```sh
cp .example.env .env
```

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-public-anon-or-publishable-key
```

Then run [`supabase/profiles.sql`](./supabase/profiles.sql) in the Supabase SQL
Editor and add `http://127.0.0.1:5173` to the project's allowed auth redirect
URLs. Never expose a Supabase `service_role` key in the browser or a `VITE_`
variable.

### Optional monitoring stack

Start the local Redis, Prometheus, Grafana, and Jaeger services with:

```sh
docker compose up -d redis prometheus grafana jaeger
```

Grafana is at <http://127.0.0.1:3001>; Jaeger is at
<http://127.0.0.1:16686>. See [Observability](./docs/OBSERVABILITY.md) for
configuration and dashboards.

## Deploy

The deployment guide hosts the frontend on Vercel and the Django HTTP/WebSocket
backend on Render:

**[Deployment guide: Vercel + Render](./docs/DEPLOY_RENDER.md)**

SQLite is always configured as in-memory storage and is not written to a
persistent disk. Board state disappears when the backend restarts or its
instance is replaced. Do not scale horizontally without shared realtime
coordination.

## Checks

```sh
npm run typecheck
npm test
npm run build
cd apps/django
python manage.py check
python manage.py test
```

Playwright end-to-end tests are available with `npm run test:e2e`; install the
browser binaries first with `npx playwright install`.

## Project layout

```text
apps/
  web/                 React application and whiteboard client
  django/              Django HTTP API, WebSockets, and in-memory SQLite state
packages/
  shared/              Shared drawing model, geometry, and protocol
supabase/               Optional account profile schema
docs/                   Architecture, observability, and deployment guides
```

## Notes on access and scale

- Board links are invitations, not private workspaces. Anyone with a valid
  board link can attempt to join while a participant seat is available.
- Supabase accounts are optional and do not gate board access.
- The current backend is designed for one process. Board state is ephemeral;
  do not scale horizontally without adding shared realtime coordination.
