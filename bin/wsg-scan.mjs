#!/usr/bin/env node
import { resolveEffectivePolicy } from "../lib/policy.mjs";
import { scanWorkspace } from "../lib/scanner.mjs";

function usage() {
  process.stderr.write(
    "Usage: wsg-scan [--root <dir>]... [--out <isolated-index-dir>] [--max-depth <n>] [--max-entries <n>] [--top <n>] [--max-items <n>] [--large-file-kb <n>] [--stale-days <n>] [--exclude <dir>]... [--config <policy.json>] [--preferences <prefs.json>] [--json]\n",
  );
  process.exit(2);
}

const args = process.argv.slice(2);
const roots = [];
const excludeDirs = [];
let outputDir = null;
let maxDepth;
let maxEntries;
let topN;
let maxItems;
let largeFileKb;
let staleScriptDays;
let configPath = null;
let preferencesFile = process.env.WSG_PREFERENCES_FILE ?? null;
let jsonOutput = false;

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--root" && i + 1 < args.length) roots.push(args[++i]);
  else if (arg === "--out" && i + 1 < args.length) outputDir = args[++i];
  else if (arg === "--max-depth" && i + 1 < args.length) maxDepth = Number(args[++i]);
  else if (arg === "--max-entries" && i + 1 < args.length) maxEntries = Number(args[++i]);
  else if (arg === "--top" && i + 1 < args.length) topN = Number(args[++i]);
  else if (arg === "--max-items" && i + 1 < args.length) maxItems = Number(args[++i]);
  else if (arg === "--large-file-kb" && i + 1 < args.length) largeFileKb = Number(args[++i]);
  else if (arg === "--stale-days" && i + 1 < args.length) staleScriptDays = Number(args[++i]);
  else if (arg === "--exclude" && i + 1 < args.length) excludeDirs.push(args[++i]);
  else if (arg === "--config" && i + 1 < args.length) configPath = args[++i];
  else if (arg === "--preferences" && i + 1 < args.length) preferencesFile = args[++i];
  else if (arg === "--json") jsonOutput = true;
  else if (arg.startsWith("--")) usage();
  else roots.push(arg);
}

if (roots.length === 0) usage();

const policyRes = await resolveEffectivePolicy({ preferencesFile });
const res = await scanWorkspace(roots, {
  outputDir,
  ...(maxDepth !== undefined ? { maxDepth } : {}),
  ...(maxEntries !== undefined ? { maxEntries } : {}),
  ...(topN !== undefined ? { topN } : {}),
  ...(maxItems !== undefined ? { maxItems } : {}),
  ...(largeFileKb !== undefined ? { largeFileKb } : {}),
  ...(staleScriptDays !== undefined ? { staleScriptDays } : {}),
  excludeDirs,
  configPath,
  policy: policyRes.ok ? policyRes.policy : null,
});

if (!res.ok) {
  process.stderr.write((jsonOutput ? JSON.stringify(res, null, 2) : `ERROR (${res.reason}): ${res.message ?? ""}`) + "\n");
  process.exit(1);
}

if (jsonOutput) {
  process.stdout.write(JSON.stringify(res, null, 2) + "\n");
} else {
  process.stdout.write(
    `SCAN PASS: files=${res.totals.totalFiles} bytes=${res.totals.totalBytes} duplicates=${res.duplicates.clusterCount} reclaimable=${res.duplicates.totalReclaimableBytes} smells=${res.smells.length}\n`,
  );
  for (const c of res.duplicates.topClusters) {
    process.stdout.write(`  [DUP:${c.count}] ${c.reclaimableBytes} B :: ${c.paths.join(" | ")}\n`);
  }
  for (const s of res.smells) {
    process.stdout.write(`  [SMELL:${s.smell}] count=${s.count ?? s.duplicateClusters ?? s.groups?.length ?? 0}\n`);
  }
  if (res.indexArtifacts) {
    process.stdout.write(`  [INDEX] summary=${res.indexArtifacts.summaryPath}\n`);
  }
}
