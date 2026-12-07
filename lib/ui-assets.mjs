export const UI_INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Computer File Governance — Local Human Console</title>
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <header class="topbar">
    <div>
      <h1 data-i18n="appTitle">Computer File Governance</h1>
      <p class="subtitle" data-i18n="appSubtitle">Zero-AI Deterministic Local Governance Console (127.0.0.1)</p>
    </div>
    <div class="row wrap">
      <button id="lang-toggle-btn" type="button" aria-label="Switch Language">中文 / EN</button>
      <div id="auth-status" class="badge">Session: checking...</div>
    </div>
  </header>

  <main class="container">
    <section id="token-gate" class="card hidden">
      <h2 data-i18n="tokenGateTitle">Session Token Required</h2>
      <p data-i18n="tokenGateDesc">Paste the startup fragment token printed by cfg-ui (never stored in URL query or localStorage):</p>
      <div class="row wrap">
        <input id="manual-token" type="password" data-i18n-placeholder="tokenPlaceholder" placeholder="64-hex session token" />
        <button id="connect-token-btn" type="button" data-i18n="connectBtn">Connect</button>
      </div>
    </section>

    <section class="card">
      <div class="row space-between wrap">
        <h2 data-i18n="statusHeading">Host Scope &amp; Index Freshness</h2>
        <button id="refresh-status-btn" type="button" data-i18n="refreshStatusBtn">Refresh Status</button>
      </div>
      <div id="status-panel" class="meta-grid"></div>
    </section>

    <nav class="tabs" aria-label="Views">
      <button class="tab-btn active" data-tab="index-tab" type="button" data-i18n="tabIndex">1. Index Browser</button>
      <button class="tab-btn" data-tab="review-tab" type="button" data-i18n="tabReview">2. Duplicates &amp; Classification</button>
      <button class="tab-btn" data-tab="tidy-tab" type="button" data-i18n="tabTidy">3. Plan, Apply &amp; Rollback</button>
    </nav>

    <section id="index-tab" class="tab-panel card">
      <h2 data-i18n="indexHeading">Unified Index Browser (Snapshot View)</h2>
      <p class="hint" data-i18n="indexHint">Searches authorized local inventory/secondary index only; never claims live filesystem state.</p>
      <form id="find-form" class="row wrap">
        <input id="find-query" type="text" data-i18n-placeholder="findQueryPlaceholder" placeholder="Path substring query..." required />
        <input id="find-root" type="text" data-i18n-placeholder="findRootPlaceholder" placeholder="rootId (optional)" />
        <select id="find-kind">
          <option value="" data-i18n="kindAll">All kinds</option>
          <option value="file">file</option>
          <option value="directory">directory</option>
          <option value="reparse">reparse</option>
        </select>
        <input id="find-limit" type="number" min="1" max="500" value="40" />
        <button type="submit" data-i18n="searchBtn">Search Index</button>
      </form>
      <div id="find-meta" class="status-line"></div>
      <div id="find-results" class="table-wrap"></div>
    </section>

    <section id="review-tab" class="tab-panel card hidden">
      <h2 data-i18n="reviewHeading">Duplicates &amp; Dry-Run Classification Review</h2>
      <div class="split">
        <div class="col">
          <div class="row space-between wrap">
            <h3 data-i18n="dupHeading">Duplicate Clusters (REVIEW_ONLY)</h3>
            <label class="inline-check"><input id="dup-include-unknown" type="checkbox" /> <span data-i18n="includeHoldLabel">include hold/retired</span></label>
          </div>
          <p class="hint" data-i18n="dupHint">Groups identical SHA-256 digests for human review only; never moves or deletes files.</p>
          <button id="load-duplicates-btn" type="button" data-i18n="analyzeDupBtn">Analyze Manifest Fingerprints</button>
          <div id="dup-meta" class="status-line"></div>
          <div id="dup-results" class="stack"></div>
        </div>
        <div class="col">
          <h3 data-i18n="suggestHeading">Dry-Run Classification Suggest</h3>
          <p class="hint" data-i18n="suggestHint">Tests how a file would be tagged (role/privacy/lifecycle) without touching disk.</p>
          <form id="suggest-form" class="stack">
            <input id="suggest-name" type="text" data-i18n-placeholder="suggestNamePlaceholder" placeholder="File name or relativePath (e.g. docs/guide.md)" required />
            <input id="suggest-context" type="text" data-i18n-placeholder="suggestContextPlaceholder" placeholder="Directory hints (e.g. archive 2024)" />
            <label class="inline-check"><input id="suggest-vc" type="checkbox" /> <span data-i18n="vcLabel">version controlled</span></label>
            <button type="submit" data-i18n="suggestBtn">Suggest Classification (Dry-Run)</button>
          </form>
          <pre id="suggest-output" class="output-box"></pre>
        </div>
      </div>
    </section>

    <section id="tidy-tab" class="tab-panel card hidden">
      <h2 data-i18n="tidyHeading">Bounded Transaction Approval &amp; One-Click Rollback</h2>
      <div class="split">
        <div class="col">
          <h3 data-i18n="stepAHeading">Step A: Generate Dry-Run Plan &amp; Approve</h3>
          <p class="hint" data-i18n="stepAHint">Step 1 builds a zero-change preview ticket (plan_sha256). Files only move after Step 2 confirmation.</p>
          <form id="plan-form" class="stack">
            <select id="plan-op">
              <option value="move">move</option>
              <option value="copy">copy</option>
              <option value="rename">rename</option>
              <option value="archive">archive</option>
            </select>
            <input id="plan-scope" type="text" value="ui bounded review" data-i18n-placeholder="planScopePlaceholder" placeholder="Scope label" />
            <input id="plan-evidence-dir" type="text" data-i18n-placeholder="planEvidencePlaceholder" placeholder="Evidence dir inside evidenceRoots" required />
            <input id="plan-source" type="text" data-i18n-placeholder="planSourcePlaceholder" placeholder="Absolute source path inside authorizedRoots" required />
            <input id="plan-dest" type="text" data-i18n-placeholder="planDestPlaceholder" placeholder="Absolute destination path inside authorizedRoots" required />
            <input id="plan-note" type="text" data-i18n-placeholder="planNotePlaceholder" placeholder="Item note (optional)" />
            <button type="submit" data-i18n="buildPlanBtn">1. Build Dry-Run Plan</button>
          </form>
          <div id="plan-preview" class="stack"></div>
          <div id="apply-box" class="apply-box hidden">
            <p class="warn" data-i18n="applyWarn">Review source, destination, and plan_sha256 carefully before approving execution:</p>
            <input id="apply-approver" type="text" data-i18n-placeholder="approverPlaceholder" placeholder="approver_ref (optional, e.g. local-operator)" />
            <button id="apply-btn" type="button" class="danger" data-i18n="applyBtn">2. Confirm (ui_confirmation) &amp; Apply</button>
          </div>
          <pre id="tidy-output" class="output-box"></pre>
        </div>
        <div class="col">
          <div class="row space-between wrap">
            <h3 data-i18n="stepBHeading">Step B: Evidence Manifests &amp; Rollback</h3>
            <button id="load-manifests-btn" type="button" data-i18n="scanManifestsBtn">Scan Evidence Roots</button>
          </div>
          <p class="hint" data-i18n="stepBHint">Every applied change leaves a receipt here. Click Rollback to restore the original file safely.</p>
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
  gap: 12px;
  flex-wrap: wrap;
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
  min-width: 0;
}
.col { min-width: 0; }
.hidden { display: none !important; }
.row { display: flex; gap: 8px; align-items: center; }
.wrap { flex-wrap: wrap; }
.space-between { justify-content: space-between; }
.stack { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.split { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 16px; }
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
  max-width: 100%;
}
.badge {
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 0.8rem;
  border: 1px solid var(--border);
}
.badge.ok { border-color: var(--ok); color: #86efac; }
.badge.err { border-color: var(--danger); color: #fca5a5; }
.meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 10px; margin-top: 10px; }
.meta-item {
  background: #0b0f14;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 10px;
  font-size: 0.85rem;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.meta-label { color: var(--muted); font-size: 0.78rem; margin-bottom: 4px; overflow-wrap: anywhere; }
.table-wrap { overflow-x: auto; margin-top: 10px; }
table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
th, td { border-bottom: 1px solid var(--border); padding: 8px; text-align: left; overflow-wrap: anywhere; word-break: break-word; }
th { color: var(--muted); font-weight: 600; }
.status-line { margin-top: 8px; color: var(--muted); font-size: 0.85rem; overflow-wrap: anywhere; word-break: break-word; }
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
  overflow-wrap: anywhere;
  word-break: break-word;
  max-height: 300px;
  overflow: auto;
}
.apply-box {
  margin-top: 10px;
  padding: 10px;
  border: 1px solid var(--warn);
  border-radius: 6px;
  background: #1c160b;
  overflow-wrap: anywhere;
}
code { overflow-wrap: anywhere; }
`;

export const UI_APP_JS = (() => {
  return `(() => {
  const I18N = {
    en: {
      pageTitle: "Computer File Governance — Local Human Console",
      appTitle: "Computer File Governance",
      appSubtitle: "Zero-AI Deterministic Local Governance Console (127.0.0.1)",
      langToggle: "简体中文",
      checkingSession: "Session: checking...",
      authOk: "Session: authenticated (127.0.0.1)",
      authUnauthorized: "Session: unauthorized",
      authTokenRequired: "Session: token required",
      authErrorPrefix: "Session: error",
      tokenGateTitle: "Session Token Required",
      tokenGateDesc: "Paste the startup fragment token printed by cfg-ui (never stored in URL query or localStorage):",
      tokenPlaceholder: "64-hex session token",
      connectBtn: "Connect",
      statusHeading: "Host Scope & Index Freshness",
      refreshStatusBtn: "Refresh Status",
      authorizedRoots: "Authorized Roots",
      evidenceRoots: "Evidence Roots",
      inventorySummary: "Inventory Summary",
      secondaryFreshness: "Secondary Index Freshness",
      noneValue: "(none)",
      notConfigured: "(not configured)",
      unavailable: "unavailable",
      tabIndex: "1. Index Browser",
      tabReview: "2. Duplicates & Classification",
      tabTidy: "3. Plan, Apply & Rollback",
      indexHeading: "Unified Index Browser (Snapshot View)",
      indexHint: "Searches authorized local inventory/secondary index only; never claims live filesystem state.",
      findQueryPlaceholder: "Path substring query...",
      findRootPlaceholder: "rootId (optional)",
      kindAll: "All kinds",
      searchBtn: "Search Index",
      searchFailed: "Search failed",
      truncatedSuffix: " (truncated)",
      colRoot: "Root",
      colKind: "Kind",
      colBytes: "Bytes",
      colState: "State",
      colExplanation: "Explanation",
      colPath: "Path",
      colOldPath: "Old Path",
      reviewHeading: "Duplicates & Dry-Run Classification Review",
      dupHeading: "Duplicate Clusters (REVIEW_ONLY)",
      includeHoldLabel: "include hold/retired",
      dupHint: "Groups identical SHA-256 digests for human review only; never moves or deletes files.",
      analyzeDupBtn: "Analyze Manifest Fingerprints",
      dupUnavailable: "Duplicates unavailable",
      suggestedCanonical: "Suggested canonical",
      suggestHeading: "Dry-Run Classification Suggest",
      suggestHint: "Tests how a file would be tagged (role/privacy/lifecycle) without touching disk.",
      suggestNamePlaceholder: "File name or relativePath (e.g. docs/guide.md)",
      suggestContextPlaceholder: "Directory hints (e.g. archive 2024)",
      vcLabel: "version controlled",
      suggestBtn: "Suggest Classification (Dry-Run)",
      tidyHeading: "Bounded Transaction Approval & One-Click Rollback",
      stepAHeading: "Step A: Generate Dry-Run Plan & Approve",
      stepAHint: "Step 1 builds a zero-change preview ticket (plan_sha256). Files only move after Step 2 confirmation.",
      planScopePlaceholder: "Scope label",
      planEvidencePlaceholder: "Evidence dir inside evidenceRoots",
      planSourcePlaceholder: "Absolute source path inside authorizedRoots",
      planDestPlaceholder: "Absolute destination path inside authorizedRoots",
      planNotePlaceholder: "Item note (optional)",
      buildPlanBtn: "1. Build Dry-Run Plan",
      planBlocked: "Plan blocked",
      planPlannedTitle: "Dry-Run Planned (Zero Changes Applied)",
      applyWarn: "Review source, destination, and plan_sha256 carefully before approving execution:",
      approverPlaceholder: "approver_ref (optional, e.g. local-operator)",
      applyBtn: "2. Confirm (ui_confirmation) & Apply",
      stepBHeading: "Step B: Evidence Manifests & Rollback",
      stepBHint: "Every applied change leaves a receipt here. Click Rollback to restore the original file safely.",
      scanManifestsBtn: "Scan Evidence Roots",
      scanFailed: "Scan failed",
      noManifests: "No transaction manifests found in configured evidenceRoots.",
      rollbackBtn: "Rollback",
    },
    zh: {
      pageTitle: "Computer File Governance — 本地人工治理控制台",
      appTitle: "Computer File Governance（文件治理台）",
      appSubtitle: "零 AI · 仅本机回环（127.0.0.1）· 先预览后确认、出错一键撤回",
      langToggle: "English",
      checkingSession: "会话：校验中...",
      authOk: "会话：已认证 (127.0.0.1)",
      authUnauthorized: "会话：未授权（令牌无效）",
      authTokenRequired: "会话：需要输入令牌",
      authErrorPrefix: "会话：错误",
      tokenGateTitle: "需要会话令牌（Session Token）",
      tokenGateDesc: "请粘贴 cfg-ui 启动命令打印 URL 末尾 #token= 后面的 64 位十六进制令牌（仅存内存，不写入地址栏或 localStorage）：",
      tokenPlaceholder: "粘贴 64 位会话令牌",
      connectBtn: "连接",
      statusHeading: "授权范围与索引新鲜度",
      refreshStatusBtn: "刷新状态",
      authorizedRoots: "允许操作的根目录（Authorized Roots）",
      evidenceRoots: "撤销回执存放目录（Evidence Roots）",
      inventorySummary: "本地清单摘要（Inventory Summary）",
      secondaryFreshness: "二级索引新鲜度（Freshness）",
      noneValue: "（无）",
      notConfigured: "（未配置）",
      unavailable: "不可用",
      tabIndex: "1. 索引检索",
      tabReview: "2. 重复文件与分类预览",
      tabTidy: "3. 预览计划、确认执行与一键撤回",
      indexHeading: "统一索引浏览器（快照视图）",
      indexHint: "仅检索已授权的本地清单/二级索引，不会把历史快照当成实时磁盘状态。",
      findQueryPlaceholder: "输入文件名或路径关键字...",
      findRootPlaceholder: "rootId（可选）",
      kindAll: "全部类型",
      searchBtn: "搜索索引",
      searchFailed: "搜索失败",
      truncatedSuffix: "（结果已截断）",
      colRoot: "根目录 ID",
      colKind: "类型",
      colBytes: "大小(B)",
      colState: "生命周期",
      colExplanation: "命中说明",
      colPath: "路径",
      colOldPath: "历史旧路径",
      reviewHeading: "重复文件与分类干跑审阅（只看不改）",
      dupHeading: "重复文件簇（仅审阅 REVIEW_ONLY）",
      includeHoldLabel: "包含 hold / 已退役文件",
      dupHint: "按 SHA-256 指纹聚合疑似重复项供人工核对，绝不自动移动或删除。",
      analyzeDupBtn: "分析清单指纹",
      dupUnavailable: "重复分析不可用",
      suggestedCanonical: "建议保留为主件",
      suggestHeading: "分类建议干跑测试（Dry-Run）",
      suggestHint: "模拟系统会给文件名标什么角色/隐私/生命周期，零磁盘改动。",
      suggestNamePlaceholder: "文件名或相对路径（如 docs/guide.md）",
      suggestContextPlaceholder: "所在目录线索（如 archive 2024）",
      vcLabel: "受 Git 版本控制",
      suggestBtn: "生成分类建议（干跑）",
      tidyHeading: "受控移动/归档审批与一键撤回",
      stepAHeading: "步骤 A：生成干跑预览并人工确认",
      stepAHint: "第 1 步只生成零改动的预览单（plan_sha256）；只有第 2 步人工确认后才会真正搬动文件。",
      planScopePlaceholder: "本次操作说明标签",
      planEvidencePlaceholder: "回执存放子目录（必须在 evidenceRoots 内）",
      planSourcePlaceholder: "源绝对路径（必须在 authorizedRoots 内）",
      planDestPlaceholder: "目标绝对路径（必须在 authorizedRoots 内）",
      planNotePlaceholder: "条目备注（可选）",
      buildPlanBtn: "1. 生成干跑预览计划",
      planBlocked: "计划被拦截",
      planPlannedTitle: "干跑预览已生成（尚未改动任何文件）",
      applyWarn: "确认前请核对源路径、目标路径与 plan_sha256 校验码是否一致：",
      approverPlaceholder: "审批人标识（可选，如 local-operator）",
      applyBtn: "2. 人工确认并执行（Apply）",
      stepBHeading: "步骤 B：操作回执清单与一键撤回",
      stepBHint: "每次真实执行都会在这里留下一张凭单，点 Rollback 即可按原始备份安全撤回。",
      scanManifestsBtn: "扫描回执目录",
      scanFailed: "扫描失败",
      noManifests: "当前 evidenceRoots 中暂无事务回执。",
      rollbackBtn: "一键撤回（Rollback）",
    },
  };

  let currentLang = navigator.language && navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
  let sessionToken = "";
  let authState = { key: "checkingSession", ok: false, extra: "" };
  let lastStatusData = null;
  let lastFindData = null;
  let lastDupData = null;
  let currentPlanResult = null;
  let lastManifestsData = null;

  function t(key) {
    return I18N[currentLang]?.[key] ?? I18N.en[key] ?? key;
  }

  function applyStaticTranslations() {
    document.documentElement.lang = currentLang === "zh" ? "zh-CN" : "en";
    document.title = t("pageTitle");
    const langBtn = document.getElementById("lang-toggle-btn");
    if (langBtn) langBtn.textContent = t("langToggle");
    document.querySelectorAll("[data-i18n]").forEach((node) => {
      node.textContent = t(node.dataset.i18n);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
      node.placeholder = t(node.dataset.i18nPlaceholder);
    });
    renderAuthBadge();
    if (lastStatusData) renderStatus(lastStatusData);
    if (lastFindData) renderFindResults(lastFindData);
    if (lastDupData) renderDuplicates(lastDupData);
    if (currentPlanResult) renderPlanPreview(currentPlanResult);
    if (lastManifestsData) renderManifests(lastManifestsData);
  }

  function extractTokenFromHash() {
    const hash = window.location.hash || "";
    const match = hash.match(/token=([a-f0-9]+)/i);
    if (match) {
      sessionToken = match[1];
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }

  function renderAuthBadge() {
    const badge = document.getElementById("auth-status");
    if (!badge) return;
    const base = t(authState.key);
    badge.textContent = authState.extra ? base + " (" + authState.extra + ")" : base;
    badge.className = "badge " + (authState.ok ? "ok" : "err");
  }

  function setAuthState(key, ok, extra = "") {
    authState = { key, ok, extra };
    renderAuthBadge();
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
      setAuthState("authUnauthorized", false);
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
    lastStatusData = data;
    const panel = document.getElementById("status-panel");
    panel.replaceChildren();
    const cards = [
      [t("authorizedRoots"), (data.authorizedRoots || []).join(" | ") || t("noneValue")],
      [t("evidenceRoots"), (data.evidenceRoots || []).join(" | ") || t("noneValue")],
      [t("inventorySummary"), data.summaryPath || t("notConfigured")],
      [t("secondaryFreshness"), data.freshness ? data.freshness.status + (data.freshness.reasons?.length ? " (" + data.freshness.reasons.join(", ") + ")" : "") : t("unavailable")],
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
        setAuthState("authOk", true);
        document.getElementById("token-gate").classList.add("hidden");
        renderStatus(data);
      } else {
        setAuthState("authErrorPrefix", false, data.reason || String(status));
      }
    } catch (err) {
      setAuthState("authErrorPrefix", false, err.message);
    }
  }

  function renderFindResults(data) {
    lastFindData = data;
    const meta = document.getElementById("find-meta");
    const container = document.getElementById("find-results");
    container.replaceChildren();
    if (!data.ok) {
      meta.textContent = t("searchFailed") + ": " + (data.reason || "error");
      return;
    }
    meta.textContent = "mode=" + data.mode + " | freshness=" + data.freshness +
      (data.staleReasons?.length ? " (" + data.staleReasons.join(",") + ")" : "") +
      " | hits=" + data.hits.length + (data.truncated ? t("truncatedSuffix") : "");
    const table = el("table");
    const thead = el("thead");
    const headRow = el("tr");
    for (const col of [t("colRoot"), t("colKind"), t("colBytes"), t("colState"), t("colExplanation"), t("colPath"), t("colOldPath")]) {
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
    lastDupData = data;
    const meta = document.getElementById("dup-meta");
    const container = document.getElementById("dup-results");
    container.replaceChildren();
    if (data.ok === false) {
      meta.textContent = t("dupUnavailable") + ": " + (data.reason || "error");
      return;
    }
    const s = data.summary || {};
    meta.textContent = "records=" + (s.recordsSeen ?? 0) + " | considered=" + (s.recordsConsidered ?? 0) +
      " | skippedProtected=" + (s.skippedProtectedOrUnknown ?? 0) + " | clusters=" + (s.clusterCount ?? 0);
    for (const cluster of data.clusters || []) {
      const box = el("div", "meta-item");
      box.append(el("div", "meta-label", cluster.actionPolicy + " | " + cluster.fingerprint + " (" + cluster.count + ")"));
      box.append(el("div", "", t("suggestedCanonical") + ": " + (cluster.suggestedCanonicalRef || t("noneValue")) + " [" + cluster.suggestedCanonicalReason + "]"));
      for (const m of cluster.members || []) {
        const refLabel = m.item_ref || t("noneValue");
        box.append(el("div", "status-line", "• " + refLabel + " (" + m.role + "/" + m.privacy + "/" + m.lifecycle + ")"));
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
      container.append(el("div", "meta-item", t("planBlocked") + ": " + (data.reason || data.status)));
      return;
    }
    const summaryBox = el("div", "meta-item");
    summaryBox.append(
      el("div", "meta-label", t("planPlannedTitle")),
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
    lastManifestsData = data;
    const container = document.getElementById("manifests-list");
    container.replaceChildren();
    if (!data.ok) {
      container.append(el("div", "meta-item", t("scanFailed") + ": " + (data.reason || "error")));
      return;
    }
    if (!data.manifests.length) {
      container.append(el("div", "meta-item", t("noManifests")));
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
        const btn = el("button", "danger", t("rollbackBtn"));
        btn.type = "button";
        btn.addEventListener("click", async () => {
          const res = await apiFetch("/api/tidy/rollback", {
            method: "POST",
            body: JSON.stringify({ manifestPath: item.manifestPath, lang: currentLang }),
          });
          document.getElementById("rollback-output").textContent = (res.data.report?.text || "") + "\\n" + JSON.stringify(res.data, null, 2);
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
    applyStaticTranslations();

    document.getElementById("lang-toggle-btn").addEventListener("click", () => {
      currentLang = currentLang === "zh" ? "en" : "zh";
      applyStaticTranslations();
    });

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
          lang: currentLang,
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
          lang: currentLang,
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
      setAuthState("authTokenRequired", false);
      document.getElementById("token-gate").classList.remove("hidden");
    }
  });
})();
`;
})();
