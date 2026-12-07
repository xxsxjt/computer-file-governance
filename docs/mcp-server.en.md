[English](mcp-server.en.md) | [简体中文](mcp-server.md)

# Generic stdio MCP Server Guide (`docs/mcp-server.en.md`)

> New to this framework? See the plain-language [Beginner & AI Collaboration Quickstart](quickstart.md) for copy-paste examples and how AI assistants should coach everyday users.

This guide specifies the stdio JSON-RPC 2.0 MCP server in [`bin/cfg-mcp.mjs`](../bin/cfg-mcp.mjs), its external configuration injection, and its closed-loop managed write protection. It is a thin protocol adapter over [`lib/*`](../lib/mcp-server.mjs) and never hardcodes machine paths, private repositories, or specific knowledge bases.

---

## 1. Architecture Layers

```text
Agent Client (stdio JSON-RPC 2.0)
   │
   ▼
bin/cfg-mcp.mjs  ──▶  lib/mcp-server.mjs (MCP framing & parameter validation)
                           │
                           ├── Read-Only Tools ─▶ lib/secondary-index.mjs / duplicate-clusters.mjs /
                           │                      classification-suggestions.mjs / governance-validator.mjs
                           │
                           └── Bounded Lookup/Write ─▶ lib/managed-write.mjs (containment / sorted locks /
                                                                             leak & LF gates / SHA-256 backup /
                                                                             atomic replace / post-check rollback)
```

---

## 2. MCP Tool Contract (8 Tools)

### 2.1 Read-Only Tools (6)

| Tool | Required Args | Optional Args | Behavior & Boundary |
| --- | --- | --- | --- |
| `cfg_find` | `query` | `summaryPath`, `indexPath`, `root`, `kind`, `limit` | Uses secondary index when fresh; automatically falls back to linear JSONL/gzip scan with `staleReasons` when stale |
| `cfg_duplicates` | — | `records`, `summaryPath`, `includeUnknown` | Groups identical algorithm/digest candidates as `REVIEW_ONLY`; skips `hold`/`retired`/`secret` by default; never moves or deletes |
| `cfg_suggest` | `input` | `note` | Returns dry-run `role`/`privacy`/`lifecycle` hints (`appliesMutation` is always `false`) |
| `cfg_validate` | `payload` | `kind` (`auto`/`index`/`inventory`/`transaction`/`handoff`/`credential`) | Validates JSON Schema and semantic rules; `auto` detects schema kind by primary fields |
| `cfg_managed_lookup` | — | `targetPath`, `query`, `limit`, `maxBytesPerFile` | Strictly contained within `authorized_roots`; rejects symlinks/junctions; reads one file/directory or searches path + text lines |
| `cfg_repo_preflight` | `repoPath` | `scope` (`tracked`/`staged`/`all`), `profile` (`public`/`private`), `maxFileKb`, `configPath`, `allowNonGitFallback` | Read-only pre-commit/pre-push check inside `authorized_roots`: detects secret/path leaks, isolated artifacts, binary bloat, oversized files, and `.gitignore` gaps |

### 2.2 Bounded Write Gateway (2)

| Tool | Required Args | Optional Args | Behavior & Boundary |
| --- | --- | --- | --- |
| `cfg_managed_write` | `targetPath`, `content` | `oldText`, `mode` (`replace`/`overwrite`/`create`), `allowCreate`, `normalize_lf`, `lockTimeoutMs` | Single-file closed-loop atomic write within `authorized_roots`; fails closed or rolls back on any gate failure |
| `cfg_managed_write_batch` | `items` | `normalize_lf`, `lockTimeoutMs` | Multi-file atomic batch write: rejects duplicate targets, acquires locks in canonical lexicographical path order, runs preflight + backups before touching targets, runs `post_write_check_cmd` once at the end, and atomically rolls back the entire batch + releases all locks if anything fails |

- `mode = "replace"` (default when `oldText` is provided): requires target to exist and `oldText` to match **exactly once** (`old_text_not_found` on 0, `old_text_ambiguous` on >1).
- `mode = "overwrite"`: full replacement of an existing file (allows creation only when `allowCreate: true`).
- `mode = "create"`: succeeds only when target does not exist (`destination_exists_conflict` otherwise).
- `normalize_lf` (default `false`): converts legacy CRLF (`\r\n`) to LF (`\n`) prior to `replace`/`overwrite`/`create` gates.

---

## 3. Configuration Injection (CLI, Env, JSON)

Precedence: **CLI flags > Environment variables > `--config` JSON file**.

| JSON Field | Env Var | CLI Flag | Description |
| --- | --- | --- | --- |
| `authorized_roots` | `CFG_AUTHORIZED_ROOTS` | `--root <path>` | Allowed roots for `cfg_managed_lookup` / `cfg_managed_write*` |
| `lock_dir` | `CFG_LOCK_DIR` | `--lock-dir <path>` | Mutex lock directory (keep in runtime state, outside source trees) |
| `backup_dir` | `CFG_BACKUP_DIR` | `--backup-dir <path>` | Pre-edit backups and transaction `manifest.json` storage |
| `inventory_summary` | `CFG_INVENTORY_SUMMARY` | `--summary <path>` | Default `inventory-summary.json` for `cfg_find` / `cfg_duplicates` |
| `secondary_index` | `CFG_SECONDARY_INDEX` | `--index <path>` | Default secondary index JSON path |
| `post_write_check_cmd` | `CFG_POST_WRITE_CHECK_CMD` | `--post-check <cmd>` | Post-write validator command; non-zero exit triggers automatic rollback |
| `post_write_check_cwd` | `CFG_POST_WRITE_CHECK_CWD` | `--post-check-cwd <path>` | Working directory for validator command |
| `post_write_check_timeout_ms` | — | — | Timeout in ms (default `30000`) |
| `leak_profile` | `CFG_LEAK_PROFILE` | `--leak-profile` | `strict` (default), `secrets_only`, or `off` |
| `require_lf` | — | — | Default `true`; rejects UTF-8 BOM, NUL bytes, and CRLF (`\r`) |

### Synthetic Config Example

```json
{
  "authorized_roots": ["/srv/governance/managed-docs"],
  "lock_dir": "/var/lib/cfg-mcp/locks",
  "backup_dir": "/var/lib/cfg-mcp/backups",
  "leak_profile": "strict",
  "require_lf": true,
  "post_write_check_cmd": "node scripts/validate.mjs",
  "post_write_check_cwd": "/srv/governance/managed-docs"
}
```

---

## 4. Client Wiring Examples (Synthetic Paths)

### JSON (`mcpServers`)
```json
{
  "mcpServers": {
    "cfg-governance": {
      "command": "node",
      "args": [
        "/opt/computer-file-governance/bin/cfg-mcp.mjs",
        "--config",
        "/etc/cfg-mcp/workspace.mcp.json"
      ]
    }
  }
}
```

### TOML (`mcp_servers`)
```toml
[mcp_servers.cfg-governance]
command = "node"
args = ["/opt/computer-file-governance/bin/cfg-mcp.mjs", "--config", "/etc/cfg-mcp/workspace.mcp.json"]
```
