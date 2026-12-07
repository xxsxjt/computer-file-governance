#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { validateVaultContract as validateCredentialContract } from "../lib/credential-contract.mjs";
import {
  validateIndexRecord,
  validateInventorySummary,
  validateTransactionManifest,
} from "../lib/governance-validator.mjs";
import { runRepoPreflight } from "../lib/repo-preflight.mjs";

function usage() {
  process.stderr.write(
    "Usage:\n" +
      "  wsg-validate [--kind auto|index|inventory|transaction|credential] <file.json...>\n" +
      "  wsg-validate --repo <path> [--scope tracked|staged|all] [--profile public|private] [--max-file-kb <n>] [--config <policy.json>] [--allow-non-git] [--json]\n",
  );
  process.exit(2);
}

function formatPreflightText(result) {
  const lines = [];
  const header = result.ok ? "PASS" : "FAIL";
  lines.push(
    `${header} (repo-preflight): root=${result.repoRoot ?? "(unknown)"} scope=${result.scope ?? "-"} profile=${result.profile ?? "-"} scanned=${result.filesScanned ?? 0} findings=${result.findings?.length ?? 0} warnings=${result.warnings?.length ?? 0}`,
  );
  if (result.reason && !result.findings?.length) {
    lines.push(`  reason: ${result.reason}${result.message ? ` — ${result.message}` : ""}`);
  }
  for (const item of result.findings ?? []) {
    const loc = item.line ? `${item.path}:${item.line}` : item.path;
    const extra = item.snippet ? ` snippet=${item.snippet}` : item.bytes !== undefined ? ` bytes=${item.bytes}` : "";
    lines.push(`  [BLOCK:${item.category}/${item.rule}] ${loc}${extra} — ${item.message}`);
  }
  for (const warn of result.warnings ?? []) {
    lines.push(`  [WARN:${warn.rule}] ${warn.message}`);
  }
  return lines.join("\n") + "\n";
}

const args = process.argv.slice(2);
let kind = "auto";
let repoPath = null;
let scope = "tracked";
let profile = "public";
let maxFileKb = null;
let configPath = null;
let allowNonGit = false;
let jsonOutput = false;
const files = [];

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--kind" && i + 1 < args.length) {
    kind = args[++i];
  } else if (arg === "--repo" && i + 1 < args.length) {
    repoPath = args[++i];
  } else if (arg === "--scope" && i + 1 < args.length) {
    scope = args[++i];
  } else if (arg === "--profile" && i + 1 < args.length) {
    profile = args[++i];
  } else if (arg === "--max-file-kb" && i + 1 < args.length) {
    maxFileKb = Number(args[++i]);
    if (!Number.isFinite(maxFileKb) || maxFileKb <= 0) usage();
  } else if (arg === "--config" && i + 1 < args.length) {
    configPath = args[++i];
  } else if (arg === "--allow-non-git") {
    allowNonGit = true;
  } else if (arg === "--json") {
    jsonOutput = true;
  } else if (arg.startsWith("--")) {
    usage();
  } else {
    files.push(arg);
  }
}

if (repoPath !== null) {
  if (files.length > 0 || !["tracked", "staged", "all"].includes(scope) || !["public", "private"].includes(profile)) {
    usage();
  }
  const result = await runRepoPreflight(repoPath, {
    scope,
    profile,
    ...(maxFileKb !== null ? { maxFileKb } : {}),
    configPath,
    allowNonGitFallback: allowNonGit,
  });
  if (jsonOutput) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    const out = result.ok ? process.stdout : process.stderr;
    out.write(formatPreflightText(result));
  }
  process.exit(result.ok ? 0 : 1);
}

if (files.length === 0 || !["auto", "index", "inventory", "transaction", "credential"].includes(kind)) {
  usage();
}

let hasError = false;
for (const target of files) {
  const resolved = path.resolve(target);
  const payload = JSON.parse(await readFile(resolved, "utf8"));
  const effectiveKind =
    kind !== "auto"
      ? kind
      : Object.hasOwn(payload, "transaction_id")
        ? "transaction"
        : Object.hasOwn(payload, "snapshotId")
          ? "inventory"
          : payload.contractVersion === "vault-adapter-v1"
            ? "credential"
            : "index";
  const result =
    effectiveKind === "transaction"
      ? validateTransactionManifest(payload)
      : effectiveKind === "inventory"
        ? validateInventorySummary(payload)
        : effectiveKind === "credential"
          ? validateCredentialContract(payload)
          : validateIndexRecord(payload);
  if (!result.valid) {
    hasError = true;
    process.stderr.write(`FAIL (${effectiveKind}): ${target}\n${JSON.stringify(result.errors, null, 2)}\n`);
  } else {
    process.stdout.write(`PASS (${effectiveKind}): ${target}\n`);
  }
}

process.exit(hasError ? 1 : 0);
