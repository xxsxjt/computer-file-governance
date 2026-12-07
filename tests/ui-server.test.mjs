import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSecondaryIndex } from "../lib/secondary-index.mjs";
import { startUiServer } from "../lib/ui-server.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const uiBin = path.join(repoRoot, "bin/wsg-ui.mjs");

function rawHttpRequest({ port, method = "GET", reqPath = "/", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.on("error", reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function withUiSandbox(fn) {
  const base = await mkdtemp(path.join(os.tmpdir(), "wsg-ui-test-"));
  const root = path.join(base, "managed");
  const evidenceRoot = path.join(base, "evidence-root");
  const evidenceDir = path.join(evidenceRoot, "run-1");
  const indexDir = path.join(base, "index-meta");
  await mkdir(root, { recursive: true });
  await mkdir(evidenceDir, { recursive: true });
  await mkdir(indexDir, { recursive: true });

  const docA = path.join(root, "inbox", "alpha.txt");
  const docB = path.join(root, "archive", "alpha-copy.txt");
  await mkdir(path.dirname(docA), { recursive: true });
  await mkdir(path.dirname(docB), { recursive: true });
  const sharedText = "duplicate governance payload\n";
  await writeFile(docA, sharedText, "utf8");
  await writeFile(docB, sharedText, "utf8");
  const sha = createHash("sha256").update(sharedText, "utf8").digest("hex");

  const manifestPath = path.join(indexDir, "manifest.jsonl");
  const summaryPath = path.join(indexDir, "summary.json");
  const indexPath = path.join(indexDir, "secondary.json");
  const rows = [
    {
      recordType: "entry",
      rootId: "managed",
      relativePath: "inbox/alpha.txt",
      kind: "file",
      bytes: Buffer.byteLength(sharedText),
      mtimeUtc: "2026-12-07T00:00:00Z",
      role: "inbox",
      privacy: "internal",
      lifecycle: "working",
      content_fingerprint: { algorithm: "sha256", digest: sha },
    },
    {
      recordType: "entry",
      rootId: "managed",
      relativePath: "archive/alpha-copy.txt",
      kind: "file",
      bytes: Buffer.byteLength(sharedText),
      mtimeUtc: "2026-12-07T00:00:00Z",
      role: "archive",
      privacy: "internal",
      lifecycle: "archive",
      content_fingerprint: { algorithm: "sha256", digest: sha },
    },
  ];
  const manifestRaw = rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  await writeFile(manifestPath, manifestRaw, "utf8");
  const summary = {
    schemaVersion: 1,
    snapshotId: "snap-ui-1",
    generatedAtUtc: "2026-12-07T00:00:00Z",
    manifestPath,
    manifestFormat: "jsonl",
    manifestBytes: Buffer.byteLength(manifestRaw),
    manifestSha256: createHash("sha256").update(manifestRaw, "utf8").digest("hex"),
    manifestEntryCount: 2,
    freshness: { status: "current" },
    roots: [{ id: "managed", path: root }],
    scope: { authorizedRootIds: ["managed"], coverage: { includedCount: 2 } },
  };
  await writeFile(summaryPath, JSON.stringify(summary, null, 2) + "\n", "utf8");
  const sec = await buildSecondaryIndex({ manifestPath, summary });
  await writeFile(indexPath, JSON.stringify(sec) + "\n", "utf8");

  try {
    await fn({ base, root, evidenceRoot, evidenceDir, docA, docB, summaryPath, indexPath, sharedText });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test("startUiServer enforces strict 127.0.0.1 binding, strict CSP, and Host/Token/Origin gates", () =>
  withUiSandbox(async ({ root, evidenceRoot, evidenceDir, summaryPath, indexPath }) => {
    await assert.rejects(
      async () => startUiServer({ host: "0.0.0.0", port: 0, authorizedRoots: [root], evidenceRoots: [evidenceRoot] }),
      RangeError,
    );

    const ui = await startUiServer({
      host: "127.0.0.1",
      port: 0,
      authorizedRoots: [root],
      evidenceRoots: [evidenceRoot],
      defaultEvidenceDir: evidenceDir,
      summaryPath,
      indexPath,
    });

    try {
      assert.equal(ui.server.address().address, "127.0.0.1");
      assert.match(ui.url, /^http:\/\/127\.0\.0\.1:\d+\/#token=[a-f0-9]{64}$/);
      assert.equal(new URL(ui.url).search, "");

      // Static routes & strict CSP headers (no unsafe-inline, frame-ancestors 'none')
      const host = `127.0.0.1:${ui.port}`;
      const htmlRes = await rawHttpRequest({ port: ui.port, reqPath: "/", headers: { Host: host } });
      assert.equal(htmlRes.statusCode, 200);
      assert.match(htmlRes.headers["content-security-policy"], /script-src 'self'/);
      assert.match(htmlRes.headers["content-security-policy"], /style-src 'self'/);
      assert.match(htmlRes.headers["content-security-policy"], /frame-ancestors 'none'/);
      assert.doesNotMatch(htmlRes.headers["content-security-policy"], /unsafe-inline/);
      assert.equal(htmlRes.headers["x-content-type-options"], "nosniff");
      assert.equal(htmlRes.headers["referrer-policy"], "no-referrer");
      assert.ok(!htmlRes.body.includes(root), "HTML shell must not embed local roots or business data");
      assert.ok(htmlRes.body.includes("lang-toggle-btn"), "HTML shell must expose bilingual language toggle");

      const jsRes = await rawHttpRequest({ port: ui.port, reqPath: "/app.js", headers: { Host: host } });
      assert.equal(jsRes.statusCode, 200);
      assert.ok(jsRes.body.includes("history.replaceState"));
      assert.ok(jsRes.body.includes("I18N"), "UI client must include EN/ZH bilingual dictionary");
      assert.ok(!jsRes.body.includes("innerHTML"), "UI client must not use innerHTML");

      const cssRes = await rawHttpRequest({ port: ui.port, reqPath: "/styles.css", headers: { Host: host } });
      assert.equal(cssRes.statusCode, 200);
      assert.ok(cssRes.body.includes("overflow-wrap: anywhere"), "UI styles must wrap long digests and paths cleanly");

      // Host validation (DNS rebinding guard)
      const badHost = await rawHttpRequest({ port: ui.port, reqPath: "/", headers: { Host: `localhost:${ui.port}` } });
      assert.equal(badHost.statusCode, 403);
      assert.equal(JSON.parse(badHost.body).reason, "invalid_host_header");

      // Missing/invalid token on GET /api/*
      for (const apiPath of ["/api/status", "/api/find?q=alpha", "/api/duplicates", "/api/manifests"]) {
        const unauth = await rawHttpRequest({ port: ui.port, reqPath: apiPath, headers: { Host: host } });
        assert.equal(unauth.statusCode, 403, `GET ${apiPath} without token must return 403`);
        assert.equal(unauth.headers["cache-control"], "no-store");
        assert.equal(JSON.parse(unauth.body).reason, "invalid_ui_token");
      }

      // Wrong Origin on POST /api/*
      const badOrigin = await rawHttpRequest({
        port: ui.port,
        method: "POST",
        reqPath: "/api/suggest",
        headers: {
          Host: host,
          "X-WSG-UI-Token": ui.token,
          Origin: "http://evil.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ input: { name: "README.md" } }),
      });
      assert.equal(badOrigin.statusCode, 403);
      assert.equal(JSON.parse(badOrigin.body).reason, "invalid_origin");

      // Wrong Content-Type on POST
      const badCt = await rawHttpRequest({
        port: ui.port,
        method: "POST",
        reqPath: "/api/suggest",
        headers: {
          Host: host,
          "X-WSG-UI-Token": ui.token,
          Origin: `http://${host}`,
          "Content-Type": "text/plain",
        },
        body: "hello",
      });
      assert.equal(badCt.statusCode, 415);
    } finally {
      await ui.close();
    }
  }));

test("wsg-ui read-only endpoints and full plan -> mismatch reject -> apply -> rollback flow work without LLMs", () =>
  withUiSandbox(async ({ base, root, evidenceRoot, evidenceDir, docA, summaryPath, indexPath, sharedText }) => {
    const ui = await startUiServer({
      host: "127.0.0.1",
      port: 0,
      authorizedRoots: [root],
      evidenceRoots: [evidenceRoot],
      defaultEvidenceDir: evidenceDir,
      summaryPath,
      indexPath,
    });
    const host = `127.0.0.1:${ui.port}`;
    const origin = `http://${host}`;
    const authHeaders = { Host: host, "X-WSG-UI-Token": ui.token };

    try {
      // 1. Read-only GET endpoints
      const statusRes = await rawHttpRequest({ port: ui.port, reqPath: "/api/status", headers: authHeaders });
      assert.equal(statusRes.statusCode, 200);
      assert.equal(statusRes.headers["cache-control"], "no-store");
      assert.equal(JSON.parse(statusRes.body).freshness.status, "fresh");

      const findRes = await rawHttpRequest({ port: ui.port, reqPath: "/api/find?q=alpha", headers: authHeaders });
      const findJson = JSON.parse(findRes.body);
      assert.equal(findRes.statusCode, 200);
      assert.equal(findJson.mode, "secondary");
      assert.equal(findJson.hits.length, 2);

      const dupRes = await rawHttpRequest({ port: ui.port, reqPath: "/api/duplicates", headers: authHeaders });
      const dupJson = JSON.parse(dupRes.body);
      assert.equal(dupRes.statusCode, 200);
      assert.equal(dupJson.summary.clusterCount, 1);
      assert.equal(dupJson.clusters[0].actionPolicy, "REVIEW_ONLY");
      assert.equal(dupJson.clusters[0].suggestedCanonicalRef, "managed:archive/alpha-copy.txt");

      const suggestRes = await rawHttpRequest({
        port: ui.port,
        method: "POST",
        reqPath: "/api/suggest",
        headers: { ...authHeaders, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ input: { name: "notes.tmp", directoryContext: "scratch" } }),
      });
      assert.equal(suggestRes.statusCode, 200);
      assert.equal(JSON.parse(suggestRes.body).appliesMutation, false);

      // 2. Plan dry-run
      const dest = path.join(root, "processed", "alpha-moved.txt");
      const planRes = await rawHttpRequest({
        port: ui.port,
        method: "POST",
        reqPath: "/api/tidy/plan",
        headers: { ...authHeaders, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "move",
          scope: "ui e2e test",
          evidence_dir: evidenceDir,
          items: [{ source: docA, destination: dest, note: "move via ui" }],
        }),
      });
      const planJson = JSON.parse(planRes.body);
      assert.equal(planRes.statusCode, 200);
      assert.equal(planJson.status, "planned");
      assert.match(planJson.plan_sha256, /^[a-f0-9]{64}$/);
      assert.equal(await readFile(docA, "utf8"), sharedText);

      // Verify explicit lang: "en" selects English summary text while default stays zh
      const planEnRes = await rawHttpRequest({
        port: ui.port,
        method: "POST",
        reqPath: "/api/tidy/plan",
        headers: { ...authHeaders, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          lang: "en",
          operation: "move",
          scope: "ui e2e test",
          evidence_dir: evidenceDir,
          items: [{ source: docA, destination: dest }],
        }),
      });
      assert.equal(planEnRes.statusCode, 200);
      assert.match(JSON.parse(planEnRes.body).report.text, /Governance result summary/);

      // 3. Apply with wrong digest is rejected
      const badApply = await rawHttpRequest({
        port: ui.port,
        method: "POST",
        reqPath: "/api/tidy/apply",
        headers: { ...authHeaders, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          plan: planJson.plan,
          approval: { plan_sha256: "0".repeat(64) },
        }),
      });
      assert.equal(badApply.statusCode, 400);
      assert.equal(JSON.parse(badApply.body).reason, "approval_plan_mismatch");
      assert.equal(await readFile(docA, "utf8"), sharedText);

      // 4. Escalated authorized_roots in apply is rejected
      const badRootsApply = await rawHttpRequest({
        port: ui.port,
        method: "POST",
        reqPath: "/api/tidy/apply",
        headers: { ...authHeaders, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          plan: { ...planJson.plan, authorized_roots: [base] },
          approval: { plan_sha256: planJson.plan_sha256 },
        }),
      });
      assert.equal(badRootsApply.statusCode, 403);
      assert.equal(JSON.parse(badRootsApply.body).reason, "authorized_roots_escalation_rejected");

      // 5. Apply with matching digest succeeds
      const okApply = await rawHttpRequest({
        port: ui.port,
        method: "POST",
        reqPath: "/api/tidy/apply",
        headers: { ...authHeaders, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          plan: planJson.plan,
          approval: { plan_sha256: planJson.plan_sha256, approver_ref: "human-tester" },
        }),
      });
      const applyJson = JSON.parse(okApply.body);
      assert.equal(okApply.statusCode, 200);
      assert.equal(applyJson.ok, true);
      assert.equal(applyJson.status, "verified");
      assert.equal(await readFile(dest, "utf8"), sharedText);
      await assert.rejects(() => readFile(docA, "utf8"), { code: "ENOENT" });

      // 6. Scan manifests & rollback via UI API
      const manifestsRes = await rawHttpRequest({ port: ui.port, reqPath: "/api/manifests", headers: authHeaders });
      const manifestsJson = JSON.parse(manifestsRes.body);
      assert.equal(manifestsRes.statusCode, 200);
      assert.equal(manifestsJson.manifests.length, 1);
      assert.equal(manifestsJson.manifests[0].manifestPath, applyJson.manifestPath);

      const rbRes = await rawHttpRequest({
        port: ui.port,
        method: "POST",
        reqPath: "/api/tidy/rollback",
        headers: { ...authHeaders, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ manifestPath: applyJson.manifestPath }),
      });
      const rbJson = JSON.parse(rbRes.body);
      assert.equal(rbRes.statusCode, 200);
      assert.equal(rbJson.ok, true);
      assert.equal(rbJson.status, "rolled_back");
      assert.equal(await readFile(docA, "utf8"), sharedText);
      await assert.rejects(() => readFile(dest, "utf8"), { code: "ENOENT" });
    } finally {
      await ui.close();
    }
  }));

test("bin/wsg-ui.mjs CLI starts on 127.0.0.1 and shuts down cleanly", () =>
  withUiSandbox(async ({ root, evidenceRoot, evidenceDir }) => {
    const child = spawn(
      process.execPath,
      [uiBin, "--root", root, "--evidence-root", evidenceRoot, "--evidence-dir", evidenceDir],
      { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] },
    );

    const startup = await new Promise((resolve, reject) => {
      let buf = "";
      let errBuf = "";
      const timer = setTimeout(() => reject(new Error(`wsg-ui startup timeout; stderr=${errBuf}`)), 5000);
      child.stderr.on("data", (d) => { errBuf += d.toString(); });
      child.stdout.on("data", (d) => {
        buf += d.toString();
        try {
          const parsed = JSON.parse(buf);
          clearTimeout(timer);
          resolve(parsed);
        } catch {
          // Wait for complete JSON output.
        }
      });
    });

    try {
      assert.equal(startup.ok, true);
      assert.equal(startup.host, "127.0.0.1");
      const parsedUrl = new URL(startup.url);
      const token = parsedUrl.hash.replace(/^#token=/, "");
      const res = await rawHttpRequest({
        port: startup.port,
        reqPath: "/api/status",
        headers: { Host: `127.0.0.1:${startup.port}`, "X-WSG-UI-Token": token },
      });
      assert.equal(res.statusCode, 200);
      assert.equal(JSON.parse(res.body).ok, true);
    } finally {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
  }));
