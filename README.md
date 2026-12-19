# MTS Distributed — Official Reproducible Benchmarks Suite

Official benchmark workloads, methodology, and audited competitive evaluations for **MTS Distributed** by [Maximum Throughput Systems](https://www.mtslabs.io).

---

## Why This Repository Exists

Experienced database engineers do not trust cherry-picked bar charts without raw measurements, schemas, and runnable code. This repository provides:

1. **Runnable, self-contained benchmark workloads** (`scripts/run_benchmarks.mjs`) that any engineer can execute against a local or cloud **MTS Distributed** cluster to reproduce latency percentiles (`p50`, `p95`, `p99`, `max`), throughput (`ops/s`), and read-after-write integrity—emitting full raw JSON artifacts.
2. **Transparent methodology** ([`METHODOLOGY.md`](./METHODOLOGY.md)) disclosing warm-up rules, coordinated-omission measurement, routing posture (`owner_aware` vs `token_aware`), durability settings, and explicit tie bands.
3. **Audited reference benchmark results** ([`data/published_reference_results.json`](./data/published_reference_results.json)) consolidating Maximum Throughput Systems' two formal competitive engineering evaluations, complete with honest caveats, ties, and exact run provenance.

---

## Quick Start: Reproduce Live Benchmarks Against Your Cluster

### Prerequisites
- Node.js **22+** (uses built-in `fetch` and `performance.now()`)
- A running MTS Distributed cluster (local Docker evaluation stack or cloud cluster on `127.0.0.1:8080` and `127.0.0.1:5432`)

```bash
# 1. Install the standard PostgreSQL wire driver (for ACID transaction workload W4)
npm install

# 2. Run the full reproducible suite (creates an isolated bench_* keyspace, runs W1–W5, cleans up)
node scripts/run_benchmarks.mjs \
  --api-url http://127.0.0.1:8080/v1 \
  --api-token local-eval-bearer-token \
  --pg-host 127.0.0.1 \
  --pg-port 5432

# Quick smoke mode (~15 seconds, ideal for CI / laptop sanity check)
node scripts/run_benchmarks.mjs --quick
```

Every run writes complete, inspectable artifacts under `results/<run-id>/`:
- `raw-measurements.json` — environment fingerprint (OS, CPU, cores, RAM, Node version, target endpoints) + raw per-workload latency samples & histograms
- `summary.md` — clean Markdown scorecard generated directly from the raw JSON

---

## Runnable Workloads Included

| ID | Workload | Protocol / Surface | What It Measures |
| :--- | :--- | :--- | :--- |
| **W1** | **OLTP Point Write + Read-After-Write** | REST `/v1/executions` (CQL) | Single-row durable writes + immediate point-lookup verification (`p50/p95/p99`, `ops/s`, zero stale reads) |
| **W2** | **5-Way Bounded Multi-Model Hybrid Search** | REST `/v1/executions` (CQL) | Concurrent Scalar + JSON (`doc_get_text`) + BM25 Full-Text (`MATCH`) + Trigram (`LIKE`) + Vector ANN (`ORDER BY ... ANN OF`) under synchronous Separated Index Segments |
| **W3** | **Pre-Storage Admission Refusal Latency** | REST `/v1/explain` + `/v1/executions` | Proves unsafe unbounded hybrid queries (`ALLOW FILTERING`) fail fast *before touching storage* rather than degrading cluster tail latency |
| **W4** | **Multi-Partition ACID Transactions** | PostgreSQL Wire (SCRAM, `pg` driver) | Explicit `BEGIN → 2 cross-partition INSERTs → COMMIT` + immediate point verification + atomic `ROLLBACK` check |
| **W5** | **Concurrent Mixed Operational Load (Paced)** | Concurrent workers (CQL + MTS SQL) | Simultaneous writes + point lookups + multi-table SQL joins reporting both service latency and coordinated-omission-aware scheduled latency |

---

## Summary of Audited Reference Evaluations

All numbers below come verbatim from audited Maximum Throughput Systems engineering reports (archived in [`data/published_reference_results.json`](./data/published_reference_results.json)). **Nothing is extrapolated or altered.**

### 1. Three-Way Distributed CQL Core Suite (19 Workloads · 3-Node Local Clusters)
*Source: `MTS DB majority-win report` (2026-04-02). Local 3-node Apache Cassandra (`token_aware`), local 3-node ScyllaDB (`token_aware`), local 3-node MTS DB (`owner_aware`). Tie rule: within 5% of best primary metric or within 0.02 ms for latency.*

- **Scorecard:** **15 Clear Wins · 4 Hairline Ties · 0 Losses** (19/19 coverage)
- **Honest Caveat:** This closeout is an overlay snapshot (Cassandra clean 3-way baseline + frozen fair ScyllaDB control + latest focused MTS DB reruns where later slices improved those benchmarks). A full single-tree greenfield rerun on `0.3.3+` is scheduled for GA release.

| Workload | Metric | Apache Cassandra (3n) | ScyllaDB (3n) | MTS DB (3n) | Outcome |
| :--- | :--- | ---: | ---: | ---: | :--- |
| Point read latency | p50 / p95 / p99 ms | `0.21 / 0.36 / 0.41` | `0.09 / 0.10 / 0.10` | **`0.08 / 0.11 / 0.13`** | **Tie** (MTS, Scylla) |
| Single write latency | p50 / p95 / p99 ms | `0.18 / 0.26 / 0.27` | `0.09 / 0.10 / 0.10` | **`0.10 / 0.26 / 0.27`** | **Tie** (MTS, Scylla) |
| Lightweight transaction (LWT) latency | p50 / p95 / p99 ms | `2.16 / 3.02 / 3.76` | `21.49 / 29.46 / 57.27` | **`0.74 / 2.03 / 2.84`** | **Win (MTS DB)** |
| Consistency level latency (ONE/QUORUM/ALL) | p50 ms | `0.36 / 0.43 / 0.48` | `0.09 / 0.10 / 0.12` | **`0.08 / 0.08 / 0.08`** | **Win (MTS DB)** |
| Prepared vs unprepared latency | p50 ms | `0.20 / 0.60` | `0.23 / 0.11` | **`0.07 / 0.08`** | **Win (MTS DB)** |
| Paging latency | p50 / p95 / p99 ms | `6.11 / 8.32 / 9.10` | `4.61 / 6.26 / 6.73` | **`2.45 / 3.14 / 3.52`** | **Win (MTS DB)** |
| Single-row write throughput | ops/s | `4,878.69` | `5,864.36` | **`9,219.77`** | **Win (MTS DB)** |
| Single-row read throughput | ops/s | `4,886.08` | `10,539.24` | **`10,545.31`** | **Tie** (MTS, Scylla) |
| Batch insert throughput | rows/s | `22,501.4` | `34,946.4` | **`49,332.6`** | **Win (MTS DB)** |
| Mixed workload throughput | ops/s | `4,034.3` | `6,555.97` | **`7,824.13`** | **Win (MTS DB)** |
| Concurrent read throughput | ops/s (p50/p99 ms) | `5,092.9` (`1.45/3.47`) | `5,302.74` (`1.45/3.41`) | **`10,780.54` (`0.68/1.87`)** | **Win (MTS DB)** |
| Concurrent write throughput | ops/s (p50/p99 ms) | `3,816.25` (`2.00/4.13`) | `7,195.6` (`0.98/2.79`) | **`7,788.15` (`0.94/2.36`)** | **Win (MTS DB)** |
| Async write throughput | ops/s | `13,679.81` | `43,240.46` | **`55,365.42`** | **Win (MTS DB)** |
| Sustained load stability | avg ops/s (degraded) | `3,562.75` (`False`) | `7,126.31` (`False`) | **`7,571.97` (`False`)** | **Win (MTS DB)** |

---

### 2. Vector & Load-to-Query-Ready Benchmark Suite (15 of 15 Wins)
*Source: `MTS DB Vector Benchmark Results` (2026-04-20). Baseline and candidate ran separately under agreed public benchmark contracts.*

| Surface & Workload | Baseline | MTS DB | Delta / Note |
| :--- | :--- | :--- | :--- |
| **pgvector** · Large top-1 throughput (1 node) | `4,979.9 qps` | **`7,037.8 qps`** | **+41.3% QPS** |
| **pgvector** · Large top-1 shared latency (p50/p95/p99) | `0.270 / 0.314 / 0.397 ms` | **`0.190 / 0.239 / 0.303 ms`** | Lower across p50, p95, p99 |
| **pgvector** · Large cosine shared latency (p50/p95) | `0.277 / 0.439 ms` | **`0.132 / 0.440 ms`** | 2.1× faster p50; p95 matched within tolerance band |
| **pgvector** · 50K × 1,536-dim load-to-query-ready | `232.513 rows/sec` | **`773.790 rows/sec`** | **3.3× faster query-ready rate** |
| **Cassandra (3n)** · Medium top-1 shared p95 | `6.033 ms` | **`0.533 ms`** | **11.3× lower p95 latency** |
| **Cassandra (3n)** · Extra-large top-1 shared p95 | `2.417 ms` | **`0.228 ms`** | **10.6× lower p95 latency** |
| **Cassandra (3n)** · Large top-1 throughput | `2,387.033 qps` | **`3,975.467 qps`** | **+66.5% QPS** |
| **Cassandra (3n)** · 50K × 1,536-dim load-to-query-ready | `62.338 rows/sec` | **`587.516 rows/sec`** | **9.4× faster query-ready rate** |

---

## Reproducing & Contributing Benchmark Runs

Independent verification is encouraged. To submit or verify a run against your own hardware:
1. Run `node scripts/run_benchmarks.mjs` against an active MTS Distributed cluster (`MTS_VERSION=latest` or a pinned release tag).
2. Inspect the generated `results/<run-id>/raw-measurements.json` and `summary.md`.
3. Follow every disclosure requirement in [`METHODOLOGY.md`](./METHODOLOGY.md) (CPU, RAM, NVMe, OS kernel, durability settings, routing mode, and tie rules).

> **Licensing:** Benchmark scripts and documentation in this repository are MIT-licensed for independent reproduction. MTS Distributed container images remain proprietary software governed by their evaluation/commercial license.
