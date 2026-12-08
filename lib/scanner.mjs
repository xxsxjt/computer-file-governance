import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { suggestClassification } from "./classification-suggestions.mjs";
import { checkPathContainment, hasLinkOnChain, validateInventorySummary } from "./governance-validator.mjs";
import { buildSecondaryIndex, QUERY_SEMANTICS } from "./secondary-index.mjs";

const DEFAULT_EXCLUDE_DIRS = new Set([
  ".git",
  ".gradle",
  ".cache",
  "node_modules",
  ".pnpm-store",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  "dist",
  "build",
  "target",
  "$RECYCLE.BIN",
  "System Volume Information",
  ".Trash",
]);

const SCRIPT_EXTENSIONS = new Set([".py", ".sh", ".ps1", ".mjs", ".cjs", ".js", ".bat", ".cmd"]);
const ISOLATED_NAMES = new Set(["temporary", "scratch", "tmp", "working", "evidence", "cache", "private"]);
const UNIT_TEST_DIR_NAMES = new Set(["test", "tests", "__tests__", "spec"]);
const LOG_DIR_SEGMENT_RE = /^logs(?:\.pre-.*)?$/i;
const BUILD_OUTPUT_DIR_NAMES = new Set(["obj", "out", "release", "publish"]);
const BUILD_CONFIG_DIR_NAMES = new Set(["release", "debug"]);

// Classify (never exclude) compiled/packaged output so duplicate statistics can separate
// rebuildable artifacts from real redundancy. `bin/` alone is NOT treated as build output
// because many repositories keep source entrypoints there; only `bin/Release|Debug` counts.
function isBuildArtifactPath(parentSegs) {
  for (let i = 0; i < parentSegs.length; i += 1) {
    const seg = parentSegs[i].toLowerCase();
    if (BUILD_OUTPUT_DIR_NAMES.has(seg)) return true;
    if (seg === "bin" && i + 1 < parentSegs.length && BUILD_CONFIG_DIR_NAMES.has(parentSegs[i + 1].toLowerCase())) return true;
  }
  return false;
}
const HEAD_TAIL_SAMPLE_BYTES = 8192;
const LARGE_FILE_DEFAULT_KB = 1024;
const DEFAULT_MAX_DEPTH = 12;
const DEFAULT_MAX_ENTRIES = 50000;
const DEFAULT_TOP_N = 10;
const DEFAULT_MAX_ITEMS = 20;
const DEFAULT_STALE_DAYS = 7;

function toPosix(p) {
  return String(p ?? "").replace(/\\/g, "/");
}

function makeRootId(rootPath, index) {
  const base = path.basename(rootPath).replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || `root-${index + 1}`;
  return base.slice(0, 48);
}

async function inspectDirNoLink(dirPath) {
  const st = await lstat(dirPath).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) {
    return null;
  }
  return st;
}

async function computeHeadTailFingerprint(filePath, size) {
  const handle = await open(filePath, "r");
  try {
    const hash = createHash("sha256");
    const headLen = Math.min(HEAD_TAIL_SAMPLE_BYTES, size);
    const headBuf = Buffer.allocUnsafe(headLen);
    await handle.read(headBuf, 0, headLen, 0);
    hash.update(headBuf);
    if (size > HEAD_TAIL_SAMPLE_BYTES) {
      const tailLen = Math.min(HEAD_TAIL_SAMPLE_BYTES, size - headLen);
      const tailOffset = Math.max(headLen, size - tailLen);
      const tailBuf = Buffer.allocUnsafe(tailLen);
      await handle.read(tailBuf, 0, tailLen, tailOffset);
      hash.update(tailBuf);
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

async function computeFullSha256(filePath) {
  const hash = createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", resolve);
    stream.on("error", reject);
  });
  return hash.digest("hex");
}

async function checkScriptHeader(filePath) {
  try {
    const handle = await open(filePath, "r");
    try {
      const buf = Buffer.allocUnsafe(1024);
      const { bytesRead } = await handle.read(buf, 0, 1024, 0);
      const head = buf.subarray(0, bytesRead).toString("utf8").toLowerCase();
      const hasPurpose = head.includes("purpose") || head.includes("用途");
      const hasUsage = head.includes("usage") || head.includes("用法");
      const hasRetention = head.includes("retention") || head.includes("保留");
      return hasPurpose && hasUsage && hasRetention;
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

async function loadScanExcludes(options) {
  let fileExcludes = [];
  if (options.configPath) {
    const cfg = JSON.parse(await readFile(path.resolve(options.configPath), "utf8"));
    const raw = cfg.exclude_dirs ?? cfg.excludeDirs ?? cfg.ignore_paths ?? cfg.ignorePaths ?? [];
    if (Array.isArray(raw)) fileExcludes = raw.map((x) => String(x).trim()).filter(Boolean);
  }
  const policyRaw = options.policy?.scanner?.exclude_dirs ?? options.policy?.scanner?.excludeDirs ?? [];
  const policyExcludes = Array.isArray(policyRaw) ? policyRaw.map((x) => String(x).trim()).filter(Boolean) : [];
  const extra = Array.isArray(options.excludeDirs) ? options.excludeDirs.map((x) => String(x).trim()).filter(Boolean) : [];
  return new Set([...DEFAULT_EXCLUDE_DIRS, ...policyExcludes, ...fileExcludes, ...extra]);
}

function summarizeMatchedGroups(resolvedRoots, policy) {
  const groups = policy?.workspace_topology?.project_groups ?? {};
  const matches = [];
  for (const [groupName, group] of Object.entries(groups)) {
    const related = Array.isArray(group?.related_paths) ? group.related_paths : [];
    const hit = resolvedRoots.some((root) => checkPathContainment(root, related).contained || related.some((r) => checkPathContainment(path.resolve(r), [root]).contained));
    if (hit) {
      matches.push({ group: groupName, mode: group.mode ?? "split_linked", related_paths: related });
    }
  }
  return matches;
}

export async function scanWorkspace(rawRoots, options = {}) {
  const rootList = Array.isArray(rawRoots) ? rawRoots : rawRoots ? [rawRoots] : [];
  if (rootList.length === 0) {
    return { ok: false, reason: "roots_required", message: "At least one scan root directory is required." };
  }

  const maxDepth = Number.isInteger(options.maxDepth) && options.maxDepth >= 0 ? options.maxDepth : DEFAULT_MAX_DEPTH;
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries >= 1 ? options.maxEntries : DEFAULT_MAX_ENTRIES;
  const topN = Number.isInteger(options.topN) && options.topN >= 1 ? options.topN : DEFAULT_TOP_N;
  const maxItems = Number.isInteger(options.maxItems) && options.maxItems >= 1 ? options.maxItems : DEFAULT_MAX_ITEMS;
  const largeFileKb = Number(options.largeFileKb) > 0 ? Number(options.largeFileKb) : LARGE_FILE_DEFAULT_KB;
  const largeFileBytes = largeFileKb * 1024;
  const staleScriptDays = Number(options.staleScriptDays) >= 0 ? Number(options.staleScriptDays) : DEFAULT_STALE_DAYS;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const staleCutoffMs = staleScriptDays * 24 * 60 * 60 * 1000;

  const resolvedRoots = rootList.map((r) => path.resolve(String(r)));
  for (const resolved of resolvedRoots) {
    if (Array.isArray(options.authorizedRoots)) {
      if (options.authorizedRoots.length === 0) {
        return { ok: false, reason: "authorized_roots_required", message: "No authorizedRoots configured." };
      }
      const containment = checkPathContainment(resolved, options.authorizedRoots);
      if (!containment.contained) {
        return { ok: false, reason: "path_outside_authorized_roots", message: `Root '${resolved}' is outside authorized_roots.` };
      }
      const chain = await hasLinkOnChain(path.parse(resolved).root, resolved);
      if (chain.hasLink) {
        return { ok: false, reason: "link_on_chain", linkPath: chain.linkPath };
      }
    }
    const rootStat = await inspectDirNoLink(resolved);
    if (!rootStat) {
      return { ok: false, reason: "invalid_scan_root", message: `Scan root must be an existing non-symlink directory: ${resolved}` };
    }
  }

  let resolvedOutputDir = null;
  if (options.outputDir) {
    resolvedOutputDir = path.resolve(String(options.outputDir));
    if (Array.isArray(options.authorizedRoots)) {
      const outContain = checkPathContainment(resolvedOutputDir, options.authorizedRoots);
      if (!outContain.contained) {
        return { ok: false, reason: "output_dir_outside_authorized_roots", message: `outputDir '${resolvedOutputDir}' is outside authorized_roots.` };
      }
    }
    if (checkPathContainment(resolvedOutputDir, resolvedRoots).contained) {
      return {
        ok: false,
        reason: "output_dir_inside_scan_root",
        message: "outputDir must sit outside scanned source trees so generated index metadata never pollutes project roots.",
      };
    }
    const outChain = await hasLinkOnChain(path.parse(resolvedOutputDir).root, resolvedOutputDir);
    if (outChain.hasLink) {
      return { ok: false, reason: "output_dir_link_on_chain", linkPath: outChain.linkPath };
    }
  }

  const excludeNames = await loadScanExcludes(options);
  const rootMeta = [];
  const usedIds = new Set();
  const fileRecords = [];
  const dirStats = new Map();
  const extStats = new Map();
  let totalDirs = 0;
  let totalBytes = 0;
  let excludedDirsSkipped = 0;
  let symlinkOrJunctionSkipped = 0;
  let errorsCount = 0;
  let truncated = false;
  let entryLimitHit = false;
  let depthLimitHit = false;
  const topLevelCoverage = [];

  for (let idx = 0; idx < resolvedRoots.length; idx += 1) {
    const rootPath = resolvedRoots[idx];
    let rootId = makeRootId(rootPath, idx);
    while (usedIds.has(rootId)) rootId = `${rootId}-${idx + 1}`;
    usedIds.add(rootId);
    rootMeta.push({ id: rootId, path: rootPath });

    async function walk(currentDir, relPrefix, depth) {
      if (fileRecords.length >= maxEntries) {
        truncated = true;
        entryLimitHit = true;
        return;
      }
      let entries;
      try {
        entries = await readdir(currentDir, { withFileTypes: true });
      } catch {
        errorsCount += 1;
        return;
      }
      // Track per top-level sub-directory coverage so truncated scans say exactly what was not seen.
      const levelCoverage = depth === 0 ? new Map() : null;
      if (levelCoverage) {
        for (const e of entries) {
          if (!e.isDirectory() || e.isSymbolicLink()) continue;
          const relName = relPrefix ? `${relPrefix}/${e.name}` : e.name;
          if (excludeNames.has(e.name) || excludeNames.has(relName)) continue;
          const cov = { path: path.join(currentDir, e.name), status: "not_visited" };
          levelCoverage.set(e.name, cov);
          topLevelCoverage.push(cov);
        }
      }
      for (const entry of entries) {
        if (fileRecords.length >= maxEntries) {
          truncated = true;
          entryLimitHit = true;
          return;
        }
        const fullPath = path.join(currentDir, entry.name);
        const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) {
          symlinkOrJunctionSkipped += 1;
          continue;
        }
        if (entry.isDirectory()) {
          if (excludeNames.has(entry.name) || excludeNames.has(relPosix)) {
            excludedDirsSkipped += 1;
            continue;
          }
          totalDirs += 1;
          const cov = levelCoverage?.get(entry.name) ?? null;
          if (depth < maxDepth) {
            await walk(fullPath, relPosix, depth + 1);
            if (cov) cov.status = entryLimitHit ? "partial" : "complete";
          } else {
            truncated = true;
            depthLimitHit = true;
            if (cov) cov.status = "depth_limited";
          }
          continue;
        }
        if (!entry.isFile()) continue;

        const st = await lstat(fullPath).catch(() => null);
        if (!st || st.isSymbolicLink() || !st.isFile()) continue;

        const suggestion = suggestClassification({ name: entry.name, directoryContext: relPrefix });
        const ext = path.posix.extname(entry.name).toLowerCase() || "(none)";
        const bucketDir = relPrefix ? path.join(rootPath, relPrefix) : rootPath;

        const dirBucket = dirStats.get(bucketDir) ?? { path: bucketDir, files: 0, bytes: 0 };
        dirBucket.files += 1;
        dirBucket.bytes += st.size;
        dirStats.set(bucketDir, dirBucket);

        const extBucket = extStats.get(ext) ?? { ext, files: 0, bytes: 0 };
        extBucket.files += 1;
        extBucket.bytes += st.size;
        extStats.set(ext, extBucket);

        totalBytes += st.size;
        fileRecords.push({
          rootId,
          rootPath,
          relativePath: relPosix,
          fullPath,
          name: entry.name,
          ext,
          bytes: st.size,
          mtimeMs: st.mtimeMs,
          mtimeUtc: new Date(st.mtimeMs).toISOString(),
          role: suggestion.suggested.role,
          privacy: suggestion.suggested.privacy,
          lifecycle: suggestion.suggested.lifecycle,
          buildArtifact: isBuildArtifactPath(relPrefix ? relPrefix.split("/") : []),
          sha256: null,
        });
      }
    }

    await walk(rootPath, "", 0);
  }

  // Two-phase deduplication on non-empty files (Phase 1: size, Phase 2A: head+tail, Phase 2B: full SHA-256)
  const bySize = new Map();
  for (const rec of fileRecords) {
    if (rec.bytes <= 0) continue;
    if (!bySize.has(rec.bytes)) bySize.set(rec.bytes, []);
    bySize.get(rec.bytes).push(rec);
  }

  const byFullDigest = new Map();
  for (const [size, sizeGroup] of bySize) {
    if (sizeGroup.length < 2) continue;
    const bySample = new Map();
    for (const rec of sizeGroup) {
      if (size <= HEAD_TAIL_SAMPLE_BYTES * 2) {
        const digest = await computeFullSha256(rec.fullPath);
        rec.sha256 = digest;
        if (!byFullDigest.has(digest)) byFullDigest.set(digest, []);
        byFullDigest.get(digest).push(rec);
      } else {
        const sample = await computeHeadTailFingerprint(rec.fullPath, size);
        if (!bySample.has(sample)) bySample.set(sample, []);
        bySample.get(sample).push(rec);
      }
    }
    for (const sampleGroup of bySample.values()) {
      if (sampleGroup.length < 2) continue;
      for (const rec of sampleGroup) {
        const digest = await computeFullSha256(rec.fullPath);
        rec.sha256 = digest;
        if (!byFullDigest.has(digest)) byFullDigest.set(digest, []);
        byFullDigest.get(digest).push(rec);
      }
    }
  }

  const allClusters = [];
  let totalReclaimableBytes = 0;
  let buildArtifactReclaimableBytes = 0;
  for (const [digest, group] of byFullDigest) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => a.fullPath.localeCompare(b.fullPath));
    const reclaimableBytes = sorted[0].bytes * (sorted.length - 1);
    const buildArtifactOnly = sorted.every((r) => r.buildArtifact);
    totalReclaimableBytes += reclaimableBytes;
    if (buildArtifactOnly) buildArtifactReclaimableBytes += reclaimableBytes;
    allClusters.push({
      sha256: digest,
      count: sorted.length,
      bytesEach: sorted[0].bytes,
      reclaimableBytes,
      buildArtifactOnly,
      suggestedCanonicalPath: sorted[0].fullPath,
      paths: sorted.map((r) => r.fullPath),
    });
  }
  allClusters.sort((a, b) => b.reclaimableBytes - a.reclaimableBytes || a.sha256.localeCompare(b.sha256));
  const reviewClusters = allClusters.filter((c) => !c.buildArtifactOnly);
  const buildArtifactClusters = allClusters.filter((c) => c.buildArtifactOnly);
  const reviewReclaimableBytes = totalReclaimableBytes - buildArtifactReclaimableBytes;

  const largeFilesAll = fileRecords
    .filter((r) => r.bytes >= largeFileBytes)
    .sort((a, b) => b.bytes - a.bytes)
    .map((r) => ({ path: r.fullPath, bytes: r.bytes, mtimeUtc: r.mtimeUtc }));

  const tempScriptsAll = [];
  const boundaryLeaksAll = [];
  const logDirBuckets = new Map();
  const isolatedDirBuckets = new Map();
  let aggregatedLogFilesCount = 0;
  let aggregatedIsolatedFilesCount = 0;

  for (const rec of fileRecords) {
    const parts = rec.relativePath.split("/");
    const parentSegs = parts.slice(0, -1);
    const isolatedIdx = parentSegs.findIndex((seg) => ISOLATED_NAMES.has(seg));
    const inIsolatedSeg = isolatedIdx >= 0;
    const inUnitTestDir = parentSegs.some((seg) => UNIT_TEST_DIR_NAMES.has(seg.toLowerCase()));
    const isRootFile = parts.length === 1;
    const isLogFile = /\.log$/i.test(rec.name);
    const isBakOrLog = /\.(?:bak|log)$/i.test(rec.name);
    const isGenericTempName = /^(?:tmp|temp|scratch|debug[-_])/i.test(rec.name) || /\.(?:tmp|bak|log)$/i.test(rec.name);
    // `test-*` / `test_*` alone is a weak signal (commonly a real test or audit script);
    // only flag it when it sits loose at the scan root or inside an isolated slot.
    const isTestPrefixed = /^test[-_]/i.test(rec.name);

    const logDirIdx = isLogFile && !inIsolatedSeg ? parentSegs.findIndex((seg) => LOG_DIR_SEGMENT_RE.test(seg)) : -1;
    if (inIsolatedSeg) {
      const isoDirPath = path.join(rec.rootPath, ...parentSegs.slice(0, isolatedIdx + 1));
      const bucket = isolatedDirBuckets.get(isoDirPath) ?? {
        dir: isoDirPath,
        rule: "isolated_dir_in_scan_root",
        filesCount: 0,
        totalBytes: 0,
      };
      bucket.filesCount += 1;
      bucket.totalBytes += rec.bytes;
      isolatedDirBuckets.set(isoDirPath, bucket);
      aggregatedIsolatedFilesCount += 1;
    } else if (logDirIdx >= 0) {
      const logDirPath = path.join(rec.rootPath, ...parentSegs.slice(0, logDirIdx + 1));
      const existing = logDirBuckets.get(logDirPath) ?? {
        dir: logDirPath,
        rule: "aggregated_log_dir",
        logFilesCount: 0,
        totalBytes: 0,
      };
      existing.logFilesCount += 1;
      existing.totalBytes += rec.bytes;
      logDirBuckets.set(logDirPath, existing);
      aggregatedLogFilesCount += 1;
    } else if (isBakOrLog) {
      boundaryLeaksAll.push({ path: rec.fullPath, rule: "backup_or_log_file" });
    }

    if (
      SCRIPT_EXTENSIONS.has(rec.ext) &&
      (inIsolatedSeg || (!inUnitTestDir && (isGenericTempName || (isTestPrefixed && isRootFile))))
    ) {
      const hasHeader = await checkScriptHeader(rec.fullPath);
      const ageDays = Math.floor(Math.max(0, nowMs - rec.mtimeMs) / (24 * 60 * 60 * 1000));
      const stale = nowMs - rec.mtimeMs >= staleCutoffMs;
      tempScriptsAll.push({
        path: rec.fullPath,
        hasThreeLineHeader: hasHeader,
        ageDays,
        stale,
        suggestedTier: stale ? "discard_or_archive" : "review_triage",
      });
    }
  }

  const tempScriptDirBuckets = new Map();
  for (const s of tempScriptsAll) {
    const dir = path.dirname(s.path);
    const bucket = tempScriptDirBuckets.get(dir) ?? { dir, count: 0, staleCount: 0, unannotatedCount: 0 };
    bucket.count += 1;
    if (s.stale) bucket.staleCount += 1;
    if (!s.hasThreeLineHeader) bucket.unannotatedCount += 1;
    tempScriptDirBuckets.set(dir, bucket);
  }
  const tempScriptTopDirs = [...tempScriptDirBuckets.values()].sort(
    (a, b) => b.count - a.count || a.dir.localeCompare(b.dir),
  );

  const matchedProjectGroups = summarizeMatchedGroups(resolvedRoots, options.policy ?? null);
  const smells = [];
  if (matchedProjectGroups.length > 0 && resolvedRoots.length === 1) {
    smells.push({
      smell: "split_multi_end_siblings",
      message: "Target belongs to a linked multi-end project_group; verify sibling paths via wsg_get_policy before reorganizing.",
      groups: matchedProjectGroups,
    });
  }
  const aggregatedLogDirs = [...logDirBuckets.values()].sort(
    (a, b) => b.logFilesCount - a.logFilesCount || a.dir.localeCompare(b.dir),
  );
  const aggregatedIsolatedDirs = [...isolatedDirBuckets.values()].sort(
    (a, b) => b.filesCount - a.filesCount || b.totalBytes - a.totalBytes || a.dir.localeCompare(b.dir),
  );
  const totalBoundaryLeakFiles = boundaryLeaksAll.length + aggregatedLogFilesCount + aggregatedIsolatedFilesCount;
  if (totalBoundaryLeakFiles > 0) {
    smells.push({
      smell: "artifact_boundary_leak",
      count: totalBoundaryLeakFiles,
      uncollapsedCount: boundaryLeaksAll.length,
      aggregatedLogDirCount: aggregatedLogDirs.length,
      aggregatedLogFilesCount,
      aggregatedIsolatedDirCount: aggregatedIsolatedDirs.length,
      aggregatedIsolatedFilesCount,
      samples: boundaryLeaksAll.slice(0, maxItems),
      aggregatedIsolatedDirs: aggregatedIsolatedDirs.slice(0, maxItems),
      aggregatedLogDirs: aggregatedLogDirs.slice(0, maxItems),
      truncated:
        boundaryLeaksAll.length > maxItems || aggregatedLogDirs.length > maxItems || aggregatedIsolatedDirs.length > maxItems,
    });
  }
  if (allClusters.length > 0) {
    smells.push({
      smell: "duplicate_or_zombie_dirs",
      duplicateClusters: allClusters.length,
      reclaimableBytes: totalReclaimableBytes,
      reviewClusters: reviewClusters.length,
      reviewReclaimableBytes,
      buildArtifactOnlyClusters: buildArtifactClusters.length,
      buildArtifactReclaimableBytes,
      note: "REVIEW_ONLY duplicate signals; human confirmation required before any move/archive/delete.",
    });
  }
  if (tempScriptsAll.some((s) => s.stale || !s.hasThreeLineHeader)) {
    smells.push({
      smell: "stale_or_unannotated_temp_scripts",
      count: tempScriptsAll.filter((s) => s.stale || !s.hasThreeLineHeader).length,
      samples: tempScriptsAll.filter((s) => s.stale || !s.hasThreeLineHeader).slice(0, maxItems),
    });
  }

  let indexArtifacts = null;
  if (resolvedOutputDir) {
    await mkdir(resolvedOutputDir, { recursive: true });
    const manifestPath = path.join(resolvedOutputDir, "manifest.jsonl");
    const summaryPath = path.join(resolvedOutputDir, "inventory-summary.json");
    const indexPath = path.join(resolvedOutputDir, "secondary-index.json");

    const rows = fileRecords.map((rec) =>
      JSON.stringify({
        recordType: "entry",
        rootId: rec.rootId,
        relativePath: rec.relativePath,
        kind: "file",
        bytes: rec.bytes,
        mtimeUtc: rec.mtimeUtc,
        role: rec.role,
        privacy: rec.privacy,
        lifecycle: rec.lifecycle,
        ...(rec.sha256 ? { content_fingerprint: { algorithm: "sha256", digest: rec.sha256 } } : {}),
      }),
    );
    const manifestBody = rows.length > 0 ? `${rows.join("\n")}\n` : "\n";
    await writeFile(manifestPath, manifestBody, "utf8");
    const manifestBuf = Buffer.from(manifestBody, "utf8");
    const manifestSha256 = createHash("sha256").update(manifestBuf).digest("hex");
    const stamp = new Date().toISOString();

    const summary = {
      schemaVersion: 1,
      snapshotId: `snapshot:wsg-scan-${Date.now()}`,
      generatedAtUtc: stamp,
      validatedAtUtc: stamp,
      manifestPath,
      manifestBytes: manifestBuf.length,
      manifestSha256,
      manifestEntryCount: fileRecords.length,
      manifestFormat: "jsonl",
      querySemantics: QUERY_SEMANTICS,
      collector: {
        id: "collector:wsg-scan",
        version: "0.8.2",
        operatorRef: "operator:wsg-scan",
        sourceKind: "host_collector",
        authorityStatus: "registered_authority",
      },
      scope: {
        authorizationRef: "authorization:explicit-scan",
        authorizedRootIds: rootMeta.map((r) => r.id),
        allowedOperations: ["read_metadata"],
        coverage: {
          mode: "bounded_recursive",
          maxEntries,
          maxDepth,
          followReparsePoints: false,
          followMounts: false,
          boundaryPolicy: "hold_without_traversal",
          includedKinds: ["file", "directory", "reparse"],
          includedCount: fileRecords.length,
          skippedCount: excludedDirsSkipped + symlinkOrJunctionSkipped,
        },
      },
      roots: rootMeta,
      skipped: [
        ...(symlinkOrJunctionSkipped > 0 ? [{ reason: "boundary_hold", count: symlinkOrJunctionSkipped }] : []),
        ...(excludedDirsSkipped > 0 ? [{ reason: "owner_excluded", count: excludedDirsSkipped }] : []),
      ],
      freshness: {
        status: "current",
        checkedAt: stamp,
        maxAgeMs: 24 * 60 * 60 * 1000,
        reasons: [],
      },
    };
    const valid = validateInventorySummary(summary);
    if (!valid.valid) {
      throw new Error(`scanner_generated_invalid_summary: ${JSON.stringify(valid.errors)}`);
    }
    await writeFile(summaryPath, JSON.stringify(summary, null, 2) + "\n", "utf8");
    const secondary = await buildSecondaryIndex({ manifestPath, summary });
    await writeFile(indexPath, JSON.stringify(secondary) + "\n", "utf8");
    indexArtifacts = { outputDir: resolvedOutputDir, manifestPath, summaryPath, indexPath };
  }

  const byDirectory = [...dirStats.values()].sort((a, b) => b.bytes - a.bytes).slice(0, topN);
  const byExtension = [...extStats.values()].sort((a, b) => b.bytes - a.bytes).slice(0, topN);

  const covPartial = topLevelCoverage.filter((c) => c.status === "partial").map((c) => c.path);
  const covNotVisited = topLevelCoverage.filter((c) => c.status === "not_visited").map((c) => c.path);
  const covDepthLimited = topLevelCoverage.filter((c) => c.status === "depth_limited").map((c) => c.path);
  const coverage = {
    complete: !truncated,
    stopReasons: [...(entryLimitHit ? ["max_entries"] : []), ...(depthLimitHit ? ["max_depth"] : [])],
    maxEntries,
    maxDepth,
    topLevelDirs: {
      total: topLevelCoverage.length,
      complete: topLevelCoverage.filter((c) => c.status === "complete").length,
      partial: covPartial.length,
      notVisited: covNotVisited.length,
      depthLimited: covDepthLimited.length,
    },
    ...(truncated
      ? {
          partialDirs: covPartial.slice(0, maxItems),
          notVisitedDirs: covNotVisited.slice(0, maxItems),
          notVisitedTruncated: covNotVisited.length > maxItems,
          hint: "Summary covers visited subtrees only. Re-run per listed sub-directory or raise maxEntries for full coverage.",
        }
      : {}),
  };

  return {
    ok: true,
    mode: "read_only_bounded_scan",
    roots: resolvedRoots,
    totals: {
      totalFiles: fileRecords.length,
      totalDirs,
      totalBytes,
      excludedDirsSkipped,
      symlinkOrJunctionSkipped,
      errorsCount,
      truncated,
    },
    coverage,
    byDirectory: { shown: byDirectory.length, total: dirStats.size, items: byDirectory },
    byExtension: { shown: byExtension.length, total: extStats.size, items: byExtension },
    duplicates: {
      clusterCount: allClusters.length,
      totalReclaimableBytes,
      reviewClusterCount: reviewClusters.length,
      reviewReclaimableBytes,
      actionPolicy: "REVIEW_ONLY",
      topClusters: reviewClusters.slice(0, topN),
      truncated: reviewClusters.length > topN,
      buildArtifacts: {
        clusterCount: buildArtifactClusters.length,
        reclaimableBytes: buildArtifactReclaimableBytes,
        note: "Clusters whose every copy sits in obj/, out/, release/, publish/ or bin/Release|Debug; usually rebuildable output rather than real redundancy.",
        topClusters: buildArtifactClusters.slice(0, Math.min(3, topN)),
      },
    },
    largeFiles: {
      thresholdKb: largeFileKb,
      total: largeFilesAll.length,
      items: largeFilesAll.slice(0, maxItems),
      truncated: largeFilesAll.length > maxItems,
    },
    tempScriptCandidates: {
      staleCutoffDays: staleScriptDays,
      total: tempScriptsAll.length,
      directoryCount: tempScriptDirBuckets.size,
      topDirectories: tempScriptTopDirs.slice(0, topN),
      items: tempScriptsAll.slice(0, maxItems),
      truncated: tempScriptsAll.length > maxItems,
    },
    smells,
    matchedProjectGroups,
    ...(indexArtifacts ? { indexArtifacts } : {}),
    limits: [
      "Read-only scan inside explicit roots; symlinks and junctions are never traversed.",
      "Duplicate hashing skips 0-byte files and uses two-phase size + head/tail + SHA-256 verification.",
      "Output is truncated safely for AI context; no file is moved, overwritten, or deleted.",
    ],
  };
}
