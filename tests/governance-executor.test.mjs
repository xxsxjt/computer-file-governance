import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, copyFile, link, mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { computePlanDigest, rollbackTransaction, runTransaction } from "../lib/governance-executor.mjs";
import { validateTransactionManifest } from "../lib/governance-validator.mjs";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const linkType = process.platform === "win32" ? "junction" : "dir";
const exists = (target) => access(target).then(() => true, () => false);

async function withFixture(run) {
  const base = await mkdtemp(path.join(os.tmpdir(), "cfg-tidy-"));
  const root = path.join(base, "root");
  const evidenceRoot = path.join(base, "evidence-root");
  await mkdir(path.join(root, "organized"), { recursive: true });
  await mkdir(evidenceRoot, { recursive: true });
  const f = {
    base,
    root,
    evidenceRoot,
    evidence: path.join(evidenceRoot, "tx"),
    src: path.join(root, "loose.txt"),
    dst: path.join(root, "organized", "loose.txt"),
    existing: path.join(root, "organized", "taken.txt"),
  };
  await writeFile(f.src, "tidied payload", "utf8");
  await writeFile(f.existing, "do not overwrite", "utf8");
  try {
    await run(f);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

const planFor = (f, items, extra = {}) => ({ scope: "synthetic test", authorized_roots: [f.root], evidence_dir: f.evidence, items, ...extra });
const approvalFor = (plan, extra = {}) => ({
  method: "explicit_user_request",
  approved_at: new Date().toISOString(),
  plan_sha256: computePlanDigest(plan),
  evidence_ref: "synthetic-approval-1",
  ...extra,
});
const applyOptions = (f, plan, approval = approvalFor(plan)) => ({ execute: true, evidenceRoots: [f.evidenceRoot], approval });
const rollbackOptions = (f) => ({ authorizedRoots: [f.root], evidenceRoots: [f.evidenceRoot] });

test("plan mode performs zero mutations, binds a plan digest, and emits a schema-valid planned manifest", () => withFixture(async (f) => {
  const plan = planFor(f, [{ source: f.src, destination: f.dst, note: "synthetic" }]);
  const out = await runTransaction(plan, { execute: false, evidenceRoots: [f.evidenceRoot] });
  assert.equal(out.ok, true, String(out.reason ?? ""));
  assert.equal(out.status, "planned");
  assert.equal(out.applied.length, 0);
  assert.equal(out.plan_sha256, computePlanDigest(plan));
  assert.equal(out.manifest.operation, "move");
  assert.equal(out.manifest.approval.method, "policy_read_only");
  assert.equal(out.manifest.approval.plan_sha256, out.plan_sha256);
  assert.equal(validateTransactionManifest(out.manifest).valid, true);
  assert.equal(await exists(f.dst), false);
  assert.equal(await exists(f.evidence), false);
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
}));

test("plan digest ignores key order and changes with plan content", () => {
  const a = { scope: "s", items: [{ source: "x", destination: "y" }] };
  const b = { items: [{ destination: "y", source: "x" }], scope: "s" };
  assert.match(computePlanDigest(a), /^[a-f0-9]{64}$/);
  assert.equal(computePlanDigest(a), computePlanDigest(b));
  assert.notEqual(computePlanDigest(a), computePlanDigest({ ...a, scope: "t" }));
});

test("existing destination is held before any mutation", () => withFixture(async (f) => {
  const plan = planFor(f, [{ source: f.src, destination: f.existing }]);
  const out = await runTransaction(plan, applyOptions(f, plan));
  assert.equal(out.ok, false);
  assert.equal(out.status, "hold");
  assert.match(out.reason, /destination_exists_conflict/);
  assert.equal(out.applied.length, 0);
  assert.equal(await readFile(f.existing, "utf8"), "do not overwrite");
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
}));

test("apply records the caller's approval and rollback restores the exact source", () => withFixture(async (f) => {
  const plan = planFor(f, [{ source: f.src, destination: f.dst }]);
  const approval = approvalFor(plan, { approved_at: "2026-11-30T08:00:00Z", approver_ref: "approver-a" });
  const out = await runTransaction(plan, applyOptions(f, plan, approval));
  assert.equal(out.ok, true, String(out.error ?? out.reason ?? ""));
  assert.equal(out.status, "verified");
  assert.deepEqual(out.manifest.approval, {
    scope: "synthetic test",
    method: "explicit_user_request",
    approved_at: "2026-11-30T08:00:00.000Z",
    approver_ref: "approver-a",
    evidence_ref: "synthetic-approval-1",
    plan_sha256: computePlanDigest(plan),
  });
  assert.equal(validateTransactionManifest(out.manifest).valid, true);
  assert.equal(JSON.parse(await readFile(out.manifestPath, "utf8")).status, "verified");
  assert.equal(await readFile(f.dst, "utf8"), "tidied payload");
  assert.equal(await exists(f.src), false);

  const rb = await rollbackTransaction(out.manifestPath, rollbackOptions(f));
  assert.equal(rb.ok, true, String(rb.reason ?? ""));
  assert.equal(rb.status, "rolled_back");
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
  assert.equal(await exists(f.dst), false);
  const final = JSON.parse(await readFile(out.manifestPath, "utf8"));
  assert.equal(final.status, "rolled_back");
  assert.equal(validateTransactionManifest(final).valid, true);

  const again = await rollbackTransaction(out.manifestPath, rollbackOptions(f));
  assert.equal(again.ok, true);
  assert.equal(again.already_rolled_back, true);
  // manifest 先写临时文件再替换，证据目录里不留临时文件。
  assert.deepEqual((await readdir(f.evidence)).sort(), ["backups", out.transaction_id + ".manifest.json"].sort());
}));

test("source outside authorized roots is rejected before execution", () => withFixture(async (f) => {
  const outside = path.join(f.base, "outside.txt");
  await writeFile(outside, "outside", "utf8");
  const plan = planFor(f, [{ source: outside, destination: f.dst }]);
  const out = await runTransaction(plan, applyOptions(f, plan));
  assert.equal(out.ok, false);
  assert.equal(out.status, "rejected");
  assert.match(out.reason, /outside_authorized_roots/);
  assert.equal(await readFile(outside, "utf8"), "outside");
}));

test("unknown operations are rejected before the destination check could be skipped", () => withFixture(async (f) => {
  // 旧实现对未知 operation 跳过目标预检，执行时又按 rename 处理，文件会被移出授权根。
  const outside = path.join(f.base, "outside", "moved.txt");
  const plan = planFor(f, [{ source: f.src, destination: outside, operation: "relocate" }]);
  const out = await runTransaction(plan, applyOptions(f, plan));
  assert.equal(out.ok, false);
  assert.equal(out.status, "rejected");
  assert.match(out.reason, /item_0_unsupported_operation/);
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
  assert.equal(await exists(outside), false);
  assert.equal(await exists(f.evidence), false);

  const second = path.join(f.root, "second.txt");
  await writeFile(second, "second payload", "utf8");
  const mixed = planFor(f, [
    { source: f.src, destination: f.dst, operation: "move" },
    { source: second, destination: path.join(f.root, "organized", "second.txt"), operation: "copy" },
  ]);
  assert.match((await runTransaction(mixed, applyOptions(f, mixed))).reason, /mixed_operations_not_supported/);
}));
test("writes require a caller approval bound to the exact plan", () => withFixture(async (f) => {
  const plan = planFor(f, [{ source: f.src, destination: f.dst }]);
  const cases = [
    [undefined, /approval_required/],
    [approvalFor(plan, { method: "policy_read_only" }), /approval_method_not_sufficient/],
    [approvalFor(plan, { approved_at: "not a time" }), /approval_time_invalid/],
    [approvalFor(plan, { approved_at: new Date(Date.now() + 60 * 60 * 1000).toISOString() }), /approval_time_in_future/],
    [approvalFor({ ...plan, scope: "a different plan" }), /approval_plan_mismatch/],
    [approvalFor(plan, { evidence_ref: "   " }), /approval_evidence_ref_invalid/],
  ];
  for (const [approval, reason] of cases) {
    const out = await runTransaction(plan, { execute: true, evidenceRoots: [f.evidenceRoot], approval });
    assert.equal(out.ok, false);
    assert.equal(out.status, "rejected");
    assert.match(out.reason, reason);
  }
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
  assert.equal(await exists(f.dst), false);
  assert.equal(await exists(f.evidence), false);
}));

test("evidence must stay in an independent evidence root, outside governed roots, and off links", () => withFixture(async (f) => {
  const planAt = (evidenceDir) => planFor(f, [{ source: f.src, destination: f.dst }], { evidence_dir: evidenceDir });
  const run = (plan, evidenceRoots = [f.evidenceRoot]) => runTransaction(plan, { execute: true, evidenceRoots, approval: approvalFor(plan) });
  assert.match((await run(planAt(f.evidence), [])).reason, /evidence_root_required/);
  assert.match((await run(planAt("relative-evidence"))).reason, /evidence_dir_must_be_absolute/);
  assert.match((await run(planAt(path.join(f.base, "elsewhere")))).reason, /evidence_dir_outside_evidence_roots/);
  assert.match((await run(planAt(path.join(f.root, "evidence")), [f.root])).reason, /evidence_dir_overlaps_authorized_root/);
  const fileInstead = path.join(f.evidenceRoot, "not-a-dir");
  await writeFile(fileInstead, "x", "utf8");
  assert.match((await run(planAt(fileInstead))).reason, /evidence_dir_not_directory/);

  const outsideTarget = path.join(f.base, "outside-evidence");
  await mkdir(outsideTarget, { recursive: true });
  const linked = path.join(f.evidenceRoot, "linked");
  await symlink(outsideTarget, linked, linkType);
  const viaLink = await run(planAt(path.join(linked, "tx")));
  assert.equal(viaLink.status, "hold");
  assert.match(viaLink.reason, /evidence_dir_traverses_link/);

  // <evidence_dir>/backups 已经是链接：建目录之前就要拦下，不能先经链接写到别处。
  const backupsTarget = path.join(f.base, "backups-target");
  await mkdir(backupsTarget, { recursive: true });
  const preLinked = path.join(f.evidenceRoot, "pre-linked");
  await mkdir(preLinked, { recursive: true });
  await symlink(backupsTarget, path.join(preLinked, "backups"), linkType);
  const viaBackupsLink = await run(planAt(preLinked));
  assert.equal(viaBackupsLink.status, "hold");
  assert.match(viaBackupsLink.reason, /evidence_dir_traverses_link/);
  assert.deepEqual(await readdir(backupsTarget), []);

  // 名为 "..evidence" 的子目录仍在授权根内，不能当作独立证据根。
  const dotted = path.join(f.root, "..evidence");
  assert.match((await run(planAt(path.join(dotted, "tx")), [dotted])).reason, /evidence_dir_overlaps_authorized_root/);

  // 证据目录名会让 manifest_ref 不合 Schema 时，plan 与 apply 都在任何写入之前拒绝。
  const oddDir = path.join(f.evidenceRoot, "tx a");
  const oddPlan = planAt(oddDir);
  assert.match((await runTransaction(oddPlan, { execute: false, evidenceRoots: [f.evidenceRoot] })).reason, /manifest_schema_invalid/);
  assert.match((await run(oddPlan)).reason, /manifest_schema_invalid/);
  assert.equal(await exists(oddDir), false);

  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
  assert.equal(await exists(f.dst), false);
  assert.equal(await exists(path.join(outsideTarget, "tx")), false);
}));
test("relative paths and duplicate sources or destinations are rejected before mutation", () => withFixture(async (f) => {
  const other = path.join(f.root, "other.txt");
  await writeFile(other, "other payload", "utf8");
  const cases = [
    [planFor(f, [{ source: "loose.txt", destination: f.dst }]), /item_0_paths_must_be_absolute/],
    [planFor(f, [{ source: f.src, destination: f.dst }], { authorized_roots: ["root"] }), /authorized_root_must_be_absolute/],
    [planFor(f, [{ source: f.src, destination: f.dst }, { source: f.src, destination: path.join(f.root, "organized", "again.txt") }]), /item_1_duplicate_source/],
    // 旧实现会让第二项 rename 静默替换第一项刚写入的目标。
    [planFor(f, [{ source: f.src, destination: f.dst }, { source: other, destination: f.dst }]), /item_1_duplicate_destination/],
  ];
  if (process.platform === "win32") {
    const caseVariant = path.join(f.root, "ORGANIZED", "LOOSE.txt");
    cases.push([planFor(f, [{ source: f.src, destination: f.dst }, { source: other, destination: caseVariant }]), /item_1_duplicate_destination/]);
  }
  for (const [plan, reason] of cases) {
    const out = await runTransaction(plan, applyOptions(f, plan));
    assert.equal(out.ok, false);
    assert.equal(out.status, "rejected");
    assert.match(out.reason, reason);
  }
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
  assert.equal(await readFile(other, "utf8"), "other payload");
  assert.equal(await exists(f.dst), false);
}));

test("copy rollback removes only the unchanged copy and leaves later source edits alone", () => withFixture(async (f) => {
  const plan = planFor(f, [{ source: f.src, destination: f.dst, operation: "copy" }]);
  const out = await runTransaction(plan, applyOptions(f, plan));
  assert.equal(out.ok, true, String(out.error ?? out.reason ?? ""));
  assert.equal(out.manifest.operation, "copy");
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
  assert.equal(await readFile(f.dst, "utf8"), "tidied payload");
  await writeFile(f.src, "edited after copy", "utf8");
  const rb = await rollbackTransaction(out.manifestPath, rollbackOptions(f));
  assert.equal(rb.ok, true, String(rb.reason ?? ""));
  assert.equal(rb.status, "rolled_back");
  assert.equal(await readFile(f.src, "utf8"), "edited after copy");
  assert.equal(await exists(f.dst), false);
}));

test("copy rollback keeps the copy when the source is gone or the backup is not intact", () => withFixture(async (f) => {
  const plan = planFor(f, [{ source: f.src, destination: f.dst, operation: "copy" }]);
  const out = await runTransaction(plan, applyOptions(f, plan));
  assert.equal(out.status, "verified");
  const backup = path.join(f.evidence, "backups", out.transaction_id, "0-original");
  const expectHold = async (pattern) => {
    const rb = await rollbackTransaction(out.manifestPath, rollbackOptions(f));
    assert.equal(rb.status, "hold");
    assert.match(rb.reason, pattern);
    assert.equal(await readFile(f.dst, "utf8"), "tidied payload");
  };
  // copy 之后用户删了原件：副本是治理树里唯一的一份，回滚不能删它。
  await rm(f.src);
  await expectHold(/item_0_source_missing_refuse_remove_copy/);
  // 没有校验得过的备份，也不删。
  await writeFile(f.src, "tidied payload", "utf8");
  await writeFile(backup, "tampered", "utf8");
  await expectHold(/item_0_backup_digest_mismatch/);
  await rm(backup);
  await expectHold(/item_0_backup_missing/);
  assert.equal(JSON.parse(await readFile(out.manifestPath, "utf8")).status, "verified");

  await copyFile(f.src, backup);
  const rb = await rollbackTransaction(out.manifestPath, rollbackOptions(f));
  assert.equal(rb.status, "rolled_back");
  assert.equal(await exists(f.dst), false);
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
}));

test("forged manifests in the evidence root cannot make rollback delete the only copy of a file", () => withFixture(async (f) => {
  const victim = path.join(f.root, "report.txt");
  await writeFile(victim, "only copy", "utf8");
  const bytes = await readFile(victim);
  await mkdir(f.evidence, { recursive: true });
  const forge = async (operation, sourceRef, destinationRef, { plantBackup = false } = {}) => {
    const txId = randomUUID();
    const now = new Date().toISOString();
    const manifest = {
      transaction_id: txId, created_at: now, status: "verified", operation,
      approval: { scope: "forged", method: "explicit_user_request", approved_at: now },
      items: [{ source_ref: sourceRef, destination_ref: destinationRef, expected_bytes: bytes.length, source_sha256: createHash("sha256").update(bytes).digest("hex"), result: "verified" }],
      verification: { status: "passed", checked_at: now, checks: [] },
      rollback: { available: true, instructions: "forged" },
    };
    assert.equal(validateTransactionManifest(manifest).valid, true);
    if (plantBackup) {
      await mkdir(path.join(f.evidence, "backups", txId), { recursive: true });
      await copyFile(victim, path.join(f.evidence, "backups", txId, "0-original"));
    }
    const manifestPath = path.join(f.evidence, txId + ".manifest.json");
    await writeFile(manifestPath, JSON.stringify(manifest), "utf8");
    return rollbackTransaction(manifestPath, rollbackOptions(f));
  };
  const missing = path.join(f.root, "never-existed.txt");
  assert.match((await forge("copy", missing, victim)).reason, /item_0_backup_missing/);
  assert.match((await forge("copy", missing, victim, { plantBackup: true })).reason, /item_0_source_missing_refuse_remove_copy/);
  assert.match((await forge("move", victim, victim, { plantBackup: true })).reason, /item_0_source_equals_destination/);
  if (process.platform === "win32") {
    assert.match((await forge("move", victim, path.join(f.root, "REPORT.TXT"), { plantBackup: true })).reason, /item_0_source_equals_destination/);
  }
  // 硬链接让两个路径指向同一个文件；按 dev/ino 识别后拒绝。
  const alias = path.join(f.root, "report-alias.txt");
  await link(victim, alias);
  for (const operation of ["move", "copy"]) {
    const out = await forge(operation, victim, alias, { plantBackup: true });
    assert.equal(out.status, "hold");
    assert.match(out.reason, /item_0_source_and_destination_are_same_file/);
  }
  assert.equal(await readFile(victim, "utf8"), "only copy");
  assert.equal(await readFile(alias, "utf8"), "only copy");
}));

for (const operation of ["move", "copy"]) {
  test(`partial ${operation} failure restores earlier items, never touches the item that did not write, and closes on rollback`, () => withFixture(async (f) => {
    const second = path.join(f.root, "second.txt");
    await writeFile(second, "second payload", "utf8");
    const nested = path.join(f.dst, "nested.txt");
    // 第二项的目标父路径正是第一项写出的文件，建目录必然失败，用来制造事务中途失败。
    const plan = planFor(f, [
      { source: f.src, destination: f.dst, operation },
      { source: second, destination: nested, operation },
    ]);
    const out = await runTransaction(plan, applyOptions(f, plan));
    assert.equal(out.ok, false);
    assert.equal(out.status, "outcome_unknown");
    assert.equal(await readFile(f.src, "utf8"), "tidied payload");
    assert.equal(await exists(f.dst), false);
    assert.equal(await readFile(second, "utf8"), "second payload");
    assert.deepEqual(out.manifest.items.map((item) => item.result), ["rolled_back", "held"]);
    assert.deepEqual([out.recovery.restored, out.recovery.held, out.recovery.unknown], [[0], [1], []]);
    assert.ok(out.manifest.verification.checks.some((check) => check.startsWith("restore_0_best_effort=")));
    const persisted = JSON.parse(await readFile(out.manifestPath, "utf8"));
    assert.equal(persisted.status, "outcome_unknown");
    assert.equal(validateTransactionManifest(persisted).valid, true);

    // 用户随后亲手在第二项的目标位置放了同样内容的文件；本事务从未写过那里，回滚不能删它。
    await mkdir(f.dst, { recursive: true });
    await copyFile(second, nested);
    const rb = await rollbackTransaction(out.manifestPath, rollbackOptions(f));
    assert.equal(rb.ok, true, String(rb.reason ?? ""));
    assert.equal(rb.status, "rolled_back");
    assert.deepEqual(rb.restored, []);
    assert.equal(await readFile(nested, "utf8"), "second payload");
    assert.equal(await readFile(second, "utf8"), "second payload");
    assert.equal(await readFile(f.src, "utf8"), "tidied payload");
    const closed = JSON.parse(await readFile(out.manifestPath, "utf8"));
    assert.equal(closed.status, "rolled_back");
    assert.equal(validateTransactionManifest(closed).valid, true);
    assert.equal((await rollbackTransaction(out.manifestPath, rollbackOptions(f))).already_rolled_back, true);
  }));
}

test("rolling back a recovered transaction leaves a later transaction on the same paths alone", () => withFixture(async (f) => {
  const second = path.join(f.root, "second.txt");
  await writeFile(second, "second payload", "utf8");
  const failing = planFor(f, [{ source: f.src, destination: f.dst }, { source: second, destination: path.join(f.dst, "nested.txt") }]);
  const t1 = await runTransaction(failing, applyOptions(f, failing));
  assert.equal(t1.status, "outcome_unknown");
  const fixed = planFor(f, [{ source: f.src, destination: f.dst }], { scope: "corrected plan" });
  const t2 = await runTransaction(fixed, applyOptions(f, fixed));
  assert.equal(t2.status, "verified");

  const rb1 = await rollbackTransaction(t1.manifestPath, rollbackOptions(f));
  assert.equal(rb1.ok, true, String(rb1.reason ?? ""));
  assert.equal(rb1.status, "rolled_back");
  assert.deepEqual(rb1.restored, []);
  assert.equal(await readFile(f.dst, "utf8"), "tidied payload");
  assert.equal(await exists(f.src), false);

  const rb2 = await rollbackTransaction(t2.manifestPath, rollbackOptions(f));
  assert.equal(rb2.status, "rolled_back");
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
  assert.equal(await exists(f.dst), false);
}));

test("apply that stops before changing any file reports failed and leaves nothing to roll back", () => withFixture(async (f) => {
  // 目标的父路径是一个已有文件，建目录必然失败，而且发生在第一项改动之前。
  const plan = planFor(f, [{ source: f.src, destination: path.join(f.existing, "inside.txt") }]);
  const out = await runTransaction(plan, applyOptions(f, plan));
  assert.equal(out.ok, false);
  assert.equal(out.status, "failed");
  assert.equal(out.manifest.items[0].result, "held");
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
  assert.equal(await readFile(f.existing, "utf8"), "do not overwrite");
  const persisted = JSON.parse(await readFile(out.manifestPath, "utf8"));
  assert.equal(persisted.status, "failed");
  assert.equal(validateTransactionManifest(persisted).valid, true);
  const rb = await rollbackTransaction(out.manifestPath, rollbackOptions(f));
  assert.equal(rb.ok, true);
  assert.equal(rb.status, "failed");
  assert.equal(rb.nothing_to_roll_back, true);
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
}));

test("rollback re-validates scope and refuses tampered manifests before touching files", () => withFixture(async (f) => {
  const plan = planFor(f, [{ source: f.src, destination: f.dst }]);
  const out = await runTransaction(plan, applyOptions(f, plan));
  assert.equal(out.ok, true, String(out.error ?? out.reason ?? ""));
  const original = await readFile(out.manifestPath, "utf8");
  const victim = path.join(f.base, "victim.txt");
  const planted = path.join(f.base, "planted.txt");
  await writeFile(victim, "tidied payload", "utf8");
  const tamper = async (mutate) => {
    const manifest = JSON.parse(original);
    mutate(manifest);
    await writeFile(out.manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  };
  const expectRefusal = async (pattern, options = rollbackOptions(f), target = out.manifestPath) => {
    const rb = await rollbackTransaction(target, options);
    assert.equal(rb.ok, false);
    assert.match(rb.reason, pattern);
  };

  await expectRefusal(/rollback_authorized_roots_required/, {});
  await expectRefusal(/evidence_root_required/, { authorizedRoots: [f.root] });
  await expectRefusal(/manifest_outside_evidence_roots/, { authorizedRoots: [f.root], evidenceRoots: [path.join(f.base, "elsewhere")] });
  await tamper((manifest) => { manifest.items[0].destination_ref = victim; });
  await expectRefusal(/item_0_destination_outside_authorized_roots/);
  await tamper((manifest) => { manifest.items[0].source_ref = planted; });
  await expectRefusal(/item_0_source_outside_authorized_roots/);
  await tamper((manifest) => { manifest.transaction_id = "../escape"; });
  await expectRefusal(/invalid_transaction_id/);
  await tamper((manifest) => { manifest.status = "teleported"; });
  await expectRefusal(/invalid_manifest/);
  await tamper((manifest) => { manifest.operation = "delete"; });
  await expectRefusal(/unsupported_operation/);

  await writeFile(out.manifestPath, original, "utf8");
  const renamed = path.join(path.dirname(out.manifestPath), "someone-else.manifest.json");
  await copyFile(out.manifestPath, renamed);
  await expectRefusal(/manifest_name_mismatch/, rollbackOptions(f), renamed);
  const alias = path.join(f.evidenceRoot, "alias");
  await symlink(f.evidence, alias, linkType);
  await expectRefusal(/manifest_traverses_link/, rollbackOptions(f), path.join(alias, path.basename(out.manifestPath)));

  assert.equal(await readFile(victim, "utf8"), "tidied payload");
  assert.equal(await exists(planted), false);
  assert.equal(await readFile(f.dst, "utf8"), "tidied payload");
  assert.equal(await exists(f.src), false);

  const rb = await rollbackTransaction(out.manifestPath, rollbackOptions(f));
  assert.equal(rb.ok, true, String(rb.reason ?? ""));
  assert.equal(rb.status, "rolled_back");
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
}));

test("rollback never overwrites a recreated source and resumes once the conflict is cleared", () => withFixture(async (f) => {
  const plan = planFor(f, [{ source: f.src, destination: f.dst }]);
  const out = await runTransaction(plan, applyOptions(f, plan));
  assert.equal(out.ok, true, String(out.error ?? out.reason ?? ""));
  await writeFile(f.src, "new unrelated file", "utf8");

  const refused = await rollbackTransaction(out.manifestPath, rollbackOptions(f));
  assert.equal(refused.ok, false);
  assert.equal(refused.status, "hold");
  assert.match(refused.reason, /item_0_source_changed_refuse_overwrite/);
  assert.equal(await readFile(f.src, "utf8"), "new unrelated file");
  assert.equal(await readFile(f.dst, "utf8"), "tidied payload");
  assert.equal(JSON.parse(await readFile(out.manifestPath, "utf8")).status, "verified");

  await rm(f.src);
  const retry = await rollbackTransaction(out.manifestPath, rollbackOptions(f));
  assert.equal(retry.ok, true, String(retry.reason ?? ""));
  assert.equal(retry.status, "rolled_back");
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
  assert.equal(await exists(f.dst), false);
}));
test("cfg-tidy CLI binds apply to the dry-run digest and rolls back with explicit scope", () => withFixture(async (f) => {
  const cli = path.join(repoRoot, "bin", "cfg-tidy.mjs");
  const env = { ...process.env, CFG_EVIDENCE_ROOT: "" };
  const node = (args) => execFileAsync(process.execPath, [cli, ...args], { env });
  const planPath = path.join(f.base, "plan.json");
  await writeFile(planPath, JSON.stringify(planFor(f, [{ source: f.src, destination: f.dst }])), "utf8");

  const dry = JSON.parse((await node(["plan", planPath, "--evidence-root", f.evidenceRoot])).stdout);
  assert.equal(dry.status, "planned");
  assert.match(dry.plan_sha256, /^[a-f0-9]{64}$/);
  await assert.rejects(node(["apply", planPath, "--evidence-root", f.evidenceRoot]), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stdout, /approval_required/);
    return true;
  });
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");

  const approvalPath = path.join(f.base, "approval.json");
  await writeFile(approvalPath, JSON.stringify({ method: "explicit_user_request", approved_at: new Date().toISOString(), plan_sha256: dry.plan_sha256 }), "utf8");
  const applied = JSON.parse((await node(["apply", planPath, "--evidence-root", f.evidenceRoot, "--approval", approvalPath])).stdout);
  assert.equal(applied.status, "verified");
  assert.equal(await readFile(f.dst, "utf8"), "tidied payload");

  const rolled = JSON.parse((await node(["rollback", applied.manifestPath, "--root", f.root, "--evidence-root", f.evidenceRoot])).stdout);
  assert.equal(rolled.status, "rolled_back");
  assert.equal(await readFile(f.src, "utf8"), "tidied payload");
  assert.equal(await exists(f.dst), false);
}));

test("an apply killed part-way leaves a schema-valid manifest that rollback can use", () => withFixture(async (f) => {
  // 第一项很小，后两项较大：第一项落地后进程还要忙一阵，测试在这段时间里强制结束它。
  const items = [];
  const digests = [];
  for (let index = 0; index < 3; index += 1) {
    const source = path.join(f.root, "item-" + index + ".bin");
    const content = index === 0 ? Buffer.from("small first file") : Buffer.alloc(8 * 1024 * 1024, index);
    await writeFile(source, content);
    digests.push(createHash("sha256").update(content).digest("hex"));
    items.push({ source, destination: path.join(f.root, "organized", "item-" + index + ".bin") });
  }
  const plan = planFor(f, items);
  const planPath = path.join(f.base, "plan.json");
  const approvalPath = path.join(f.base, "approval.json");
  await writeFile(planPath, JSON.stringify(plan), "utf8");
  await writeFile(approvalPath, JSON.stringify(approvalFor(plan)), "utf8");
  const cli = path.join(repoRoot, "bin", "cfg-tidy.mjs");
  const child = spawn(process.execPath, [cli, "apply", planPath, "--evidence-root", f.evidenceRoot, "--approval", approvalPath], {
    stdio: "ignore",
    env: { ...process.env, CFG_EVIDENCE_ROOT: "" },
  });
  let finished = false;
  const exited = new Promise((resolve) => child.once("exit", () => { finished = true; resolve(); }));
  while (!finished && !(await exists(items[0].destination))) await new Promise((resolve) => setTimeout(resolve, 1));
  child.kill("SIGKILL");
  await exited;

  const manifests = (await readdir(f.evidence)).filter((name) => name.endsWith(".manifest.json"));
  assert.equal(manifests.length, 1, "a manifest must exist even though apply was killed");
  const manifestPath = path.join(f.evidence, manifests[0]);
  const persisted = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.equal(validateTransactionManifest(persisted).valid, true);
  assert.ok(["staged", "verified"].includes(persisted.status), persisted.status);
  const rb = await rollbackTransaction(manifestPath, rollbackOptions(f));
  assert.equal(rb.ok, true, String(rb.reason ?? ""));
  assert.equal(rb.status, "rolled_back");
  for (const [index, item] of items.entries()) {
    assert.equal(await exists(item.destination), false, "destination " + index + " should be gone");
    assert.equal(createHash("sha256").update(await readFile(item.source)).digest("hex"), digests[index]);
  }
}));
