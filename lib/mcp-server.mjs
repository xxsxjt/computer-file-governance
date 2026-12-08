import { createReadStream, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { suggestClassification } from "./classification-suggestions.mjs";
import { validateVaultContract } from "./credential-contract.mjs";
import { buildDuplicateClusters } from "./duplicate-clusters.mjs";
import {
  validateIndexRecord,
  validateInventorySummary,
  validateTaskHandoff,
  validateTransactionManifest,
} from "./governance-validator.mjs";
import { managedLookup, managedWrite, managedWriteBatch } from "./managed-write.mjs";
import { resolveEffectivePolicy } from "./policy.mjs";
import { runRepoPreflight } from "./repo-preflight.mjs";
import { scanWorkspace } from "./scanner.mjs";
import { assessIndexFreshness, loadSecondaryIndex, normalizePathForQuery, querySecondaryIndex } from "./secondary-index.mjs";

const PROTOCOL_VERSION = "2024-11-05";

function parseRootsList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  return String(value)
    .split(/[;,]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

export function resolveMcpConfig({ argv = [], env = process.env } = {}) {
  const cli = {
    configPath: env.WSG_MCP_CONFIG ?? null,
    roots: [],
    lockDir: null,
    backupDir: null,
    summaryPath: null,
    indexPath: null,
    postWriteCheckCmd: null,
    postWriteCheckCwd: null,
    leakProfile: null,
    preferencesFile: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--config" && i + 1 < argv.length) cli.configPath = argv[++i];
    else if (a === "--root" && i + 1 < argv.length) cli.roots.push(argv[++i]);
    else if (a === "--lock-dir" && i + 1 < argv.length) cli.lockDir = argv[++i];
    else if (a === "--backup-dir" && i + 1 < argv.length) cli.backupDir = argv[++i];
    else if (a === "--summary" && i + 1 < argv.length) cli.summaryPath = argv[++i];
    else if (a === "--index" && i + 1 < argv.length) cli.indexPath = argv[++i];
    else if (a === "--post-check" && i + 1 < argv.length) cli.postWriteCheckCmd = argv[++i];
    else if (a === "--post-check-cwd" && i + 1 < argv.length) cli.postWriteCheckCwd = argv[++i];
    else if (a === "--leak-profile" && i + 1 < argv.length) cli.leakProfile = argv[++i];
    else if (a === "--preferences" && i + 1 < argv.length) cli.preferencesFile = argv[++i];
  }

  let fileConfig = {};
  if (cli.configPath) {
    fileConfig = JSON.parse(readFileSync(path.resolve(cli.configPath), "utf8"));
  }

  const authorizedRoots =
    cli.roots.length > 0
      ? cli.roots
      : parseRootsList(env.WSG_AUTHORIZED_ROOTS).length > 0
        ? parseRootsList(env.WSG_AUTHORIZED_ROOTS)
        : parseRootsList(fileConfig.authorized_roots ?? fileConfig.authorizedRoots);

  return {
    authorizedRoots: authorizedRoots.map((r) => path.resolve(r)),
    lockDir: cli.lockDir ?? env.WSG_LOCK_DIR ?? fileConfig.lock_dir ?? fileConfig.lockDir ?? null,
    backupDir: cli.backupDir ?? env.WSG_BACKUP_DIR ?? fileConfig.backup_dir ?? fileConfig.backupDir ?? null,
    summaryPath: cli.summaryPath ?? env.WSG_INVENTORY_SUMMARY ?? fileConfig.inventory_summary ?? fileConfig.inventorySummary ?? null,
    indexPath: cli.indexPath ?? env.WSG_SECONDARY_INDEX ?? fileConfig.secondary_index ?? fileConfig.secondaryIndex ?? null,
    postWriteCheckCmd:
      cli.postWriteCheckCmd ?? env.WSG_POST_WRITE_CHECK_CMD ?? fileConfig.post_write_check_cmd ?? fileConfig.postWriteCheckCmd ?? null,
    postWriteCheckCwd:
      cli.postWriteCheckCwd ?? env.WSG_POST_WRITE_CHECK_CWD ?? fileConfig.post_write_check_cwd ?? fileConfig.postWriteCheckCwd ?? null,
    postWriteCheckTimeoutMs: Number(fileConfig.post_write_check_timeout_ms ?? fileConfig.postWriteCheckTimeoutMs ?? 30000),
    leakProfile: cli.leakProfile ?? env.WSG_LEAK_PROFILE ?? fileConfig.leak_profile ?? fileConfig.leakProfile ?? "strict",
    requireLf: fileConfig.require_lf ?? fileConfig.requireLf ?? true,
    preferencesFile:
      cli.preferencesFile ?? env.WSG_PREFERENCES_FILE ?? fileConfig.preferences_file ?? fileConfig.preferencesFile ?? null,
  };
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

async function runCfgFind(args, config) {
  const query = String(args?.query ?? "").trim();
  const needle = normalizePathForQuery(query);
  if (!needle) return { ok: false, reason: "query_required" };
  const summaryPath = args?.summaryPath ?? config.summaryPath;
  if (!summaryPath) return { ok: false, reason: "summary_path_required" };
  const resolvedSummary = path.resolve(summaryPath);
  const summary = JSON.parse(await readFile(resolvedSummary, "utf8"));
  if (!path.isAbsolute(summary.manifestPath)) {
    summary.manifestPath = path.resolve(path.dirname(resolvedSummary), summary.manifestPath);
  }
  const roots = new Map((summary.roots ?? []).map((r) => [r.id, r.path]));
  const limit = Number.isInteger(args?.limit) && args.limit > 0 ? args.limit : 40;
  const rootFilter = args?.root ?? null;
  const kindFilter = args?.kind ?? null;
  const indexPath = args?.indexPath ?? config.indexPath;

  let secondary = null;
  let freshness = null;
  if (indexPath) {
    try {
      secondary = loadSecondaryIndex(await readFile(path.resolve(indexPath), "utf8"));
      freshness = assessIndexFreshness(secondary, summary);
    } catch {
      secondary = null;
      freshness = { status: "stale", reasons: ["index_unreadable"] };
    }
  }

  if (secondary && freshness?.status === "fresh") {
    const res = querySecondaryIndex(secondary, needle, { root: rootFilter, kind: kindFilter, limit });
    return {
      ok: true,
      query,
      mode: "secondary",
      freshness: freshness.status,
      staleReasons: freshness.reasons,
      hits: res.hits.map((row) => ({
        ...row,
        path: roots.has(row.rootId) && row.relativePath ? path.join(roots.get(row.rootId), row.relativePath) : null,
      })),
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
      path: roots.has(row.rootId) && row.relativePath ? path.join(roots.get(row.rootId), row.relativePath) : null,
    });
    if (hits.length >= limit) break;
  }

  return {
    ok: true,
    query,
    mode: "linear",
    freshness: freshness?.status ?? "unavailable",
    staleReasons: freshness?.reasons ?? [],
    scanned,
    truncated: hits.length >= limit,
    hits,
  };
}

async function runCfgDuplicates(args, config) {
  let records = args?.records;
  if (!Array.isArray(records)) {
    const summaryPath = args?.summaryPath ?? config.summaryPath;
    if (!summaryPath) return { ok: false, reason: "records_or_summary_path_required" };
    const resolvedSummary = path.resolve(summaryPath);
    const summary = JSON.parse(await readFile(resolvedSummary, "utf8"));
    const manifestPath = path.isAbsolute(summary.manifestPath)
      ? summary.manifestPath
      : path.resolve(path.dirname(resolvedSummary), summary.manifestPath);
    records = await readJsonlRecords(manifestPath, summary.manifestFormat);
  }
  return buildDuplicateClusters(records, { includeUnknown: args?.includeUnknown === true });
}

function runCfgValidate(args) {
  const kind = args?.kind ?? "auto";
  const payload = args?.payload;
  if (!payload || typeof payload !== "object") {
    return { valid: false, errors: [{ message: "payload object is required" }] };
  }
  const effectiveKind =
    kind !== "auto"
      ? kind
      : Object.hasOwn(payload, "transaction_id")
        ? "transaction"
        : Object.hasOwn(payload, "snapshotId")
          ? "inventory"
          : Object.hasOwn(payload, "handoff_id")
            ? "handoff"
            : payload.contractVersion === "vault-adapter-v1"
              ? "credential"
              : "index";

  const result =
    effectiveKind === "transaction"
      ? validateTransactionManifest(payload)
      : effectiveKind === "inventory"
        ? validateInventorySummary(payload)
        : effectiveKind === "handoff"
          ? validateTaskHandoff(payload)
          : effectiveKind === "credential"
            ? validateVaultContract(payload)
            : validateIndexRecord(payload);
  return { kind: effectiveKind, ...result };
}

export const TOOL_DEFINITIONS = [
  {
    name: "wsg_find",
    description: "Search authorized inventory summary/secondary index by normalized path substring (read-only).",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string" },
        summaryPath: { type: "string" },
        indexPath: { type: "string" },
        root: { type: "string" },
        kind: { type: "string", enum: ["file", "directory", "reparse"] },
        limit: { type: "integer", minimum: 1 },
      },
    },
  },
  {
    name: "wsg_duplicates",
    description: "Analyze duplicate content fingerprints as REVIEW_ONLY candidates without modifying files.",
    inputSchema: {
      type: "object",
      properties: {
        records: { type: "array", items: { type: "object" } },
        summaryPath: { type: "string" },
        includeUnknown: { type: "boolean" },
      },
    },
  },
  {
    name: "wsg_suggest",
    description: "Produce dry-run role/privacy/lifecycle classification suggestions without mutating files.",
    inputSchema: {
      type: "object",
      required: ["input"],
      properties: {
        input: { type: "object" },
        note: { type: "string" },
      },
    },
  },
  {
    name: "wsg_validate",
    description: "Validate governance payloads (index, inventory, transaction, handoff, or credential contract).",
    inputSchema: {
      type: "object",
      required: ["payload"],
      properties: {
        kind: { type: "string", enum: ["auto", "index", "inventory", "transaction", "handoff", "credential"] },
        payload: { type: "object" },
      },
    },
  },
  {
    name: "wsg_managed_lookup",
    description: "Read-only bounded file/directory/text lookup restricted to configured authorized_roots.",
    inputSchema: {
      type: "object",
      properties: {
        targetPath: { type: "string" },
        query: { type: "string" },
        limit: { type: "integer", minimum: 1 },
        maxBytesPerFile: { type: "integer", minimum: 1 },
      },
    },
  },
  {
    name: "wsg_managed_write",
    description: "Closed-loop atomic write inside authorized_roots: containment check, lock, leak & encoding preflight, SHA-256 backup, atomic replace, post-write check, and auto-rollback on failure.",
    inputSchema: {
      type: "object",
      required: ["targetPath", "content"],
      properties: {
        targetPath: { type: "string" },
        content: { type: "string" },
        oldText: { type: "string" },
        mode: { type: "string", enum: ["replace", "overwrite", "create"] },
        allowCreate: { type: "boolean" },
        normalize_lf: { type: "boolean" },
        lockTimeoutMs: { type: "integer", minimum: 0 },
      },
    },
  },
  {
    name: "wsg_managed_write_batch",
    description: "Multi-file closed-loop atomic write batch inside authorized_roots: duplicate-target rejection, lexicographical sorted locking, full preflight & backup before disk writes, single post-write check, and whole-batch rollback on failure.",
    inputSchema: {
      type: "object",
      required: ["items"],
      properties: {
        items: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            required: ["targetPath", "content"],
            properties: {
              targetPath: { type: "string" },
              content: { type: "string" },
              oldText: { type: "string" },
              mode: { type: "string", enum: ["replace", "overwrite", "create"] },
              allowCreate: { type: "boolean" },
              normalize_lf: { type: "boolean" },
            },
          },
        },
        normalize_lf: { type: "boolean" },
        lockTimeoutMs: { type: "integer", minimum: 0 },
      },
    },
  },
  {
    name: "wsg_repo_preflight",
    description:
      "Read-only repository preflight check before git commit/push inside authorized_roots: scans tracked/staged/all files for leaks, isolated artifacts, binary bloat, and .gitignore gaps.",
    inputSchema: {
      type: "object",
      required: ["repoPath"],
      properties: {
        repoPath: { type: "string" },
        scope: { type: "string", enum: ["tracked", "staged", "all"] },
        profile: { type: "string", enum: ["public", "private"] },
        maxFileKb: { type: "integer", minimum: 1 },
        configPath: { type: "string" },
        allowNonGitFallback: { type: "boolean" },
      },
    },
  },
  {
    name: "wsg_get_policy",
    description:
      "Return the effective workspace governance policy merged from upstream defaults and optional caller-injected preferences_file (read-only).",
    inputSchema: {
      type: "object",
      properties: {
        section: {
          type: "string",
          enum: [
            "all",
            "workspace_topology",
            "proactive_hygiene",
            "path_delivery",
            "temp_scripts",
            "correction_reflection",
            "upstream_customization",
            "scanner",
          ],
        },
        projectGroup: { type: "string" },
      },
    },
  },
  {
    name: "wsg_scan",
    description:
      "Read-only AI-first bounded directory scanner inside authorized_roots: skips links and default build/git dirs, runs two-phase duplicate hashing, detects governance smells, returns a token-capped summary, and optionally writes inventory_summary + secondary_index to an isolated outputDir.",
    inputSchema: {
      type: "object",
      required: ["roots"],
      properties: {
        roots: { type: "array", minItems: 1, items: { type: "string" } },
        outputDir: { type: "string" },
        maxDepth: { type: "integer", minimum: 0 },
        maxEntries: { type: "integer", minimum: 1 },
        topN: { type: "integer", minimum: 1 },
        maxItems: { type: "integer", minimum: 1 },
        largeFileKb: { type: "number", minimum: 1 },
        staleScriptDays: { type: "number", minimum: 0 },
        excludeDirs: { type: "array", items: { type: "string" } },
        configPath: { type: "string" },
      },
    },
  },
];

function toolResponse(data, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
    isError,
  };
}

export function createMcpDispatcher(config) {
  return async function handleMessage(msg) {
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: msg?.id ?? null,
        error: { code: -32600, message: "Invalid Request" },
      };
    }

    const { id, method, params = {} } = msg;
    // Notifications (no id) require no response
    if (id === undefined || id === null) {
      return null;
    }

    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion ?? PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "workspace-governance-mcp", version: "0.4.0" },
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: TOOL_DEFINITIONS } };
    }

    if (method === "tools/call") {
      const name = params?.name;
      const args = params?.arguments ?? {};
      try {
        let out;
        if (name === "wsg_find") {
          out = await runCfgFind(args, config);
          return { jsonrpc: "2.0", id, result: toolResponse(out, out.ok === false) };
        }
        if (name === "wsg_duplicates") {
          out = await runCfgDuplicates(args, config);
          return { jsonrpc: "2.0", id, result: toolResponse(out, out.ok === false) };
        }
        if (name === "wsg_suggest") {
          out = suggestClassification(args.input, { note: args.note });
          return { jsonrpc: "2.0", id, result: toolResponse(out, false) };
        }
        if (name === "wsg_validate") {
          out = runCfgValidate(args);
          return { jsonrpc: "2.0", id, result: toolResponse(out, out.valid === false) };
        }
        if (name === "wsg_managed_lookup") {
          out = await managedLookup({
            authorizedRoots: config.authorizedRoots,
            targetPath: args.targetPath ?? null,
            query: args.query ?? null,
            limit: args.limit ?? 40,
            maxBytesPerFile: args.maxBytesPerFile ?? 256 * 1024,
          });
          return { jsonrpc: "2.0", id, result: toolResponse(out, out.ok === false) };
        }
        if (name === "wsg_managed_write") {
          out = await managedWrite({
            targetPath: args.targetPath,
            content: args.content,
            oldText: args.oldText ?? null,
            mode: args.mode ?? null,
            allowCreate: args.allowCreate === true,
            normalizeLf: Boolean(args.normalize_lf ?? args.normalizeLf ?? false),
            lockTimeoutMs: args.lockTimeoutMs ?? 0,
            authorizedRoots: config.authorizedRoots,
            lockDir: config.lockDir,
            backupDir: config.backupDir,
            postWriteCheckCmd: config.postWriteCheckCmd,
            postWriteCheckCwd: config.postWriteCheckCwd,
            postWriteCheckTimeoutMs: config.postWriteCheckTimeoutMs,
            leakProfile: config.leakProfile,
            requireLf: config.requireLf,
          });
          return { jsonrpc: "2.0", id, result: toolResponse(out, out.ok === false) };
        }
        if (name === "wsg_managed_write_batch") {
          out = await managedWriteBatch({
            items: args.items,
            normalizeLf: Boolean(args.normalize_lf ?? args.normalizeLf ?? false),
            lockTimeoutMs: args.lockTimeoutMs ?? 0,
            authorizedRoots: config.authorizedRoots,
            lockDir: config.lockDir,
            backupDir: config.backupDir,
            postWriteCheckCmd: config.postWriteCheckCmd,
            postWriteCheckCwd: config.postWriteCheckCwd,
            postWriteCheckTimeoutMs: config.postWriteCheckTimeoutMs,
            leakProfile: config.leakProfile,
            requireLf: config.requireLf,
          });
          return { jsonrpc: "2.0", id, result: toolResponse(out, out.ok === false) };
        }
        if (name === "wsg_repo_preflight") {
          out = await runRepoPreflight(args.repoPath, {
            scope: args.scope ?? "tracked",
            profile: args.profile ?? "public",
            ...(args.maxFileKb !== undefined ? { maxFileKb: args.maxFileKb } : {}),
            configPath: args.configPath ?? null,
            allowNonGitFallback: args.allowNonGitFallback === true,
            authorizedRoots: config.authorizedRoots,
          });
          return { jsonrpc: "2.0", id, result: toolResponse(out, out.ok === false) };
        }
        if (name === "wsg_get_policy") {
          out = await resolveEffectivePolicy({
            preferencesFile: config.preferencesFile ?? null,
            section: args.section ?? null,
            projectGroup: args.projectGroup ?? null,
          });
          return { jsonrpc: "2.0", id, result: toolResponse(out, out.ok === false) };
        }
        if (name === "wsg_scan") {
          const policyRes = await resolveEffectivePolicy({ preferencesFile: config.preferencesFile ?? null });
          const scanRoots = Array.isArray(args.roots) ? args.roots : args.root ? [args.root] : [];
          out = await scanWorkspace(scanRoots, {
            authorizedRoots: config.authorizedRoots,
            outputDir: args.outputDir ?? null,
            ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth } : {}),
            ...(args.maxEntries !== undefined ? { maxEntries: args.maxEntries } : {}),
            ...(args.topN !== undefined ? { topN: args.topN } : {}),
            ...(args.maxItems !== undefined ? { maxItems: args.maxItems } : {}),
            ...(args.largeFileKb !== undefined ? { largeFileKb: args.largeFileKb } : {}),
            ...(args.staleScriptDays !== undefined ? { staleScriptDays: args.staleScriptDays } : {}),
            excludeDirs: args.excludeDirs,
            configPath: args.configPath ?? null,
            policy: policyRes.ok ? policyRes.policy : null,
          });
          return { jsonrpc: "2.0", id, result: toolResponse(out, out.ok === false) };
        }
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unknown tool: ${String(name)}` },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          jsonrpc: "2.0",
          id,
          result: toolResponse({ ok: false, error: message }, true),
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  };
}

export function runMcpStdioServer(config) {
  const dispatch = createMcpDispatcher(config);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        process.stdout.write(
          JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n",
        );
        return;
      }
      const response = await dispatch(msg);
      if (response !== null) {
        process.stdout.write(JSON.stringify(response) + "\n");
      }
    });
  });

  return rl;
}
