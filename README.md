[English](README.md) | [简体中文](README.zh-CN.md)

# Computer File Governance

A cross-agent file governance, information sharing, and unified indexing framework for computers and servers used collaboratively by humans and multiple AI agents. It defines machine-wide directory responsibilities, five-axis classification, naming, lifecycle, privacy boundaries, and artifact placement—ensuring moves, renames, archives, and deletions always require authorization, dry-run planning, verification, and rollback.

## Quick Start (Beginners & AI Setup)

- **New here / Non-technical user?** Start with [Beginner & AI Collaboration Quickstart](docs/quickstart.md) ([简体中文](docs/quickstart.zh-CN.md)) — plain-language guide covering the browser UI (`cfg-ui`), AI wiring (`SKILL.md` + `cfg-mcp`), and how AI coaches users.
- **Visual Browser UI (Zero AI)**: [Local Human Console Guide](docs/human-gui.en.md) ([中文](docs/human-gui.md)) — built-in **English / 简体中文** switcher, index browser, `REVIEW_ONLY` duplicate review, `plan_sha256` approval, and one-click rollback.
- **Connect to AI via MCP**: [Generic stdio MCP Server Guide](docs/mcp-server.en.md) ([中文](docs/mcp-server.md)) — connect Codex, Claude Code, OpenCode, Gemini CLI, Antigravity, Pi, etc. with bounded lock/backup/rollback protection.
- **GitHub Pre-Push Check**: [Repository Preflight Guide](docs/repo-preflight.md) ([中文](docs/repo-preflight.zh-CN.md)) — run `cfg-validate --repo <path>` or MCP `cfg_repo_preflight` before committing/pushing any project repository.
- **Agent Rule Entry & Coaching**: [`SKILL.md`](SKILL.md) ([中文版](SKILL.zh-CN.md)) and [First-Use Onboarding](docs/agent-onboarding.en.md) ([中文](docs/agent-onboarding.md)).

## Core Components

- **Agent Skill & Docs**: [`SKILL.md`](SKILL.md), maturity criteria (`docs/maturity-criteria.md`), implementation plan (`docs/implementation-plan.md`), naming & classification (`docs/naming-and-classification.md`), governance model (`docs/governance-model.md`), artifact lifecycle (`docs/artifact-lifecycle.md`), non-plaintext vault credentials (`docs/credential-use.md`), supervisor orchestration (`docs/supervisor-orchestration-design.md`), stdio MCP server guide (`docs/mcp-server.md`), and zero-AI local human GUI guide (`docs/human-gui.md`).
- **Platform Profiles & Adapters**: `profiles/windows.md`, `profiles/linux-server.md`, `scenarios/downloads.md`, and `adapters/README.md`.
- **Schemas & Validators**: JSON Schemas under `schemas/`, read-only validator & cross-repo GitHub preflight CLI (`bin/cfg-validate.mjs` with `--repo <path>`), vault contract validator (`lib/credential-contract.mjs`), inventory search & rebuildable secondary index (`bin/cfg-find.mjs`), duplicate-cluster analyzer (`bin/cfg-duplicates.mjs`), incremental snapshot refresh (`lib/incremental-refresh.mjs`), dry-run classifier (`bin/cfg-suggest.mjs`), bounded transactional executor (`bin/cfg-tidy.mjs` with `plan` / `apply` / `rollback` and per-file SHA-256 verification), stdio MCP adapter (`bin/cfg-mcp.mjs` exposing `cfg_find`, `cfg_duplicates`, `cfg_suggest`, `cfg_validate`, `cfg_managed_lookup`, `cfg_repo_preflight`, `cfg_managed_write`, and `cfg_managed_write_batch`), and zero-AI local human console (`bin/cfg-ui.mjs`).
- **Governance & Audit**: `CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md`, `NOTICE.md`, and `docs/dependency-audit.md` (runtime dependencies strictly limited to `ajv` and `ajv-formats`).

## Testing

```bash
npm test
npm pack --dry-run
```

## Governance & Compliance

- [NOTICE.md](./NOTICE.md) — Original authorship, public references & non-affiliation notice
- [CONTRIBUTING.md](./CONTRIBUTING.md) — Contribution & bilingual documentation guidelines
- [SECURITY.md](./SECURITY.md) — Security policy & issue reporting
- [CHANGELOG.md](./CHANGELOG.md) — Version history
- [LICENSE](./LICENSE) — GNU AGPLv3
