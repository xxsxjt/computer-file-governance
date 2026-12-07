import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants, createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { checkPathContainment, hasLinkOnChain, preflightItemPaths, validateTransactionManifest } from "./governance-validator.mjs";

// 只支持带目标的文件操作；未知操作在任何预检或写入之前拒绝，不能借“跳过目标预检”进入写路径。
export const SUPPORTED_OPERATIONS = Object.freeze(["copy", "move", "rename", "archive"]);
// 能授权写入的审批方式；policy_read_only / not_required 只对应 dry-run。
export const WRITE_APPROVAL_METHODS = Object.freeze(["explicit_user_request", "ui_confirmation", "rpc_confirmation"]);

const SUPPORTED = new Set(SUPPORTED_OPERATIONS);
const WRITE_APPROVALS = new Set(WRITE_APPROVAL_METHODS);
const APPROVAL_CLOCK_SKEW_MS = 5 * 60 * 1000;
const SAFE_TRANSACTION_ID = /^[A-Za-z0-9_-]{1,128}$/;
// 条目结果里表示“本事务可能已写过”的状态。pending/held 表示从未开始写，rolled_back 表示已恢复；恢复与回滚都不碰这两类。
const MAYBE_MUTATED = new Set(["unknown", "verified", "applied", "failed"]);
const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

// 计划摘要：键排序后的规范 JSON 的 SHA-256。apply 的审批必须携带同一摘要，计划任何改动都会使审批失效。
export function computePlanDigest(plan) {
  return createHash("sha256").update(canonicalJson(plan), "utf8").digest("hex");
}

function rejected(reason, extra = {}) {
  return { ok: false, status: "rejected", reason, applied: [], verification: { ran: false }, ...extra };
}

const comparableName = (value) => (process.platform === "win32" ? value.toLowerCase() : value);
const comparablePath = (value) => comparableName(path.resolve(value));
const pathsOverlap = (a, b) => checkPathContainment(a, [b]).contained || checkPathContainment(b, [a]).contained;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// ENOTDIR：路径中间有一段是文件，这个路径不可能存在，与 ENOENT 同义。
const isMissing = (error) => error?.code === "ENOENT" || error?.code === "ENOTDIR";

async function lstatOrNull(filePath, options) {
  try {
    return await lstat(filePath, options);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

// 硬链接或大小写别名会让源和目标指向同一个文件，这时删除“目标”就是删除唯一的一份。
// 需要 bigint 的 lstat 结果；ino 为 0 的文件系统无法判断，只能依靠路径比较。
const sameFile = (a, b) => a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;

async function digest(filePath) {
  const s = await lstat(filePath);
  if (!s.isFile()) throw new Error("digest requires a regular file");
  const h = createHash("sha256");
  await new Promise((resolve, reject) => {
    const rs = createReadStream(filePath);
    rs.on("data", (c) => h.update(c));
    rs.on("end", resolve);
    rs.on("error", reject);
  });
  return { sha256: h.digest("hex"), bytes: s.size };
}

const matchesRecord = (info, record) => info.sha256 === record.sourceSha256 && info.bytes === record.expectedBytes;

async function validateBackup(record) {
  const state = await lstatOrNull(record.backupPath);
  if (!state) throw new Error("backup_missing");
  if (!state.isFile()) throw new Error("backup_not_regular_file");
  if (!matchesRecord(await digest(record.backupPath), record)) throw new Error("backup_digest_mismatch");
}

// 不变量：回滚只在确认同样内容另有一份经过校验的副本（已存在的源、刚恢复的源或完好的备份）之后才删除文件。
// move/rename/archive 的撤销：先确认备份完好；源缺失才从备份恢复，源已存在且不同则拒绝，绝不覆盖；目标内容变了也拒绝删除。
// dryRun 只做同样的检查，不写盘。
async function restoreItemFromBackup(record, { dryRun = false } = {}) {
  await validateBackup(record);
  const sourceState = await lstatOrNull(record.source, { bigint: true });
  const destinationState = await lstatOrNull(record.destination, { bigint: true });
  if (destinationState && !destinationState.isFile()) throw new Error("destination_not_regular_file");
  if (sourceState) {
    if (!sourceState.isFile()) throw new Error("source_not_regular_file_refuse_overwrite");
    if (!matchesRecord(await digest(record.source), record)) throw new Error("source_changed_refuse_overwrite");
    if (!destinationState) return "already_restored";
    if (sameFile(sourceState, destinationState)) throw new Error("source_and_destination_are_same_file");
    if (!matchesRecord(await digest(record.destination), record)) throw new Error("destination_changed_refuse_remove");
    if (!dryRun) await rm(record.destination, { force: true });
    return "removed_destination_source_already_present";
  }
  if (destinationState && !matchesRecord(await digest(record.destination), record)) throw new Error("destination_changed_refuse_restore");
  const action = destinationState ? "restored_source_and_removed_destination" : "restored_source";
  if (dryRun) return action;
  await mkdir(path.dirname(record.source), { recursive: true });
  await copyFile(record.backupPath, record.source, fsConstants.COPYFILE_EXCL);
  if (!matchesRecord(await digest(record.source), record)) throw new Error("restore_verification_failed");
  if (destinationState) await rm(record.destination, { force: true });
  return action;
}

// copy 的撤销只移除内容未变的副本，copy 之后对源文件的修改不受影响。备份必须完好，源必须仍是另一个普通文件；
// 源已不在时拒绝，避免删掉治理树里的最后一份。
async function removeCopiedDestination(record, { dryRun = false } = {}) {
  const destinationState = await lstatOrNull(record.destination, { bigint: true });
  if (!destinationState) return "destination_already_absent";
  await validateBackup(record);
  if (!destinationState.isFile()) throw new Error("destination_not_regular_file");
  if (!matchesRecord(await digest(record.destination), record)) throw new Error("destination_changed_refuse_remove");
  const sourceState = await lstatOrNull(record.source, { bigint: true });
  if (!sourceState) throw new Error("source_missing_refuse_remove_copy");
  if (!sourceState.isFile()) throw new Error("source_not_regular_file_refuse_remove_copy");
  if (sameFile(sourceState, destinationState)) throw new Error("source_and_destination_are_same_file");
  if (!dryRun) await rm(record.destination, { force: true });
  return "removed_copied_destination";
}

const undoItem = (record, operation, options) =>
  operation === "copy" ? removeCopiedDestination(record, options) : restoreItemFromBackup(record, options);

function recordFor(rec, backupDir, index) {
  return {
    source: rec.source_ref,
    destination: rec.destination_ref,
    sourceSha256: rec.source_sha256,
    expectedBytes: rec.expected_bytes,
    backupPath: path.join(backupDir, index + "-original"),
  };
}

// 按 manifest 记录的条目结果逆序恢复：pending/held 从未开始写，rolled_back 已恢复，都跳过；
// 其余可能已写的条目用备份核对状态后撤销，核对不过记为 unknown，留给人工判断。
async function recoverItems(manifest, backupDir, operation) {
  const restored = [];
  const held = [];
  const unknown = [];
  const actions = {};
  for (let index = manifest.items.length - 1; index >= 0; index -= 1) {
    const rec = manifest.items[index];
    if (!MAYBE_MUTATED.has(rec.result)) {
      if (rec.result !== "rolled_back") held.push(index);
      continue;
    }
    if (!rec.source_ref || !rec.destination_ref || !rec.source_sha256 || typeof rec.expected_bytes !== "number") {
      unknown.push({ index, reason: "incomplete_manifest_item" });
      continue;
    }
    try {
      actions[index] = await undoItem(recordFor(rec, backupDir, index), operation);
      restored.push(index);
    } catch (error) {
      unknown.push({ index, reason: error.message });
    }
  }
  return { backupDir, restored, held, unknown, actions };
}

async function writeNewFileDurably(filePath, data) {
  // wx：已存在（包括链接）就失败，不跟随、不覆盖。
  const handle = await open(filePath, "wx");
  let complete = false;
  try {
    await handle.writeFile(data, "utf8");
    await handle.sync();
    complete = true;
  } finally {
    await handle.close();
    if (!complete) await rm(filePath, { force: true }).catch(() => {});
  }
}

async function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await rename(from, to);
    } catch (error) {
      // Windows 上杀毒或索引进程短暂占用目标文件时，rename 会报 EPERM/EACCES/EBUSY。
      if (process.platform !== "win32" || !RETRYABLE_RENAME_CODES.has(error?.code) || attempt >= 4) throw error;
      await sleep(50 * 2 ** attempt);
    }
  }
}

// manifest 是恢复的唯一依据：每次写入前校验 Schema；首次独占创建，之后先写临时文件再原子替换，
// 进程在任何时刻中断，磁盘上都保留一份完整、可回滚的记录，也不会经由已有链接写到别处。
async function persistManifest(manifestPath, manifest, { create = false } = {}) {
  if (!validateTransactionManifest(manifest).valid) throw new Error("manifest_schema_invalid");
  const data = JSON.stringify(manifest, null, 2) + "\n";
  if (create) return writeNewFileDurably(manifestPath, data);
  const temporary = manifestPath + "." + randomUUID() + ".tmp";
  await writeNewFileDurably(temporary, data);
  try {
    await renameWithRetry(temporary, manifestPath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

// 证据目录必须位于调用方（宿主）声明的独立证据根内，与授权根互不包含，且链路上没有链接/junction。
async function checkEvidenceLocation(evidenceDir, evidenceRoots, authorizedRoots) {
  if (typeof evidenceDir !== "string" || !path.isAbsolute(evidenceDir)) return { ok: false, status: "rejected", reason: "evidence_dir_must_be_absolute" };
  if (!Array.isArray(evidenceRoots) || evidenceRoots.length === 0) return { ok: false, status: "rejected", reason: "evidence_root_required" };
  if (!evidenceRoots.every((root) => typeof root === "string" && path.isAbsolute(root))) {
    return { ok: false, status: "rejected", reason: "evidence_root_must_be_absolute" };
  }
  const containment = checkPathContainment(evidenceDir, evidenceRoots);
  if (!containment.contained) {
    const reason = containment.reason === "outside_authorized_roots" ? "evidence_dir_outside_evidence_roots" : "evidence_dir_" + containment.reason;
    return { ok: false, status: "rejected", reason };
  }
  if (authorizedRoots.some((root) => pathsOverlap(containment.resolvedCandidate, root))) {
    return { ok: false, status: "rejected", reason: "evidence_dir_overlaps_authorized_root" };
  }
  if ((await hasLinkOnChain(containment.matchedRoot, containment.resolvedCandidate)).hasLink) {
    return { ok: false, status: "hold", reason: "evidence_dir_traverses_link" };
  }
  const state = await lstatOrNull(containment.resolvedCandidate);
  if (state && !state.isDirectory()) return { ok: false, status: "rejected", reason: "evidence_dir_not_directory" };
  return { ok: true, evidenceDir: containment.resolvedCandidate, evidenceRoot: containment.matchedRoot };
}

// 执行器无法证明“有人批准过”；它只接受调用方提供的审批记录，并要求其绑定本次计划摘要，原样写入 manifest 供审计复核。
function checkApproval(approval, planSha256, nowMs) {
  if (!approval || typeof approval !== "object" || Array.isArray(approval)) return { reason: "approval_required" };
  if (!WRITE_APPROVALS.has(approval.method)) return { reason: "approval_method_not_sufficient" };
  const approvedAtMs = typeof approval.approved_at === "string" ? Date.parse(approval.approved_at) : Number.NaN;
  if (!Number.isFinite(approvedAtMs)) return { reason: "approval_time_invalid" };
  if (approvedAtMs > nowMs + APPROVAL_CLOCK_SKEW_MS) return { reason: "approval_time_in_future" };
  if (typeof approval.plan_sha256 !== "string" || approval.plan_sha256.toLowerCase() !== planSha256) return { reason: "approval_plan_mismatch" };
  const record = { method: approval.method, approved_at: new Date(approvedAtMs).toISOString() };
  for (const key of ["approver_ref", "evidence_ref"]) {
    if (approval[key] === undefined) continue;
    if (typeof approval[key] !== "string" || approval[key].trim().length === 0) return { reason: "approval_" + key + "_invalid" };
    record[key] = approval[key];
  }
  record.plan_sha256 = planSha256;
  return { reason: null, record };
}

// 每个路径在整份计划或 manifest 里只能出现一次：同一源出现两次、两项写同一目标（rename 会静默替换前一项的结果）、
// 某项的目标又是另一项的源，都会让后一项基于失效的前提执行。源与目标相同的条目也拒绝。
function checkPathUniqueness(pairs) {
  const seen = new Map();
  for (const [index, { source, destination }] of pairs.entries()) {
    const prefix = "item_" + index + "_";
    const sourceKey = comparablePath(source);
    const destinationKey = comparablePath(destination);
    if (sourceKey === destinationKey) return prefix + "source_equals_destination";
    for (const [role, key] of [["source", sourceKey], ["destination", destinationKey]]) {
      const previous = seen.get(key);
      if (previous) return prefix + (previous === role ? "duplicate_" + role : role + "_reused_by_another_item");
      seen.set(key, role);
    }
  }
  return null;
}

// 计划结构检查在任何文件系统访问之前完成：操作白名单、单一操作、绝对路径、路径不重复。
function checkPlanShape(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return { reason: "plan_must_be_object" };
  if (!Array.isArray(plan.items) || plan.items.length === 0) return { reason: "empty_items" };
  const roots = Array.isArray(plan.authorized_roots) ? plan.authorized_roots : [];
  if (roots.length === 0) return { reason: "authorized_roots_required" };
  if (!roots.every((root) => typeof root === "string" && path.isAbsolute(root))) return { reason: "authorized_root_must_be_absolute" };
  const operations = new Set();
  for (const [index, item] of plan.items.entries()) {
    const prefix = "item_" + index + "_";
    if (typeof item?.source !== "string" || typeof item?.destination !== "string" || !item.source || !item.destination) {
      return { reason: prefix + "missing_refs" };
    }
    const operation = item.operation ?? "move";
    if (!SUPPORTED.has(operation)) return { reason: prefix + "unsupported_operation" };
    operations.add(operation);
    // 相对路径随当前目录解析，会让同一份已审批计划在别处作用于不同文件。
    if (!path.isAbsolute(item.source) || !path.isAbsolute(item.destination)) return { reason: prefix + "paths_must_be_absolute" };
  }
  const duplicate = checkPathUniqueness(plan.items);
  if (duplicate) return { reason: duplicate };
  if (operations.size !== 1) return { reason: "mixed_operations_not_supported" };
  return { reason: null, roots, operation: [...operations][0] };
}

export async function runTransaction(plan, options = {}) {
  const execute = Boolean(options.execute);
  const shape = checkPlanShape(plan);
  if (shape.reason) return rejected(shape.reason);
  const { roots, operation } = shape;
  const planSha256 = computePlanDigest(plan);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const scope = typeof plan.scope === "string" && plan.scope.trim() ? plan.scope : "current task";
  let approval = { scope, method: "policy_read_only", approved_at: now, plan_sha256: planSha256 };
  if (execute) {
    const check = checkApproval(options.approval, planSha256, nowMs);
    if (check.reason) return rejected(check.reason, { plan_sha256: planSha256 });
    approval = { scope, ...check.record };
  }
  const evidence = await checkEvidenceLocation(plan.evidence_dir, options.evidenceRoots, roots);
  if (!evidence.ok) return { ...rejected(evidence.reason, { plan_sha256: planSha256 }), status: evidence.status };

  const preflight = [];
  for (const [index, item] of plan.items.entries()) {
    const pre = await preflightItemPaths({
      sourcePath: item.source,
      destinationPath: item.destination,
      authorizedRoots: roots,
      allowExistingDestination: false,
    });
    preflight.push({ index, ...pre });
    if (!pre.ok) return { ...rejected("item_" + index + "_" + pre.reason, { preflight, plan_sha256: planSha256 }), status: pre.status };
    if (!(await lstat(pre.source.resolvedCandidate)).isFile()) {
      return rejected("item_" + index + "_source_not_regular_file", { preflight, plan_sha256: planSha256 });
    }
  }

  const txId = randomUUID();
  const manifestPath = path.join(evidence.evidenceDir, txId + ".manifest.json");
  const backupDir = path.join(evidence.evidenceDir, "backups", txId);
  const manifest = {
    transaction_id: txId,
    created_at: now,
    status: "planned",
    operation,
    approval,
    items: [],
    verification: { status: "not_run", checked_at: now, checks: [] },
    rollback: { available: false, instructions: "dry-run only; no change applied" },
  };
  for (const item of plan.items) {
    const source = path.resolve(item.source);
    const info = await digest(source);
    manifest.items.push({
      source_ref: source,
      destination_ref: path.resolve(item.destination),
      expected_bytes: info.bytes,
      source_sha256: info.sha256,
      result: "pending",
      note: typeof item.note === "string" ? item.note : "",
    });
  }
  const stagedRollback = {
    available: true,
    instructions: "Apply is in progress or was interrupted. Once no apply process is running, run wsg-tidy rollback with this manifest, --root for the same authorized roots, and --evidence-root for the same evidence root; backups in " + backupDir,
    manifest_ref: manifestPath,
  };
  // dry-run 与执行期的 manifest（含由证据目录得出的 manifest_ref）都必须合乎 Schema，否则落盘后无法通过回滚复核；plan 与 apply 结论一致。
  for (const candidate of [manifest, { ...manifest, status: "staged", rollback: stagedRollback }]) {
    const schema = validateTransactionManifest(candidate);
    if (!schema.valid) return rejected("manifest_schema_invalid", { plan_sha256: planSha256, errors: schema.errors });
  }
  if (!execute) {
    return { ok: true, status: "planned", transaction_id: txId, plan_sha256: planSha256, manifest, preflight, applied: [], verification: { ran: false } };
  }

  // 建目录前先查证据链上已有的链接（含 <evidence_dir>/backups），建完再复核，缩小“检查后被换成链接”的窗口；同一用户进程间的竞争仍属残余风险。
  const evidenceHold = { ...rejected("evidence_dir_traverses_link", { plan_sha256: planSha256 }), status: "hold" };
  if ((await hasLinkOnChain(evidence.evidenceRoot, backupDir)).hasLink) return evidenceHold;
  await mkdir(backupDir, { recursive: true });
  if ((await hasLinkOnChain(evidence.evidenceRoot, backupDir)).hasLink) return evidenceHold;
  // 第一次改动之前先落盘 staged manifest：进程被杀或断电时，回滚仍有依据。
  manifest.status = "staged";
  manifest.rollback = stagedRollback;
  try {
    await persistManifest(manifestPath, manifest, { create: true });
  } catch (error) {
    return rejected("manifest_write_failed", { plan_sha256: planSha256, error: error.code ?? error.message });
  }
  const applied = [];
  let anyStarted = false;
  for (const [index, rec] of manifest.items.entries()) {
    const src = rec.source_ref;
    const dst = rec.destination_ref;
    const expected = { sourceSha256: rec.source_sha256, expectedBytes: rec.expected_bytes };
    const backupPath = path.join(backupDir, index + "-original");
    let started = false;
    try {
      await copyFile(src, backupPath, fsConstants.COPYFILE_EXCL);
      // 备份写完立即校验，校验不过就不动源文件。
      if (!matchesRecord(await digest(backupPath), expected)) throw new Error("backup_verification_failed");
      await mkdir(path.dirname(dst), { recursive: true });
      // rename 在 POSIX 和 Windows 上都会替换已存在的目标；写前再确认一次目标不存在。
      if (await lstatOrNull(dst)) throw new Error("destination_appeared_before_write");
      // 先把本项标为 unknown（可能已写）并落盘，再动文件；中断后，回滚据此区分“可能已写”和“从未开始”。
      rec.result = "unknown";
      await persistManifest(manifestPath, manifest);
      started = true;
      anyStarted = true;
      if (operation === "copy") await copyFile(src, dst, fsConstants.COPYFILE_EXCL);
      else await rename(src, dst);
      const check = await digest(dst);
      const sourceAfter = await lstatOrNull(src);
      rec.result_sha256 = check.sha256;
      if (!matchesRecord(check, expected) || (operation !== "copy" && sourceAfter !== null)) {
        throw new Error("post-state hash or source state mismatch");
      }
      rec.result = "verified";
      applied.push({ index, source: src, destination: dst, operation, backupPath, sourceSha256: rec.source_sha256, expectedBytes: rec.expected_bytes });
    } catch (error) {
      // 自动恢复只依据条目结果：从未开始写的项不碰；恢复成功的项记为 rolled_back，之后的回滚不会再动它们。
      rec.result = started ? "unknown" : "held";
      const checks = ["item_" + index + "_error=" + error.message];
      if (!started) checks.push("restore_" + index + "_held=stopped_before_write");
      const recovery = await recoverItems(manifest, backupDir, operation);
      for (const restoredIndex of recovery.restored) {
        manifest.items[restoredIndex].result = "rolled_back";
        manifest.items[restoredIndex].note = "automatic recovery: " + recovery.actions[restoredIndex];
        checks.push("restore_" + restoredIndex + "_best_effort=" + recovery.actions[restoredIndex]);
      }
      for (const pending of recovery.unknown) {
        manifest.items[pending.index].result = "unknown";
        manifest.items[pending.index].note = "automatic recovery incomplete: " + pending.reason;
        checks.push("restore_" + pending.index + "_unknown=" + pending.reason);
      }
      // 一项都没开始写：没有改动任何受治理文件，记为 failed；否则顶层保守记为 outcome_unknown。
      manifest.status = anyStarted ? "outcome_unknown" : "failed";
      manifest.verification = { status: anyStarted ? "unknown" : "failed", checked_at: new Date().toISOString(), checks };
      manifest.rollback = anyStarted
        ? { available: true, instructions: "Apply stopped part-way and automatic recovery ran (see verification checks). Verify the real filesystem state, then run wsg-tidy rollback with this manifest and the same --root and --evidence-root to retry items still marked unknown; backups in " + backupDir, manifest_ref: manifestPath }
        : { available: false, instructions: "Apply stopped before changing any governed file; nothing to roll back. Backups in " + backupDir + " are not needed for recovery.", manifest_ref: manifestPath };
      await persistManifest(manifestPath, manifest);
      return { ok: false, status: manifest.status, transaction_id: txId, plan_sha256: planSha256, manifest, manifestPath, applied, verification: { ran: true, passed: false }, recovery, error: error.message };
    }
  }
  manifest.status = "verified";
  manifest.verification = { status: "passed", checked_at: new Date().toISOString(), checks: applied.map((a) => "verified:" + a.destination) };
  manifest.rollback = {
    available: true,
    instructions: "Run wsg-tidy rollback with this manifest, --root for the same authorized roots, and --evidence-root for the same evidence root; backups in " + backupDir,
    manifest_ref: manifestPath,
  };
  await persistManifest(manifestPath, manifest);
  return { ok: true, status: "verified", transaction_id: txId, plan_sha256: planSha256, manifest, manifestPath, applied, verification: { ran: true, passed: true } };
}

function rollbackResult(manifestPath, status, reason, extra = {}) {
  return { ok: false, status, reason, restored: [], manifestPath, ...extra };
}

async function checkRollbackPath(candidate, roots) {
  if (typeof candidate !== "string" || !path.isAbsolute(candidate)) return { status: "rejected", reason: "path_not_absolute" };
  const containment = checkPathContainment(candidate, roots);
  if (!containment.contained) return { status: "rejected", reason: containment.reason };
  if ((await hasLinkOnChain(containment.matchedRoot, containment.resolvedCandidate)).hasLink) return { status: "hold", reason: "traverses_link" };
  return null;
}

const ROOT_LIST_REASONS = { authorizedRoots: "rollback_authorized_roots_required", evidenceRoots: "evidence_root_required" };

// 回滚前独立复核，不信任 manifest 自述：调用方重新声明授权根与证据根，再校验 manifest 位置、Schema、事务 ID、文件名、操作和每条路径。
async function loadManifestForRollback(manifestPath, options) {
  for (const key of ["authorizedRoots", "evidenceRoots"]) {
    const roots = options[key];
    if (!Array.isArray(roots) || roots.length === 0) return { failure: ["rejected", ROOT_LIST_REASONS[key]] };
    if (!roots.every((root) => typeof root === "string" && path.isAbsolute(root))) {
      return { failure: ["rejected", key === "authorizedRoots" ? "authorized_root_must_be_absolute" : "evidence_root_must_be_absolute"] };
    }
  }
  const { authorizedRoots, evidenceRoots } = options;
  const location = checkPathContainment(manifestPath, evidenceRoots);
  if (!location.contained) return { failure: ["rejected", "manifest_outside_evidence_roots"] };
  if ((await hasLinkOnChain(location.matchedRoot, location.resolvedCandidate)).hasLink) return { failure: ["hold", "manifest_traverses_link"] };
  const evidenceDir = path.dirname(location.resolvedCandidate);
  if (authorizedRoots.some((root) => pathsOverlap(evidenceDir, root))) return { failure: ["rejected", "evidence_dir_overlaps_authorized_root"] };
  let manifest;
  try {
    manifest = JSON.parse(await readFile(location.resolvedCandidate, "utf8"));
  } catch {
    return { failure: ["rejected", "manifest_unreadable"] };
  }
  const schema = validateTransactionManifest(manifest);
  if (!schema.valid) return { failure: ["rejected", "invalid_manifest", { errors: schema.errors }] };
  if (!SAFE_TRANSACTION_ID.test(manifest.transaction_id)) return { failure: ["rejected", "invalid_transaction_id"] };
  if (comparableName(path.basename(location.resolvedCandidate)) !== comparableName(manifest.transaction_id + ".manifest.json")) {
    return { failure: ["rejected", "manifest_name_mismatch"] };
  }
  if (!SUPPORTED.has(manifest.operation)) return { failure: ["rejected", "unsupported_operation"] };
  for (const [index, rec] of manifest.items.entries()) {
    for (const [field, value] of [["source", rec.source_ref], ["destination", rec.destination_ref]]) {
      const problem = await checkRollbackPath(value, authorizedRoots);
      if (problem) return { failure: [problem.status, "item_" + index + "_" + field + "_" + problem.reason] };
    }
  }
  const duplicate = checkPathUniqueness(manifest.items.map((rec) => ({ source: rec.source_ref, destination: rec.destination_ref })));
  if (duplicate) return { failure: ["rejected", duplicate] };
  const backupDir = path.join(evidenceDir, "backups", manifest.transaction_id);
  if ((await hasLinkOnChain(location.matchedRoot, backupDir)).hasLink) return { failure: ["hold", "backup_dir_traverses_link"] };
  return { manifest, evidenceDir, backupDir };
}

// staged（执行中或被中断）、outcome_unknown 与 failed 按条目结果逐项恢复：可能已写的项核对后撤销，其余不碰。
// 全部处理完就把 manifest 收口为 rolled_back（从未改动过则为 failed），之后的回滚不再动文件；
// 仍有冲突时记下已恢复的项并保持 outcome_unknown，清除冲突后可再次执行。
async function recoverAndClose(manifest, manifestPath, backupDir) {
  const checks = [];
  for (const [index, rec] of manifest.items.entries()) {
    if (rec.result === "rolled_back") checks.push("rollback_" + index + "=already_rolled_back");
  }
  const recovery = await recoverItems(manifest, backupDir, manifest.operation);
  const restored = [];
  for (const index of recovery.restored) {
    const rec = manifest.items[index];
    rec.result = "rolled_back";
    rec.note = "rollback: " + recovery.actions[index];
    restored.push({ index, source: rec.source_ref, destination: rec.destination_ref, action: recovery.actions[index] });
    checks.push("rollback_" + index + "=" + recovery.actions[index]);
  }
  for (const { index, reason } of recovery.unknown) {
    manifest.items[index].note = "rollback refused: " + reason;
    checks.push("rollback_" + index + "_refused=" + reason);
  }
  const checkedAt = new Date().toISOString();
  if (recovery.unknown.length > 0) {
    manifest.status = "outcome_unknown";
    manifest.verification = { status: "partial", checked_at: checkedAt, checks };
    manifest.rollback = { ...manifest.rollback, available: true, instructions: "Some items could not be restored safely (see verification checks). Resolve each conflict, then run wsg-tidy rollback again; restored items are skipped. Backups in " + backupDir };
    await persistManifest(manifestPath, manifest);
    return { ...rollbackResult(manifestPath, "outcome_unknown", "recovery_incomplete"), restored, recovery };
  }
  const anyRolledBack = manifest.items.some((rec) => rec.result === "rolled_back");
  if (!anyRolledBack && manifest.status === "failed") return { ok: true, status: "failed", restored: [], manifestPath, nothing_to_roll_back: true };
  manifest.status = anyRolledBack ? "rolled_back" : "failed";
  manifest.verification = { status: anyRolledBack ? "passed" : "failed", checked_at: checkedAt, checks: checks.length > 0 ? checks : ["no_item_was_changed"] };
  manifest.rollback = {
    ...manifest.rollback,
    available: false,
    instructions: anyRolledBack ? "Rolled back; nothing left to restore. Backups in " + backupDir + " can be removed after review." : "No governed file was changed; nothing to roll back.",
  };
  await persistManifest(manifestPath, manifest);
  return { ok: true, status: manifest.status, restored, recovery, manifestPath, ...(anyRolledBack ? {} : { nothing_to_roll_back: true }) };
}

export async function rollbackTransaction(manifestPath, options = {}) {
  if (typeof manifestPath !== "string" || manifestPath.trim().length === 0) return rollbackResult(null, "rejected", "manifest_path_required");
  const resolvedPath = path.resolve(manifestPath);
  const loaded = await loadManifestForRollback(resolvedPath, options);
  if (loaded.failure) {
    const [status, reason, extra] = loaded.failure;
    return rollbackResult(resolvedPath, status, reason, extra);
  }
  const { manifest, backupDir } = loaded;
  const operation = manifest.operation;
  if (manifest.status === "rolled_back") return { ok: true, status: "rolled_back", restored: [], manifestPath: resolvedPath, already_rolled_back: true };
  if (["staged", "outcome_unknown", "failed"].includes(manifest.status)) return recoverAndClose(manifest, resolvedPath, backupDir);
  if (manifest.status !== "verified") return rollbackResult(resolvedPath, "rejected", "manifest_status_not_rollbackable");

  const targets = manifest.items
    .map((rec, index) => ({ index, rec, record: recordFor(rec, backupDir, index) }))
    .filter(({ rec }) => rec.result === "verified");
  // 第一遍只检查（dryRun）：任何一项有冲突就整体拒绝，磁盘与 manifest 都保持原样。
  for (const { index, record } of targets) {
    try {
      await undoItem(record, operation, { dryRun: true });
    } catch (error) {
      return rollbackResult(resolvedPath, "hold", "item_" + index + "_" + error.message);
    }
  }
  const restored = [];
  for (const { index, rec, record } of targets) {
    try {
      const action = await undoItem(record, operation);
      restored.push({ index, source: rec.source_ref, destination: rec.destination_ref, action });
    } catch (error) {
      // 检查通过后仍失败（例如并发改动）：已恢复的项记为 rolled_back，再次回滚时跳过；顶层保守标为 outcome_unknown，核对后可再次回滚续做。
      for (const done of restored) {
        manifest.items[done.index].result = "rolled_back";
        manifest.items[done.index].note = "rollback: " + done.action;
      }
      manifest.items[index].note = "rollback refused: " + error.message;
      manifest.status = "outcome_unknown";
      manifest.verification = {
        status: "partial",
        checked_at: new Date().toISOString(),
        checks: [...restored.map((done) => "rollback_" + done.index + "=" + done.action), "rollback_" + index + "_refused=" + error.message],
      };
      manifest.rollback = { ...manifest.rollback, available: true, instructions: "Rollback stopped part-way (see verification checks). Resolve the conflict, then run wsg-tidy rollback again; restored items are skipped. Backups in " + backupDir };
      await persistManifest(resolvedPath, manifest);
      return { ...rollbackResult(resolvedPath, "outcome_unknown", "item_" + index + "_" + error.message), restored };
    }
  }
  manifest.status = "rolled_back";
  manifest.items = manifest.items.map((rec) => ({ ...rec, result: rec.result === "verified" ? "rolled_back" : rec.result }));
  manifest.verification = {
    status: "passed",
    checked_at: new Date().toISOString(),
    checks: restored.map((done) => "restored:" + done.source + " (" + done.action + ")"),
  };
  manifest.rollback = { ...manifest.rollback, available: false, instructions: "Rolled back; nothing left to restore. Backups in " + backupDir + " can be removed after review." };
  await persistManifest(resolvedPath, manifest);
  return { ok: true, status: "rolled_back", restored, manifestPath: resolvedPath };
}
