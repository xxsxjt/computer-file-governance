import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runRepoPreflight } from "../lib/repo-preflight.mjs";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const validateBin = path.join(repoRoot, "bin/wsg-validate.mjs");

async function git(args, cwd) {
  return execFileAsync("git", args, { cwd, encoding: "utf8" });
}

async function withTempGitRepo(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wsg-preflight-test-"));
  await git(["-c", "init.defaultBranch=main", "init", "--quiet"], dir);
  await git(["config", "user.name", "CFG Test"], dir);
  await git(["config", "user.email", "test@example.com"], dir);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("clean repo with properly .gitignore-excluded private/ and .env passes without false positives", () =>
  withTempGitRepo(async (dir) => {
    await writeFile(
      path.join(dir, ".gitignore"),
      ".env\n.env.*\nprivate/\ntemporary/\nworking/\nevidence/\ncache/\n*.log\n",
      "utf8",
    );
    await writeFile(path.join(dir, "README.md"), "# Clean Demo Repo\n", "utf8");
    await mkdir(path.join(dir, "private"), { recursive: true });
    const fakeSecret = ["gh", "p_", "A".repeat(30)].join("");
    await writeFile(path.join(dir, "private", "local-notes.md"), `token=${fakeSecret}\n`, "utf8");
    await writeFile(path.join(dir, ".env"), `API_KEY=${fakeSecret}\n`, "utf8");

    await git(["add", ".gitignore", "README.md"], dir);
    await git(["commit", "-m", "clean init"], dir);

    const res = await runRepoPreflight(dir);
    assert.equal(res.ok, true);
    assert.equal(res.status, "passed");
    assert.equal(res.filesScanned, 2);
    assert.equal(res.findings.length, 0);
    assert.equal(res.warnings.length, 0);
  }));

test("wsg-validate --repo catches tracked isolated artifacts, binaries, oversized files, paths, and leaks cleanly", () =>
  withTempGitRepo(async (dir) => {
    await writeFile(path.join(dir, ".gitignore"), "node_modules/\n", "utf8");
    await mkdir(path.join(dir, "temporary"), { recursive: true });
    await writeFile(path.join(dir, "temporary", "scratch.txt"), "draft\n", "utf8");
    await writeFile(path.join(dir, "archive.zip"), Buffer.from("PK\x03\x04demo"));
    await writeFile(path.join(dir, "huge.txt"), "x".repeat(4096), "utf8");

    const syntheticWinPath = ["C:", "Work", "secret-dir", "file.txt"].join("\\");
    const syntheticToken = ["gh", "p_", "B".repeat(32)].join("");
    await writeFile(path.join(dir, "config.txt"), `path=${syntheticWinPath}\ntoken=${syntheticToken}\n`, "utf8");

    await git(["add", ".gitignore", "temporary/scratch.txt", "archive.zip", "huge.txt", "config.txt"], dir);
    await git(["commit", "-m", "bad commit"], dir);

    let failed = false;
    let out = "";
    try {
      await execFileAsync(
        process.execPath,
        [validateBin, "--repo", dir, "--max-file-kb", "2", "--json"],
        { cwd: repoRoot, encoding: "utf8" },
      );
    } catch (err) {
      failed = true;
      assert.equal(err.code, 1);
      out = err.stdout;
    }
    assert.equal(failed, true);
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, false);
    assert.ok(parsed.findings.some((f) => f.category === "artifact_boundary" && f.path === "temporary/scratch.txt"));
    assert.ok(parsed.findings.some((f) => f.category === "binary_extension" && f.path === "archive.zip"));
    assert.ok(parsed.findings.some((f) => f.category === "oversized_file" && f.path === "huge.txt"));
    assert.ok(parsed.findings.some((f) => f.category === "leak" && f.rule === "windows_drive_path" && f.path === "config.txt"));
    assert.ok(parsed.findings.some((f) => f.category === "leak" && f.rule === "credential_token" && f.path === "config.txt"));
    assert.ok(!out.includes(syntheticToken), "raw credential must never appear in preflight JSON");
    assert.ok(parsed.warnings.some((w) => w.rule === "gitignore_missing_patterns"));
  }));

test("staged mode inspects only newly staged blobs without tripping over existing working files", () =>
  withTempGitRepo(async (dir) => {
    await writeFile(path.join(dir, ".gitignore"), ".env\nprivate/\ntemporary/\nworking/\nevidence/\ncache/\n*.log\n", "utf8");
    await writeFile(path.join(dir, "app.js"), "console.log('ok');\n", "utf8");
    await git(["add", ".gitignore", "app.js"], dir);
    await git(["commit", "-m", "base"], dir);

    // Stage a clean change first -> staged scope passes
    await writeFile(path.join(dir, "clean.js"), "export const x = 1;\n", "utf8");
    await git(["add", "clean.js"], dir);
    const okStaged = await runRepoPreflight(dir, { scope: "staged" });
    assert.equal(okStaged.ok, true);
    assert.equal(okStaged.filesScanned, 1);

    // Now stage a secret in staged.txt, then clean it on disk without re-staging (verifies blob inspection!)
    const stagedToken = ["sk-", "C".repeat(28)].join("");
    await writeFile(path.join(dir, "staged.txt"), `secret=${stagedToken}\n`, "utf8");
    await git(["add", "staged.txt"], dir);
    await writeFile(path.join(dir, "staged.txt"), "cleaned on disk only\n", "utf8");

    const badStaged = await runRepoPreflight(dir, { scope: "staged" });
    assert.equal(badStaged.ok, false);
    assert.ok(badStaged.findings.some((f) => f.path === "staged.txt" && f.rule === "credential_token"));
  }));

test("private profile allows machine paths while still blocking credential material", () =>
  withTempGitRepo(async (dir) => {
    await writeFile(path.join(dir, ".gitignore"), ".env\nprivate/\ntemporary/\nworking/\nevidence/\ncache/\n*.log\n", "utf8");
    const winPath = ["D:", "WORKSPACES", "notes.md"].join("\\");
    await writeFile(path.join(dir, "paths.md"), `local=${winPath}\n`, "utf8");
    await git(["add", ".gitignore", "paths.md"], dir);

    const publicRes = await runRepoPreflight(dir, { profile: "public" });
    assert.equal(publicRes.ok, false);
    assert.ok(publicRes.findings.some((f) => f.rule === "windows_drive_path"));

    const privateRes = await runRepoPreflight(dir, { profile: "private" });
    assert.equal(privateRes.ok, true);

    const keyHeader = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    await writeFile(path.join(dir, "key.pem"), `${keyHeader}\nabc\n`, "utf8");
    await git(["add", "key.pem"], dir);
    const privateSecretRes = await runRepoPreflight(dir, { profile: "private" });
    assert.equal(privateSecretRes.ok, false);
    assert.ok(privateSecretRes.findings.some((f) => f.rule === "private_key_block"));
  }));

test("policy config supports ignore_paths and allow_extensions, and non-git falls back explicitly with scope=all", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wsg-preflight-nongit-"));
  try {
    await writeFile(path.join(dir, "logo.jar"), "demo", "utf8");
    await mkdir(path.join(dir, "assets"), { recursive: true });
    await writeFile(path.join(dir, "assets", "sample.zip"), "zipbytes", "utf8");

    const rejected = await runRepoPreflight(dir, { scope: "tracked" });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.reason, "not_a_git_repository");

    const policyPath = path.join(dir, "preflight-policy.json");
    await writeFile(
      policyPath,
      JSON.stringify({ ignore_paths: ["assets/**"], allow_extensions: [".jar"] }, null, 2),
      "utf8",
    );
    const allowed = await runRepoPreflight(dir, { scope: "all", configPath: policyPath });
    assert.equal(allowed.ok, true);
    assert.equal(allowed.exemptedCount, 1);
    assert.equal(allowed.warnings[0].rule, "gitignore_missing_file");

    await writeFile(
      path.join(dir, ".wsg-preflight.json"),
      JSON.stringify({ ignore_paths: ["assets/**"], allow_extensions: [".jar"] }, null, 2),
      "utf8",
    );
    const autoLoaded = await runRepoPreflight(dir, { scope: "all" });
    assert.equal(autoLoaded.ok, true);
    assert.equal(autoLoaded.exemptedCount, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
