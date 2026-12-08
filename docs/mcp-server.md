[English](mcp-server.en.md) | [简体中文](mcp-server.md)

# 通用 stdio MCP 适配器说明（`docs/mcp-server.md`）

> 想把 MCP 接给自己的 AI 并让它用大白话教普通人操作？请结合 [小白上手与 AI 协作完整指南](quickstart.zh-CN.md) 一起看。

本文说明 [`bin/wsg-mcp.mjs`](../bin/wsg-mcp.mjs) 提供的标准 stdio JSON-RPC 2.0 MCP 服务契约、外部配置注入方式与闭环写入保护机制。它是复用 [`lib/*`](../lib/mcp-server.mjs) 的薄协议适配层，不硬编码任何宿主机路径、私有仓库或特定知识库目录。

---

## 1. 架构分层

```text
Agent Client (stdio JSON-RPC 2.0)
   │
   ▼
bin/wsg-mcp.mjs  ──▶  lib/mcp-server.mjs (协议调度与参数校验)
                           │
                           ├── 只读治理工具 ─▶ lib/secondary-index.mjs / duplicate-clusters.mjs /
                           │                  classification-suggestions.mjs / governance-validator.mjs /
                           │                  credential-contract.mjs
                           │
                           └── 受控检索/写入 ─▶ lib/managed-write.mjs (越界拦截/互斥锁/泄密扫描/
                                                                    SHA-256备份/原子替换/校验回滚)
```

---

## 2. 暴露的 MCP 工具契约（共 10 个）

### 2.1 只读工具（8 个）

| 工具名 | 必填参数 | 可选参数 | 行为与边界 |
|---|---|---|---|
| `wsg_find` | `query` | `summaryPath`、`indexPath`、`root`、`kind`、`limit` | 复用可重建二级索引或线性扫描 JSONL/gzip 清单；当二级索引存在且新鲜时走索引，否则自动降级线性扫描并标记 `staleReasons` |
| `wsg_duplicates` | — | `records`、`summaryPath`、`includeUnknown` | 聚合相同算法/摘要的 `REVIEW_ONLY` 候选簇，默认跳过 `hold` / `retired` / `secret`，不读取正文、不改写文件 |
| `wsg_suggest` | `input` | `note` | 基于文件名、目录上下文与已有记录输出 dry-run `role` / `privacy` / `lifecycle` 建议，`appliesMutation` 恒为 `false` |
| `wsg_validate` | `payload` | `kind`（`auto` / `index` / `inventory` / `transaction` / `handoff` / `credential`） | 按对应 JSON Schema 与语义规则校验载荷；`auto` 依据主键字段自动识别类型 |
| `wsg_managed_lookup` | — | `targetPath`、`query`、`limit`、`maxBytesPerFile` | 严格限制在 `authorized_roots` 内且拒绝符号链接/联接点；传 `targetPath` 时读取单个受限文件或列目录，传 `query` 时按路径与文本行检索 |
| `wsg_repo_preflight` | `repoPath` | `scope`（`tracked`/`staged`/`all`）、`profile`（`public`/`private`）、`maxFileKb`、`configPath`、`allowNonGitFallback` | 严格限制在 `authorized_roots` 内执行只读仓库安检：检查泄露/本机路径、隔离产物误跟踪、二进制与超限大文件以及 `.gitignore` 缺口 |
| `wsg_get_policy` | — | `section`、`projectGroup` | 读取上游默认策略与外部 `preferences_file` 合并后的通用 Agent 行为规则及关联项目组（只读，绝不回写上游仓库） |
| `wsg_scan` | `roots` | `outputDir`、`maxDepth`、`maxEntries`、`topN`、`maxItems`、`largeFileKb`、`staleScriptDays`、`excludeDirs`、`configPath` | 严格限制在 `authorized_roots` 内执行 AI-First 只读扫盘：不穿软链接、两阶段判重、异味识别，返回控 Token 压缩摘要并可选将合规清单/索引输出至源码外目录 |

### 2.2 受控写入网关（2 个）

| 工具名 | 必填参数 | 可选参数 | 行为与边界 |
|---|---|---|---|
| `wsg_managed_write` | `targetPath`、`content` | `oldText`、`mode`（`replace` / `overwrite` / `create`）、`allowCreate`、`normalize_lf`、`lockTimeoutMs` | 在 `authorized_roots` 内执行单文件闭环原子写操作（见第 4 节），任一门禁失败均拒绝或自动回滚 |
| `wsg_managed_write_batch` | `items` | `normalize_lf`、`lockTimeoutMs` | 多文件原子事务写入（用于新建文档同时更新索引等双向引用场景）：拒绝批内重复目标路径，按规范化绝对路径字典序统一加锁，全部预检与备份通过后再依次落盘，末尾只执行一次 `post_write_check_cmd`，失败则整批原子回滚（旧文件恢复原字节、新建文件清理删除）并释放全部锁 |

- `mode = "replace"`（传入 `oldText` 时的默认模式）：要求目标文件存在且 `oldText` 在文件内**唯一匹配一次**（0 次报 `old_text_not_found`，多次报 `old_text_ambiguous`）。
- `mode = "overwrite"`：全量替换已存在文件（仅当 `allowCreate: true` 时允许新建）。
- `mode = "create"`：仅当目标不存在时创建（已存在则返 `hold` / `destination_exists_conflict`）。
- `normalize_lf`（默认 `false`）：设为 `true` 时，在 `replace` / `overwrite` / `create` 预检前自动将历史 CRLF（`\r\n`）转为 LF（`\n`），解决历史 CRLF 文件局部替换时触发 `crlf_forbidden` 的问题。

---

## 3. 外部配置注入（CLI 参数、环境变量与 JSON 文件）

可通过 `--config <path>`、CLI 参数或环境变量注入宿主配置，优先级为：**CLI 参数 > 环境变量 > `--config` JSON 文件**。

### 支持的 JSON 字段与环境变量

| JSON 字段 | 环境变量 | CLI 参数 | 说明 |
|---|---|---|---|
| `authorized_roots` | `WSG_AUTHORIZED_ROOTS` | `--root <path>`（可重复） | 允许读写的授权根目录列表（`wsg_managed_lookup` / `wsg_managed_write` 强制包含校验） |
| `lock_dir` | `WSG_LOCK_DIR` | `--lock-dir <path>` | 互斥锁文件目录（建议置于运行态目录，远离源码树） |
| `backup_dir` | `WSG_BACKUP_DIR` | `--backup-dir <path>` | 改前原件副本与事务 `manifest.json` 存放目录 |
| `inventory_summary` | `WSG_INVENTORY_SUMMARY` | `--summary <path>` | 默认本地清单摘要路径（供 `wsg_find` / `wsg_duplicates` 缺省复用） |
| `secondary_index` | `WSG_SECONDARY_INDEX` | `--index <path>` | 默认二级索引路径 |
| `post_write_check_cmd` | `WSG_POST_WRITE_CHECK_CMD` | `--post-check <cmd>` | 原子写入后触发的外部校验命令（非零退出触发自动回滚） |
| `post_write_check_cwd` | `WSG_POST_WRITE_CHECK_CWD` | `--post-check-cwd <path>` | 校验命令工作目录（默认取目标所属授权根） |
| `post_write_check_timeout_ms` | — | — | 校验命令超时毫秒数（默认 `30000`） |
| `leak_profile` | `WSG_LEAK_PROFILE` | `--leak-profile` | `strict`（默认，拦密钥 + 本机路径 + 私网/CGNAT IP）、`secrets_only`（仅拦密钥/凭据/个人号）、`off` |
| `require_lf` | — | — | 默认 `true`，写入前拦截 UTF-8 BOM、NUL 字节与 CRLF（`\r`） |
| `preferences_file` | `WSG_PREFERENCES_FILE` | `--preferences <path>` | 可选外置偏好 JSON（供 `wsg_get_policy` 安全深合并覆盖默认行为开关与 `project_groups`） |

### 外部配置文件合成示例

```json
{
  "authorized_roots": [
    "/srv/governance/managed-docs"
  ],
  "lock_dir": "/var/lib/wsg-mcp/locks",
  "backup_dir": "/var/lib/wsg-mcp/backups",
  "leak_profile": "strict",
  "require_lf": true,
  "post_write_check_cmd": "node scripts/validate.mjs",
  "post_write_check_cwd": "/srv/governance/managed-docs"
}
```

---

## 4. `wsg_managed_write` 七步闭环保护机制

1. **路径包含与链接链门禁**：使用 [`checkPathContainment`](../lib/governance-validator.mjs) 与 `hasLinkOnChain` 拒绝相对路径、`..` 越界、授权根外路径以及任何符号链接/挂载点。
2. **互斥文件锁**：按目标规范化路径的 SHA-256 在 `lock_dir` 内以独占方式（`wx`）创建 `<hash>.lock`；若已存在未过期锁，直接返回 `lock_conflict`（或等待至 `lockTimeoutMs`）。
3. **锁内预检**：验证 `oldText` 唯一性、拦截 UTF-8 BOM / NUL / CRLF，并按 `leak_profile` 扫描密钥与敏感模式。
4. **改前备份与清单**：在 `backup_dir/<txId>/` 复制原件 `original`、复核原件 SHA-256 并写出 `status: "staged"` 的 `manifest.json`。
5. **同目录原子替换**：将新内容写入同目录临时文件并 `sync()`、核对计划 SHA-256 后执行原子 `rename`。
6. **后置校验**：若配置了 `post_write_check_cmd`，执行该校验命令并收集退出码与截断输出。
7. **失败自动回滚与锁释放**：若后置校验失败，立即从 `original` 原子恢复原字节并复核 SHA-256（若是新建则删除新文件），将事务状态更新为 `rolled_back`；无论成功或回滚，`finally` 块仅在 `txId` 匹配时释放互斥锁。

---

## 5. 通用客户端接入范例

### stdio `mcpServers` JSON 客户端（通用格式）

```json
{
  "mcpServers": {
    "wsg-governance": {
      "command": "node",
      "args": [
        "/opt/workspace-governance/bin/wsg-mcp.mjs",
        "--config",
        "/etc/wsg-mcp/workspace.mcp.json"
      ]
    }
  }
}
```

### TOML 配置客户端（通用格式）

```toml
[mcp_servers.wsg-governance]
command = "node"
args = ["/opt/workspace-governance/bin/wsg-mcp.mjs", "--config", "/etc/wsg-mcp/workspace.mcp.json"]
```
