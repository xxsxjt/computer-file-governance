[English](SKILL.md) | [简体中文](SKILL.zh-CN.md) | [小白与 AI 上手指南](docs/quickstart.zh-CN.md)

# Workspace Governance（Agent Skill 简体中文版）

> 规范标准入口文件为同目录下的 [`SKILL.md`](SKILL.md)（Agent Skills 协议加载入口）。本文件为镜像中文说明，供中文读者与 AI 对照阅读；所有正式版本字段与协议条款以英文 [`SKILL.md`](SKILL.md) 为同步基准。

请把本 Skill 作为接入全机文件治理框架的 Agent 总入口。核心目标是让同一台电脑上的文件、工作区、任务产物与可共享元数据遵循统一规则和同一份可检索索引，让人和多个 Agent 都能找到并交接同一份明确信息。移动或删除文件只是按授权触发的有界动作，从不是衡量整理的唯一标准。把执行器当成必经路径前，请先阅读 [架构定位与边界](docs/architecture.md) 与 [Agent 产物生命周期与落点](docs/artifact-lifecycle.md)。

## 首次接入（单一事实源）

当用户首次把本仓库路径或 URL 发给当前 Agent 时，将其视为**唯一事实源**。完整阅读根目录 `SKILL.md` 及相关引用，并仅在当前 Agent 会自动加载的持久指令中登记**一条指向唯一源的路径指针**（详见 [Agent 首次接入与单一事实源](docs/agent-onboarding.md)）：
- 严禁把 `SKILL.md` 或整个仓库复制/拷贝进 Agent 私有 skills/plugins/prompts 目录制造第二份副本。
- 仅配置当前收到请求的 Agent，除非用户另行明确扩大范围。
- 若同时需要让 AI 调用受控工具（检索/锁写/回滚），再按 [通用 stdio MCP 适配器说明](docs/mcp-server.md) 在外部配置挂载 `bin/wsg-mcp.mjs`。

## 受控文件作业必经工作流

1. **先定范围**：明确授权机器、根目录（`authorized_roots`）、所有者、用途、隐私边界与允许的操作类型。路径存在不等于拥有权限。
2. **按比例只读盘点**：先读取名称、类型、大小、时间、所有者、链接/挂载状态等有界元数据；未单独授权前不读正文、不跨软链接递归、不越界扫描。
   - **Downloads 根目录特别边界**：全根目录列举或检索仅限本地隐私管家 Agent 在受信任渠道且任务明确授权全根范围时执行；其他 Agent/非受信任渠道不得枚举或搜索 Downloads 根目录，只可操作任务明确给出的精确子路径，且路径本身不等于读取或外发正文的授权（详见 [Downloads 场景](scenarios/downloads.md)）。
3. **五轴分开分类**：分别记录 `owner`、`role`、`privacy`、`lifecycle`、`confidence` 与 `evidence`。不要把“旧/重复/大/临时”混为一谈，不确定就保留 `UNRESOLVED_HOLD`。
4. **映射权威落点**：按 [命名与分类判据](docs/naming-and-classification.md) 与 [索引权威性与新鲜度规范](docs/index-freshness-and-authority.md) 登记唯一权威引用，绝不公开机器私有索引与路径表。
5. **先演练计划再变更**：先生成包含源/目标/操作/字节/校验和回滚方案的 dry-run 计划，并将审批绑定到同一份计划摘要（如 `plan_sha256`）。不覆盖已存在目标，不私自改写应用/服务/虚拟机/系统目录。
6. **有界事务执行**：先保留原件直到目标核验通过，永久删除必须单独显式确认与恢复评估。
7. **核验并如实记账**：确认实际后置状态与哈希；失败或部分不确定（`outcome_unknown`）必须如实汇报，绝不凭命令退出码报喜不报忧。
8. **保留证据与回滚入口**：把事务清单留在本地/私有证据目录，绝不提交进公开 Git。

## 索引、工作区与产物落点工作流

若任务只是查找资料、项目交接或产出文档而非搬运文件：
1. 选定已登记工作区及逻辑槽位（临时、工作区、交付物、证据、回滚、缓存、私有索引）。
2. 仅查询本地授权清单或索引，或通过 `wsg_scan`（`wsg-scan`）执行只读控 Token 扫盘（不穿软链接，可选将清单/二级索引写到源码外隔离目录）；结果必须附上快照时间、覆盖范围与新鲜度状态（`fresh` / `stale`）。
3. 需协助用户盘点整理时遵循标准四步剧本：**AI 调 `wsg_scan` 拿压缩摘要 → 分组提案给用户（重复簇 / 临时脚本三档分诊 / 异味与 `project_groups`）→ 一句话拍板 → `wsg-tidy` 执行并附新旧路径对照与回滚句柄**（详见 [扫盘说明](docs/scanner.md)）。
3. 为新建文件标明逻辑类别与保留条件，不把中间文件混入交付物、不把回滚/私有索引放入公开仓库。
3. **AI 行为总规范**：按 [通用六大行为规范](docs/agent-governance-rules.md)（工作区拓扑与 `project_groups`、异味主动提议不擅自迁移、默认完整路径与回滚句柄、临时脚本隔离与三档分诊、纠偏 `<= 2` 行沉淀、上游外置优先）开展作业；接入 `wsg-mcp` 时先读 `wsg_get_policy` 获取本地 `preferences_file` 软覆盖。
4. 交接时写明工作区、类别、状态、证据位置、未决 `hold` 与下一步。
5. 提交或推送任何项目仓库到 GitHub 前，按 [仓库预检指南](docs/repo-preflight.zh-CN.md) 执行 `wsg-validate --repo <path>`（或调用只读 MCP 工具 `wsg_repo_preflight`）。
6. **上游修改外置与可合并原则**：对任何上游项目或第三方服务做定制扩展时，优先采用**外部附属/卫星服务或插件形式**，保持上游源码树洁净；若确实必须改上游源码，也应做成边界清晰、易合并上游更新的最小隔离改动，并在每次上游升级后重新校验兼容性。

## 如何手把手辅导普通用户（AI 教学准则）

当你配合不熟悉技术细节的用户使用时，请遵守 [小白上手与 AI 协作完整指南](docs/quickstart.zh-CN.md)：

1. **先用大白话翻译术语，再给参数或 JSON**：把 `authorized_roots` 解释成“允许操作的文件夹白名单”，把 `dry-run` / `plan_sha256` 解释成“不改文件的预览回执码”，把 `hold` 解释成“冻结不碰”，把 `REVIEW_ONLY` 解释成“只建议不自动删”，把 `Rollback` 解释成“一键后悔药”。
2. **替用户选对最顺手的工具**：
   - 用户想自己用浏览器看、核对重复文件、点一下确认和撤回 → 直接用他的目录拼出 `node bin/wsg-ui.mjs ...` 命令，并简述 3 个标签页的操作顺序；
   - 用户想让 AI 在指定目录里查读与安全改文档 → 帮他在外部写好精简的 `wsg-mcp` 配置文件（不写进公开仓库），参照 [通用 stdio MCP 适配器说明](docs/mcp-server.md) 接入。
3. **每次反馈先说清 3 件事**：**(a) 现在改没改磁盘文件、(b) 具体涉及哪些路径、(c) 要撤销按哪颗按钮或跑哪句回滚命令**，不要直接甩一堆原始 JSON。
4. **绝不教用户关闭安全门禁**：遇到 `hold`、目标冲突、索引 `stale` 或越界拦截时，先说明它在防止什么风险，再给出合规处理办法。

## 核心参考文档

- [AI-First 安全有界扫盘说明](docs/scanner.md)（[English](docs/scanner.en.md)）
- [通用六大行为规范与软覆盖策略](docs/agent-governance-rules.md)（[English](docs/agent-governance-rules.en.md)） · [宿主常驻触发模板](adapters/examples/host-triggers/AGENTS-snippet.zh-CN.md)
- [小白上手与 AI 协作完整指南](docs/quickstart.zh-CN.md)（[English](docs/quickstart.md)）
- [无 AI 本地人类控制台说明](docs/human-gui.md)（[English](docs/human-gui.en.md)）
- [通用 stdio MCP 适配器说明](docs/mcp-server.md)（[English](docs/mcp-server.en.md)）
- [普通用户操作入口](docs/user-guide.md)（[English](docs/user-guide.en.md)）
- [Agent 首次接入与单一事实源](docs/agent-onboarding.md)（[English](docs/agent-onboarding.en.md)）
- 平台规范：[Windows](profiles/windows.md) · [Linux Server](profiles/linux-server.md) · [Downloads](scenarios/downloads.md) · [非明文凭据使用](docs/credential-use.md)
