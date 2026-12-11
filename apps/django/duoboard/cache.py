import logging
import time
import threading

from django.conf import settings
from django.core.cache import cache

from duoboard.observability import (
    CACHE_FAILURES,
    CACHE_HITS,
    CACHE_INVALIDATIONS,
    CACHE_LOOKUP_LATENCY,
    CACHE_MISSES,
    DB_FALLBACKS,
    trace_span,
)


logger = logging.getLogger("duoboard.cache")
_ROOM_CACHE_PREFIX = "duoboard:v2:room:"
_failure_log_lock = threading.Lock()
_last_failure_log = {}


def _log_cache_failure(key, message, room_id):
    now = time.monotonic()
    with _failure_log_lock:
        if now - _last_failure_log.get(key, 0) < 30:
            return
        _last_failure_log[key] = now
    logger.exception(message, extra={"board_id": room_id})


def public_room_snapshot(snapshot):
    return {key: value for key, value in snapshot.items() if key != "seats"}


def load_room_snapshot(room_id, version):
    started = time.perf_counter()
    try:
        with trace_span("redis.cache.get", {"board.id": room_id}):
            entry = cache.get(f"{_ROOM_CACHE_PREFIX}{room_id}")
        CACHE_LOOKUP_LATENCY.observe(time.perf_counter() - started)
        if entry and entry.get("version") == version:
            CACHE_HITS.inc()
            logger.debug("Redis cache hit", extra={"event": "cache.lookup", "board_id": room_id})
            return entry["snapshot"]
        CACHE_MISSES.inc()
        DB_FALLBACKS.inc()
        logger.debug("Redis cache miss; reading SQLite", extra={"event": "cache.miss", "board_id": room_id})
    except Exception:
        CACHE_LOOKUP_LATENCY.observe(time.perf_counter() - started)
        CACHE_FAILURES.inc()
        DB_FALLBACKS.inc()
        _log_cache_failure("lookup", "Redis lookup failed; loading board from SQLite", room_id)
    return None


def store_room_snapshot(room_id, version, snapshot):
    try:
        with trace_span("redis.cache.set", {"board.id": room_id}):
            cache.set(
                f"{_ROOM_CACHE_PREFIX}{room_id}",
                {"version": version, "snapshot": public_room_snapshot(snapshot)},
                timeout=settings.CACHE_TTL_SECONDS,
            )
        logger.debug("Redis cache entry refreshed", extra={"event": "cache.write", "board_id": room_id})
    except Exception:
        CACHE_FAILURES.inc()
        _log_cache_failure("write", "Redis cache write failed", room_id)


def invalidate_room_cache(room_id):
    try:
        with trace_span("redis.cache.invalidate", {"board.id": room_id}):
            cache.delete(f"{_ROOM_CACHE_PREFIX}{room_id}")
        CACHE_INVALIDATIONS.inc()
        logger.info("Redis cache invalidated", extra={"event": "cache.invalidate", "board_id": room_id})
    except Exception:
        CACHE_FAILURES.inc()
        _log_cache_failure("invalidate", "Redis cache invalidation failed", room_id)
