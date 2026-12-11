import argparse
import json
import os
import statistics
import time

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "duoboard.settings")

import django

django.setup()

from django.core.cache import cache

from duoboard.cache import load_room_snapshot, public_room_snapshot, store_room_snapshot
from duoboard.models import RoomRecord


def percentile(samples, value):
    ordered = sorted(samples)
    index = min(len(ordered) - 1, round((len(ordered) - 1) * value))
    return ordered[index]


def summarize(samples):
    return {
        "average_ms": round(statistics.fmean(samples) * 1000, 3),
        "p50_ms": round(percentile(samples, 0.50) * 1000, 3),
        "p95_ms": round(percentile(samples, 0.95) * 1000, 3),
        "p99_ms": round(percentile(samples, 0.99) * 1000, 3),
    }


def main():
    parser = argparse.ArgumentParser(description="Compare SQLite board reads with Redis cache hits.")
    parser.add_argument("room_id", help="Existing board ID to benchmark")
    parser.add_argument("--iterations", type=int, default=1000)
    args = parser.parse_args()
    if args.iterations < 100:
        parser.error("--iterations must be at least 100")

    record = RoomRecord.objects.only("room_id", "snapshot", "version").get(room_id=args.room_id)
    expected = public_room_snapshot(record.snapshot)
    store_room_snapshot(record.room_id, record.version, record.snapshot)
    cached = load_room_snapshot(record.room_id, record.version)
    if cached != expected:
        raise RuntimeError("Redis is unavailable or returned a different board snapshot")

    database_samples = []
    cache_samples = []
    for iteration in range(args.iterations):
        order = ("cache", "database") if iteration % 2 else ("database", "cache")
        for method in order:
            started = time.perf_counter()
            if method == "database":
                actual = public_room_snapshot(RoomRecord.objects.only(
                    "room_id", "snapshot", "version"
                ).get(room_id=args.room_id).snapshot)
                database_samples.append(time.perf_counter() - started)
            else:
                actual = load_room_snapshot(record.room_id, record.version)
                cache_samples.append(time.perf_counter() - started)
            if actual != expected:
                raise RuntimeError(f"{method} returned data different from the benchmark snapshot")

    database = summarize(database_samples)
    redis = summarize(cache_samples)
    print(json.dumps({
        "room_id": args.room_id,
        "iterations_per_method": args.iterations,
        "database_only": database,
        "redis_cached": redis,
        "average_speedup": round(database["average_ms"] / redis["average_ms"], 2),
        "cache_hit_ratio": 1.0,
    }, indent=2))


if __name__ == "__main__":
    main()
