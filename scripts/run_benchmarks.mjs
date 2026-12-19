#!/usr/bin/env node
/**
 * MTS Distributed — Reproducible Multi-Model & Operational Benchmark Harness (W1–W5)
 *
 * Emits raw per-operation latency JSON + Markdown summary under results/<run-id>/.
 * Usage:
 *   node scripts/run_benchmarks.mjs [--quick]
 *     [--api-url http://127.0.0.1:8080/v1]
 *     [--api-token local-eval-bearer-token]
 *     [--pg-host 127.0.0.1] [--pg-port 5432] [--pg-user mts] [--pg-password mts]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function argVal(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const QUICK = process.argv.includes('--quick');
const API_URL = argVal('--api-url', process.env.MTS_API_BASE_URL ?? 'http://127.0.0.1:8080/v1').replace(/\/+$/, '');
const API_TOKEN = argVal('--api-token', process.env.MTS_API_AUTH_TOKEN ?? 'local-eval-bearer-token');
const PG_HOST = argVal('--pg-host', process.env.MTS_PG_HOST ?? '127.0.0.1');
const PG_PORT = Number(argVal('--pg-port', process.env.MTS_PG_PORT ?? '5432'));
const PG_USER = argVal('--pg-user', process.env.MTS_PG_USER ?? 'mts');
const PG_PASSWORD = argVal('--pg-password', process.env.MTS_PG_PASSWORD ?? 'mts');

const COUNTS = QUICK
  ? { warmup: 5, w1Ops: 30, w2Ops: 25, w3Ops: 15, w4Txns: 10, w5Ops: 30, concurrency: 4 }
  : { warmup: 15, w1Ops: 200, w2Ops: 150, w3Ops: 60, w4Txns: 50, w5Ops: 200, concurrency: 8 };

const HEADERS = {
  Authorization: `Bearer ${API_TOKEN}`,
  'Content-Type': 'application/json',
};

function stats(samples) {
  if (!samples.length) return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, meanMs: 0 };
  const s = [...samples].sort((a, b) => a - b);
  const pct = (p) => Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] * 100) / 100;
  const mean = Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 100) / 100;
  return {
    count: s.length,
    minMs: Math.round(s[0] * 100) / 100,
    p50Ms: pct(50),
    p95Ms: pct(95),
    p99Ms: pct(99),
    maxMs: Math.round(s[s.length - 1] * 100) / 100,
    meanMs: mean,
  };
}

async function execRest(dialect, statement, confirmationToken) {
  const t0 = performance.now();
  const body = { dialect, statement };
  if (confirmationToken) body.confirmation_token = confirmationToken;
  const res = await fetch(`${API_URL}/executions`, {
    method: 'POST',
    headers: { ...HEADERS, 'Idempotency-Key': `bench-${crypto.randomUUID()}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(35_000),
  });
  const ms = performance.now() - t0;
  const json = await res.json();
  return { ok: res.ok, status: res.status, ms, json };
}

async function execDdlWithRetry(statement, maxAttempts = 3) {
  let last;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    last = await execRest('cql', statement);
    if (last.ok) return last;
    await new Promise((r) => setTimeout(r, 300 * attempt));
  }
  return last;
}

async function dropKeyspaceSafe(ks) {
  const stmt = `DROP KEYSPACE IF EXISTS ${ks}`;
  const prev = await fetch(`${API_URL}/actions/preview`, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ operation: { kind: 'statement', dialect: 'cql', statement: stmt } }),
  }).then((r) => r.json());
  const tok = prev?.data?.confirmation_token;
  if (tok) await execRest('cql', stmt, tok);
}

async function runPool(total, concurrency, workerFn) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(total, concurrency) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= total) break;
      await workerFn(idx);
    }
  });
  await Promise.all(workers);
}

async function main() {
  const runId = `run-${new Date().toISOString().replace(/[:.]/g, '-')}${QUICK ? '-quick' : ''}`;
  const ks = `bench_${crypto.randomBytes(4).toString('hex')}`;
  console.log(`=== MTS Distributed Reproducible Benchmarks (${runId}) ===`);
  console.log(`Target API: ${API_URL} | PGWire: ${PG_HOST}:${PG_PORT} | Keyspace: ${ks}`);

  // Verify API health
  const healthRes = await fetch(`${API_URL}/health/ready`, { headers: HEADERS });
  if (!healthRes.ok) {
    throw new Error(`Target MTS REST API not ready (${healthRes.status}). Start cluster first.`);
  }

  const envInfo = {
    runId,
    mode: QUICK ? 'quick' : 'full',
    timestampUtc: new Date().toISOString(),
    apiUrl: API_URL,
    pgEndpoint: `${PG_HOST}:${PG_PORT}`,
    host: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      cpuCount: os.cpus().length,
      totalMemoryGiB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
      nodeVersion: process.version,
    },
    counts: COUNTS,
  };

  const results = {};

  try {
    // Provision benchmark schema
    console.log('1) Provisioning isolated benchmark schema & 5-way hybrid access path...');
    const setupStart = performance.now();
    for (const s of [
      `CREATE KEYSPACE IF NOT EXISTS ${ks} WITH replication = {'class':'SimpleStrategy','replication_factor':1}`,
      `CREATE TABLE ${ks}.kv_points (id int PRIMARY KEY, tenant text, payload text)`,
      `CREATE TABLE ${ks}.articles (id int PRIMARY KEY, tenant text, status text, title text, body text, doc document, embedding vector<float, 3>)`,
      `CREATE TABLE ${ks}.accounts (account_id int PRIMARY KEY, name text, balance_cents int)`,
    ]) {
      const r = await execDdlWithRetry(s);
      if (!r.ok) throw new Error(`Setup failed on "${s.slice(0, 60)}": ${JSON.stringify(r.json)}`);
    }

    // Seed multi-model corpus (24 rows for deterministic hybrid ranking)
    for (let i = 1; i <= 24; i++) {
      const cat = i % 3 === 0 ? 'billing' : 'returns';
      const title = cat === 'returns' ? `instant refund workflow ${i}` : `invoice policy ${i}`;
      const body = cat === 'returns'
        ? `automated refund resolution and ledger credit for account ${i}`
        : `quarterly billing statement reconciliation ${i}`;
      const vec = cat === 'returns'
        ? `[${(0.95 - (i % 10) * 0.02).toFixed(2)}, ${(0.12 + (i % 5) * 0.03).toFixed(2)}, 0.05]`
        : `[0.21, 0.38, 0.89]`;
      const r = await execRest(
        'cql',
        `INSERT INTO ${ks}.articles (id, tenant, status, title, body, doc, embedding) VALUES (${i}, 'tenant-alpha', 'active', '${title}', '${body}', fromJson('{"category":"${cat}"}'), ${vec})`
      );
      if (!r.ok) throw new Error(`Seed insert ${i} failed: ${JSON.stringify(r.json)}`);
    }

    const apStart = performance.now();
    const ap = await execRest(
      'cql',
      `CREATE ACCESS PATH bench_5way ON ${ks}.articles USING HYBRID WITH (driver_candidates = 'vector(embedding),fulltext(body),text(title)', filters = 'tenant,doc_get_text(doc, ''$.category'')', fulltext.analyzer = 'english_v1', fulltext.ranking = 'bm25_v1', budget = 'bounded', search_mode = 'exact')`
    );
    if (!ap.ok) throw new Error(`Hybrid access path creation failed: ${JSON.stringify(ap.json)}`);
    const waitAp = await execRest('cql', `WAIT FOR ACCESS PATH ${ks}.bench_5way QUERYABLE TIMEOUT '30 seconds'`);
    if (!waitAp.ok) throw new Error(`Hybrid queryable wait failed: ${JSON.stringify(waitAp.json)}`);

    results.setup = {
      totalSetupMs: Math.round(performance.now() - setupStart),
      hybridBuildAndQueryableMs: Math.round(performance.now() - apStart),
    };

    // W1: Point Write + Immediate Read-After-Write Integrity
    console.log(`2) Running W1: Point Write + Read-After-Write (${COUNTS.w1Ops} ops, concurrency=${COUNTS.concurrency})...`);
    const w1WriteSamples = [];
    const w1ReadSamples = [];
    let w1IntegrityErrors = 0;
    const w1Start = performance.now();
    await runPool(COUNTS.w1Ops, COUNTS.concurrency, async (i) => {
      const id = i + 1;
      const val = `payload-${id}-${ks}`;
      const w = await execRest('cql', `INSERT INTO ${ks}.kv_points (id, tenant, payload) VALUES (${id}, 't1', '${val}')`);
      if (w.ok) w1WriteSamples.push(w.ms);
      else w1IntegrityErrors++;

      const r = await execRest('cql', `SELECT payload FROM ${ks}.kv_points WHERE id = ${id}`);
      const got = r.json?.data?.result_set?.rows?.[0]?.[0]?.value;
      if (r.ok && got === val) w1ReadSamples.push(r.ms);
      else w1IntegrityErrors++;
    });
    const w1ElapsedSec = (performance.now() - w1Start) / 1000;
    results.W1_point_write_read = {
      throughputOpsPerSec: Math.round(((w1WriteSamples.length + w1ReadSamples.length) / w1ElapsedSec) * 10) / 10,
      integrityErrors: w1IntegrityErrors,
      writeLatency: stats(w1WriteSamples),
      readLatency: stats(w1ReadSamples),
      rawWriteMs: w1WriteSamples.map((n) => Math.round(n * 100) / 100),
      rawReadMs: w1ReadSamples.map((n) => Math.round(n * 100) / 100),
    };

    // W2: 5-Way Bounded Multi-Model Hybrid Search
    console.log(`3) Running W2: 5-Way Hybrid Search (${COUNTS.w2Ops} ops, concurrency=${COUNTS.concurrency})...`);
    const hybridSql = `SELECT id, tenant, title FROM ${ks}.articles WHERE tenant = 'tenant-alpha' AND doc_get_text(doc, '$.category') = 'returns' AND body MATCH 'refund' AND title LIKE '%refund%' ORDER BY embedding ANN OF [0.98, 0.14, 0.05] WITH (topk = 5) LIMIT 5`;
    for (let i = 0; i < COUNTS.warmup; i++) await execRest('cql', hybridSql);
    const w2Samples = [];
    let w2Errors = 0;
    const w2Start = performance.now();
    await runPool(COUNTS.w2Ops, COUNTS.concurrency, async () => {
      const r = await execRest('cql', hybridSql);
      if (r.ok && (r.json?.data?.result_set?.rows?.length ?? 0) > 0) w2Samples.push(r.ms);
      else w2Errors++;
    });
    const w2ElapsedSec = (performance.now() - w2Start) / 1000;
    results.W2_hybrid_5way = {
      throughputQps: Math.round((w2Samples.length / w2ElapsedSec) * 10) / 10,
      errors: w2Errors,
      latency: stats(w2Samples),
      rawMs: w2Samples.map((n) => Math.round(n * 100) / 100),
    };

    // W3: Pre-Storage Admission Refusal Latency (/v1/explain on unsafe hybrid ALLOW FILTERING)
    console.log(`4) Running W3: Pre-Storage Admission Refusal (${COUNTS.w3Ops} ops)...`);
    const unsafeSql = `SELECT id, title FROM ${ks}.articles WHERE body MATCH 'refund' AND status = 'active' ORDER BY embedding ANN OF [0.98, 0.14, 0.05] WITH (topk = 5) LIMIT 5 ALLOW FILTERING`;
    const w3Samples = [];
    let w3RefusedCount = 0;
    for (let i = 0; i < COUNTS.w3Ops; i++) {
      const t0 = performance.now();
      const res = await fetch(`${API_URL}/explain`, {
        method: 'POST',
        headers: HEADERS,
        body: JSON.stringify({ dialect: 'cql', statement: unsafeSql }),
      });
      const ms = performance.now() - t0;
      const json = await res.json();
      if (json?.data?.admitted === false || json?.data?.decision?.admission_decision === 'refused') {
        w3RefusedCount++;
        w3Samples.push(ms);
      }
    }
    results.W3_pre_storage_refusal = {
      refusedCount: w3RefusedCount,
      expectedRefusals: COUNTS.w3Ops,
      latency: stats(w3Samples),
      rawMs: w3Samples.map((n) => Math.round(n * 100) / 100),
    };

    // W4: PostgreSQL Wire Multi-Partition ACID Transactions (COMMIT + ROLLBACK verification)
    console.log(`5) Running W4: PostgreSQL Wire 2-Partition ACID (${COUNTS.w4Txns} txns)...`);
    const pgClient = new pg.Client({
      host: PG_HOST,
      port: PG_PORT,
      user: PG_USER,
      password: PG_PASSWORD,
      database: 'postgres',
      ssl: false,
    });
    await pgClient.connect();
    const w4Samples = [];
    let w4Errors = 0;
    let rollbackVerified = false;
    try {
      for (let i = 0; i < COUNTS.w4Txns; i++) {
        const a1 = i * 2 + 1;
        const a2 = i * 2 + 2;
        const t0 = performance.now();
        try {
          await pgClient.query('BEGIN');
          await pgClient.query(`INSERT INTO ${ks}.accounts (account_id, name, balance_cents) VALUES (${a1}, 'acct-${a1}', 50000)`);
          await pgClient.query(`INSERT INTO ${ks}.accounts (account_id, name, balance_cents) VALUES (${a2}, 'acct-${a2}', 75000)`);
          await pgClient.query('COMMIT');
          w4Samples.push(performance.now() - t0);
        } catch {
          await pgClient.query('ROLLBACK').catch(() => {});
          w4Errors++;
        }
      }
      // Verify atomic ROLLBACK leaves zero rows
      await pgClient.query('BEGIN');
      await pgClient.query(`INSERT INTO ${ks}.accounts (account_id, name, balance_cents) VALUES (999999, 'rollback-test', 1)`);
      await pgClient.query('ROLLBACK');
      const chk = await pgClient.query(`SELECT account_id FROM ${ks}.accounts WHERE account_id = 999999`);
      rollbackVerified = chk.rows.length === 0;
    } finally {
      await pgClient.end();
    }
    results.W4_pgwire_acid_2partition = {
      transactionsCommitted: w4Samples.length,
      errors: w4Errors,
      atomicRollbackVerified: rollbackVerified,
      latency: stats(w4Samples),
      rawMs: w4Samples.map((n) => Math.round(n * 100) / 100),
    };

    // W5: Concurrent Mixed Operational Load (CQL writes + MTS SQL point reads)
    console.log(`6) Running W5: Concurrent Mixed CQL + MTS SQL (${COUNTS.w5Ops} ops)...`);
    const w5ServiceMs = [];
    const w5ScheduledMs = [];
    let w5Errors = 0;
    const targetRatePerSec = 25;
    const w5Start = performance.now();
    await runPool(COUNTS.w5Ops, COUNTS.concurrency, async (i) => {
      const scheduledAt = w5Start + (i / targetRatePerSec) * 1000;
      const waitMs = scheduledAt - performance.now();
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
      const submitAt = performance.now();
      const isWrite = i % 3 === 0;
      const r = isWrite
        ? await execRest('cql', `INSERT INTO ${ks}.kv_points (id, tenant, payload) VALUES (${10000 + i}, 'mix', 'v-${i}')`)
        : await execRest('mts-sql', `SELECT id, payload FROM ${ks}.kv_points WHERE id = ${(i % COUNTS.w1Ops) + 1}`);
      const doneAt = performance.now();
      if (r.ok) {
        w5ServiceMs.push(doneAt - submitAt);
        w5ScheduledMs.push(doneAt - scheduledAt);
      } else {
        w5Errors++;
      }
    });
    results.W5_mixed_paced_cql_sql = {
      targetRateOpsPerSec: targetRatePerSec,
      errors: w5Errors,
      serviceLatency: stats(w5ServiceMs),
      scheduledLatency: stats(w5ScheduledMs),
    };
  } finally {
    console.log(`Cleaning up temporary benchmark keyspace ${ks}...`);
    await dropKeyspaceSafe(ks).catch(() => {});
  }

  const outDir = path.join(rootDir, 'results', runId);
  fs.mkdirSync(outDir, { recursive: true });
  const payload = { environment: envInfo, results };
  fs.writeFileSync(path.join(outDir, 'raw-measurements.json'), JSON.stringify(payload, null, 2));

  const md = [
    `# MTS Distributed Benchmark Run — \`${runId}\``,
    '',
    `- **Timestamp (UTC):** ${envInfo.timestampUtc}`,
    `- **Mode:** ${envInfo.mode} · **Host:** ${envInfo.host.platform} ${envInfo.host.arch} (${envInfo.host.cpuCount} vCPU, ${envInfo.host.totalMemoryGiB} GiB RAM, Node ${envInfo.host.nodeVersion})`,
    `- **Target:** REST \`${API_URL}\` · PGWire \`${PG_HOST}:${PG_PORT}\``,
    '',
    '| Workload | Throughput / Verification | p50 (ms) | p95 (ms) | p99 (ms) | Errors |',
    '| :--- | :--- | ---: | ---: | ---: | ---: |',
    `| **W1** Point Write (CQL) | ${results.W1_point_write_read.throughputOpsPerSec} combined ops/s | ${results.W1_point_write_read.writeLatency.p50Ms} | ${results.W1_point_write_read.writeLatency.p95Ms} | ${results.W1_point_write_read.writeLatency.p99Ms} | ${results.W1_point_write_read.integrityErrors} |`,
    `| **W1** Point Read-After-Write (CQL) | 100% payload integrity checked | ${results.W1_point_write_read.readLatency.p50Ms} | ${results.W1_point_write_read.readLatency.p95Ms} | ${results.W1_point_write_read.readLatency.p99Ms} | ${results.W1_point_write_read.integrityErrors} |`,
    `| **W2** 5-Way Bounded Hybrid Search | ${results.W2_hybrid_5way.throughputQps} qps | ${results.W2_hybrid_5way.latency.p50Ms} | ${results.W2_hybrid_5way.latency.p95Ms} | ${results.W2_hybrid_5way.latency.p99Ms} | ${results.W2_hybrid_5way.errors} |`,
    `| **W3** Pre-Storage Admission Refusal | ${results.W3_pre_storage_refusal.refusedCount}/${results.W3_pre_storage_refusal.expectedRefusals} refused before storage | ${results.W3_pre_storage_refusal.latency.p50Ms} | ${results.W3_pre_storage_refusal.latency.p95Ms} | ${results.W3_pre_storage_refusal.latency.p99Ms} | 0 |`,
    `| **W4** PGWire 2-Partition ACID | ${results.W4_pgwire_acid_2partition.transactionsCommitted} commits · rollback=${results.W4_pgwire_acid_2partition.atomicRollbackVerified} | ${results.W4_pgwire_acid_2partition.latency.p50Ms} | ${results.W4_pgwire_acid_2partition.latency.p95Ms} | ${results.W4_pgwire_acid_2partition.latency.p99Ms} | ${results.W4_pgwire_acid_2partition.errors} |`,
    `| **W5** Mixed CQL+SQL (Service / Scheduled) | Paced @ ${results.W5_mixed_paced_cql_sql.targetRateOpsPerSec} ops/s | ${results.W5_mixed_paced_cql_sql.serviceLatency.p50Ms} / ${results.W5_mixed_paced_cql_sql.scheduledLatency.p50Ms} | ${results.W5_mixed_paced_cql_sql.serviceLatency.p95Ms} / ${results.W5_mixed_paced_cql_sql.scheduledLatency.p95Ms} | ${results.W5_mixed_paced_cql_sql.serviceLatency.p99Ms} / ${results.W5_mixed_paced_cql_sql.scheduledLatency.p99Ms} | ${results.W5_mixed_paced_cql_sql.errors} |`,
    '',
    `> **Note:** Measured over REST API / PGWire against the configured target host. Native CQL binary driver throughput on dedicated Linux hardware is substantially higher—see \`data/published_reference_results.json\` for dedicated 3-node Linux hardware runs.`,
    '',
  ].join('\n');

  fs.writeFileSync(path.join(outDir, 'summary.md'), md);
  console.log('\n' + md);
  console.log(`Saved raw JSON + summary to: ${outDir}`);
}

main().catch((err) => {
  console.error('Benchmark run failed:', err);
  process.exit(1);
});
