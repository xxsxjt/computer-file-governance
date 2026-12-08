import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import test from "node:test";

const expectedExports = {
  ".": "./lib/governance-validator.mjs",
  "./executor": "./lib/governance-executor.mjs",
  "./secondary-index": "./lib/secondary-index.mjs",
  "./duplicate-clusters": "./lib/duplicate-clusters.mjs",
  "./incremental-refresh": "./lib/incremental-refresh.mjs",
  "./classification-suggestions": "./lib/classification-suggestions.mjs",
  "./user-report": "./lib/user-report.mjs",
  "./enterprise-controls": "./lib/enterprise-controls.mjs",
  "./credential-contract": "./lib/credential-contract.mjs",
  "./managed-write": "./lib/managed-write.mjs",
  "./mcp-server": "./lib/mcp-server.mjs",
  "./policy": "./lib/policy.mjs",
  "./repo-preflight": "./lib/repo-preflight.mjs",
  "./scanner": "./lib/scanner.mjs",
  "./ui-server": "./lib/ui-server.mjs",
  "./schemas/*": "./schemas/*",
};

test("package exports resolve to framework modules without exposing private data", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(pkg.exports, expectedExports);
  for (const target of Object.values(expectedExports)) {
    assert.ok(!target.includes("private/") && !target.includes("local"), "export must stay framework-only: " + target);
  }
});

test("documented error codes are covered by the user report catalog", async () => {
  const guide = await readFile(new URL("../docs/user-guide.md", import.meta.url), "utf8");
  const report = await import("../lib/user-report.mjs");
  const tick = String.fromCharCode(96);
  const pattern = new RegExp(tick + "(WSG_E_[A-Z_]+)" + tick, "g");
  const codes = [...guide.matchAll(pattern)].map((match) => match[1]);
  assert.ok(codes.length >= 8);
  for (const code of codes) {
    const described = report.describeError(code);
    assert.equal(described.code, code);
    assert.notEqual(described.title, "未知错误");
  }
});

test("published lib/bin modules only import built-ins, relative files, or runtime dependencies", async () => {
  // 发布包不含 devDependencies；这里防止再次出现“入口 import 的包只在 devDependencies 里”的安装后崩溃。
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const runtime = new Set(Object.keys(pkg.dependencies ?? {}));
  const builtins = new Set(builtinModules);
  const specifierPattern = /\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s+["']([^"']+)["']/g;
  let checked = 0;
  for (const dir of ["lib", "bin"]) {
    assert.ok(pkg.files.includes(dir + "/"), dir + "/ must be in the publish allowlist");
    for (const name of await readdir(new URL("../" + dir + "/", import.meta.url))) {
      if (!name.endsWith(".mjs")) continue;
      const source = await readFile(new URL("../" + dir + "/" + name, import.meta.url), "utf8");
      for (const match of source.matchAll(specifierPattern)) {
        const specifier = match[1] ?? match[2] ?? match[3];
        if (specifier.startsWith("node:") || specifier.startsWith("./") || specifier.startsWith("../")) continue;
        const packageName = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
        if (builtins.has(packageName)) continue;
        checked += 1;
        assert.ok(runtime.has(packageName), dir + "/" + name + " imports " + packageName + ", which must be listed in package.json dependencies");
      }
    }
  }
  assert.ok(checked > 0, "expected at least one third-party runtime import to be checked");
});
