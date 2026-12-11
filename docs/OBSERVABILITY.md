# Local monitoring

The local monitoring stack is optional. Start Redis, Prometheus, Grafana, and
Jaeger with Docker Compose:

```sh
docker-compose up -d redis prometheus grafana jaeger
```

Run the app with Redis and OTLP tracing enabled. The monitor containers scrape
the host backend, so bind the development server to all local interfaces:

```sh
HOST=0.0.0.0 \
REDIS_URL=redis://127.0.0.1:6379/0 \
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 \
npm run dev
```

- Prometheus: `http://127.0.0.1:9090`
- Grafana: `http://127.0.0.1:3001` (anonymous local viewer)
- Jaeger traces: `http://127.0.0.1:16686`
- Backend metrics: `http://127.0.0.1:3000/metrics`

Grafana provisions the `DuoBoard Backend` dashboard automatically. It includes
HTTP request/error rates and latency quantiles; WebSocket activity and
reconnections; accepted/rejected board operations; synchronization latency;
SQLite query latency/failures; Redis hits, misses, invalidations, and fallback
events; and backend CPU and memory. Prometheus stores seven days of local
metrics. Redis and dashboard data use local Docker volumes.
Process CPU time and resident memory are sampled with `psutil` into
`duoboard_process_cpu_seconds_total` and
`duoboard_process_resident_memory_bytes`, including on macOS where the default
Prometheus process collector does not expose those metrics.

The backend emits one JSON object per log record. Request IDs are returned as
`X-Request-ID` and included in request logs; board and operation IDs are
included where available. Tokens and token hashes are not included in logs.
Set `LOG_LEVEL=DEBUG` to include successful SQLite and cache operations.

OpenTelemetry spans cover HTTP requests, WebSocket joins and board events,
SQLite queries, and Redis operations. Spans are exported to Jaeger when the
OTLP endpoint is configured; otherwise they remain local and are not exported.
Set `SENTRY_DSN` to forward captured exceptions to Sentry. Without a DSN,
unhandled exceptions are fingerprinted,
grouped, and retained in SQLite's `ExceptionEvent` table with stack traces and
request context.

Prometheus can be inspected without Grafana using `curl
http://127.0.0.1:3000/metrics`. Redis is an optional cache: if it is stopped,
board reads fall back to SQLite and cache failures/fallbacks remain visible in
logs and metrics.

To stop the local stack:

```sh
docker-compose down
```

Prometheus and Grafana volumes may be removed explicitly with
`docker-compose down --volumes`. Redis is configured without persistence.
