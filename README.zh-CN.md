[English](README.md) | [简体中文](README.zh-CN.md)

# Workspace Governance

**面向人机协同的通用工作区、项目产物隔离、GitHub 推仓防泄密与可回滚文件治理规范及轻量工具链。**

它**不只是一个 Agent Skill，也不是单纯整理个人电脑文件夹的脚本**：无论是在本机桌面、服务器、还是新拉起的云端工作区，`workspace-governance` 都明确规定代码源码、交付物、临时草稿、验证证据、回滚备份、缓存和本机私有索引各归其位，并通过确定性校验与锁备份机制保证不会越界误改、误删或泄露机密到公开仓库。

---

## 它帮你防住哪 4 类常见事故？

1. **项目代码与临时产物混放**：强制隔离 `project/source`、`deliverables` 与 `temporary/`、`working/`、`evidence/`、`private/`、`cache/`、`*.manifest.json`（见 [产物生命周期与落点](docs/artifact-lifecycle.md)）。
2. **秘密与本机路径误推上 GitHub**：用 `wsg-validate --repo .`（或 MCP 工具 `wsg_repo_preflight`）在提交/推送前拦截密钥、私钥、本机盘符、私网 IP、非源码大二进制和误跟踪的 `.env` / 临时目录（见 [仓库预检指南](docs/repo-preflight.zh-CN.md)）。
3. **多 AI 并发改坏文件或写死锁**：通过 `wsg-mcp` 给 Codex、Claude Code、OpenCode、Gemini CLI、Pi 等接入 6 个只读工具与原子写入网关 `wsg_managed_write` / `wsg_managed_write_batch`（字典序互斥锁 → 泄密/LF 预检 → SHA-256 备份 → 后置校验失败自动整批回滚，见 [MCP 指南](docs/mcp-server.md)）。
4. **人工移动文件后改错撤不回**：`wsg-ui` 提供零 AI、仅绑定 `127.0.0.1`、内置中英切换的浏览器控制台：先搜索快照索引与 `REVIEW_ONLY` 重复项，再生成 `plan_sha256` 预览单并人工确认，随时可点 **一键撤回（Rollback）**（见 [人类控制台指南](docs/human-gui.md)）。

---

## 30 秒快速上手

```bash
# 1. 给任意项目目录做一次推 GitHub 前安检
node bin/wsg-validate.mjs --repo /path/to/your-project --scope tracked --profile public

# 2. 启动零 AI 本地浏览器控制台（127.0.0.1，内置 简体中文 / English 切换）
node bin/wsg-ui.mjs \
  --root /srv/governance/managed-docs \
  --evidence-root /var/lib/wsg-evidence \
  --evidence-dir /var/lib/wsg-evidence/ui-runs

# 3. 运行本仓库全量验证
npm test && npm pack --dry-run
```

需要把整套规范接给你的 AI？只需向 AI 发送唯一规范源 [`SKILL.md`](SKILL.md) 路径（只登记指针、不复制副本），或按 [MCP 指南](docs/mcp-server.md) 挂载 `bin/wsg-mcp.mjs`。

---

## 核心工具速查表

| 工具 / 入口 | 形态 | 用途 | 详细文档 |
| --- | --- | --- | --- |
| `wsg-validate` | CLI | Schema 契约校验 + `--repo` 跨项目推 GitHub 安检（`tracked`/`staged`/`all`） | [仓库预检指南](docs/repo-preflight.zh-CN.md) |
| `wsg-mcp` | stdio MCP | 暴露 `wsg_scan` / `wsg_get_policy` / `wsg_repo_preflight` 等 8 只读工具 + 2 个闭环锁写工具 | [MCP 适配器说明](docs/mcp-server.md) |
| `wsg-scan` | CLI | AI-First 只读扫盘、两阶段判重、异味识别与合规索引生成 | [扫盘说明](docs/scanner.md) |
| `wsg-ui` | 本地网页 (`127.0.0.1`) | 零 AI 人类控制台：索引检索、重复簇审阅、`plan_sha256` 审批与一键撤回 | [人类控制台说明](docs/human-gui.md) |
| `wsg-find` | CLI | 基于本地清单 / 可重建二级索引的路径检索（含 `freshness` / `hold` / `old_path` 解释） | [用户操作入口](docs/user-guide.md) |
| `wsg-duplicates` | CLI | 按指纹聚合 `REVIEW_ONLY` 重复候选，不读取正文、绝不自动删改 | [用户操作入口](docs/user-guide.md) |
| `wsg-suggest` | CLI | 五轴分类建议干跑预览（`role` / `privacy` / `lifecycle`，`appliesMutation` 恒为 `false`） | [命名与分类判据](docs/naming-and-classification.md) |
| `wsg-tidy` | CLI | 按授权调用的有界事务执行器：`plan` / `apply` / `rollback` 逐文件 SHA-256 核验 | [治理模型](docs/governance-model.md) |

---

## 按角色找入口

- **小白与日常使用者**：[小白上手与 AI 协作完整指南](docs/quickstart.zh-CN.md)（[EN](docs/quickstart.md)） · [普通用户操作入口](docs/user-guide.md)（[EN](docs/user-guide.en.md)）
- **开发者与仓库维护者**：[仓库预检与 Git Hook](docs/repo-preflight.zh-CN.md) · [架构定位与公私边界](docs/architecture.md) · [产物生命周期](docs/artifact-lifecycle.md) · [成熟度标准](docs/maturity-criteria.md) · [依赖审计](docs/dependency-audit.md) · [企业控制映射](docs/enterprise-controls.md)
- **接入 AI Agent 与多端协作**：[`SKILL.md`](SKILL.md)（[中文版](SKILL.zh-CN.md)） · [通用六大行为规范](docs/agent-governance-rules.md)（[EN](docs/agent-governance-rules.en.md)） · [宿主常驻触发模板](adapters/examples/host-triggers/AGENTS-snippet.zh-CN.md) · [Agent 首次接入](docs/agent-onboarding.md)（[EN](docs/agent-onboarding.en.md)） · [主管编排设计](docs/supervisor-orchestration-design.md) · [非明文凭据使用](docs/credential-use.md) · 平台规范（[Windows](profiles/windows.md) / [Linux Server](profiles/linux-server.md) / [Downloads](scenarios/downloads.md)）

## 治理与历史说明

- [CHANGELOG.md](./CHANGELOG.md) — 版本历史与破坏性更名说明
- [CONTRIBUTING.md](./CONTRIBUTING.md) · [SECURITY.md](./SECURITY.md) · [NOTICE.md](./NOTICE.md) · [LICENSE](./LICENSE)（GNU AGPLv3）

> *注：本仓库曾用名 `xxsxjt/computer-file-governance`（`v0.6.0` 及更早版本）。历史 Git Tag 与 `CHANGELOG.md` 早期条目保留原名作为溯源记录，详见 [CHANGELOG.md](./CHANGELOG.md)（Formerly `xxsxjt/computer-file-governance`）。*
