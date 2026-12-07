export const UI_INDEX_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Computer File Governance — Local Human Console</title>
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <header class="topbar">
    <div>
      <h1>Computer File Governance</h1>
      <p class="subtitle">Zero-AI Deterministic Local Governance Console (127.0.0.1)</p>
    </div>
    <div id="auth-status" class="badge">Session: checking...</div>
  </header>

  <main class="container">
    <section id="token-gate" class="card hidden">
      <h2>Session Token Required</h2>
      <p>Paste the startup fragment token printed by <code>cfg-ui</code> (never stored in URL query or localStorage):</p>
      <div class="row">
        <input id="manual-token" type="password" placeholder="64-hex session token" />
        <button id="connect-token-btn" type="button">Connect</button>
      </div>
    </section>

    <section class="card">
      <div class="row space-between">
        <h2>Host Scope &amp; Index Freshness</h2>
        <button id="refresh-status-btn" type="button">Refresh Status</button>
      </div>
      <div id="status-panel" class="meta-grid"></div>
    </section>

    <nav class="tabs" aria-label="Views">
      <button class="tab-btn active" data-tab="index-tab" type="button">1. Index Browser</button>
      <button class="tab-btn" data-tab="review-tab" type="button">2. Duplicates &amp; Classification</button>
      <button class="tab-btn" data-tab="tidy-tab" type="button">3. Plan, Apply &amp; Rollback</button>
    </nav>

    <section id="index-tab" class="tab-panel card">
      <h2>Unified Index Browser (Snapshot View)</h2>
      <p class="hint">Searches authorized local inventory/secondary index only; never claims live filesystem state.</p>
      <form id="find-form" class="row wrap">
        <input id="find-query" type="text" placeholder="Path substring query..." required />
        <input id="find-root" type="text" placeholder="rootId (optional)" />
        <select id="find-kind">
          <option value="">All kinds</option>
          <option value="file">file</option>
          <option value="directory">directory</option>
          <option value="reparse">reparse</option>
        </select>
        <input id="find-limit" type="number" min="1" max="500" value="40" />
        <button type="submit">Search Index</button>
      </form>
      <div id="find-meta" class="status-line"></div>
      <div id="find-results" class="table-wrap"></div>
    </section>

    <section id="review-tab" class="tab-panel card hidden">
      <h2>Duplicates &amp; Dry-Run Classification Review</h2>
      <div class="split">
        <div>
          <div class="row space-between">
            <h3>Duplicate Clusters (REVIEW_ONLY)</h3>
            <label class="inline-check"><input id="dup-include-unknown" type="checkbox" /> include hold/retired</label>
          </div>
          <button id="load-duplicates-btn" type="button">Analyze Manifest Fingerprints</button>
          <div id="dup-meta" class="status-line"></div>
          <div id="dup-results" class="stack"></div>
        </div>
        <div>
          <h3>Dry-Run Classification Suggest</h3>
          <form id="suggest-form" class="stack">
            <input id="suggest-name" type="text" placeholder="File name or relativePath (e.g. docs/guide.md)" required />
            <input id="suggest-context" type="text" placeholder="Directory hints (e.g. archive 2024)" />
            <label class="inline-check"><input id="suggest-vc" type="checkbox" /> version controlled</label>
            <button type="submit">Suggest Classification (Dry-Run)</button>
          </form>
          <pre id="suggest-output" class="output-box"></pre>
        </div>
      </div>
    </section>

    <section id="tidy-tab" class="tab-panel card hidden">
      <h2>Bounded Transaction Approval &amp; One-Click Rollback</h2>
      <div class="split">
        <div>
          <h3>Step A: Generate Dry-Run Plan &amp; Approve</h3>
          <form id="plan-form" class="stack">
            <select id="plan-op">
              <option value="move">move</option>
              <option value="copy">copy</option>
              <option value="rename">rename</option>
              <option value="archive">archive</option>
            </select>
            <input id="plan-scope" type="text" value="ui bounded review" placeholder="Scope label" />
            <input id="plan-evidence-dir" type="text" placeholder="Evidence dir inside evidenceRoots" required />
            <input id="plan-source" type="text" placeholder="Absolute source path inside authorizedRoots" required />
            <input id="plan-dest" type="text" placeholder="Absolute destination path inside authorizedRoots" required />
            <input id="plan-note" type="text" placeholder="Item note (optional)" />
            <button type="submit">1. Build Dry-Run Plan</button>
          </form>
          <div id="plan-preview" class="stack"></div>
          <div id="apply-box" class="apply-box hidden">
            <p class="warn">Review source, destination, and <code>plan_sha256</code> carefully before approving execution:</p>
            <input id="apply-approver" type="text" placeholder="approver_ref (optional, e.g. local-operator)" />
            <button id="apply-btn" type="button" class="danger">2. Confirm (ui_confirmation) &amp; Apply</button>
          </div>
          <pre id="tidy-output" class="output-box"></pre>
        </div>
        <div>
          <div class="row space-between">
            <h3>Step B: Evidence Manifests &amp; Rollback</h3>
            <button id="load-manifests-btn" type="button">Scan Evidence Roots</button>
          </div>
          <div id="manifests-list" class="stack"></div>
          <pre id="rollback-output" class="output-box"></pre>
        </div>
      </div>
    </section>
  </main>

  <script src="/app.js" defer></script>
</body>
</html>
`;

export const UI_STYLES_CSS = `:root {
  color-scheme: light dark;
  --bg: #0f1419;
  --surface: #171e26;
  --border: #2a3642;
  --text: #e6edf3;
  --muted: #93a1b0;
  --accent: #3b82f6;
  --danger: #dc2626;
  --ok: #16a34a;
  --warn: #d97706;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}
.topbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 24px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.topbar h1 { margin: 0; font-size: 1.2rem; }
.subtitle { margin: 2px 0 0; color: var(--muted); font-size: 0.85rem; }
.container { max-width: 1180px; margin: 20px auto; padding: 0 16px; display: grid; gap: 16px; }
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 16px;
}
.hidden { display: none !important; }
.row { display: flex; gap: 8px; align-items: center; }
.wrap { flex-wrap: wrap; }
.space-between { justify-content: space-between; }
.stack { display: flex; flex-direction: column; gap: 10px; }
.split { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 16px; }
.tabs { display: flex; gap: 8px; flex-wrap: wrap; }
.tab-btn, button {
  padding: 8px 14px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: #202a35;
  color: var(--text);
  cursor: pointer;
  font-size: 0.9rem;
}
.tab-btn.active, button[type="submit"] { background: var(--accent); border-color: var(--accent); color: #fff; }
button.danger { background: var(--danger); border-color: var(--danger); color: #fff; }
input, select {
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: #0b0f14;
  color: var(--text);
  min-width: 160px;
}
.badge {
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 0.8rem;
  border: 1px solid var(--border);
}
.badge.ok { border-color: var(--ok); color: #86efac; }
.badge.err { border-color: var(--danger); color: #fca5a5; }
.meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-top: 10px; }
.meta-item { background: #0b0f14; border: 1px solid var(--border); border-radius: 6px; padding: 10px; font-size: 0.85rem; }
.meta-label { color: var(--muted); font-size: 0.78rem; margin-bottom: 4px; }
.table-wrap { overflow-x: auto; margin-top: 10px; }
table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
th, td { border-bottom: 1px solid var(--border); padding: 8px; text-align: left; word-break: break-all; }
th { color: var(--muted); font-weight: 600; }
.status-line { margin-top: 8px; color: var(--muted); font-size: 0.85rem; }
.hint { color: var(--muted); font-size: 0.85rem; margin-top: 0; }
.warn { color: #fcd34d; font-size: 0.85rem; }
.inline-check { display: flex; align-items: center; gap: 6px; font-size: 0.85rem; color: var(--muted); }
.inline-check input { min-width: auto; }
.output-box {
  background: #0b0f14;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 10px;
  font-size: 0.8rem;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 300px;
  overflow: auto;
}
.apply-box { margin-top: 10px; padding: 10px; border: 1px solid var(--warn); border-radius: 6px; background: #1c160b; }
`;

export const UI_APP_JS = (() => {
  return `(() => {
  let sessionToken = "";
  let currentPlanResult = null;
  let hostStatus = null;

  function extractTokenFromHash() {
    const hash = window.location.hash || "";
    const match = hash.match(/token=([a-f0-9]+)/i);
    if (match) {
      sessionToken = match[1];
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }

  function setBadge(text, ok) {
    const badge = document.getElementById("auth-status");
    badge.textContent = text;
    badge.className = "badge " + (ok ? "ok" : "err");
  }

  async function apiFetch(url, options = {}) {
    if (!sessionToken) {
      document.getElementById("token-gate").classList.remove("hidden");
      throw new Error("Missing UI session token");
    }
    const headers = {
      "X-CFG-UI-Token": sessionToken,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    };
    const res = await fetch(url, { ...options, headers, credentials: "same-origin" });
    const data = await res.json().catch(() => ({ ok: false, reason: "invalid_json_response" }));
    if (res.status === 403 && data.reason === "invalid_ui_token") {
      document.getElementById("token-gate").classList.remove("hidden");
      setBadge("Session: unauthorized", false);
    }
    return { status: res.status, data };
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function renderStatus(data) {
    hostStatus = data;
    const panel = document.getElementById("status-panel");
    panel.replaceChildren();
    const cards = [
      ["Authorized Roots", (data.authorizedRoots || []).join(" | ") || "(none)"],
      ["Evidence Roots", (data.evidenceRoots || []).join(" | ") || "(none)"],
      ["Inventory Summary", data.summaryPath || "(not configured)"],
      ["Secondary Index Freshness", data.freshness ? data.freshness.status + (data.freshness.reasons?.length ? " (" + data.freshness.reasons.join(", ") + ")" : "") : "unavailable"],
    ];
    for (const [label, value] of cards) {
      const box = el("div", "meta-item");
      box.append(el("div", "meta-label", label), el("div", "", value));
      panel.append(box);
    }
    const evInput = document.getElementById("plan-evidence-dir");
    if (evInput && !evInput.value && data.defaultEvidenceDir) {
      evInput.value = data.defaultEvidenceDir;
    }
  }

  async function loadStatus() {
    try {
      const { status, data } = await apiFetch("/api/status");
      if (status === 200 && data.ok) {
        setBadge("Session: authenticated (127.0.0.1)", true);
        document.getElementById("token-gate").classList.add("hidden");
        renderStatus(data);
      } else {
        setBadge("Session: error (" + (data.reason || status) + ")", false);
      }
    } catch (err) {
      setBadge("Session: " + err.message, false);
    }
  }

  function renderFindResults(data) {
    const meta = document.getElementById("find-meta");
    const container = document.getElementById("find-results");
    container.replaceChildren();
    if (!data.ok) {
      meta.textContent = "Search failed: " + (data.reason || "error");
      return;
    }
    meta.textContent = "mode=" + data.mode + " | freshness=" + data.freshness +
      (data.staleReasons?.length ? " (" + data.staleReasons.join(",") + ")" : "") +
      " | hits=" + data.hits.length + (data.truncated ? " (truncated)" : "");
    const table = el("table");
    const thead = el("thead");
    const headRow = el("tr");
    for (const col of ["Root", "Kind", "Bytes", "State", "Explanation", "Path", "Old Path"]) {
      headRow.append(el("th", "", col));
    }
    thead.append(headRow);
    table.append(thead);
    const tbody = el("tbody");
    for (const hit of data.hits) {
      const tr = el("tr");
      tr.append(
        el("td", "", hit.rootId || ""),
        el("td", "", hit.kind || ""),
        el("td", "", hit.bytes ?? ""),
        el("td", "", hit.state || ""),
        el("td", "", hit.explanation || ""),
        el("td", "", hit.path || hit.relativePath || ""),
        el("td", "", hit.oldRelativePath || ""),
      );
      tbody.append(tr);
    }
    table.append(tbody);
    container.append(table);
  }

  function renderDuplicates(data) {
    const meta = document.getElementById("dup-meta");
    const container = document.getElementById("dup-results");
    container.replaceChildren();
    if (data.ok === false) {
      meta.textContent = "Duplicates unavailable: " + (data.reason || "error");
      return;
    }
    const s = data.summary || {};
    meta.textContent = "records=" + (s.recordsSeen ?? 0) + " | considered=" + (s.recordsConsidered ?? 0) +
      " | skippedProtected=" + (s.skippedProtectedOrUnknown ?? 0) + " | clusters=" + (s.clusterCount ?? 0);
    for (const cluster of data.clusters || []) {
      const box = el("div", "meta-item");
      box.append(el("div", "meta-label", cluster.actionPolicy + " | " + cluster.fingerprint + " (" + cluster.count + ")"));
      box.append(el("div", "", "Suggested canonical: " + (cluster.suggestedCanonicalRef || "(none)") + " [" + cluster.suggestedCanonicalReason + "]"));
      for (const m of cluster.members || []) {
        box.append(el("div", "status-line", "• " + m.item_ref + " (" + m.role + "/" + m.privacy + "/" + m.lifecycle + ")"));
      }
      container.append(box);
    }
  }

  function renderPlanPreview(data) {
    currentPlanResult = data;
    const container = document.getElementById("plan-preview");
    const applyBox = document.getElementById("apply-box");
    const out = document.getElementById("tidy-output");
    container.replaceChildren();
    out.textContent = data.report?.text || JSON.stringify(data, null, 2);

    if (!data.ok || data.status !== "planned") {
      applyBox.classList.add("hidden");
      container.append(el("div", "meta-item", "Plan blocked: " + (data.reason || data.status)));
      return;
    }
    const summaryBox = el("div", "meta-item");
    summaryBox.append(
      el("div", "meta-label", "Dry-Run Planned (Zero Changes Applied)"),
      el("div", "", "plan_sha256: " + data.plan_sha256),
      el("div", "", "operation: " + data.manifest?.operation + " | items: " + (data.manifest?.items?.length ?? 0)),
    );
    for (const rec of data.manifest?.items || []) {
      summaryBox.append(el("div", "status-line", rec.source_ref + " -> " + rec.destination_ref + " (" + rec.expected_bytes + " B)"));
    }
    container.append(summaryBox);
    applyBox.classList.remove("hidden");
  }

  function renderManifests(data) {
    const container = document.getElementById("manifests-list");
    container.replaceChildren();
    if (!data.ok) {
      container.append(el("div", "meta-item", "Scan failed: " + (data.reason || "error")));
      return;
    }
    if (!data.manifests.length) {
      container.append(el("div", "meta-item", "No transaction manifests found in configured evidenceRoots."));
      return;
    }
    for (const item of data.manifests) {
      const box = el("div", "meta-item");
      box.append(
        el("div", "meta-label", item.transaction_id + " | status=" + item.status + " | op=" + item.operation),
        el("div", "", item.manifestPath),
        el("div", "status-line", "created=" + item.created_at + " | items=" + item.itemCount),
      );
      if (["verified", "staged", "outcome_unknown", "failed"].includes(item.status)) {
        const btn = el("button", "danger", "Rollback");
        btn.type = "button";
        btn.addEventListener("click", async () => {
          const res = await apiFetch("/api/tidy/rollback", {
            method: "POST",
            body: JSON.stringify({ manifestPath: item.manifestPath }),
          });
          document.getElementById("rollback-output").textContent = res.data.report?.text + "\\n" + JSON.stringify(res.data, null, 2);
          await loadManifests();
        });
        box.append(btn);
      }
      container.append(box);
    }
  }

  async function loadManifests() {
    const res = await apiFetch("/api/manifests");
    renderManifests(res.data);
  }

  document.addEventListener("DOMContentLoaded", () => {
    extractTokenFromHash();

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
        document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
        btn.classList.add("active");
        document.getElementById(btn.dataset.tab).classList.remove("hidden");
      });
    });

    document.getElementById("connect-token-btn").addEventListener("click", async () => {
      const val = document.getElementById("manual-token").value.trim();
      if (val) {
        sessionToken = val;
        document.getElementById("manual-token").value = "";
        await loadStatus();
      }
    });

    document.getElementById("refresh-status-btn").addEventListener("click", loadStatus);

    document.getElementById("find-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const params = new URLSearchParams({
        q: document.getElementById("find-query").value,
        limit: document.getElementById("find-limit").value || "40",
      });
      const root = document.getElementById("find-root").value.trim();
      const kind = document.getElementById("find-kind").value;
      if (root) params.set("root", root);
      if (kind) params.set("kind", kind);
      const res = await apiFetch("/api/find?" + params.toString());
      renderFindResults(res.data);
    });

    document.getElementById("load-duplicates-btn").addEventListener("click", async () => {
      const inc = document.getElementById("dup-include-unknown").checked ? "true" : "false";
      const res = await apiFetch("/api/duplicates?includeUnknown=" + inc);
      renderDuplicates(res.data);
    });

    document.getElementById("suggest-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const res = await apiFetch("/api/suggest", {
        method: "POST",
        body: JSON.stringify({
          input: {
            name: document.getElementById("suggest-name").value.trim(),
            directoryContext: document.getElementById("suggest-context").value.trim(),
            versionControlled: document.getElementById("suggest-vc").checked,
          },
        }),
      });
      document.getElementById("suggest-output").textContent = JSON.stringify(res.data, null, 2);
    });

    document.getElementById("plan-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const res = await apiFetch("/api/tidy/plan", {
        method: "POST",
        body: JSON.stringify({
          operation: document.getElementById("plan-op").value,
          scope: document.getElementById("plan-scope").value.trim() || "ui bounded review",
          evidence_dir: document.getElementById("plan-evidence-dir").value.trim(),
          items: [
            {
              source: document.getElementById("plan-source").value.trim(),
              destination: document.getElementById("plan-dest").value.trim(),
              note: document.getElementById("plan-note").value.trim(),
            },
          ],
        }),
      });
      renderPlanPreview(res.data);
    });

    document.getElementById("apply-btn").addEventListener("click", async () => {
      if (!currentPlanResult?.plan || !currentPlanResult?.plan_sha256) return;
      const approverRef = document.getElementById("apply-approver").value.trim();
      const res = await apiFetch("/api/tidy/apply", {
        method: "POST",
        body: JSON.stringify({
          plan: currentPlanResult.plan,
          approval: {
            plan_sha256: currentPlanResult.plan_sha256,
            ...(approverRef ? { approver_ref: approverRef } : {}),
          },
        }),
      });
      document.getElementById("tidy-output").textContent = (res.data.report?.text || "") + "\\n" + JSON.stringify(res.data, null, 2);
      if (res.data.ok) {
        document.getElementById("apply-box").classList.add("hidden");
        await loadManifests();
      }
    });

    document.getElementById("load-manifests-btn").addEventListener("click", loadManifests);

    if (sessionToken) {
      loadStatus();
    } else {
      setBadge("Session: token required", false);
      document.getElementById("token-gate").classList.remove("hidden");
    }
  });
})();
`;
})();
