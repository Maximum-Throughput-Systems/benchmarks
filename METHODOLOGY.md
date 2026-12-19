# Benchmark Methodology & Fairness Standards

Maximum Throughput Systems publishes benchmarks only when an independent engineer can inspect the exact assumptions, re-run the workload, and challenge the methodology. Every benchmark in this repository adheres to the following rules.

---

## 1. Environment & Topology Disclosure

Every benchmark run artifact (`raw-measurements.json`) records:
- Host OS, architecture (`x86_64` / `arm64`), CPU model, vCPU count, total RAM
- Container/binary image version tag and node topology (single-node vs 3-node cluster)
- Durability settings (`MTS_CQL_WRITE_DURABILITY=strong`, `MTS_WAL_SYNC_PERIOD_MS=0`)
- Routing mode (`owner_aware` for MTS DB where single-owner routing applies vs `token_aware` for Cassandra/ScyllaDB controls)
- Exact timestamp and run duration

---

## 2. Warm-Up vs. Measured Windows

- Every workload executes an untimed warm-up phase before recording latency samples so JIT compilation, connection pooling, and index descriptor queryability (`WAIT FOR ACCESS PATH ... QUERYABLE`) do not distort steady-state numbers.
- Separate **load-to-query-ready** workloads explicitly measure cold bootstrap + index build + queryability time end-to-end so ingestion costs are never hidden.

---

## 3. Tail Latency & Coordinated Omission

- Averages (`mean`) are never published without `p50`, `p95`, `p99`, and `max`.
- Open-loop / paced workloads (`W5`) record **both**:
  - **Service latency** (`completed_at - submitted_at`)
  - **Scheduled latency** (`completed_at - scheduled_arrival_at`), preventing coordinated omission from hiding queueing stalls under load.
- Every read-after-write workload (`W1`, `W4`) verifies row payload integrity on the returned result set—errors or stale reads increment the failure counter and invalidate the run.

---

## 4. Honest Competitive Comparisons & Tie Rules

- **Hairline Tie Rule:** In head-to-head comparisons, differences within **5%** on throughput/primary metrics or within **0.02 ms** on latency rows are explicitly reported as **Ties**, never inflated into wins.
- **No Cherry-Picked Failures:** When a baseline fails a workload (e.g., Cassandra timeout on 100 KB payload latency) or when MTS matches within tolerance (e.g., pgvector large cosine p95 `0.440 ms` vs `0.439 ms`), the exact measurement and caveat are reported verbatim.
- **No Hidden Overlay Claims:** When comparing across separate test waves or overlay snapshots (as in the 2026-04-02 CQL closeout), the overlay provenance is explicitly disclosed on page 1 alongside run IDs.

---

## 5. Reproducibility Guarantees

- All schemas, seed generators, query statements, and driver options live in version-controlled code (`scripts/run_benchmarks.mjs`).
- Zero proprietary binaries or customer data are stored in this repository.
- Any engineer with access to the authorized MTS Distributed evaluation stack (`distributed-evaluation`) can run `node scripts/run_benchmarks.mjs` and inspect raw latency arrays locally.
