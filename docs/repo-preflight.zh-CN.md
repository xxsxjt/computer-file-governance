[English](repo-preflight.md) | [简体中文](repo-preflight.zh-CN.md)

# 任意项目上传 GitHub 前一键安检（`wsg-validate --repo`）

`wsg-validate --repo <path>`（核心逻辑在 [`lib/repo-preflight.mjs`](../lib/repo-preflight.mjs)，并同步暴露只读 MCP 工具 `wsg_repo_preflight`）用于在执行 `git commit` 或推送 GitHub 前，对**任意外部项目目录**做只读、零写盘的安全与产物隔离体检。

---

## 1. 四项安检门禁

1. **Git 边界感知（`--scope tracked|staged|all`）**
   - `tracked`（默认）：只扫 `git ls-files` 已跟踪文件，严禁误扫 `.git/` 与已被 `.gitignore` 忽略的 `private/`、`.env` 等本地目录。
   - `staged`：直接读取 Git 暂存区 Blob（`git diff --cached`），可在 `git commit` 前拦截未落盘清理的泄露。
   - `all`：在 Git 仓里扫已跟踪 + 未被 `.gitignore` 忽略的文件；若目标目录还不是 Git 仓，默认给出明确提示（`not_a_git_repository`），显式传入 `--scope all` 或 `--allow-non-git` 时可降级扫描目录文件（自动跳过 `.git/` 与 `node_modules/`）。
2. **泄密与本机路径扫描（`--profile public|private`）**
   - `public`（默认，推公开 GitHub 用）：严扫密钥、私钥块、JWT、带账密 URL、本机绝对路径（Windows 盘符与 POSIX 用户目录）、私网/CGNAT IP、邮箱、手机号/身份证及未发布草案标记（命中片段一律脱敏）。
   - `private`（私有仓用）：允许记录本机路径和内网 IP，但**依然拦截密钥、私钥、JWT 与带账密 URL**。
3. **产物越界与膨胀拦截（`--max-file-kb <n>`，默认 `500`）**
   - 拦截误入跟踪的隔离槽位：`temporary/`、`working/`、`evidence/`、`private/`、`cache/`、`local-inventory*/`、`local-manifests*/`、`reports/private*/`、`HANDOFF.md`、`*.local.md`、`*.local.json`、`*.bak`、`*.log`、`*.manifest.json` 及 `.env*`（放行 `.env.example` / `.env.sample` / `.env.template`）。
   - 拦截常见非源码二进制后缀（`.jar`、`.zip`、`.mp4`、`.bundle`、`.exe` 等）和超限大文件；可通过 `--config` 配置文件精确豁免合法路径或后缀。
4. **`.gitignore` 覆盖提示（非阻塞 warning）**
   - 检查目标仓是否缺少 `.gitignore` 或缺失 `.env`、`private/`、`temporary/`、`working/`、`evidence/`、`cache/`、`*.log` 规则，输出缺口建议清单，绝不擅自改动目标仓库。

---

## 2. 常用 CLI 命令

```bash
# 推公开 GitHub 前全面体检（默认 tracked + public + 500KiB）
node bin/wsg-validate.mjs --repo /path/to/your-project

# 提交前只检查暂存区（git add 后、git commit 前）
node bin/wsg-validate.mjs --repo /path/to/your-project --scope staged

# 检查私有仓（放行本机路径，依然严拦密钥）
node bin/wsg-validate.mjs --repo /path/to/private-repo --profile private

# 指定豁免策略并输出 JSON
node bin/wsg-validate.mjs --repo /path/to/your-project --config /path/to/preflight-policy.json --json
```

### 可选项目策略文件（`.wsg-preflight.json`）

在仓库根目录放置 `.wsg-preflight.json` 时会自动加载，也可通过 `--config <path>` 手动指定：

```json
{
  "ignore_paths": ["tests/fixtures/**"],
  "allow_extensions": [".png", ".zip"],
  "max_file_kb": 1024
}
```

---

## 3. 直接可用的 Git `pre-push` Hook

放到目标项目的 `.git/hooks/pre-push`（POSIX 系统执行 `chmod +x .git/hooks/pre-push`）：

```sh
#!/bin/sh
set -e
WSG_DIR="/opt/workspace-governance"
exec node "$WSG_DIR/bin/wsg-validate.mjs" --repo . --scope tracked --profile public
```

如果希望在每次 `git commit` 前就拦截暂存区失误，放到 `.git/hooks/pre-commit` 并把 `--scope tracked` 改为 `--scope staged`。

---

## 4. 直接可用的 GitHub Actions 步骤

可放入任意项目 `.github/workflows/preflight.yml`：

```yaml
name: Governance Preflight

on: [push, pull_request]

jobs:
  repo-preflight:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout target repo
        uses: actions/checkout@v4
        with:
          path: target-repo

      - name: Checkout workspace-governance
        uses: actions/checkout@v4
        with:
          repository: xxsxjt/workspace-governance
          path: wsg-tool

      - uses: actions/setup-node@v4
        with:
          node-version: "20"

      - name: Run repository preflight
        run: node wsg-tool/bin/wsg-validate.mjs --repo target-repo --scope tracked --profile public
```

---

## 5. 给 AI 用：MCP 工具 `wsg_repo_preflight`

接入 [`bin/wsg-mcp.mjs`](mcp-server.md) 后，AI 在帮用户执行 `git commit` / `git push` 前可直接调用只读工具 `wsg_repo_preflight`：
- 严格受 `authorized_roots` 边界限制；
- 返回脱敏后的 `{ ok, status, filesScanned, exemptedCount, findings, warnings, summary }`。
