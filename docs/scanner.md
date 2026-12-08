[English](scanner.en.md) | [简体中文](scanner.md)

# AI-First 安全有界扫盘与高压缩聚合（`wsg-scan` / `wsg_scan`）

本文说明 [`lib/scanner.mjs`](../lib/scanner.mjs)、[`bin/wsg-scan.mjs`](../bin/wsg-scan.mjs) 与 MCP 工具 `wsg_scan`。它专为 **Agent 在控 Token 预算内快速盘点授权目录** 设计：只读、绝不穿透符号链接/联接点、自动过滤噪声目录、用两阶段哈希高速找重复，并可选将合规清单与二级索引输出到源码树外的隔离区，直接衔接 `wsg-find` / `wsg-duplicates` / `wsg-tidy`。

---

## 1. 安全边界与性能优化

- **只读与链接门禁**：严格校验扫描根（MCP 模式下强校验在 `authorized_roots` 内）；遇到任何符号链接或目录联接点直接跳过并计入 `symlinkOrJunctionSkipped`，绝不跟随越界。
- **默认排除列表**：内置跳过 `.git`、`.gradle`、`.cache`、`node_modules`、`.pnpm-store`、`.venv`、`venv`、`__pycache__`、`.next`、`dist`、`build`、`target`、`$RECYCLE.BIN`、`System Volume Information`、`.Trash`，支持 `--exclude`、`--config` 与外置 `wsg-preferences.json` 的 `scanner.exclude_dirs` 扩展；识别 `tempScriptCandidates` 时会自动排除正规单元测试目录（`test/`、`tests/`、`__tests__/`、`spec/`）下的测试文件，并将独立 `logs/` / `logs.pre-*` 子目录日志按目录聚合，避免掩盖根目录散落的 `.bak`/`.log`。
- **两阶段判重（不卡大盘）**：先按文件大小分组；大文件先算头尾 8 KiB 指纹（≤16 KiB 文件直算一次全量哈希），仅对头尾碰撞的候选算流式全量 SHA-256；自动跳过 0 字节占位文件。
- **隔离输出检查**：当指定 `--out <dir>` / `outputDir` 时，强制禁止把 `inventory-summary.json` / `manifest.jsonl` / `secondary-index.json` 写进被扫描的源码树内。
- **按目录聚合，控制 Token**：落在隔离槽位（`tmp/`、`temporary/`、`scratch/`、`working/`、`evidence/`、`cache/`、`private/`）下的文件按最外层隔离目录聚合到 `aggregatedIsolatedDirs`（`filesCount`、`totalBytes`）；`logs/` / `logs.pre-*` 聚合到 `aggregatedLogDirs`；`samples` 只保留散落的 `.bak` / `.log`。`tempScriptCandidates.topDirectories` 按目录给出临时脚本数量、过期数与缺三行头数。
- **构建产物与真实冗余分开统计**：所有副本都位于 `obj/`、`out/`、`release/`、`publish/` 或 `bin/Release|Debug` 下的重复簇标为 `buildArtifactOnly`，计入 `duplicates.buildArtifacts`，不进入 `topClusters`；`reviewReclaimableBytes` 只统计需要人工审阅的重复。单独的 `bin/` 不算构建产物（很多仓库把源码入口放在这里）。
- **`test-` 命名收紧**：`test-*` / `test_*` 脚本只有在扫描根目录直接散落或位于隔离槽位时才算临时脚本。
- **截断可见**：结果的 `coverage` 字段给出停止原因（`max_entries` / `max_depth`），以及扫描根下一级目录的完成、部分、未访问、受深度限制数量和清单（`partialDirs`、`notVisitedDirs`），方便按子目录补扫。

---

## 2. CLI 与 MCP 标准用法

```bash
# 对指定工作区扫盘并输出高压缩 JSON（仅供 AI/人审阅）
node bin/wsg-scan.mjs --root /srv/governance/managed-docs --json

# 同时生成合规 inventory-summary.json 与 secondary-index.json 到独立隔离目录
node bin/wsg-scan.mjs \
  --root /srv/governance/managed-docs \
  --out /var/lib/wsg-index/run-1 \
  --large-file-kb 1024 \
  --stale-days 7 \
  --json
```

生成出来的产物可直接喂给下游工具（零格式断层）：
```bash
node bin/wsg-validate.mjs --kind inventory /var/lib/wsg-index/run-1/inventory-summary.json
node bin/wsg-find.mjs report --summary /var/lib/wsg-index/run-1/inventory-summary.json --index /var/lib/wsg-index/run-1/secondary-index.json
```

---

## 3. AI-First 协同标准剧本

1. **只读扫盘**：Agent 调用 `wsg_scan` 获取压缩聚合摘要（`totals`、`byDirectory`、`byExtension`、`duplicates.topClusters`、`largeFiles`、`tempScriptCandidates` 与 4 类 `smells`）。
2. **分组提议**：按「重复文件清理候选 / 临时脚本 `Discard|Archive|Promote` 分诊 / 目录异味与 `project_groups` 关联」分组，附带完整路径与可释放字节给用户。
3. **一句话拍板**：用户确认具体保留/归档/迁移项。
4. **有界执行与回滚句柄**：走 `wsg-tidy`（`plan` → `apply`）或 `wsg_managed_write_batch` 落地，并回报变更前后路径对照与可回滚 `manifestPath`。
