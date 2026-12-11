import contextvars
import hashlib
import json
import logging
import os
import re
import time
import traceback
import uuid
from contextlib import contextmanager
from functools import wraps

from django.conf import settings
from django.db import connection
from django.http import HttpResponse
from django.db import transaction
from django.db.models import F
from django.utils.deprecation import MiddlewareMixin
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Gauge, Histogram, generate_latest
import psutil


request_id_var = contextvars.ContextVar("request_id", default=None)
board_id_var = contextvars.ContextVar("board_id", default=None)
operation_id_var = contextvars.ContextVar("operation_id", default=None)
logger = logging.getLogger("duoboard")

HTTP_REQUESTS = Counter("duoboard_http_requests_total", "HTTP requests", ("method", "status"))
HTTP_LATENCY = Histogram("duoboard_http_request_duration_seconds", "HTTP request duration")
ACTIVE_WEBSOCKETS = Gauge("duoboard_websocket_connections", "Active WebSocket connections")
WS_FAILURES = Counter("duoboard_websocket_connection_failures_total", "Failed WebSocket connections")
WS_DISCONNECTS = Counter("duoboard_websocket_disconnections_total", "WebSocket disconnections", ("code",))
WS_RECONNECTS = Counter("duoboard_websocket_reconnections_total", "WebSocket reconnections")
BOARD_OPERATIONS = Counter("duoboard_board_operations_total", "Accepted and rejected board operations", ("operation", "result"))
SYNC_LATENCY = Histogram("duoboard_board_sync_duration_seconds", "Board synchronization duration")
SYNC_FAILURES = Counter("duoboard_board_sync_failures_total", "Failed board synchronization attempts")
OFFLINE_REPLAY_FAILURES = Counter("duoboard_offline_replay_failures_total", "Rejected offline operation replays")
DB_LATENCY = Histogram("duoboard_database_query_duration_seconds", "Database query duration")
DB_FAILURES = Counter("duoboard_database_failures_total", "Database query and transaction failures")
CACHE_HITS = Counter("duoboard_cache_hits_total", "Redis cache hits")
CACHE_MISSES = Counter("duoboard_cache_misses_total", "Redis cache misses")
CACHE_FAILURES = Counter("duoboard_cache_failures_total", "Redis failures")
CACHE_LOOKUP_LATENCY = Histogram("duoboard_cache_lookup_duration_seconds", "Redis cache lookup duration")
CACHE_INVALIDATIONS = Counter("duoboard_cache_invalidations_total", "Cache invalidations")
DB_FALLBACKS = Counter("duoboard_database_fallbacks_total", "Database reads after cache failures")
SNAPSHOT_FAILURES = Counter("duoboard_snapshot_failures_total", "Invalid or failed snapshots")
UNEXPECTED_EXCEPTIONS = Counter("duoboard_backend_exceptions_total", "Unexpected backend exceptions")
PROCESS_CPU_SECONDS = Gauge("duoboard_process_cpu_seconds_total", "Backend process CPU time")
PROCESS_MEMORY_BYTES = Gauge("duoboard_process_resident_memory_bytes", "Backend process resident memory")
_process = psutil.Process(os.getpid())

_secret_patterns = (
    re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/-]+=*"),
    re.compile(r"(?i)(token[\"'=:\s]+)[A-Za-z0-9_-]{24,}"),
)


def redact(value):
    text = str(value)
    for pattern in _secret_patterns:
        text = pattern.sub(r"\1[REDACTED]", text)
    return text


class JsonLogFormatter(logging.Formatter):
    def format(self, record):
        payload = {
            "timestamp": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"),
            "level": record.levelname.lower(),
            "logger": record.name,
            "message": redact(record.getMessage()),
        }
        extra_board_id = getattr(record, "board_id", None)
        if extra_board_id:
            payload["board_id"] = redact(extra_board_id)
        for key, value in (
            ("request_id", request_id_var.get()),
            ("board_id", board_id_var.get()),
            ("operation_id", operation_id_var.get()),
        ):
            if value:
                payload[key] = value
        for key in ("request_id", "board_id", "operation_id", "event", "operation", "status_code", "duration_ms", "close_code"):
            value = getattr(record, key, None)
            if value is not None:
                payload[key] = redact(value)
        if record.exc_info:
            payload["exception"] = redact(self.formatException(record.exc_info))
        return json.dumps(payload, separators=(",", ":"), ensure_ascii=True)


def capture_exception(error, context=None):
    UNEXPECTED_EXCEPTIONS.inc()
    exception_type = type(error).__name__
    message = redact(error)
    stack = redact("".join(traceback.format_exception(type(error), error, error.__traceback__)))
    fingerprint = hashlib.sha256(f"{exception_type}:{message}".encode()).hexdigest()
    try:
        from django.utils import timezone
        from duoboard.models import ExceptionEvent

        now = timezone.now()
        with transaction.atomic():
            event, created = ExceptionEvent.objects.get_or_create(
                fingerprint=fingerprint,
                defaults={
                    "exception_type": exception_type,
                    "message": message,
                    "traceback": stack,
                    "context": context or {},
                    "occurrences": 1,
                    "first_seen_at": now,
                    "last_seen_at": now,
                },
            )
            if not created:
                ExceptionEvent.objects.filter(pk=event.pk).update(
                    exception_type=exception_type,
                    message=message,
                    traceback=stack,
                    context=context or {},
                    occurrences=F("occurrences") + 1,
                    last_seen_at=now,
                )
    except Exception:
        logger.exception("Could not persist exception tracking event")
    if settings.SENTRY_DSN:
        import sentry_sdk

        sentry_sdk.capture_exception(error)


class RequestObservabilityMiddleware(MiddlewareMixin):
    def process_request(self, request):
        supplied_id = request.headers.get("X-Request-ID", "")
        request.request_id = supplied_id if re.fullmatch(
            r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}",
            supplied_id,
        ) else str(uuid.uuid4())
        request._observability_started = time.perf_counter()
        request_id_var.set(request.request_id)
        board_id_var.set(None)
        operation_id_var.set(None)
        match = re.match(r"^/api/rooms/([A-Za-z0-9_-]{22})(?:/|$)", request.path)
        if match:
            board_id_var.set(match.group(1))
        return None

    def process_response(self, request, response):
        started = getattr(request, "_observability_started", time.perf_counter())
        duration = time.perf_counter() - started
        status = str(response.status_code)
        HTTP_REQUESTS.labels(request.method, status).inc()
        HTTP_LATENCY.observe(duration)
        response["X-Request-ID"] = getattr(request, "request_id", str(uuid.uuid4()))
        logger.info(
            "HTTP request completed",
            extra={
                "request_id": response["X-Request-ID"],
                "event": "http.request",
                "status_code": response.status_code,
                "duration_ms": round(duration * 1000, 3),
            },
        )
        request_id_var.set(None)
        board_id_var.set(None)
        operation_id_var.set(None)
        return response

    def process_exception(self, request, exception):
        capture_exception(exception, {
            "request_id": getattr(request, "request_id", None),
            "path": request.path,
        })
        logger.exception("Unhandled HTTP exception", extra={"event": "http.exception"})
        return None


def metrics_view(_request):
    cpu_times = _process.cpu_times()
    PROCESS_CPU_SECONDS.set(cpu_times.user + cpu_times.system)
    PROCESS_MEMORY_BYTES.set(_process.memory_info().rss)
    return HttpResponse(generate_latest(), content_type=CONTENT_TYPE_LATEST)


@contextmanager
def trace_span(name, attributes=None):
    from opentelemetry import trace
    from opentelemetry.trace import Status, StatusCode

    span_attributes = {
        key: value for key, value in (
            ("duoboard.request_id", request_id_var.get()),
            ("duoboard.board_id", board_id_var.get()),
            ("duoboard.operation_id", operation_id_var.get()),
        ) if value
    }
    span_attributes.update(attributes or {})
    with trace.get_tracer("duoboard").start_as_current_span(name, attributes=span_attributes) as span:
        try:
            yield span
        except Exception as error:
            span.record_exception(error)
            span.set_status(Status(StatusCode.ERROR, type(error).__name__))
            raise


def instrument_database_queries(name):
    def decorate(function):
        @wraps(function)
        def wrapped(*args, **kwargs):
            with connection.execute_wrapper(_database_query_wrapper):
                with trace_span(name):
                    return function(*args, **kwargs)
        return wrapped
    return decorate


def _database_query_wrapper(execute, sql, params, many, context):
    operation = sql.lstrip().split(maxsplit=1)[0].lower() if sql.strip() else "unknown"
    started = time.perf_counter()
    try:
        with trace_span("database.query", {"db.system": "sqlite", "db.operation": operation}):
            result = execute(sql, params, many, context)
        logger.debug("Database operation completed", extra={
            "event": "database.query",
            "operation": operation,
            "duration_ms": round((time.perf_counter() - started) * 1000, 3),
        })
        return result
    except Exception:
        DB_FAILURES.inc()
        raise
    finally:
        DB_LATENCY.observe(time.perf_counter() - started)


def traced_http(function):
    @wraps(function)
    def wrapped(request, *args, **kwargs):
        with trace_span("http.request", {
            "http.request.method": request.method,
            "http.route": request.path,
        }):
            return function(request, *args, **kwargs)
    return wrapped


def initialize_telemetry():
    from opentelemetry import trace
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    if not isinstance(trace.get_tracer_provider(), TracerProvider):
        provider = TracerProvider(resource=Resource.create({"service.name": settings.OTEL_SERVICE_NAME}))
        if settings.OTEL_EXPORTER_OTLP_ENDPOINT:
            from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

            provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
        trace.set_tracer_provider(provider)

    if settings.SENTRY_DSN:
        import sentry_sdk

        sentry_sdk.init(dsn=settings.SENTRY_DSN, traces_sample_rate=0.1)
