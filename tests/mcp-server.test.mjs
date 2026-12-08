import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { managedLookup, managedWrite, managedWriteBatch } from "../lib/managed-write.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const mcpBin = path.join(repoRoot, "bin/wsg-mcp.mjs");

async function withWorkspace(fn) {
  const base = await mkdtemp(path.join(os.tmpdir(), "wsg-mcp-test-"));
  const root = path.join(base, "root");
  const outside = path.join(base, "outside");
  const lockDir = path.join(base, "locks");
  const backupDir = path.join(base, "backups");
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  await mkdir(lockDir, { recursive: true });
  await mkdir(backupDir, { recursive: true });
  try {
    await fn({ base, root, outside, lockDir, backupDir });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test("managedWrite rejects out-of-bounds paths and relative traversal", () =>
  withWorkspace(async ({ root, outside, lockDir, backupDir }) => {
    const outsideFile = path.join(outside, "secret.md");
    await writeFile(outsideFile, "untouched\n", "utf8");

    const resOutside = await managedWrite({
      targetPath: outsideFile,
      content: "tampered\n",
      authorizedRoots: [root],
      lockDir,
      backupDir,
    });
    assert.equal(resOutside.ok, false);
    assert.equal(resOutside.status, "rejected");
    assert.match(resOutside.reason, /^target_/);
    assert.equal(await readFile(outsideFile, "utf8"), "untouched\n");

    const resTraversal = await managedWrite({
      targetPath: path.join(root, "..", "outside", "secret.md"),
      content: "tampered\n",
      authorizedRoots: [root],
      lockDir,
      backupDir,
    });
    assert.equal(resTraversal.ok, false);
    assert.equal(resTraversal.status, "rejected");
    assert.equal(await readFile(outsideFile, "utf8"), "untouched\n");
  }));

test("managedWrite blocks concurrent lock conflicts and releases lock after completion", () =>
  withWorkspace(async ({ root, lockDir, backupDir }) => {
    const doc = path.join(root, "doc.md");
    await writeFile(doc, "alpha\n", "utf8");

    const normalized = process.platform === "win32" ? path.resolve(doc).toLowerCase() : path.resolve(doc);
    const key = createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 32);
    const lockPath = path.join(lockDir, `${key}.lock`);

    const handle = await open(lockPath, "wx");
    await handle.writeFile(JSON.stringify({ txId: "other-holder", acquiredAt: new Date().toISOString() }), "utf8");
    await handle.close();

    const blocked = await managedWrite({
      targetPath: doc,
      oldText: "alpha",
      content: "beta",
      authorizedRoots: [root],
      lockDir,
      backupDir,
      lockTimeoutMs: 0,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "lock_conflict");
    assert.equal(await readFile(doc, "utf8"), "alpha\n");

    await rm(lockPath, { force: true });
    const okWrite = await managedWrite({
      targetPath: doc,
      oldText: "alpha",
      content: "beta",
      authorizedRoots: [root],
      lockDir,
      backupDir,
    });
    assert.equal(okWrite.ok, true);
    assert.equal(await readFile(doc, "utf8"), "beta\n");
    assert.deepEqual(await readdir(lockDir), []);
  }));

test("managedWrite preflight blocks BOM, CRLF, leaks, and ambiguous replacements", () =>
  withWorkspace(async ({ root, lockDir, backupDir }) => {
    const doc = path.join(root, "notes.md");
    await writeFile(doc, "dup\ndup\n", "utf8");

    const ambiguous = await managedWrite({
      targetPath: doc,
      oldText: "dup",
      content: "one",
      authorizedRoots: [root],
      lockDir,
      backupDir,
    });
    assert.equal(ambiguous.ok, false);
    assert.equal(ambiguous.reason, "old_text_ambiguous");

    const bomRes = await managedWrite({
      targetPath: doc,
      mode: "overwrite",
      content: "\uFEFFhello\n",
      authorizedRoots: [root],
      lockDir,
      backupDir,
    });
    assert.equal(bomRes.ok, false);
    assert.equal(bomRes.reason, "utf8_bom_forbidden");

    const crlfRes = await managedWrite({
      targetPath: doc,
      mode: "overwrite",
      content: "hello\r\n",
      authorizedRoots: [root],
      lockDir,
      backupDir,
    });
    assert.equal(crlfRes.ok, false);
    assert.equal(crlfRes.reason, "crlf_forbidden");

    // Synthetic patterns built at runtime so public-boundary self-scan stays clean.
    const tailscaleIp = [100, 90, 12, 34].join(".");
    const token = "gh" + "p_" + "X".repeat(36);
    const localPath = ["C:", "Work", "secret.txt"].join("\\");
    for (const bad of [tailscaleIp, token, localPath]) {
      const leakRes = await managedWrite({
        targetPath: doc,
        mode: "overwrite",
        content: `entry: ${bad}\n`,
        authorizedRoots: [root],
        lockDir,
        backupDir,
        leakProfile: "strict",
      });
      assert.equal(leakRes.ok, false);
      assert.equal(leakRes.reason, "leak_scan_blocked");
    }

    // secrets_only allows local paths while still blocking tokens.
    const secretsOnlyPathOk = await managedWrite({
      targetPath: doc,
      mode: "overwrite",
      content: `local pointer: ${localPath}\n`,
      authorizedRoots: [root],
      lockDir,
      backupDir,
      leakProfile: "secrets_only",
    });
    assert.equal(secretsOnlyPathOk.ok, true);

    const secretsOnlyTokenBlocked = await managedWrite({
      targetPath: doc,
      mode: "overwrite",
      content: `token: ${token}\n`,
      authorizedRoots: [root],
      lockDir,
      backupDir,
      leakProfile: "secrets_only",
    });
    assert.equal(secretsOnlyTokenBlocked.ok, false);
    assert.equal(secretsOnlyTokenBlocked.reason, "leak_scan_blocked");
  }));

test("managedWrite rolls back atomically and preserves original bytes when post_write_check_cmd fails", () =>
  withWorkspace(async ({ root, lockDir, backupDir }) => {
    const doc = path.join(root, "config.md");
    const original = "version: 1\nstatus: stable\n";
    await writeFile(doc, original, "utf8");

    const checkScript = path.join(root, "check.mjs");
    await writeFile(
      checkScript,
      [
        'import { readFileSync } from "node:fs";',
        'const text = readFileSync("config.md", "utf8");',
        'if (!text.includes("status: stable")) process.exit(1);',
      ].join("\n") + "\n",
      "utf8",
    );

    const res = await managedWrite({
      targetPath: doc,
      oldText: "status: stable",
      content: "status: broken",
      authorizedRoots: [root],
      lockDir,
      backupDir,
      postWriteCheckCmd: "node check.mjs",
      postWriteCheckCwd: root,
    });

    assert.equal(res.ok, false);
    assert.equal(res.status, "rolled_back");
    assert.equal(res.reason, "post_write_check_failed");
    assert.equal(res.rollback?.restored, true);
    assert.equal(await readFile(doc, "utf8"), original);
    assert.deepEqual(await readdir(lockDir), []);

    const manifest = JSON.parse(await readFile(res.backupManifestPath, "utf8"));
    assert.equal(manifest.status, "rolled_back");
  }));

test("wsg-mcp stdio server exposes v1 tools and executes lookup, validate, suggest, find, duplicates, and managed write", () =>
  withWorkspace(async ({ base, root, lockDir, backupDir }) => {
    const doc = path.join(root, "guide.md");
    await writeFile(doc, "# Guide\nphase: init\n", "utf8");

    const manifestPath = path.join(base, "manifest.jsonl");
    const summaryPath = path.join(base, "summary.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        recordType: "entry",
        rootId: "root",
        relativePath: "guide.md",
        kind: "file",
        bytes: 20,
        mtimeUtc: "2026-12-07T00:00:00Z",
        state: "active",
      }) + "\n",
      "utf8",
    );
    await writeFile(
      summaryPath,
      JSON.stringify({
        schemaVersion: 1,
        snapshotId: "snap-1",
        generatedAtUtc: "2026-12-07T00:00:00Z",
        manifestPath,
        manifestFormat: "jsonl",
        manifestEntryCount: 1,
        freshness: { status: "current" },
        roots: [{ id: "root", path: root }],
        scope: { authorizedRootIds: ["root"], coverage: { includedCount: 1 } },
      }) + "\n",
      "utf8",
    );

    const configPath = path.join(base, "mcp-config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        authorized_roots: [root],
        lock_dir: lockDir,
        backup_dir: backupDir,
        inventory_summary: summaryPath,
        post_write_check_cmd: "node -e \"process.exit(0)\"",
        leak_profile: "strict",
      }) + "\n",
      "utf8",
    );

    const child = spawn(process.execPath, [mcpBin, "--config", configPath], {
      cwd: repoRoot,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const rl = createInterface({ input: child.stdout });
    const pending = new Map();
    rl.on("line", (line) => {
      const msg = JSON.parse(line);
      const resolver = pending.get(msg.id);
      if (resolver) {
        pending.delete(msg.id);
        resolver(msg);
      }
    });

    let nextId = 1;
    function rpc(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 5000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    }

    try {
      const init = await rpc("initialize", { protocolVersion: "2024-11-05" });
      assert.equal(init.result.serverInfo.name, "workspace-governance-mcp");

      const list = await rpc("tools/list");
      const names = list.result.tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        "wsg_duplicates",
        "wsg_find",
        "wsg_get_policy",
        "wsg_managed_lookup",
        "wsg_managed_write",
        "wsg_managed_write_batch",
        "wsg_repo_preflight",
        "wsg_scan",
        "wsg_suggest",
        "wsg_validate",
      ]);

      const findRes = await rpc("tools/call", { name: "wsg_find", arguments: { query: "guide" } });
      assert.equal(findRes.result.isError, false);
      assert.equal(findRes.result.structuredContent.hits.length, 1);

      const suggestRes = await rpc("tools/call", {
        name: "wsg_suggest",
        arguments: { input: { name: "README.md", directoryContext: "docs" } },
      });
      assert.equal(suggestRes.result.structuredContent.appliesMutation, false);

      const lookupRes = await rpc("tools/call", {
        name: "wsg_managed_lookup",
        arguments: { query: "phase: init" },
      });
      assert.equal(lookupRes.result.structuredContent.hits.length, 1);

      const writeRes = await rpc("tools/call", {
        name: "wsg_managed_write",
        arguments: { targetPath: doc, oldText: "phase: init", content: "phase: active" },
      });
      assert.equal(writeRes.result.isError, false);
      assert.equal(writeRes.result.structuredContent.status, "verified");
      assert.equal(await readFile(doc, "utf8"), "# Guide\nphase: active\n");

      const directRead = await managedLookup({ authorizedRoots: [root], targetPath: doc });
      assert.equal(directRead.ok, true);
      assert.equal(directRead.content, "# Guide\nphase: active\n");

      const batchDoc = path.join(root, "extra.md");
      const batchRes = await rpc("tools/call", {
        name: "wsg_managed_write_batch",
        arguments: {
          items: [
            { targetPath: batchDoc, mode: "create", content: "# Extra\n" },
            { targetPath: doc, oldText: "phase: active", content: "phase: batch_verified" },
          ],
        },
      });
      assert.equal(batchRes.result.isError, false);
      assert.equal(batchRes.result.structuredContent.status, "verified");
      assert.equal(batchRes.result.structuredContent.count, 2);
      assert.equal(await readFile(batchDoc, "utf8"), "# Extra\n");
      assert.equal(await readFile(doc, "utf8"), "# Guide\nphase: batch_verified\n");

      const preflightInside = await rpc("tools/call", {
        name: "wsg_repo_preflight",
        arguments: { repoPath: root, scope: "all" },
      });
      assert.equal(preflightInside.result.isError, false);
      assert.equal(preflightInside.result.structuredContent.ok, true);

      const preflightOutside = await rpc("tools/call", {
        name: "wsg_repo_preflight",
        arguments: { repoPath: repoRoot, scope: "tracked" },
      });
      assert.equal(preflightOutside.result.isError, true);
      assert.equal(preflightOutside.result.structuredContent.reason, "path_outside_authorized_roots");

      const policyRes = await rpc("tools/call", {
        name: "wsg_get_policy",
        arguments: { section: "temp_scripts" },
      });
      assert.equal(policyRes.result.isError, false);
      assert.equal(policyRes.result.structuredContent.policy.temp_scripts.cooldown_days, 7);

      const scanInside = await rpc("tools/call", {
        name: "wsg_scan",
        arguments: { roots: [root], topN: 5 },
      });
      assert.equal(scanInside.result.isError, false);
      assert.equal(scanInside.result.structuredContent.ok, true);
      assert.ok(scanInside.result.structuredContent.totals.totalFiles >= 2);

      const scanOutside = await rpc("tools/call", {
        name: "wsg_scan",
        arguments: { roots: [repoRoot] },
      });
      assert.equal(scanOutside.result.isError, true);
      assert.equal(scanOutside.result.structuredContent.reason, "path_outside_authorized_roots");
    } finally {
      child.stdin.end();
      await new Promise((resolve) => child.once("exit", resolve));
    }
  }));

test("managedWriteBatch rejects duplicate targets and atomically executes mutual-reference create+update", () =>
  withWorkspace(async ({ root, lockDir, backupDir }) => {
    const indexDoc = path.join(root, "INDEX.md");
    await writeFile(indexDoc, "# Index\n<!-- items -->\n", "utf8");
    const newDoc = path.join(root, "docs", "new-guide.md");

    const dup = await managedWriteBatch({
      items: [
        { targetPath: indexDoc, oldText: "<!-- items -->", content: "- a" },
        { targetPath: path.join(root, ".", "INDEX.md"), oldText: "<!-- items -->", content: "- b" },
      ],
      authorizedRoots: [root],
      lockDir,
      backupDir,
    });
    assert.equal(dup.ok, false);
    assert.equal(dup.reason, "duplicate_target_path");
    assert.equal(await readFile(indexDoc, "utf8"), "# Index\n<!-- items -->\n");
    assert.deepEqual(await readdir(lockDir), []);

    // Mutual referential integrity check: INDEX must link new-guide.md AND new-guide.md must exist
    const checkScript = path.join(root, "verify-mutual.mjs");
    await writeFile(
      checkScript,
      [
        'import { existsSync, readFileSync } from "node:fs";',
        'const idx = readFileSync("INDEX.md", "utf8");',
        'if (!idx.includes("docs/new-guide.md") || !existsSync("docs/new-guide.md")) process.exit(1);',
      ].join("\n") + "\n",
      "utf8",
    );

    const okBatch = await managedWriteBatch({
      items: [
        { targetPath: newDoc, mode: "create", content: "# New Guide\nok\n" },
        { targetPath: indexDoc, oldText: "<!-- items -->", content: "- [New Guide](docs/new-guide.md)" },
      ],
      authorizedRoots: [root],
      lockDir,
      backupDir,
      postWriteCheckCmd: "node verify-mutual.mjs",
      postWriteCheckCwd: root,
    });
    assert.equal(okBatch.ok, true);
    assert.equal(okBatch.status, "verified");
    assert.equal(okBatch.count, 2);
    assert.equal(await readFile(newDoc, "utf8"), "# New Guide\nok\n");
    assert.equal(await readFile(indexDoc, "utf8"), "# Index\n- [New Guide](docs/new-guide.md)\n");
    assert.deepEqual(await readdir(lockDir), []);

    const batchManifest = JSON.parse(await readFile(okBatch.backupManifestPath, "utf8"));
    assert.equal(batchManifest.kind, "managed_write_batch");
    assert.equal(batchManifest.status, "verified");
    assert.equal(batchManifest.items.length, 2);
  }));

test("managedWriteBatch rolls back all modified files and deletes newly created files when post_write_check_cmd fails", () =>
  withWorkspace(async ({ root, lockDir, backupDir }) => {
    const existingDoc = path.join(root, "INDEX.md");
    const originalContent = "# Index\nstatus: clean\n";
    await writeFile(existingDoc, originalContent, "utf8");
    const createdDoc = path.join(root, "lessons", "broken.md");

    const failBatch = await managedWriteBatch({
      items: [
        { targetPath: existingDoc, oldText: "status: clean", content: "status: dirty" },
        { targetPath: createdDoc, mode: "create", content: "# Broken\n" },
      ],
      authorizedRoots: [root],
      lockDir,
      backupDir,
      postWriteCheckCmd: "node -e \"process.exit(1)\"",
      postWriteCheckCwd: root,
    });

    assert.equal(failBatch.ok, false);
    assert.equal(failBatch.status, "rolled_back");
    assert.equal(failBatch.reason, "post_write_check_failed");
    assert.equal(failBatch.rollback?.restored, true);
    assert.equal(await readFile(existingDoc, "utf8"), originalContent);
    await assert.rejects(() => readFile(createdDoc, "utf8"), { code: "ENOENT" });
    assert.deepEqual(await readdir(lockDir), []);

    const manifest = JSON.parse(await readFile(failBatch.backupManifestPath, "utf8"));
    assert.equal(manifest.status, "rolled_back");
  }));

test("normalize_lf controls CRLF handling in managedWrite and managedWriteBatch", () =>
  withWorkspace(async ({ root, lockDir, backupDir }) => {
    const legacyFile = path.join(root, "legacy.md");
    await writeFile(legacyFile, "line1\r\nline2: old\r\nline3\r\n", "utf8");

    const rejected = await managedWrite({
      targetPath: legacyFile,
      oldText: "line2: old",
      content: "line2: new",
      authorizedRoots: [root],
      lockDir,
      backupDir,
      normalizeLf: false,
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.reason, "crlf_forbidden");
    assert.equal(await readFile(legacyFile, "utf8"), "line1\r\nline2: old\r\nline3\r\n");

    const normalizedSingle = await managedWrite({
      targetPath: legacyFile,
      oldText: "line2: old",
      content: "line2: new",
      authorizedRoots: [root],
      lockDir,
      backupDir,
      normalizeLf: true,
    });
    assert.equal(normalizedSingle.ok, true);
    assert.equal(await readFile(legacyFile, "utf8"), "line1\nline2: new\nline3\n");

    const legacyBatchFile = path.join(root, "legacy-batch.md");
    await writeFile(legacyBatchFile, "alpha\r\nbeta\r\n", "utf8");
    const normalizedBatch = await managedWriteBatch({
      items: [
        { targetPath: legacyBatchFile, oldText: "beta", content: "gamma\r\ndelta" },
      ],
      authorizedRoots: [root],
      lockDir,
      backupDir,
      normalizeLf: true,
    });
    assert.equal(normalizedBatch.ok, true);
    assert.equal(await readFile(legacyBatchFile, "utf8"), "alpha\ngamma\ndelta\n");
  }));
