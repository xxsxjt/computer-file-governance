import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { suggestClassification } from "./classification-suggestions.mjs";
import { buildDuplicateClusters } from "./duplicate-clusters.mjs";
import { computePlanDigest, rollbackTransaction, runTransaction } from "./governance-executor.mjs";
import { checkPathContainment, hasLinkOnChain, validateTransactionManifest } from "./governance-validator.mjs";
import { assessIndexFreshness, loadSecondaryIndex, normalizePathForQuery, querySecondaryIndex } from "./secondary-index.mjs";
import { UI_APP_JS, UI_INDEX_HTML, UI_STYLES_CSS } from "./ui-assets.mjs";
import { summarizeResult } from "./user-report.mjs";

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const STRICT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'";

function parsePathList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  return String(value)
    .split(/[;,]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

export function resolveUiConfig({ argv = [], env = process.env } = {}) {
  const cli = {
    configPath: env.WSG_UI_CONFIG ?? null,
    host: null,
    port: null,
    roots: [],
    evidenceRoots: [],
    evidenceDir: null,
    summaryPath: null,
    indexPath: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--config" && i + 1 < argv.length) cli.configPath = argv[++i];
    else if (a === "--host" && i + 1 < argv.length) cli.host = argv[++i];
    else if (a === "--port" && i + 1 < argv.length) cli.port = Number(argv[++i]);
    else if (a === "--root" && i + 1 < argv.length) cli.roots.push(argv[++i]);
    else if (a === "--evidence-root" && i + 1 < argv.length) cli.evidenceRoots.push(argv[++i]);
    else if (a === "--evidence-dir" && i + 1 < argv.length) cli.evidenceDir = argv[++i];
    else if (a === "--summary" && i + 1 < argv.length) cli.summaryPath = argv[++i];
    else if (a === "--index" && i + 1 < argv.length) cli.indexPath = argv[++i];
  }

  let fileConfig = {};
  if (cli.configPath) {
    fileConfig = JSON.parse(readFileSync(path.resolve(cli.configPath), "utf8"));
  }

  const authorizedRoots =
    cli.roots.length > 0
      ? cli.roots
      : parsePathList(env.WSG_AUTHORIZED_ROOTS).length > 0
        ? parsePathList(env.WSG_AUTHORIZED_ROOTS)
        : parsePathList(fileConfig.authorized_roots ?? fileConfig.authorizedRoots);

  const evidenceRoots =
    cli.evidenceRoots.length > 0
      ? cli.evidenceRoots
      : parsePathList(env.WSG_EVIDENCE_ROOTS).length > 0
        ? parsePathList(env.WSG_EVIDENCE_ROOTS)
        : parsePathList(fileConfig.evidence_roots ?? fileConfig.evidenceRoots);

  const rawPort = cli.port ?? (env.WSG_UI_PORT !== undefined ? Number(env.WSG_UI_PORT) : undefined) ?? fileConfig.port ?? 0;
  const host = cli.host ?? fileConfig.host ?? "127.0.0.1";

  return {
    host,
    port: Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 0,
    authorizedRoots: authorizedRoots.map((r) => path.resolve(r)),
    evidenceRoots: evidenceRoots.map((r) => path.resolve(r)),
    defaultEvidenceDir: cli.evidenceDir ?? env.WSG_EVIDENCE_DIR ?? fileConfig.evidence_dir ?? fileConfig.evidenceDir ?? null,
    summaryPath: cli.summaryPath ?? env.WSG_INVENTORY_SUMMARY ?? fileConfig.inventory_summary ?? fileConfig.inventorySummary ?? null,
    indexPath: cli.indexPath ?? env.WSG_SECONDARY_INDEX ?? fileConfig.secondary_index ?? fileConfig.secondaryIndex ?? null,
  };
}

function constantTimeEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function writeStatic(res, statusCode, contentType, body) {
  res.writeHead(statusCode, {
    "Content-Type": contentType,
    "Content-Security-Policy": STRICT_CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function writeJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload) + "\n");
}

async function readJsonBody(req) {
  const ct = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!ct.startsWith("application/json")) {
    return { ok: false, statusCode: 415, reason: "content_type_must_be_json" };
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      return { ok: false, statusCode: 413, reason: "request_body_too_large" };
    }
    chunks.push(chunk);
  }
  try {
    const text = Buffer.concat(chunks).toString("utf8");
    return { ok: true, body: text ? JSON.parse(text) : {} };
  } catch {
    return { ok: false, statusCode: 400, reason: "invalid_json_body" };
  }
}

async function readJsonlRecords(manifestPath, manifestFormat = null) {
  const isGzip = manifestFormat ? manifestFormat === "gzip_jsonl" : /\.gz$/i.test(manifestPath);
  const stream = isGzip ? createReadStream(manifestPath).pipe(createGunzip()) : createReadStream(manifestPath);
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  const rows = [];
  for await (const line of rl) {
    if (!line.trim()) continue;
    rows.push(JSON.parse(line));
  }
  return rows;
}

async function loadSummaryAndFreshness(config) {
  if (!config.summaryPath) {
    return { summary: null, summaryPath: null, indexPath: config.indexPath, freshness: null };
  }
  const resolvedSummary = path.resolve(config.summaryPath);
  const summary = JSON.parse(await readFile(resolvedSummary, "utf8"));
  if (!path.isAbsolute(summary.manifestPath)) {
    summary.manifestPath = path.resolve(path.dirname(resolvedSummary), summary.manifestPath);
  }
  let freshness = null;
  let secondary = null;
  if (config.indexPath) {
    try {
      secondary = loadSecondaryIndex(await readFile(path.resolve(config.indexPath), "utf8"));
      freshness = assessIndexFreshness(secondary, summary);
    } catch {
      secondary = null;
      freshness = { status: "stale", reasons: ["index_unreadable"] };
    }
  }
  return { summary, secondary, summaryPath: resolvedSummary, indexPath: config.indexPath, freshness };
}

async function handleFind(url, config) {
  const query = String(url.searchParams.get("q") ?? "").trim();
  const needle = normalizePathForQuery(query);
  if (!needle) return { statusCode: 400, payload: { ok: false, reason: "query_required" } };

  const { summary, secondary, freshness } = await loadSummaryAndFreshness(config);
  if (!summary) return { statusCode: 400, payload: { ok: false, reason: "inventory_summary_not_configured" } };

  const rootFilter = url.searchParams.get("root") || null;
  const kindFilter = url.searchParams.get("kind") || null;
  const rawLimit = Number(url.searchParams.get("limit") ?? 40);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 40;
  const roots = new Map((summary.roots ?? []).map((r) => [r.id, r.path]));

  if (secondary && freshness?.status === "fresh") {
    const res = querySecondaryIndex(secondary, needle, { root: rootFilter, kind: kindFilter, limit });
    return {
      statusCode: 200,
      payload: {
        ok: true,
        query,
        mode: "secondary",
        freshness: freshness.status,
        staleReasons: freshness.reasons,
        snapshotGeneratedAtUtc: summary.generatedAtUtc ?? null,
        truncated: res.hits.length >= limit,
        hits: res.hits.map((row) => ({
          ...row,
          path: roots.has(row.rootId) && row.relativePath ? path.join(roots.get(row.rootId), row.relativePath) : null,
        })),
      },
    };
  }

  const rows = await readJsonlRecords(summary.manifestPath, summary.manifestFormat);
  const hits = [];
  let scanned = 0;
  for (const row of rows) {
    if (!["entry", "tombstone", "hold"].includes(row.recordType)) continue;
    scanned += 1;
    if (rootFilter && row.rootId !== rootFilter) continue;
    if (kindFilter && row.kind !== kindFilter) continue;
    const currentPath = normalizePathForQuery(row.relativePath);
    const oldPath = normalizePathForQuery(row.oldRelativePath ?? row.previousRelativePath ?? row.oldPath);
    if (!currentPath.includes(needle) && !oldPath.includes(needle)) continue;
    const matchPath = currentPath.includes(needle) ? "current_path" : "old_path";
    const tombstone = row.tombstone === true || row.recordType === "tombstone";
    const hold = row.hold === true || row.recordType === "hold" || row.lifecycle === "hold";
    const explanation = [tombstone ? "tombstone" : null, hold ? "hold" : null, matchPath === "old_path" ? "old_path" : null]
      .filter(Boolean)
      .join(",") || "current_entry";
    hits.push({
      rootId: row.rootId,
      relativePath: row.relativePath ?? null,
      oldRelativePath: row.oldRelativePath ?? row.previousRelativePath ?? row.oldPath ?? null,
      kind: row.kind ?? null,
      bytes: row.bytes ?? null,
      mtimeUtc: row.mtimeUtc ?? null,
      state: row.state ?? row.lifecycle ?? null,
      hold,
      tombstone,
      matchPath,
      explanation,
      path: roots.has(row.rootId) && row.relativePath ? path.join(roots.get(row.rootId), row.relativePath) : null,
    });
    if (hits.length >= limit) break;
  }

  return {
    statusCode: 200,
    payload: {
      ok: true,
      query,
      mode: "linear",
      freshness: freshness?.status ?? "unavailable",
      staleReasons: freshness?.reasons ?? [],
      snapshotGeneratedAtUtc: summary.generatedAtUtc ?? null,
      scanned,
      truncated: hits.length >= limit,
      hits,
    },
  };
}

async function handleDuplicates(url, config) {
  const { summary } = await loadSummaryAndFreshness(config);
  if (!summary) return { statusCode: 400, payload: { ok: false, reason: "inventory_summary_not_configured" } };
  const includeUnknown = url.searchParams.get("includeUnknown") === "true";
  const records = await readJsonlRecords(summary.manifestPath, summary.manifestFormat);
  return { statusCode: 200, payload: { ok: true, ...buildDuplicateClusters(records, { includeUnknown }) } };
}

async function scanEvidenceManifests(config) {
  const manifests = [];
  async function visit(root, dir, depth) {
    if (depth > 2) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name === "backups") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(root, full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".manifest.json")) {
        if ((await hasLinkOnChain(root, full)).hasLink) continue;
        try {
          const parsed = JSON.parse(await readFile(full, "utf8"));
          if (!validateTransactionManifest(parsed).valid) continue;
          manifests.push({
            transaction_id: parsed.transaction_id,
            status: parsed.status,
            operation: parsed.operation,
            created_at: parsed.created_at,
            itemCount: parsed.items?.length ?? 0,
            manifestPath: full,
          });
        } catch {
          // Ignore malformed or unreadable files outside manifest contract.
        }
      }
    }
  }

  for (const evRoot of config.evidenceRoots) {
    const resolved = path.resolve(evRoot);
    const st = await lstat(resolved).catch(() => null);
    if (!st || !st.isDirectory() || st.isSymbolicLink()) continue;
    await visit(resolved, resolved, 0);
  }
  manifests.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return { ok: true, manifests };
}

function sanitizeCallerPlan(rawPlan, config) {
  const items = Array.isArray(rawPlan?.items) ? rawPlan.items : [];
  const operation = rawPlan?.operation ?? "move";
  return {
    authorized_roots: config.authorizedRoots,
    evidence_dir: rawPlan?.evidence_dir ?? config.defaultEvidenceDir,
    scope: typeof rawPlan?.scope === "string" && rawPlan.scope.trim() ? rawPlan.scope.trim() : "ui bounded review",
    items: items.map((item) => ({
      source: item?.source,
      destination: item?.destination,
      operation: item?.operation ?? operation,
      ...(typeof item?.note === "string" && item.note ? { note: item.note } : {}),
    })),
  };
}

function planRootsContained(plan, configuredRoots) {
  const planRoots = Array.isArray(plan?.authorized_roots) ? plan.authorized_roots : [];
  if (planRoots.length === 0) return false;
  return planRoots.every((r) => typeof r === "string" && path.isAbsolute(r) && checkPathContainment(r, configuredRoots).contained);
}

export function startUiServer(rawConfig, overrides = {}) {
  const config = {
    ...rawConfig,
    ...(overrides.host !== undefined ? { host: overrides.host } : {}),
    ...(overrides.port !== undefined ? { port: overrides.port } : {}),
  };

  if (config.host !== "127.0.0.1") {
    throw new RangeError(`wsg-ui must bind strictly to 127.0.0.1, got: ${String(config.host)}`);
  }

  const sessionToken = overrides.token ?? randomBytes(32).toString("hex");
  let boundPort = config.port;

  const server = http.createServer(async (req, res) => {
    try {
      const expectedHost = `127.0.0.1:${boundPort}`;
      const actualHost = String(req.headers.host ?? "");
      if (!constantTimeEquals(actualHost, expectedHost)) {
        writeJson(res, 403, { ok: false, reason: "invalid_host_header" });
        return;
      }

      const url = new URL(req.url ?? "/", `http://${expectedHost}`);
      if (req.method === "GET" && url.pathname === "/") {
        writeStatic(res, 200, "text/html; charset=utf-8", UI_INDEX_HTML);
        return;
      }
      if (req.method === "GET" && url.pathname === "/app.js") {
        writeStatic(res, 200, "application/javascript; charset=utf-8", UI_APP_JS);
        return;
      }
      if (req.method === "GET" && url.pathname === "/styles.css") {
        writeStatic(res, 200, "text/css; charset=utf-8", UI_STYLES_CSS);
        return;
      }

      if (!url.pathname.startsWith("/api/")) {
        writeJson(res, 404, { ok: false, reason: "not_found" });
        return;
      }

      // Every /api/* request (GET and POST) requires X-WSG-UI-Token.
      const providedToken = String(req.headers["x-wsg-ui-token"] ?? "");
      if (!constantTimeEquals(providedToken, sessionToken)) {
        writeJson(res, 403, { ok: false, reason: "invalid_ui_token" });
        return;
      }

      if (req.method === "POST") {
        const expectedOrigin = `http://${expectedHost}`;
        const actualOrigin = String(req.headers.origin ?? "");
        if (!constantTimeEquals(actualOrigin, expectedOrigin)) {
          writeJson(res, 403, { ok: false, reason: "invalid_origin" });
          return;
        }
      }

      if (req.method === "GET" && url.pathname === "/api/status") {
        const info = await loadSummaryAndFreshness(config).catch(() => ({
          summary: null,
          summaryPath: config.summaryPath,
          indexPath: config.indexPath,
          freshness: { status: "stale", reasons: ["summary_unreadable"] },
        }));
        writeJson(res, 200, {
          ok: true,
          authorizedRoots: config.authorizedRoots,
          evidenceRoots: config.evidenceRoots,
          defaultEvidenceDir: config.defaultEvidenceDir,
          summaryPath: info.summaryPath,
          indexPath: info.indexPath,
          freshness: info.freshness,
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/find") {
        const out = await handleFind(url, config);
        writeJson(res, out.statusCode, out.payload);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/duplicates") {
        const out = await handleDuplicates(url, config);
        writeJson(res, out.statusCode, out.payload);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/manifests") {
        const out = await scanEvidenceManifests(config);
        writeJson(res, 200, out);
        return;
      }

      if (req.method === "POST") {
        const parsed = await readJsonBody(req);
        if (!parsed.ok) {
          writeJson(res, parsed.statusCode, { ok: false, reason: parsed.reason });
          return;
        }
        const body = parsed.body;

        if (url.pathname === "/api/suggest") {
          const out = suggestClassification(body?.input ?? {}, { note: body?.note });
          writeJson(res, 200, { ok: true, ...out });
          return;
        }

        const reportLanguage = body?.lang === "en" ? "en" : "zh";

        if (url.pathname === "/api/tidy/plan") {
          const plan = sanitizeCallerPlan(body, config);
          const result = await runTransaction(plan, {
            execute: false,
            evidenceRoots: config.evidenceRoots,
          });
          writeJson(res, result.ok ? 200 : 400, {
            ...result,
            plan: result.ok ? plan : undefined,
            report: summarizeResult(result, { language: reportLanguage }),
          });
          return;
        }

        if (url.pathname === "/api/tidy/apply") {
          const callerPlan = body?.plan;
          if (!planRootsContained(callerPlan, config.authorizedRoots)) {
            writeJson(res, 403, { ok: false, status: "rejected", reason: "authorized_roots_escalation_rejected" });
            return;
          }
          const planSha = computePlanDigest(callerPlan);
          const approvalInput = body?.approval ?? {};
          const approval = {
            method: "ui_confirmation",
            approved_at: new Date().toISOString(),
            plan_sha256: String(approvalInput.plan_sha256 ?? ""),
            ...(typeof approvalInput.approver_ref === "string" && approvalInput.approver_ref.trim()
              ? { approver_ref: approvalInput.approver_ref.trim() }
              : {}),
            ...(typeof approvalInput.evidence_ref === "string" && approvalInput.evidence_ref.trim()
              ? { evidence_ref: approvalInput.evidence_ref.trim() }
              : {}),
          };
          const result = await runTransaction(callerPlan, {
            execute: true,
            evidenceRoots: config.evidenceRoots,
            approval,
          });
          writeJson(res, result.ok ? 200 : 400, {
            ...result,
            expected_plan_sha256: result.ok ? undefined : planSha,
            report: summarizeResult(result, { language: reportLanguage }),
          });
          return;
        }

        if (url.pathname === "/api/tidy/rollback") {
          const manifestPath = body?.manifestPath;
          const result = await rollbackTransaction(manifestPath, {
            authorizedRoots: config.authorizedRoots,
            evidenceRoots: config.evidenceRoots,
          });
          writeJson(res, result.ok ? 200 : 400, {
            ...result,
            report: summarizeResult(result, { language: reportLanguage }),
          });
          return;
        }
      }

      writeJson(res, 404, { ok: false, reason: "not_found" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      writeJson(res, 500, { ok: false, reason: "internal_error", error: message });
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      const addr = server.address();
      boundPort = typeof addr === "object" && addr ? addr.port : config.port;
      resolve({
        server,
        host: "127.0.0.1",
        port: boundPort,
        token: sessionToken,
        url: `http://127.0.0.1:${boundPort}/#token=${sessionToken}`,
        close: () =>
          new Promise((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
  });
}
