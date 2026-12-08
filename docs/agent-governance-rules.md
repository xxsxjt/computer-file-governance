[English](agent-governance-rules.en.md) | [简体中文](agent-governance-rules.md)

# 全 Agent 通用六大行为规范与软覆盖策略

本文定义 `workspace-governance` 在工具与 Schema 之上的**通用 Agent 协作行为准则**（与宿主机具体盘符无关，零私有路径）。任何接入方可通过 MCP 工具 `wsg_get_policy` 读取当前生效策略与用户外置覆盖配置（`preferences_file`）。

---

## 1. 工作区拓扑与多端关联（`workspace_topology`）

- **同伞优先**：新建关联多端/多平台项目时，优先收敛到同一个上级保护伞目录（例如 `projects/<group>/<repo-or-client>`），避免同一项目散落多个顶层目录造成失联。
- **既有目录关联登记**：若历史目录暂时不宜物理合并，必须在工作区偏好的 `project_groups` / `related_paths` 中登记关联关系，让所有 Agent 先通过 `wsg_get_policy` 识别完整上下文，再做检索或变更。

## 2. 主动嗅探与整理提议（`proactive_hygiene`）

严格区分「**主动发现并提议（必须做）**」与「**物理迁移（确认后执行）**」：

1. **必须主动汇报的四类目录异味**：
   - `split_multi_end_siblings`：同项目多端/前后端/配套仓库散落多处且未建立同伞或 `project_groups` 关联；
   - `artifact_boundary_leak`：临时草稿、日志、备份、私有索引或 `*.manifest.json` 落入源码根目录或 `deliverables/`；
   - `duplicate_or_zombie_dirs`：同义并存且长期未维护的僵尸副本或重复目录；
   - `index_or_pointer_drift`：指针悬空、摘要过期（`stale`）或跨仓引用与真实目录不一致。
2. **禁止擅自迁移**：发现异味时应附上路径、影响面与最低风险整理建议供人类确认，绝不未授权直接搬运或删除；确认后优先走 `wsg-tidy` 或 `wsg_managed_write_batch` 留存回执。

## 3. 默认完整路径交付（`path_delivery`）

- 每次新建、修改、迁移或引用文件时，默认输出**完整规范路径**（避免只写相对片段或裸文件名）。
- 执行物理迁移或整理收尾后，必须给出 **变更前路径 → 变更后路径** 对照，并附上可回滚的清单或命令行句柄（`manifestPath` / `wsg-tidy rollback`）。

## 4. 临时脚本三档分诊与晋升（`temp_scripts`）

1. **出生即隔离**：一次性验证、排查或迁移辅助脚本必须落在任务专属 `temporary` / `scratch` 槽位，禁止写入项目源码根目录。
2. **收尾收敛**：多轮试错只保留最终验证通过的一版，清理中途废稿。
3. **三行自解释头注释**：任何需要短暂留存的脚本头部必须写明用途（`Purpose`）、用法（`Usage`）与保留/清理条件（`Retention`）。
4. **三档分诊提议**：任务结束按以下三档向用户提出处置建议（可配置 `cooldown_days` 冷静期）：
   - **Discard（清理）**：仅服务当前一次性探针的纯临时脚本，确认无引用后删除；
   - **Archive（归档）**：验证审计或发布复现脚手架，保留在受限 `evidence/` 区（不入公开源码）；
   - **Promote（晋升）**：具备跨任务复用价值的诊断工具，提议提升为正式便携工具或沉淀到共享经验库。

## 5. 纠偏反射与经验沉淀（`correction_reflection`）

- 当被用户明确纠正、或排障踩出非显然暗坑后，**先把当前问题改干净**，再在回复末尾附一段 **≤ 2 行**的经验沉淀提案（若无实质新经验则不硬凑）。
- **三路分流路由**：
  - `cross_workspace`（跨工作区/跨项目通用规律）→ 路由至跨端经验中枢（`routes.cross_workspace`）；
  - `machine_local`（本机路径、工具安装、客户端配置规则）→ 路由至本机核心索引（`routes.machine_local`）；
  - `project_local`（仅限当前项目代码架构与构建细节）→ 留在当前项目笔记或文档（`routes.project_local`）。

## 6. 上游友好改造原则（`upstream_customization`）

扩展第三方上游仓库或开源工具时，按以下严格优先级选择方案，避免无谓分叉造成升级地狱：

1. **外置伴随 / 插件 / 包装器（零入侵上游）**：优先通过配置文件（如 `preferences_file`）、包装脚本或标准 MCP/CLI 接口外置注入能力；
2. **隔离扩展层**：无法外置时，在独立目录/模块新增适配层，仅在接入点留极薄调用；
3. **最小可重放补丁**：前两者不可行时，将侵入上游的改动收敛为最小可读补丁并记录复现点，确保上游拉新后可快速验证或重放。
