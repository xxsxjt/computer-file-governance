[English](human-gui.en.md) | [简体中文](human-gui.md)

# 无 AI 本地人类控制台说明（`docs/human-gui.md`）

> 第一次使用？可以先看大白话版 [小白上手与 AI 协作完整指南](quickstart.zh-CN.md)。

本文说明 [`bin/cfg-ui.mjs`](../bin/cfg-ui.mjs) 与 [`lib/ui-server.mjs`](../lib/ui-server.mjs) 提供的无 AI 本地人类操作界面（0 LLM 调用、零第三方新增 npm 依赖、直接复用 [`lib/*`](../lib/governance-executor.mjs) 核心逻辑）。网页右上角内置 **简体中文 / English** 一键切换按钮。

---

## 1. 定位与三大核心界面

1. **统一索引浏览器**：查询授权本地清单/二级索引（`GET /api/find`），显式展示 `mode`、`freshness`、`staleReasons`、快照时间戳、`hold`、`tombstone` 与命中原因（`explanation`），不把快照冒充实时文件系统。
2. **重复簇与分类审阅台**：只读展示相同摘要的 `REVIEW_ONLY` 重复候选簇（`GET /api/duplicates`）与 dry-run 分类建议（`POST /api/suggest`），不直接修改任何文件。
3. **事务审批与一键回滚台**：
   - 先运行 `POST /api/tidy/plan` 生成 dry-run 计划与 `plan_sha256` 摘要（零改动）；
   - 人类确认源/目标/字节数后，通过 `POST /api/tidy/apply` 携带 `ui_confirmation` 与绑定的 `plan_sha256` 执行有界事务；
   - 扫描 `evidence_roots` 内合规事务清单（`GET /api/manifests`），一键触发 `POST /api/tidy/rollback` 并通过 [`lib/user-report.mjs`](../lib/user-report.mjs) 返回人类可读结果摘要。

---

## 2. 安全防线

- **仅回环监听**：强制只绑定 `127.0.0.1`（拒绝 `0.0.0.0` 等非回环地址），默认 `--port 0` 自动分配空闲端口，且默认不自动拉起浏览器。
- **静态壳与严格 CSP**：`/`、`/app.js`、`/styles.css` 不内嵌任何业务数据；响应头强制包含 `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`。
- **一次性会话 Token 与抗重绑定**：启动生成 256-bit 随机 Token 并通过 URL Fragment `#token=...` 给出，前端读入内存后立即调用 `history.replaceState` 清除地址栏 Hash；所有 `/api/*` 请求（含 `GET` 与 `POST`）必须校验精确 `Host`（`127.0.0.1:<port>`）与 `X-CFG-UI-Token`（`crypto.timingSafeEqual`）并返回 `Cache-Control: no-store`；所有 `POST` 额外校验同源 `Origin` 与 `application/json`（请求体上限 `1 MiB`）。
- **防文件名 XSS**：前端统一使用 `createElement` + `textContent` 渲染路径、摘要与报告文本，不使用 `innerHTML`。
- **范围防越界**：`authorized_roots` 与 `evidence_roots` 由启动参数/配置固定，HTTP 请求无法扩大授权根或证据根范围。

---

## 3. 启动方式（合成示例）

```bash
node bin/cfg-ui.mjs \
  --root /srv/governance/managed-docs \
  --evidence-root /var/lib/cfg-evidence \
  --evidence-dir /var/lib/cfg-evidence/ui-runs \
  --summary /var/lib/cfg-index/inventory-summary.json
```

也可通过 `--config <path>`（支持 `authorized_roots`、`evidence_roots`、`evidence_dir`、`inventory_summary`、`secondary_index`、`port`）传入配置，按 `SIGINT` / `SIGTERM` 优雅退出。
