import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildDuplicateClusters } from "../lib/duplicate-clusters.mjs";
import { validateInventorySummary } from "../lib/governance-validator.mjs";
import { scanWorkspace } from "../lib/scanner.mjs";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const scanBin = path.join(repoRoot, "bin/wsg-scan.mjs");
const validateBin = path.join(repoRoot, "bin/wsg-validate.mjs");
const findBin = path.join(repoRoot, "bin/wsg-find.mjs");

test("scanWorkspace enforces exclusions, refuses symlink traversal, runs two-phase hashing, and detects smells", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "wsg-scan-test-"));
  const root = path.join(base, "project");
  const secretOutside = path.join(base, "outside-secret");
  const outDir = path.join(base, "isolated-index");

  try {
    await mkdir(path.join(root, "node_modules", "pkg"), { recursive: true });
    await mkdir(path.join(root, "temporary"), { recursive: true });
    await mkdir(path.join(root, "archive"), { recursive: true });
    await mkdir(path.join(root, "src"), { recursive: true });
    await mkdir(secretOutside, { recursive: true });

    await writeFile(path.join(secretOutside, "secret.txt"), "do-not-traverse\n", "utf8");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await symlink(secretOutside, path.join(root, "linked-outside"), linkType);

    // Excluded noise
    await writeFile(path.join(root, "node_modules", "pkg", "index.js"), "ignored\n", "utf8");

    // 0-byte placeholders (should not form duplicate clusters)
    await writeFile(path.join(root, "src", ".gitkeep"), "", "utf8");
    await writeFile(path.join(root, "archive", ".gitkeep"), "", "utf8");

    // Large (>16 KiB) identical duplicates + same-size different-middle decoy
    const headChunk = "H".repeat(8192);
    const tailChunk = "T".repeat(8192);
    const midA = "A".repeat(4096);
    const midB = "B".repeat(4096);
    await writeFile(path.join(root, "src", "big-a.bin"), headChunk + midA + tailChunk, "utf8");
    await writeFile(path.join(root, "archive", "big-b.bin"), headChunk + midB + tailChunk, "utf8");
    await writeFile(path.join(root, "archive", "big-a-copy.bin"), headChunk + midA + tailChunk, "utf8");

    // Temp script without 3-line header + stale backup/log
    await writeFile(path.join(root, "temporary", "probe.py"), "print('no header')\n", "utf8");
    await writeFile(path.join(root, "src", "old.log"), "runtime log\n", "utf8");

    // Refuse outputDir inside scan root
    const badOut = await scanWorkspace([root], { outputDir: path.join(root, "meta") });
    assert.equal(badOut.ok, false);
    assert.equal(badOut.reason, "output_dir_inside_scan_root");

    const res = await scanWorkspace([root], {
      outputDir: outDir,
      largeFileKb: 15,
      staleScriptDays: 0,
      topN: 5,
      policy: {
        workspace_topology: {
          project_groups: {
            "test-group": { mode: "split_linked", related_paths: [root, secretOutside] },
          },
        },
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.totals.excludedDirsSkipped, 1);
    assert.equal(res.totals.symlinkOrJunctionSkipped, 1);
    assert.equal(res.duplicates.clusterCount, 1);
    assert.equal(res.duplicates.topClusters[0].count, 2);
    assert.equal(res.duplicates.topClusters[0].reclaimableBytes, 20480);
    assert.ok(!res.duplicates.topClusters[0].paths.some((p) => p.endsWith("big-b.bin")));
    assert.ok(!res.duplicates.topClusters[0].paths.some((p) => p.includes("secret.txt")));
    assert.equal(res.largeFiles.total, 3);
    assert.ok(res.smells.some((s) => s.smell === "split_multi_end_siblings"));
    assert.ok(res.smells.some((s) => s.smell === "artifact_boundary_leak"));
    assert.ok(res.smells.some((s) => s.smell === "duplicate_or_zombie_dirs"));
    assert.ok(res.smells.some((s) => s.smell === "stale_or_unannotated_temp_scripts"));

    // Generated inventory_summary & secondary_index integrate seamlessly with validator, find, and duplicates
    const summary = JSON.parse(await readFile(res.indexArtifacts.summaryPath, "utf8"));
    assert.equal(validateInventorySummary(summary).valid, true);

    const { stdout: valOut } = await execFileAsync(
      process.execPath,
      [validateBin, "--kind", "inventory", res.indexArtifacts.summaryPath],
      { cwd: repoRoot, encoding: "utf8" },
    );
    assert.match(valOut, /^PASS \(inventory\):/);

    const { stdout: findOut } = await execFileAsync(
      process.execPath,
      [findBin, "big-a", "--summary", res.indexArtifacts.summaryPath, "--index", res.indexArtifacts.indexPath, "--json"],
      { cwd: repoRoot, encoding: "utf8" },
    );
    const findParsed = JSON.parse(findOut);
    assert.equal(findParsed.mode, "secondary");
    assert.equal(findParsed.freshness, "fresh");
    assert.equal(findParsed.hits.length, 2);

    const manifestLines = (await readFile(res.indexArtifacts.manifestPath, "utf8"))
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const dupRes = buildDuplicateClusters(manifestLines);
    assert.equal(dupRes.summary.clusterCount, 1);

    // Verify CLI binary runs cleanly
    const { stdout: cliOut } = await execFileAsync(
      process.execPath,
      [scanBin, "--root", root, "--json"],
      { cwd: repoRoot, encoding: "utf8" },
    );
    assert.equal(JSON.parse(cliOut).duplicates.clusterCount, 1);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
