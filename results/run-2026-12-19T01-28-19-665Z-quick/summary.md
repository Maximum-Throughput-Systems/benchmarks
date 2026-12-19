# MTS Distributed Benchmark Run — `run-2026-12-19T01-28-19-665Z-quick`

- **Timestamp (UTC):** 2026-12-19T01:28:19.709Z
- **Mode:** quick · **Host:** win32 x64 (12 vCPU, 15.9 GiB RAM, Node v26.13.1)
- **Target:** REST `http://127.0.0.1:18080/v1` · PGWire `127.0.0.1:15432`

| Workload | Throughput / Verification | p50 (ms) | p95 (ms) | p99 (ms) | Errors |
| :--- | :--- | ---: | ---: | ---: | ---: |
| **W1** Point Write (CQL) | 236.9 combined ops/s | 16.24 | 27.97 | 29.72 | 0 |
| **W1** Point Read-After-Write (CQL) | 100% payload integrity checked | 13.79 | 26.44 | 26.49 | 0 |
| **W2** 5-Way Bounded Hybrid Search | 88.9 qps | 43.53 | 51.47 | 51.5 | 0 |
| **W3** Pre-Storage Admission Refusal | 15/15 refused before storage | 11.13 | 20.47 | 20.47 | 0 |
| **W4** PGWire 2-Partition ACID | 10 commits · rollback=true | 39.41 | 43.01 | 43.01 | 0 |
| **W5** Mixed CQL+SQL (Service / Scheduled) | Paced @ 25 ops/s | 18 / 26.21 | 294.81 / 300.91 | 342.99 / 342.32 | 0 |

> **Note:** Measured over REST API / PGWire against the configured target host. Native CQL binary driver throughput on dedicated Linux hardware is substantially higher—see `data/published_reference_results.json` for dedicated 3-node Linux hardware runs.
