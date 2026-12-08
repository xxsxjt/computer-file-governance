[English](README.md) | [简体中文](README.zh-CN.md)

# Workspace Governance

**A universal workspace, project artifact isolation, GitHub pre-push safety, and reversible file-governance standard + zero-bloat toolchain for humans and AI agents.**

It is **more than a desktop file organizer or single Agent Skill**: whether you run a local workstation, a multi-agent coding project, or a cloud workspace, `workspace-governance` separates clean source/deliverables from scratch, evidence, backups, and private indexes—and refuses unapproved overwrites or secret leaks.

---

## 4 Accidents It Prevents

1. **Workspace & Code Pollution** — Explicitly separates `project/source` and `deliverables` from `temporary/`, `working/`, `evidence/`, `private/`, `cache/`, and `.manifest.json` ([Artifact Lifecycle](docs/artifact-lifecycle.md)).
2. **Accidental Secret / Path Pushes to GitHub** — `wsg-validate --repo .` (or MCP `wsg_repo_preflight`) scans `tracked` / `staged` files before commit or push for credentials, private keys, real machine paths, private IPs, binary bloat, and untracked-isolation leaks ([Repo Preflight](docs/repo-preflight.md)).
3. **Unsafe AI Edits & Multi-File Races** — `wsg-mcp` exposes 6 read-only tools plus atomic `wsg_managed_write` / `wsg_managed_write_batch` with lexicographical locks, strict leak/LF gates, SHA-256 backups, and automatic rollback when post-write checks fail ([MCP Guide](docs/mcp-server.en.md)).
4. **Irreversible Manual Moves** — `wsg-ui` launches a strictly loopback (`127.0.0.1`), zero-AI, EN/中文 browser console where humans search snapshot indexes, inspect `REVIEW_ONLY` duplicates, approve `plan_sha256` dry-runs, and click **Rollback** ([Human GUI Guide](docs/human-gui.en.md)).

---

## 30-Second Quick Start

```bash
# 1. Preflight any Git repository before pushing to GitHub
node bin/wsg-validate.mjs --repo /path/to/your-project --scope tracked --profile public

# 2. Launch the zero-AI local browser console (127.0.0.1, English / 简体中文)
node bin/wsg-ui.mjs \
  --root /srv/governance/managed-docs \
  --evidence-root /var/lib/wsg-evidence \
  --evidence-dir /var/lib/wsg-evidence/ui-runs

# 3. Run the verification suite
npm test && npm pack --dry-run
```

Want to wire this into your AI client cleanly? Point it to [`SKILL.md`](SKILL.md) (single-source rule pointer) or attach [`bin/wsg-mcp.mjs`](docs/mcp-server.en.md) (`workspace-governance-mcp`).

---

## Tooling Matrix

| Tool / Entry | Interface | Purpose | Guide |
| --- | --- | --- | --- |
| `wsg-validate` | CLI | JSON Schema checks + `--repo` GitHub preflight (`tracked`/`staged`/`all`) | [Repo Preflight](docs/repo-preflight.md) |
| `wsg-mcp` | stdio MCP | 8 read-only tools (incl. `wsg_scan`, `wsg_get_policy`, `wsg_repo_preflight`) + atomic `wsg_managed_write*` | [MCP Server](docs/mcp-server.en.md) |
| `wsg-scan` | CLI | AI-first bounded scanner with two-phase dedup, smell report & isolated index output | [Scanner Guide](docs/scanner.en.md) |
| `wsg-ui` | Browser (`127.0.0.1`) | Zero-AI human console with index search, `REVIEW_ONLY` duplicates, approval & rollback | [Human GUI](docs/human-gui.en.md) |
| `wsg-find` | CLI | Normalized path search over inventory JSONL / rebuildable secondary index | [User Guide](docs/user-guide.en.md) |
| `wsg-duplicates` | CLI | Deterministic digest clustering (`REVIEW_ONLY`, never auto-deletes) | [User Guide](docs/user-guide.en.md) |
| `wsg-suggest` | CLI | Dry-run five-axis classification hints (`role` / `privacy` / `lifecycle`) | [Classification](docs/naming-and-classification.md) |
| `wsg-tidy` | CLI | Bounded `plan` (`plan_sha256`) / `apply` / `rollback` executor | [Governance Model](docs/governance-model.md) |

---

## Documentation by Role

- **Beginners & Everyday Users**: [Beginner & AI Collaboration Quickstart](docs/quickstart.md) ([简体中文](docs/quickstart.zh-CN.md)) · [User Operations Guide](docs/user-guide.en.md) ([中文](docs/user-guide.md))
- **Developers & CI Maintainers**: [Repo Preflight & Git Hooks](docs/repo-preflight.md) · [Architecture & Public/Private Boundary](docs/architecture.md) · [Artifact Lifecycle](docs/artifact-lifecycle.md) · [Dependency Audit](docs/dependency-audit.md) · [Enterprise Controls](docs/enterprise-controls.md)
- **AI Agents & Orchestrators**: [`SKILL.md`](SKILL.md) ([简体中文](SKILL.zh-CN.md)) · [Universal Agent Governance Modules](docs/agent-governance-rules.en.md) ([中文](docs/agent-governance-rules.md)) · [Host Trigger Snippets](adapters/examples/host-triggers/AGENTS-snippet.md) · [First-Use Onboarding](docs/agent-onboarding.en.md) ([中文](docs/agent-onboarding.md)) · [MCP Guide](docs/mcp-server.en.md) · [Vault Credentials](docs/credential-use.md) · [Platform Profiles (`windows` / `linux-server` / `downloads`)](profiles/windows.md)

## Governance & History

- [CHANGELOG.md](./CHANGELOG.md) — Release history and breaking-change records
- [CONTRIBUTING.md](./CONTRIBUTING.md) · [SECURITY.md](./SECURITY.md) · [NOTICE.md](./NOTICE.md) · [LICENSE](./LICENSE) (GNU AGPLv3)

> *Note: Formerly published under the repository name `xxsxjt/computer-file-governance` (through `v0.6.0`). Existing historical Git tags and changelog entries preserve that historical name for provenance.*
