# Board read benchmark

The repeatable benchmark compares SQLite JSON reads with Redis cache hits for
the same process-memory board snapshot. It alternates read order to reduce ordering
bias and verifies every result matches the same SQLite snapshot before
reporting average, p50, p95, and p99 latency and the measured cache hit ratio.

Start Redis and create at least one board, then run:

```sh
cd apps/django
python manage.py migrate
python benchmark_cache.py <board-id> --iterations 1000
```

The script requires an existing board and a working Redis connection. It
prints JSON suitable for saving with benchmark notes. Run it on an idle
machine, use the same Python/SQLite/Redis versions and iteration count for
comparisons, and record the board size and environment alongside the output.
The benchmark does not include network latency between the browser and backend.

## Measured local baseline

Measured on 2026-12-10 with Python 3.12.6, SQLite 3.45.3, Redis 7.4.12 in
Colima on Apple Silicon. The identical board document contained 120 operations
and occupied 33,392 bytes. Each path ran 1,000 reads with Redis pre-warmed:

| Read path | Average | p50 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| SQLite only | 0.664 ms | 0.364 ms | 1.379 ms | 3.298 ms |
| Redis cache hit | 1.227 ms | 0.711 ms | 2.646 ms | 6.207 ms |

The measured cache hit ratio was 100%; average Redis latency was about 1.85x
the SQLite read latency in this small local workload. The Redis hop outweighed
the saved JSON read cost at this board size, so this measurement does not
support claiming a speedup for small boards. Re-run the benchmark on
representative larger boards and deployment topology before drawing a
production performance conclusion.
