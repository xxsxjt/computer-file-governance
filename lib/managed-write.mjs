import { exec } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { checkPathContainment, hasLinkOnChain, scanTextForPublicBoundaryLeaks } from "./governance-validator.mjs";

const execAsync = promisify(exec);
const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const DEFAULT_MAX_LOOKUP_BYTES = 256 * 1024;
const DEFAULT_MAX_LOOKUP_FILES = 500;
const DEFAULT_LOCK_STALE_MS = 10 * 60 * 1000;
const DEFAULT_CHECK_TIMEOUT_MS = 30 * 1000;
const SKIP_DIRS = new Set([".git", "node_modules"]);

const SECRETS_ONLY_RULES = new Set([
  "private_key_block",
  "credential_token",
  "url_with_credentials",
  "jwt_material",
  "cn_mobile_number",
  "cn_resident_id",
]);

const PRIVATE_AND_TAILSCALE_IP_PATTERNS = [
  {
    id: "tailscale_cgnat_ip",
    regex: /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g,
  },
  {
    id: "private_rfc1918_ip",
    regex: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g,
  },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isMissing = (err) => err?.code === "ENOENT" || err?.code === "ENOTDIR";
const comparablePath = (targetPath) =>
  process.platform === "win32" ? path.resolve(targetPath).toLowerCase() : path.resolve(targetPath);

async function lstatOrNull(targetPath) {
  try {
    return await lstat(targetPath);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

async function digestFile(filePath) {
  const info = await lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error("digest_requires_regular_file");
  }
  const hash = createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", resolve);
    stream.on("error", reject);
  });
  return { sha256: hash.digest("hex"), bytes: info.size };
}

function digestBuffer(buf) {
  return {
    sha256: createHash("sha256").update(buf).digest("hex"),
    bytes: buf.length,
  };
}

async function renameWithRetry(fromPath, toPath) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rename(fromPath, toPath);
      return;
    } catch (err) {
      if (!RETRYABLE_RENAME_CODES.has(err?.code) || attempt === 4) throw err;
      await sleep(25 * (attempt + 1));
    }
  }
}

async function assertNoLinkForPath(targetPath) {
  const resolved = path.resolve(targetPath);
  const root = path.parse(resolved).root;
  const check = await hasLinkOnChain(root, resolved);
  if (check.hasLink) {
    return { ok: false, linkPath: check.linkPath };
  }
  return { ok: true, linkPath: null };
}

function scanLeaksWithProfile(text, leakProfile = "strict") {
  if (leakProfile === "off") return [];
  const findings = scanTextForPublicBoundaryLeaks(text);
  const filtered =
    leakProfile === "secrets_only"
      ? findings.filter((item) => SECRETS_ONLY_RULES.has(item.rule))
      : findings;

  if (leakProfile === "strict") {
    const lines = String(text).split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      for (const rule of PRIVATE_AND_TAILSCALE_IP_PATTERNS) {
        rule.regex.lastIndex = 0;
        const match = rule.regex.exec(line);
        if (match) {
          filtered.push({
            line: idx + 1,
            rule: rule.id,
            snippet: match[0].slice(0, 4) + "…[" + match[0].length + " chars]",
          });
        }
      }
    }
  }
  return filtered;
}

async function writeAtomicFile(targetPath, contentBuffer, tmpSuffix) {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tmpPath = path.join(dir, `.${base}.cfg-mcp-tmp-${tmpSuffix}`);
  const expected = digestBuffer(contentBuffer);
  const handle = await open(tmpPath, "wx", 0o600);
  try {
    await handle.writeFile(contentBuffer);
    await handle.sync();
  } finally {
    await handle.close();
  }
  const verified = await digestFile(tmpPath);
  if (verified.sha256 !== expected.sha256 || verified.bytes !== expected.bytes) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw new Error("atomic_temp_digest_mismatch");
  }
  await renameWithRetry(tmpPath, targetPath);
  return expected;
}

async function acquireLock(lockDir, targetPath, txId, { lockTimeoutMs = 0, lockStaleMs = DEFAULT_LOCK_STALE_MS } = {}) {
  const linkCheck = await assertNoLinkForPath(lockDir);
  if (!linkCheck.ok) {
    return { ok: false, reason: "lock_dir_traverses_link", linkPath: linkCheck.linkPath };
  }
  await mkdir(lockDir, { recursive: true });

  const normalized = process.platform === "win32" ? path.resolve(targetPath).toLowerCase() : path.resolve(targetPath);
  const key = createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 32);
  const lockPath = path.join(path.resolve(lockDir), `${key}.lock`);
  const deadline = Date.now() + Math.max(0, lockTimeoutMs);

  while (true) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      const payload = {
        txId,
        pid: process.pid,
        host: os.hostname(),
        targetPath: path.resolve(targetPath),
        acquiredAt: new Date().toISOString(),
      };
      try {
        await handle.writeFile(JSON.stringify(payload, null, 2) + "\n", "utf8");
      } finally {
        await handle.close();
      }
      return {
        ok: true,
        lockPath,
        release: async () => {
          try {
            const current = JSON.parse(await readFile(lockPath, "utf8"));
            if (current.txId === txId) {
              await rm(lockPath, { force: true });
            }
          } catch {
            // Best-effort release if already gone or unreadable.
          }
        },
      };
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      // Check stale lock only when explicit lockStaleMs > 0 and expired.
      if (lockStaleMs > 0) {
        try {
          const existing = JSON.parse(await readFile(lockPath, "utf8"));
          const age = Date.now() - Date.parse(existing.acquiredAt ?? "");
          if (Number.isFinite(age) && age > lockStaleMs) {
            await rm(lockPath, { force: true });
            continue;
          }
        } catch {
          // Treat unreadable lock as held unless expired via mtime.
        }
      }
      if (Date.now() >= deadline) {
        let holder = null;
        try {
          holder = JSON.parse(await readFile(lockPath, "utf8"));
        } catch {
          holder = null;
        }
        return { ok: false, reason: "lock_conflict", lockPath, holder };
      }
      await sleep(25);
    }
  }
}

async function runPostWriteCheck(cmd, cwd, timeoutMs) {
  if (!cmd || typeof cmd !== "string" || !cmd.trim()) {
    return { ran: false, ok: true, exitCode: 0, stdout: "", stderr: "" };
  }
  try {
    const { stdout, stderr } = await execAsync(cmd, {
      cwd: cwd || process.cwd(),
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    return {
      ran: true,
      ok: true,
      exitCode: 0,
      stdout: String(stdout ?? "").slice(0, 4000),
      stderr: String(stderr ?? "").slice(0, 4000),
    };
  } catch (err) {
    return {
      ran: true,
      ok: false,
      exitCode: typeof err?.code === "number" ? err.code : 1,
      killed: Boolean(err?.killed),
      stdout: String(err?.stdout ?? "").slice(0, 4000),
      stderr: String(err?.stderr ?? err?.message ?? "").slice(0, 4000),
    };
  }
}

export async function managedLookup({
  authorizedRoots,
  targetPath = null,
  query = null,
  limit = 40,
  maxBytesPerFile = DEFAULT_MAX_LOOKUP_BYTES,
  maxFiles = DEFAULT_MAX_LOOKUP_FILES,
} = {}) {
  if (!Array.isArray(authorizedRoots) || authorizedRoots.length === 0) {
    return { ok: false, status: "rejected", reason: "authorized_roots_required" };
  }

  if (targetPath) {
    const containment = checkPathContainment(targetPath, authorizedRoots);
    if (!containment.contained) {
      return { ok: false, status: "rejected", reason: `target_${containment.reason}`, targetPath };
    }
    const linkCheck = await hasLinkOnChain(containment.matchedRoot, containment.resolvedCandidate);
    if (linkCheck.hasLink) {
      return { ok: false, status: "hold", reason: "target_traverses_link", linkPath: linkCheck.linkPath };
    }
    const st = await lstatOrNull(containment.resolvedCandidate);
    if (!st) {
      return { ok: false, status: "not_found", reason: "target_missing", targetPath: containment.resolvedCandidate };
    }
    if (st.isSymbolicLink()) {
      return { ok: false, status: "hold", reason: "target_is_symlink", targetPath: containment.resolvedCandidate };
    }
    if (st.isDirectory()) {
      const entries = (await readdir(containment.resolvedCandidate, { withFileTypes: true }))
        .filter((e) => !SKIP_DIRS.has(e.name))
        .slice(0, limit)
        .map((e) => ({
          name: e.name,
          kind: e.isSymbolicLink() ? "symlink" : e.isDirectory() ? "directory" : "file",
        }));
      return {
        ok: true,
        status: "ok",
        kind: "directory",
        path: containment.resolvedCandidate,
        root: containment.matchedRoot,
        entries,
      };
    }
    if (st.size > maxBytesPerFile) {
      return {
        ok: false,
        status: "rejected",
        reason: "file_exceeds_lookup_limit",
        path: containment.resolvedCandidate,
        bytes: st.size,
        limitBytes: maxBytesPerFile,
      };
    }
    const buf = await readFile(containment.resolvedCandidate);
    return {
      ok: true,
      status: "ok",
      kind: "file",
      path: containment.resolvedCandidate,
      root: containment.matchedRoot,
      ...digestBuffer(buf),
      mtimeUtc: st.mtime.toISOString(),
      content: buf.toString("utf8"),
    };
  }

  const needle = String(query ?? "").trim().toLowerCase();
  if (!needle) {
    return { ok: false, status: "rejected", reason: "query_or_target_path_required" };
  }

  const hits = [];
  let scannedFiles = 0;

  async function scanDir(root, dirPath) {
    if (hits.length >= limit || scannedFiles >= maxFiles) return;
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (hits.length >= limit || scannedFiles >= maxFiles) break;
      if (SKIP_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        await scanDir(root, fullPath);
      } else if (entry.isFile()) {
        scannedFiles += 1;
        const rel = path.relative(root, fullPath).replace(/\\/g, "/");
        if (rel.toLowerCase().includes(needle)) {
          const st = await lstatOrNull(fullPath);
          hits.push({
            root,
            relativePath: rel,
            path: fullPath,
            matchType: "path",
            bytes: st?.size ?? null,
          });
          if (hits.length >= limit) break;
          continue;
        }
        const st = await lstatOrNull(fullPath);
        if (!st || st.size > maxBytesPerFile) continue;
        const buf = await readFile(fullPath);
        if (buf.includes(0)) continue;
        const lines = buf.toString("utf8").split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx += 1) {
          if (lines[idx].toLowerCase().includes(needle)) {
            hits.push({
              root,
              relativePath: rel,
              path: fullPath,
              matchType: "content",
              line: idx + 1,
              excerpt: lines[idx].trim().slice(0, 180),
              bytes: st.size,
            });
            break;
          }
        }
      }
    }
  }

  for (const root of authorizedRoots) {
    const resolvedRoot = path.resolve(root);
    const rootLink = await assertNoLinkForPath(resolvedRoot);
    if (!rootLink.ok) continue;
    const st = await lstatOrNull(resolvedRoot);
    if (!st || !st.isDirectory() || st.isSymbolicLink()) continue;
    await scanDir(resolvedRoot, resolvedRoot);
  }

  return {
    ok: true,
    status: "ok",
    query,
    scannedFiles,
    truncated: hits.length >= limit || scannedFiles >= maxFiles,
    hits,
  };
}

async function validateTargetLocation({ targetPath, mode, oldText, allowCreate, authorizedRoots }) {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    return { ok: false, status: "rejected", reason: "target_path_required" };
  }
  const containment = checkPathContainment(targetPath, authorizedRoots);
  if (!containment.contained) {
    return {
      ok: false,
      status: "rejected",
      reason: `target_${containment.reason}`,
      targetPath,
    };
  }
  const resolvedTarget = containment.resolvedCandidate;
  const linkCheck = await hasLinkOnChain(containment.matchedRoot, resolvedTarget);
  if (linkCheck.hasLink) {
    return {
      ok: false,
      status: "hold",
      reason: "target_traverses_link",
      linkPath: linkCheck.linkPath,
    };
  }

  const effectiveMode = mode ?? (typeof oldText === "string" ? "replace" : "overwrite");
  if (!["replace", "overwrite", "create"].includes(effectiveMode)) {
    return { ok: false, status: "rejected", reason: "unsupported_write_mode", mode: effectiveMode };
  }

  const existingStat = await lstatOrNull(resolvedTarget);
  if (existingStat) {
    if (existingStat.isSymbolicLink()) {
      return { ok: false, status: "hold", reason: "target_is_symlink", targetPath: resolvedTarget };
    }
    if (!existingStat.isFile()) {
      return { ok: false, status: "rejected", reason: "target_not_regular_file", targetPath: resolvedTarget };
    }
    if (effectiveMode === "create") {
      return { ok: false, status: "hold", reason: "destination_exists_conflict", targetPath: resolvedTarget };
    }
  } else {
    if (effectiveMode === "replace") {
      return { ok: false, status: "rejected", reason: "target_missing_for_replace", targetPath: resolvedTarget };
    }
    if (effectiveMode === "overwrite" && !allowCreate) {
      return { ok: false, status: "rejected", reason: "target_missing_create_not_allowed", targetPath: resolvedTarget };
    }
  }

  return {
    ok: true,
    resolvedTarget,
    matchedRoot: containment.matchedRoot,
    effectiveMode,
  };
}

async function prepareItemUnderLock({
  resolvedTarget,
  matchedRoot,
  effectiveMode,
  oldText,
  content,
  leakProfile,
  requireLf,
  normalizeLf,
}) {
  const currentStat = await lstatOrNull(resolvedTarget);
  let originalBuffer = null;
  let nextContent = normalizeLf ? content.replace(/\r\n/g, "\n") : content;

  if (currentStat) {
    if (currentStat.isSymbolicLink() || !currentStat.isFile()) {
      return { ok: false, status: "hold", reason: "target_changed_to_non_regular_file", targetPath: resolvedTarget };
    }
    originalBuffer = await readFile(resolvedTarget);
    if (effectiveMode === "replace") {
      if (typeof oldText !== "string" || oldText.length === 0) {
        return { ok: false, status: "rejected", reason: "old_text_required_for_replace", targetPath: resolvedTarget };
      }
      const rawText = originalBuffer.toString("utf8");
      const currentText = normalizeLf ? rawText.replace(/\r\n/g, "\n") : rawText;
      const needle = normalizeLf ? oldText.replace(/\r\n/g, "\n") : oldText;
      const replacement = normalizeLf ? content.replace(/\r\n/g, "\n") : content;
      const firstIdx = currentText.indexOf(needle);
      if (firstIdx === -1) {
        return { ok: false, status: "rejected", reason: "old_text_not_found", targetPath: resolvedTarget };
      }
      if (currentText.indexOf(needle, firstIdx + 1) !== -1) {
        return { ok: false, status: "rejected", reason: "old_text_ambiguous", targetPath: resolvedTarget };
      }
      nextContent = currentText.slice(0, firstIdx) + replacement + currentText.slice(firstIdx + needle.length);
    }
  }

  if (nextContent.startsWith("\uFEFF")) {
    return { ok: false, status: "rejected", reason: "utf8_bom_forbidden", targetPath: resolvedTarget };
  }
  if (nextContent.includes("\0")) {
    return { ok: false, status: "rejected", reason: "nul_byte_forbidden", targetPath: resolvedTarget };
  }
  if (requireLf && nextContent.includes("\r")) {
    return { ok: false, status: "rejected", reason: "crlf_forbidden", targetPath: resolvedTarget };
  }

  const leaks = scanLeaksWithProfile(nextContent, leakProfile);
  if (leaks.length > 0) {
    return {
      ok: false,
      status: "rejected",
      reason: "leak_scan_blocked",
      targetPath: resolvedTarget,
      leakProfile,
      findings: leaks,
    };
  }

  const originalMeta = originalBuffer ? digestBuffer(originalBuffer) : null;
  const nextBuffer = Buffer.from(nextContent, "utf8");
  const plannedMeta = digestBuffer(nextBuffer);
  return {
    ok: true,
    targetPath: resolvedTarget,
    matchedRoot,
    mode: effectiveMode,
    existedBefore: Boolean(originalBuffer),
    originalBuffer,
    originalMeta,
    nextBuffer,
    plannedMeta,
  };
}

async function rollbackWrittenItems(items, txId) {
  let allRestored = true;
  const details = [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (!item.written) {
      details.push({ index: item.index, targetPath: item.targetPath, action: "skipped_unwritten", restored: true });
      continue;
    }
    try {
      if (item.existedBefore && item.originalBackupPath) {
        const restoredBuf = await readFile(item.originalBackupPath);
        const restoredMeta = await writeAtomicFile(item.targetPath, restoredBuf, `${txId}-rb-${item.index}`);
        const ok = restoredMeta.sha256 === item.originalSha256 && restoredMeta.bytes === item.originalBytes;
        if (!ok) allRestored = false;
        details.push({ index: item.index, targetPath: item.targetPath, action: "restored_from_backup", restored: ok });
      } else {
        await rm(item.targetPath, { force: true });
        const gone = (await lstatOrNull(item.targetPath)) === null;
        if (!gone) allRestored = false;
        details.push({ index: item.index, targetPath: item.targetPath, action: "removed_created_file", restored: gone });
      }
    } catch (rbErr) {
      allRestored = false;
      details.push({
        index: item.index,
        targetPath: item.targetPath,
        action: "rollback_error",
        restored: false,
        error: rbErr instanceof Error ? rbErr.message : String(rbErr),
      });
    }
  }
  return { restored: allRestored, items: details };
}

export async function managedWrite({
  targetPath,
  content = null,
  oldText = null,
  mode = null,
  authorizedRoots,
  lockDir,
  backupDir,
  postWriteCheckCmd = null,
  postWriteCheckCwd = null,
  postWriteCheckTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
  leakProfile = "strict",
  requireLf = true,
  normalizeLf = false,
  allowCreate = false,
  lockTimeoutMs = 0,
  lockStaleMs = DEFAULT_LOCK_STALE_MS,
} = {}) {
  if (!Array.isArray(authorizedRoots) || authorizedRoots.length === 0) {
    return { ok: false, status: "rejected", reason: "authorized_roots_required" };
  }
  if (!lockDir || typeof lockDir !== "string") {
    return { ok: false, status: "rejected", reason: "lock_dir_required" };
  }
  if (!backupDir || typeof backupDir !== "string") {
    return { ok: false, status: "rejected", reason: "backup_dir_required" };
  }
  if (typeof content !== "string") {
    return { ok: false, status: "rejected", reason: "content_string_required" };
  }

  // 1. Path containment & link-chain guard
  const loc = await validateTargetLocation({ targetPath, mode, oldText, allowCreate, authorizedRoots });
  if (!loc.ok) return loc;
  const { resolvedTarget, matchedRoot, effectiveMode } = loc;

  // 2. Exclusive lock acquisition
  const txId = `tx-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const lock = await acquireLock(lockDir, resolvedTarget, txId, { lockTimeoutMs, lockStaleMs });
  if (!lock.ok) {
    return {
      ok: false,
      status: "rejected",
      reason: lock.reason,
      lockPath: lock.lockPath ?? null,
      holder: lock.holder ?? null,
    };
  }

  try {
    // 3-4. Re-read under lock & pre-flight encoding/leak checks
    const prepared = await prepareItemUnderLock({
      resolvedTarget,
      matchedRoot,
      effectiveMode,
      oldText,
      content,
      leakProfile,
      requireLf,
      normalizeLf,
    });
    if (!prepared.ok) return prepared;

    // 5. Prepare backup + SHA-256 manifest
    const backupRootLink = await assertNoLinkForPath(backupDir);
    if (!backupRootLink.ok) {
      return { ok: false, status: "hold", reason: "backup_dir_traverses_link", linkPath: backupRootLink.linkPath };
    }
    const txDir = path.join(path.resolve(backupDir), txId);
    await mkdir(txDir, { recursive: true });

    const originalBackupPath = prepared.existedBefore ? path.join(txDir, "original") : null;
    const manifestPath = path.join(txDir, "manifest.json");

    if (prepared.existedBefore && originalBackupPath) {
      await copyFile(resolvedTarget, originalBackupPath);
      const backupDigest = await digestFile(originalBackupPath);
      if (backupDigest.sha256 !== prepared.originalMeta.sha256 || backupDigest.bytes !== prepared.originalMeta.bytes) {
        return { ok: false, status: "failed", reason: "backup_verification_failed" };
      }
    }

    const manifest = {
      txId,
      targetPath: resolvedTarget,
      matchedRoot,
      mode: effectiveMode,
      existedBefore: prepared.existedBefore,
      originalSha256: prepared.originalMeta?.sha256 ?? null,
      originalBytes: prepared.originalMeta?.bytes ?? null,
      originalBackupPath,
      plannedSha256: prepared.plannedMeta.sha256,
      plannedBytes: prepared.plannedMeta.bytes,
      status: "staged",
      createdAt: new Date().toISOString(),
    };
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

    // 6. Atomic replace
    await mkdir(path.dirname(resolvedTarget), { recursive: true });
    const writtenMeta = await writeAtomicFile(resolvedTarget, prepared.nextBuffer, txId);

    // 7. Post-write verification & auto-rollback on failure
    const checkResult = await runPostWriteCheck(postWriteCheckCmd, postWriteCheckCwd || matchedRoot, postWriteCheckTimeoutMs);
    if (!checkResult.ok) {
      const rollback = await rollbackWrittenItems(
        [
          {
            index: 0,
            targetPath: resolvedTarget,
            existedBefore: prepared.existedBefore,
            originalBackupPath,
            originalSha256: prepared.originalMeta?.sha256 ?? null,
            originalBytes: prepared.originalMeta?.bytes ?? null,
            written: true,
          },
        ],
        txId,
      );
      const firstError = rollback.items[0]?.error ?? null;
      manifest.status = rollback.restored ? "rolled_back" : "outcome_unknown";
      manifest.checkResult = checkResult;
      manifest.rollback = { restored: rollback.restored, error: firstError };
      manifest.finishedAt = new Date().toISOString();
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

      return {
        ok: false,
        status: manifest.status,
        reason: "post_write_check_failed",
        txId,
        targetPath: resolvedTarget,
        backupManifestPath: manifestPath,
        checkResult,
        rollback: manifest.rollback,
      };
    }

    manifest.status = "verified";
    manifest.checkResult = checkResult;
    manifest.finishedAt = new Date().toISOString();
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

    return {
      ok: true,
      status: "verified",
      txId,
      targetPath: resolvedTarget,
      beforeSha256: prepared.originalMeta?.sha256 ?? null,
      afterSha256: writtenMeta.sha256,
      bytes: writtenMeta.bytes,
      backupManifestPath: manifestPath,
      checkResult,
    };
  } finally {
    await lock.release();
  }
}

export async function managedWriteBatch({
  items,
  authorizedRoots,
  lockDir,
  backupDir,
  postWriteCheckCmd = null,
  postWriteCheckCwd = null,
  postWriteCheckTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
  leakProfile = "strict",
  requireLf = true,
  normalizeLf = false,
  lockTimeoutMs = 0,
  lockStaleMs = DEFAULT_LOCK_STALE_MS,
} = {}) {
  if (!Array.isArray(authorizedRoots) || authorizedRoots.length === 0) {
    return { ok: false, status: "rejected", reason: "authorized_roots_required" };
  }
  if (!lockDir || typeof lockDir !== "string") {
    return { ok: false, status: "rejected", reason: "lock_dir_required" };
  }
  if (!backupDir || typeof backupDir !== "string") {
    return { ok: false, status: "rejected", reason: "backup_dir_required" };
  }
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, status: "rejected", reason: "items_array_required" };
  }

  // 1. Validate every item's shape, containment, links, and reject duplicates within the batch
  const validated = [];
  const seenTargets = new Set();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (!item || typeof item !== "object" || typeof item.content !== "string") {
      return { ok: false, status: "rejected", reason: "item_content_string_required", index };
    }
    const loc = await validateTargetLocation({
      targetPath: item.targetPath,
      mode: item.mode ?? null,
      oldText: item.oldText ?? null,
      allowCreate: item.allowCreate === true,
      authorizedRoots,
    });
    if (!loc.ok) return { ...loc, index };

    const key = comparablePath(loc.resolvedTarget);
    if (seenTargets.has(key)) {
      return {
        ok: false,
        status: "rejected",
        reason: "duplicate_target_path",
        index,
        targetPath: loc.resolvedTarget,
      };
    }
    seenTargets.add(key);

    validated.push({
      index,
      item,
      sortKey: key,
      ...loc,
    });
  }

  // 2. Acquire locks in lexicographical order of normalized absolute paths to prevent deadlocks
  const txId = `txb-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const lockOrder = [...validated].sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  const acquiredLocks = [];
  const releaseAllLocks = async () => {
    for (let i = acquiredLocks.length - 1; i >= 0; i -= 1) {
      await acquiredLocks[i].release();
    }
  };

  try {
    for (const entry of lockOrder) {
      const lock = await acquireLock(lockDir, entry.resolvedTarget, txId, { lockTimeoutMs, lockStaleMs });
      if (!lock.ok) {
        return {
          ok: false,
          status: "rejected",
          reason: lock.reason,
          index: entry.index,
          targetPath: entry.resolvedTarget,
          lockPath: lock.lockPath ?? null,
          holder: lock.holder ?? null,
        };
      }
      acquiredLocks.push(lock);
    }

    // 3. Re-read & pre-flight every item under all locks before any disk mutation
    const preparedItems = [];
    for (const entry of validated) {
      const itemNormalizeLf = Boolean(entry.item.normalizeLf ?? entry.item.normalize_lf ?? normalizeLf);
      const prepared = await prepareItemUnderLock({
        resolvedTarget: entry.resolvedTarget,
        matchedRoot: entry.matchedRoot,
        effectiveMode: entry.effectiveMode,
        oldText: entry.item.oldText ?? null,
        content: entry.item.content,
        leakProfile,
        requireLf,
        normalizeLf: itemNormalizeLf,
      });
      if (!prepared.ok) return { ...prepared, index: entry.index };
      preparedItems.push({ index: entry.index, ...prepared });
    }

    // 4. Backup all existing originals and stage batch manifest.json
    const backupRootLink = await assertNoLinkForPath(backupDir);
    if (!backupRootLink.ok) {
      return { ok: false, status: "hold", reason: "backup_dir_traverses_link", linkPath: backupRootLink.linkPath };
    }
    const txDir = path.join(path.resolve(backupDir), txId);
    await mkdir(txDir, { recursive: true });

    const manifestItems = [];
    for (const p of preparedItems) {
      const originalBackupPath = p.existedBefore ? path.join(txDir, `${p.index}-original`) : null;
      if (p.existedBefore && originalBackupPath) {
        await copyFile(p.targetPath, originalBackupPath);
        const backupDigest = await digestFile(originalBackupPath);
        if (backupDigest.sha256 !== p.originalMeta.sha256 || backupDigest.bytes !== p.originalMeta.bytes) {
          return { ok: false, status: "failed", reason: "backup_verification_failed", index: p.index };
        }
      }
      manifestItems.push({
        index: p.index,
        targetPath: p.targetPath,
        matchedRoot: p.matchedRoot,
        mode: p.mode,
        existedBefore: p.existedBefore,
        originalSha256: p.originalMeta?.sha256 ?? null,
        originalBytes: p.originalMeta?.bytes ?? null,
        originalBackupPath,
        plannedSha256: p.plannedMeta.sha256,
        plannedBytes: p.plannedMeta.bytes,
        written: false,
      });
    }

    const manifestPath = path.join(txDir, "manifest.json");
    const manifest = {
      txId,
      kind: "managed_write_batch",
      status: "staged",
      items: manifestItems,
      createdAt: new Date().toISOString(),
    };
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

    // 5. Atomically write all items; roll back written items if any write throws
    const writtenResults = [];
    try {
      for (let i = 0; i < preparedItems.length; i += 1) {
        const p = preparedItems[i];
        await mkdir(path.dirname(p.targetPath), { recursive: true });
        const writtenMeta = await writeAtomicFile(p.targetPath, p.nextBuffer, `${txId}-${p.index}`);
        manifestItems[i].written = true;
        writtenResults.push({
          index: p.index,
          targetPath: p.targetPath,
          mode: p.mode,
          beforeSha256: p.originalMeta?.sha256 ?? null,
          afterSha256: writtenMeta.sha256,
          bytes: writtenMeta.bytes,
        });
      }
    } catch (writeErr) {
      const rollback = await rollbackWrittenItems(manifestItems, txId);
      manifest.status = rollback.restored ? "rolled_back" : "outcome_unknown";
      manifest.error = writeErr instanceof Error ? writeErr.message : String(writeErr);
      manifest.rollback = rollback;
      manifest.finishedAt = new Date().toISOString();
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
      return {
        ok: false,
        status: manifest.status,
        reason: "batch_write_failed",
        error: manifest.error,
        txId,
        backupManifestPath: manifestPath,
        rollback,
      };
    }

    // 6. Execute post_write_check_cmd once after all items are written; rollback whole batch on failure
    const checkResult = await runPostWriteCheck(
      postWriteCheckCmd,
      postWriteCheckCwd || preparedItems[0].matchedRoot,
      postWriteCheckTimeoutMs,
    );
    if (!checkResult.ok) {
      const rollback = await rollbackWrittenItems(manifestItems, txId);
      manifest.status = rollback.restored ? "rolled_back" : "outcome_unknown";
      manifest.checkResult = checkResult;
      manifest.rollback = rollback;
      manifest.finishedAt = new Date().toISOString();
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

      return {
        ok: false,
        status: manifest.status,
        reason: "post_write_check_failed",
        txId,
        backupManifestPath: manifestPath,
        checkResult,
        rollback,
      };
    }

    manifest.status = "verified";
    manifest.checkResult = checkResult;
    manifest.finishedAt = new Date().toISOString();
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

    return {
      ok: true,
      status: "verified",
      txId,
      count: writtenResults.length,
      items: writtenResults,
      backupManifestPath: manifestPath,
      checkResult,
    };
  } finally {
    await releaseAllLocks();
  }
}
