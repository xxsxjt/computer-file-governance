import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { scanTextForPublicBoundaryLeaks } from "../lib/governance-validator.mjs";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../", import.meta.url));

test("Git tracked files exclude local handoffs, inventories, and machine-specific paths", async () => {
  const { stdout } = await execFileAsync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard"],
    { cwd: repoRoot },
  );
  const trackedFiles = [...new Set(stdout.split(/\r?\n/).filter(Boolean))];

  assert.ok(trackedFiles.length > 0, "expected tracked framework files");

  for (const relPath of trackedFiles) {
    assert.notEqual(relPath, "HANDOFF.md", "HANDOFF.md must remain local/untracked");
    assert.doesNotMatch(relPath, /^private\//, "private/ directory must never be tracked");
    assert.doesNotMatch(relPath, /\.local\.(md|json)$/, "*.local.* files must never be tracked");
    assert.doesNotMatch(relPath, /^local-(inventory|manifests)/, "local manifests/inventories must never be tracked");

    const content = await readFile(path.join(repoRoot, relPath), "utf8");
    const leaks = scanTextForPublicBoundaryLeaks(content);
    assert.deepEqual(
      leaks,
      [],
      `Tracked file ${relPath} contains machine-specific, personal, credential-shaped, or unpublished draft content: ${JSON.stringify(leaks)}`,
    );
  }
});

test("package.json defines an explicit framework-only publish allowlist", async () => {
  const pkg = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
  assert.ok(Array.isArray(pkg.files), "package.json must declare a files allowlist");
  assert.ok(pkg.files.includes("README.md"));
  assert.ok(pkg.files.includes("README.zh-CN.md"));
  assert.ok(pkg.files.includes("NOTICE.md"));
  assert.ok(pkg.files.includes("LICENSE"));
  assert.ok(!pkg.files.includes("HANDOFF.md"));
  assert.ok(!pkg.files.includes("private/"));
  assert.ok(!pkg.files.includes("tests/"));
});

test("scanTextForPublicBoundaryLeaks detects machine paths and draft markers", () => {
  const syntheticWinPath = ["C:", "Work", "AGENTS.md"].join("\\");
  const syntheticPosixHome = ["", "Users", "alice", "secret.txt"].join("/");
  const sample = `${syntheticWinPath}\n${syntheticPosixHome}\n${"状态：" + "本地方案草案；未发布"}`;
  const findings = scanTextForPublicBoundaryLeaks(sample);
  assert.deepEqual(
    findings.map((f) => f.rule),
    ["windows_drive_path", "posix_user_home", "unpublished_local_draft_marker"],
  );
});

test("scanTextForPublicBoundaryLeaks flags personal identifiers and credential shapes with redacted snippets", () => {
  // 样本在运行时拼接，避免本测试文件自身触发门禁。
  const samples = {
    email_address: ["someone", "mail-provider.cn"].join("@"),
    ipv4_address: [10, 20, 30, 40].join("."),
    cn_mobile_number: "1" + "3800138000",
    cn_resident_id: ["110105", "19900307", "1234"].join(""),
    private_key_block: ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" "),
    credential_token: "gh" + "p_" + "A".repeat(36),
    url_with_credentials: ["https://", "user", ":", "pass", "@", "host.invalid/x"].join(""),
    jwt_material: ["eyJ" + "a".repeat(10), "b".repeat(10), "c".repeat(10)].join("."),
  };
  const allowed = [["dev", "example.com"].join("@"), [192, 0, 2, 10].join("."), ["bot", "users.noreply.github.com"].join("@")];
  const sample = [...Object.values(samples), ...allowed].join("\n");
  const findings = scanTextForPublicBoundaryLeaks(sample);
  assert.deepEqual(findings.map((f) => f.rule), Object.keys(samples));
  for (const finding of findings) {
    const value = samples[finding.rule];
    assert.ok(!finding.snippet.includes(value), "snippet must be redacted for " + finding.rule);
    assert.match(finding.snippet, /…\[\d+ chars\]$/);
  }
});
