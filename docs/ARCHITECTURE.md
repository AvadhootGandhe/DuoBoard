# Architecture

## Runtime shape

The npm workspaces contain the React/Vite browser client and TypeScript shared
package. The Python application in `apps/django` provides HTTP endpoints and
WebSockets through Django Channels. Local development starts Daphne directly
with `duoboard.asgi:application`; Django's `manage.py runserver` is HTTP-only.
Vite proxies `/api` and `/ws` to Django. The browser sends strict schema-
validated actions over native WebSockets. Django assigns
participant identity and operation order, updates the room document, and
broadcasts canonical operations to the room. Room documents and participant
token hashes are held in process-memory SQLite; raw tokens are only returned
to the participant and disappear with the process.

The web client uses a canvas for drawing and a separate React state surface for
toolbar and connection UI. Local storage is validated before use and supports
recovery; server snapshots are authoritative when a participant joins or
reconnects. Participant tokens live in per-tab session storage.

## Trade-offs

- **React, Vite, Tailwind, Zustand, and React Router:** familiar browser tools
  keep the interface small and allow the drawing surface to remain independent
  of component rendering.
- **Django and Channels:** Django handles HTTP and database integration, while
  Channels provides asynchronous WebSocket consumers. Daphne supplies the ASGI
  development server.
- **SQLite with an in-memory Channels layer:** SQLite holds room snapshots
  and participant token hashes only for the lifetime of the process. The in-memory channel
  layer and room coordination are single-process; multi-process operation
  requires a shared channel layer and coordinated room state.
- **Server-ordered operations instead of a CRDT:** the server is the authority
  for identity and sequence numbers, reducing conflict complexity for two
  participants.
- **Participant-scoped undo/redo:** one person cannot remove another person's
  work by undoing.
- **Shared world coordinates:** independent camera transforms preserve shape
  proportions across different viewport sizes.
- **Offline drawing with an operation outbox:** after a successful join, strokes
  created while offline are saved locally and replayed as complete operations
  after reconnection. They are not broadcast speculatively.

## Persistence and local runtime

SQLite stores ephemeral room state and token hashes instead of bearer tokens.
All state is lost when the backend restarts. Local
development runs the Django application from `apps/django`, applies migrations,
then serves its ASGI application with Daphne alongside Vite through
`npm run dev`. Hosts use `127.0.0.1`; Vite proxies to
`http://127.0.0.1:3000` by default. Set `DUOBOARD_BACKEND_URL` to change the
proxy target.

Accepted drawing, erasing, shape, clear, undo, and redo actions use transient
room state for live collaboration. The backend does not expose a
user-visible version-history or board-restoration feature.

SQLite remains authoritative. Redis caches versioned room snapshots with a
configurable TTL (`CACHE_TTL_SECONDS`). A lightweight SQLite version check
prevents selecting a stale cache entry after a committed update. Redis errors
are logged and counted, and reads fall back to SQLite. Cache invalidation is
scheduled after successful database commits.

The optional `docker-compose.yml` runs Redis, Prometheus, Grafana, and Jaeger.
JSON request/WebSocket logs carry correlation IDs; OpenTelemetry spans cover
HTTP, WebSocket, SQLite, and Redis activity. `/metrics` exposes application
and process metrics; local exception groups are held in process-memory SQLite unless a
`SENTRY_DSN` is configured. See [OBSERVABILITY.md](./OBSERVABILITY.md) and
[CACHE_BENCHMARKING.md](./CACHE_BENCHMARKING.md) for running the stack and
repeating the cache benchmark.

## Checks

`npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` cover the
JavaScript workspaces. Django verification uses Python 3.12 and
`apps/django/requirements.txt`, followed by `python manage.py check`,
`python manage.py test`, and `python manage.py migrate --noinput` from
`apps/django`. Playwright coverage requires its browser binaries.
