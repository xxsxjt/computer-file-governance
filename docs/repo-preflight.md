[English](repo-preflight.md) | [简体中文](repo-preflight.zh-CN.md)

# Repository Pre-Push & GitHub Preflight Check

`cfg-validate --repo <path>` (backed by [`lib/repo-preflight.mjs`](../lib/repo-preflight.mjs) and MCP tool `cfg_repo_preflight`) runs a read-only governance and safety check on any local project repository **before** committing or pushing to GitHub. It never modifies files or `.gitignore`.

---

## 1. What It Checks (4 Gates)

1. **Git Boundary Awareness (`--scope tracked|staged|all`)**
   - `tracked` *(default)*: scans only `git ls-files` tracked files, never scanning `.git/` or properly ignored local folders (such as `private/` or `.env`).
   - `staged`: scans staged index blobs (`git diff --cached`) before `git commit`.
   - `all`: scans tracked + non-ignored files in Git repos, or falls back to walking a non-Git folder (skipping `.git/` and `node_modules/`) when explicitly passed `--scope all` or `--allow-non-git`.
2. **Leak & Local-Path Scanning (`--profile public|private`)**
   - `public` *(default)*: strict boundary check blocking credentials, private keys, JWTs, URLs with passwords, local Windows/POSIX home paths, private/CGNAT IPv4 addresses, emails, and CN phone/ID patterns (matched snippets are always redacted).
   - `private`: allows machine paths and private IPs while still blocking credential tokens, private keys, JWTs, URL credentials, and personal IDs.
3. **Artifact Isolation & Size Bloat Gate (`--max-file-kb <n>`, default `500`)**
   - Flags isolated workspace folders or files if accidentally tracked: `temporary/`, `working/`, `evidence/`, `private/`, `cache/`, `local-inventory*/`, `local-manifests*/`, `reports/private*/`, `HANDOFF.md`, `*.local.md`, `*.local.json`, `*.bak`, `*.log`, `*.manifest.json`, and `.env*` (except `.env.example` / `.env.sample` / `.env.template`).
   - Blocks common non-source binaries (`.jar`, `.zip`, `.mp4`, `.bundle`, `.exe`, etc.) and files above `--max-file-kb` unless explicitly exempted via `--config`.
4. **`.gitignore` Coverage Warning (Non-Blocking)**
   - Warns if `.gitignore` is missing or omits `.env`, `private/`, `temporary/`, `working/`, `evidence/`, `cache/`, or `*.log`, without modifying the target repository.

---

## 2. Quick CLI Usage

```bash
# Public GitHub preflight on tracked files (default)
node bin/cfg-validate.mjs --repo /path/to/your-project

# Check only staged changes right before `git commit`
node bin/cfg-validate.mjs --repo /path/to/your-project --scope staged

# Private repository check (allows local paths, still blocks secrets)
node bin/cfg-validate.mjs --repo /path/to/private-repo --profile private

# Custom policy exemptions + JSON output
node bin/cfg-validate.mjs --repo /path/to/your-project --config /path/to/preflight-policy.json --json
```

### Optional Policy Config (`preflight-policy.json`)

```json
{
  "ignore_paths": ["tests/fixtures/**"],
  "allow_extensions": [".png", ".zip"],
  "max_file_kb": 1024
}
```

---

## 3. Ready-to-Copy Git `pre-push` Hook

Save as `.git/hooks/pre-push` (and run `chmod +x .git/hooks/pre-push` on POSIX):

```sh
#!/bin/sh
set -e
CFG_DIR="/opt/computer-file-governance"
exec node "$CFG_DIR/bin/cfg-validate.mjs" --repo . --scope tracked --profile public
```

Or use `--scope staged` inside `.git/hooks/pre-commit` to block mistakes before a commit is even created.

---

## 4. Ready-to-Copy GitHub Actions Step

Add to `.github/workflows/preflight.yml`:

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

      - name: Checkout computer-file-governance
        uses: actions/checkout@v4
        with:
          repository: xxsxjt/computer-file-governance
          path: cfg-tool

      - uses: actions/setup-node@v4
        with:
          node-version: "20"

      - name: Run repository preflight
        run: node cfg-tool/bin/cfg-validate.mjs --repo target-repo --scope tracked --profile public
```

---

## 5. MCP Tool (`cfg_repo_preflight`) for AI Assistants

When connected via [`bin/cfg-mcp.mjs`](mcp-server.en.md), AI agents can call read-only `cfg_repo_preflight` before `git commit` or `git push`:
- Strictly restricted to `authorized_roots`.
- Returns structured `{ ok, status, filesScanned, exemptedCount, findings, warnings, summary }` with redacted snippets.
