import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { managedLookup, managedWrite } from "../lib/managed-write.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const mcpBin = path.join(repoRoot, "bin/cfg-mcp.mjs");

async function withWorkspace(fn) {
  const base = await mkdtemp(path.join(os.tmpdir(), "cfg-mcp-test-"));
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

test("cfg-mcp stdio server exposes v1 tools and executes lookup, validate, suggest, find, duplicates, and managed write", () =>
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
      assert.equal(init.result.serverInfo.name, "computer-file-governance-mcp");

      const list = await rpc("tools/list");
      const names = list.result.tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        "cfg_duplicates",
        "cfg_find",
        "cfg_managed_lookup",
        "cfg_managed_write",
        "cfg_suggest",
        "cfg_validate",
      ]);

      const findRes = await rpc("tools/call", { name: "cfg_find", arguments: { query: "guide" } });
      assert.equal(findRes.result.isError, false);
      assert.equal(findRes.result.structuredContent.hits.length, 1);

      const suggestRes = await rpc("tools/call", {
        name: "cfg_suggest",
        arguments: { input: { name: "README.md", directoryContext: "docs" } },
      });
      assert.equal(suggestRes.result.structuredContent.appliesMutation, false);

      const lookupRes = await rpc("tools/call", {
        name: "cfg_managed_lookup",
        arguments: { query: "phase: init" },
      });
      assert.equal(lookupRes.result.structuredContent.hits.length, 1);

      const writeRes = await rpc("tools/call", {
        name: "cfg_managed_write",
        arguments: { targetPath: doc, oldText: "phase: init", content: "phase: active" },
      });
      assert.equal(writeRes.result.isError, false);
      assert.equal(writeRes.result.structuredContent.status, "verified");
      assert.equal(await readFile(doc, "utf8"), "# Guide\nphase: active\n");

      const directRead = await managedLookup({ authorizedRoots: [root], targetPath: doc });
      assert.equal(directRead.ok, true);
      assert.equal(directRead.content, "# Guide\nphase: active\n");
    } finally {
      child.stdin.end();
      await new Promise((resolve) => child.once("exit", resolve));
    }
  }));
