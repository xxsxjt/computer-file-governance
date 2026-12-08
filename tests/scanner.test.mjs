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

test("scanWorkspace skips .gradle/.cache, ignores test-dir unit tests, aggregates log dirs, and honors policy.scanner.exclude_dirs", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "wsg-scan-snr-"));
  const root = path.join(base, "repo");
  try {
    await mkdir(path.join(root, ".gradle", "caches"), { recursive: true });
    await mkdir(path.join(root, ".cache", "pip"), { recursive: true });
    await mkdir(path.join(root, "dist-custom", "bin"), { recursive: true });
    await mkdir(path.join(root, "tests"), { recursive: true });
    await mkdir(path.join(root, "__tests__"), { recursive: true });
    await mkdir(path.join(root, "logs"), { recursive: true });
    await mkdir(path.join(root, "logs.pre-run-1"), { recursive: true });

    // Excluded caches + custom policy exclude dir
    await writeFile(path.join(root, ".gradle", "caches", "dup.bin"), "same-cache-payload\n", "utf8");
    await writeFile(path.join(root, ".cache", "pip", "dup.bin"), "same-cache-payload\n", "utf8");
    await writeFile(path.join(root, "dist-custom", "bin", "app.js"), "bundled\n", "utf8");

    // Legitimate unit tests should NOT trigger tempScriptCandidates
    await writeFile(path.join(root, "tests", "test_core.py"), "assert True\n", "utf8");
    await writeFile(path.join(root, "__tests__", "debug-helper.mjs"), "export const ok = true;\n", "utf8");

    // Real scattered temp script at root MUST still trigger
    await writeFile(path.join(root, "temp_probe.py"), "print('hi')\n", "utf8");

    // Scattered root .bak + noisy log dirs (with maxItems: 2, aggregated dirs must NOT bury root .bak)
    await writeFile(path.join(root, "build.gradle.bak"), "backup\n", "utf8");
    for (let i = 0; i < 4; i += 1) {
      await writeFile(path.join(root, "logs", `debug-${i}.log`), `line-${i}\n`, "utf8");
    }
    await writeFile(path.join(root, "logs.pre-run-1", "latest.log"), "old-run\n", "utf8");

    const res = await scanWorkspace([root], {
      maxItems: 2,
      staleScriptDays: 0,
      policy: {
        scanner: {
          exclude_dirs: ["dist-custom"],
        },
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.totals.excludedDirsSkipped, 3);
    assert.equal(res.duplicates.clusterCount, 0);
    assert.equal(res.tempScriptCandidates.total, 1);
    assert.equal(path.basename(res.tempScriptCandidates.items[0].path), "temp_probe.py");

    const leakSmell = res.smells.find((s) => s.smell === "artifact_boundary_leak");
    assert.ok(leakSmell);
    assert.equal(leakSmell.count, 6);
    assert.equal(leakSmell.uncollapsedCount, 1);
    assert.equal(leakSmell.aggregatedLogDirCount, 2);
    assert.equal(leakSmell.aggregatedLogFilesCount, 5);
    assert.equal(path.basename(leakSmell.samples[0].path), "build.gradle.bak");
    assert.equal(leakSmell.aggregatedLogDirs[0].rule, "aggregated_log_dir");
    assert.equal(leakSmell.aggregatedLogDirs[0].logFilesCount, 4);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("scanWorkspace aggregates isolated dirs, separates build-artifact duplicates, narrows test- naming, and reports coverage", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "wsg-scan-precision-"));
  const root = path.join(base, "repo");
  try {
    for (const dir of ["tmp/a", "src", "docs", "scripts", "bin", "app/bin/Release", "app/obj/Release"]) {
      await mkdir(path.join(root, ...dir.split("/")), { recursive: true });
    }
    // Isolated slot with several files -> one aggregated entry
    await writeFile(path.join(root, "tmp", "a", "x1.png"), "png-1\n", "utf8");
    await writeFile(path.join(root, "tmp", "a", "x2.png"), "png-2\n", "utf8");
    await writeFile(path.join(root, "tmp", "a", "run.ps1"), "Write-Output 1\n", "utf8");
    await writeFile(path.join(root, "tmp", "b.txt"), "note\n", "utf8");
    // Scattered backup must stay visible as an individual sample
    await writeFile(path.join(root, "src", "stray.bak"), "old\n", "utf8");

    // Build-artifact-only duplicate vs real duplicates (bin/ alone is NOT build output)
    await writeFile(path.join(root, "app", "bin", "Release", "app.dll"), "binary-payload-123\n", "utf8");
    await writeFile(path.join(root, "app", "obj", "Release", "app.dll"), "binary-payload-123\n", "utf8");
    await writeFile(path.join(root, "src", "a.txt"), "shared doc\n", "utf8");
    await writeFile(path.join(root, "docs", "a.txt"), "shared doc\n", "utf8");
    await writeFile(path.join(root, "bin", "tool.mjs"), "export default 1;\n", "utf8");
    await writeFile(path.join(root, "scripts", "tool.mjs"), "export default 1;\n", "utf8");

    // Naming: nested test-*.sh is a real script; root-level test-*.sh is loose scratch
    await writeFile(path.join(root, "scripts", "test-audit.sh"), "echo audit\n", "utf8");
    await writeFile(path.join(root, "test-quick.sh"), "echo quick\n", "utf8");

    const res = await scanWorkspace([root], { maxItems: 5, staleScriptDays: 0 });
    assert.equal(res.ok, true);
    assert.equal(res.coverage.complete, true);
    assert.equal(res.coverage.topLevelDirs.total, 6);
    assert.equal(res.coverage.topLevelDirs.complete, 6);

    const leak = res.smells.find((s) => s.smell === "artifact_boundary_leak");
    assert.equal(leak.count, 5);
    assert.equal(leak.uncollapsedCount, 1);
    assert.equal(path.basename(leak.samples[0].path), "stray.bak");
    assert.equal(leak.aggregatedIsolatedDirCount, 1);
    assert.equal(leak.aggregatedIsolatedDirs[0].dir, path.join(root, "tmp"));
    assert.equal(leak.aggregatedIsolatedDirs[0].filesCount, 4);

    assert.equal(res.duplicates.clusterCount, 3);
    assert.equal(res.duplicates.reviewClusterCount, 2);
    assert.equal(res.duplicates.buildArtifacts.clusterCount, 1);
    assert.ok(res.duplicates.topClusters.every((c) => !c.buildArtifactOnly));
    assert.ok(res.duplicates.topClusters.some((c) => c.paths.some((p) => p.endsWith(path.join("bin", "tool.mjs")))));
    assert.ok(res.duplicates.buildArtifacts.topClusters[0].paths.every((p) => p.endsWith("app.dll")));
    assert.equal(
      res.duplicates.reviewReclaimableBytes + res.duplicates.buildArtifacts.reclaimableBytes,
      res.duplicates.totalReclaimableBytes,
    );

    const tempNames = res.tempScriptCandidates.items.map((s) => path.basename(s.path)).sort();
    assert.deepEqual(tempNames, ["run.ps1", "test-quick.sh"]);
    assert.equal(res.tempScriptCandidates.directoryCount, 2);

    // Entry-limit truncation reports exactly which top-level dirs were not (fully) covered
    const limited = await scanWorkspace([root], { maxEntries: 1 });
    assert.equal(limited.totals.truncated, true);
    assert.equal(limited.coverage.complete, false);
    assert.ok(limited.coverage.stopReasons.includes("max_entries"));
    const lt = limited.coverage.topLevelDirs;
    assert.equal(lt.total, 6);
    assert.equal(lt.complete + lt.partial + lt.notVisited + lt.depthLimited, 6);
    assert.ok(lt.notVisited >= 1);
    assert.equal(limited.coverage.notVisitedDirs.length, lt.notVisited);

    // Depth-limit truncation marks every top-level dir as depth_limited
    const shallow = await scanWorkspace([root], { maxDepth: 0 });
    assert.ok(shallow.coverage.stopReasons.includes("max_depth"));
    assert.equal(shallow.coverage.topLevelDirs.depthLimited, 6);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
