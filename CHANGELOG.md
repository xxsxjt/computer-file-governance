# Changelog

All notable changes to the public framework are recorded here. Local inventories, session content, transaction evidence, credentials, and machine paths are never recorded here.

## 0.8.2

- **Scanner precision (`lib/scanner.mjs`)**:
  - Aggregated files inside isolated slots per outermost isolated directory (`aggregatedIsolatedDirs`, `aggregatedIsolatedDirCount`, `aggregatedIsolatedFilesCount`) in `artifact_boundary_leak`; `samples` now lists only scattered `.bak` / `.log` files.
  - Marked duplicate clusters whose every copy sits under `obj/`, `out/`, `release/`, `publish/`, or `bin/Release|Debug` as `buildArtifactOnly`, reported them under `duplicates.buildArtifacts`, kept them out of `topClusters`, and added `reviewClusterCount` / `reviewReclaimableBytes` (`totalReclaimableBytes` keeps its previous all-cluster meaning).
  - Narrowed the `test-*` / `test_*` temp-script rule to files loose at the scan root or inside isolated slots, and added per-directory `tempScriptCandidates.topDirectories`.
  - Added a top-level `coverage` report (stop reasons, per top-level sub-directory complete / partial / not-visited / depth-limited counts and lists) so truncated scans state exactly what was not covered.

## 0.8.1

- **Scanner Signal-to-Noise Tightening (`lib/scanner.mjs`)**:
  - Added `.gradle` and `.cache` to `DEFAULT_EXCLUDE_DIRS` to prevent build/language caches from inflating duplicate clusters or hitting bounded entry limits.
  - Excluded unit-test scripts inside `test/`, `tests/`, `__tests__/`, and `spec/` directories (outside isolated temp/scratch folders) from `tempScriptCandidates`.
  - Aggregated `.log` files inside dedicated `logs/` and `logs.pre-*` directories per folder (`aggregatedLogDirs`, `uncollapsedCount`, `aggregatedLogDirCount`, `aggregatedLogFilesCount`) in `artifact_boundary_leak` so scattered root `.bak`/`.log` leaks remain clearly visible in `samples`.
- **Policy-Driven Scan Excludes (`lib/policy.mjs`, `lib/mcp-server.mjs`)**: Added `scanner.exclude_dirs` to `DEFAULT_GOVERNANCE_POLICY` and the `wsg_get_policy` schema enum so host-specific build/artifact directories can be excluded cleanly via external `wsg-preferences.json`.

## 0.8.0

- **Universal Agent Governance Modules & Host Trigger Snippets**: Added [`docs/agent-governance-rules.md`](docs/agent-governance-rules.md) ([English](docs/agent-governance-rules.en.md)), expanded [`docs/artifact-lifecycle.md`](docs/artifact-lifecycle.md) and [`SKILL.md`](SKILL.md) / [`SKILL.zh-CN.md`](SKILL.zh-CN.md), and published compact resident trigger templates under `adapters/examples/host-triggers/` (`AGENTS-snippet.md`, `AGENTS-snippet.zh-CN.md`) covering six modules: workspace topology & `project_groups` linking, proactive smell detection vs confirmed execution, full path & rollback delivery, temporary script isolation / 3-line header / 3-tier triage (`Discard` / `Archive` / `Promote`), `<= 2`-line correction-reflection routing, and upstream-friendly customization order.
- **External Soft-Override Policy Engine (`lib/policy.mjs`, `wsg_get_policy`)**: Added built-in defaults (`DEFAULT_GOVERNANCE_POLICY`), prototype-safe deep merging (`resolveEffectivePolicy`), and `--preferences` / `WSG_PREFERENCES_FILE` / `preferences_file` injection, exposed as the 9th MCP tool `wsg_get_policy`.
- **AI-First Bounded Workspace Scanner (`lib/scanner.mjs`, `bin/wsg-scan.mjs`, `wsg_scan`)**: Added zero-dependency read-only scanner enforcing non-traversal of symlinks/junctions and default excludes, fast two-phase deduplication (size + 8 KiB head/tail + streaming SHA-256), token-capped aggregate summaries (`totals`, `byDirectory`, `byExtension`, duplicate `topClusters`, `largeFiles`, `tempScriptCandidates`, and 4 smells), and optional isolated emission of schema-valid `inventory-summary.json`, `manifest.jsonl`, and `secondary-index.json`, exposed as the 10th MCP tool `wsg_scan` (`docs/scanner.md`, `docs/scanner.en.md`).

## 0.7.0

- **Breaking rename (`workspace-governance` / `wsg-*`)**: Renamed the public repository and npm package from `computer-file-governance` to `workspace-governance` to reflect its universal scope across project code/artifact isolation, GitHub pre-push safety, AI MCP guardrails, and reversible file operations.
  - CLI entrypoints & binaries renamed cleanly with zero legacy `cfg-*` shims: `wsg-find`, `wsg-duplicates`, `wsg-suggest`, `wsg-validate`, `wsg-tidy`, `wsg-mcp`, and `wsg-ui` (`bin/wsg-*.mjs`).
  - MCP server renamed to `workspace-governance-mcp`; all 8 tools renamed to `wsg_find`, `wsg_duplicates`, `wsg_suggest`, `wsg_validate`, `wsg_managed_lookup`, `wsg_managed_write`, `wsg_managed_write_batch`, and `wsg_repo_preflight`.
  - Protocol headers, error codes, env vars, schema `$id`s, and default preflight policy renamed cleanly: `X-WSG-UI-Token`, `WSG_E_*`, `WSG_*`, `https://example.invalid/workspace-governance/*-v1.json`, `SKILL.md` (`name: workspace-governance`), and auto-discovered `.wsg-preflight.json`.
  - Overhauled `README.md` and `README.zh-CN.md` into a symmetric, quickstart-first layout.
- Added cross-repository Git pre-push safety check (`lib/repo-preflight.mjs`, `wsg-validate --repo`, and MCP tool `wsg_repo_preflight`) covering Git boundary awareness (`tracked` / `staged` / `all`), strict/private leak scanning, artifact isolation & binary/oversize gates, and non-blocking `.gitignore` gap warnings.

## 0.6.0

- Added zero-AI local human GUI (`bin/cfg-ui.mjs`, `lib/ui-server.mjs`, `lib/ui-assets.mjs`, `docs/human-gui.md`, `docs/human-gui.en.md`) bound strictly to `127.0.0.1` with strict CSP (`script-src 'self'`, `frame-ancestors 'none'`, no `unsafe-inline`), fragment `#token=...` session authentication (`X-CFG-UI-Token` + `Host` + `Origin` checks on `/api/*`), live **English / 简体中文** toggle (forwarding `lang` to `summarizeResult()`), clean wrapping for 64-char digests/paths, and three core views: unified index browser, duplicate/classification review, and bounded `cfg-tidy` plan/apply (`plan_sha256` + `ui_confirmation`) + one-click rollback.
- Fixed `buildDuplicateClusters` (`lib/duplicate-clusters.mjs`) to resolve `path` and `rootId:relativePath` references when scanning JSONL inventory manifests that omit `item_ref`.
- Added `managedWriteBatch` (`lib/managed-write.mjs`) and MCP tool `cfg_managed_write_batch` (`lib/mcp-server.mjs`) for multi-file atomic transactions with duplicate-target rejection, lexicographical sorted lock acquisition, full preflight/backup staging before disk writes, single `post_write_check_cmd` verification, and whole-batch atomic rollback (restoring modified files from SHA-256 backups and removing newly created files).
- Added optional `normalize_lf` / `normalizeLf` flag (default `false`) to `managedWrite`, `managedWriteBatch`, `cfg_managed_write`, and `cfg_managed_write_batch` so legacy CRLF files can be normalized cleanly to LF during `replace` without triggering `crlf_forbidden`.
- Added beginner-friendly bilingual guides (`docs/quickstart.md`, `docs/quickstart.zh-CN.md`), `SKILL.zh-CN.md`, human-coaching rules in `SKILL.md` (`Coaching non-technical users`), and English companions for core operator/onboarding guides (`docs/mcp-server.en.md`, `docs/human-gui.en.md`, `docs/user-guide.en.md`, `docs/agent-onboarding.en.md`).

## 0.5.0

- Added generic stdio MCP server (`bin/cfg-mcp.mjs`, `lib/mcp-server.mjs`), managed write/lookup core (`lib/managed-write.mjs`), and `docs/mcp-server.md` with caller-injected `authorized_roots`, lock/backup directories, and optional `post_write_check_cmd`; exposes `cfg_find`, `cfg_duplicates`, `cfg_suggest`, `cfg_validate`, `cfg_managed_lookup`, and closed-loop `cfg_managed_write` (containment/link check, exclusive file lock, leak/BOM/LF preflight, SHA-256 backup manifest, atomic replace, and automatic rollback on post-write check failure).
- Added bilingual root documentation (`README.md` in English, `README.zh-CN.md` in Simplified Chinese), `NOTICE.md`, and updated package publish allowlist & bilingual maturity assertions.
- **Breaking (cfg-tidy / `runTransaction` / `rollbackTransaction`):** plan and apply now require caller-declared evidence roots (`--evidence-root` or `CFG_EVIDENCE_ROOT`; `options.evidenceRoots`). Apply requires a caller-supplied approval record (`--approval`; `options.approval`) whose `plan_sha256` equals the digest printed by plan; the manifest records that approval instead of a hard-coded method. Rollback requires the authorized roots and evidence roots to be declared again (`--root`, `--evidence-root`; `options.authorizedRoots`, `options.evidenceRoots`) and returns `{ ok: false, status, reason }` for refusals instead of throwing.
- **Breaking (transaction states):** an apply that stops before changing any file now ends with status `failed` instead of `outcome_unknown`. Rolling back a `staged`, `outcome_unknown`, or `failed` manifest no longer writes `<transaction_id>.recovery.json` or returns `recoveryPath`; progress is recorded in the manifest, which is closed as `rolled_back` (or `failed` when nothing was changed) once every item is settled.
- Hardened the reference executor's apply path: unknown or mixed operations, relative paths, and repeated paths (duplicate sources or destinations, an item whose source equals its destination, a path used by two items) are rejected before any write. The evidence directory must sit inside a declared evidence root, must not contain or sit inside an authorized root, and must not traverse a link, including an existing `<evidence_dir>/backups` link. Plan and apply both reject an evidence directory whose manifest reference would fail the schema. Apply writes a schema-valid `staged` manifest before its first change and marks each item before touching it, so a killed or crashed run can still be rolled back; manifests are created exclusively and later replaced atomically. Backups are verified before the source is touched, and copy and move never replace an existing target.
- Hardened rollback: it re-validates manifest location, schema, transaction id, file name, and every path; checks all items of a verified manifest before changing any; restores by operation type; never overwrites a recreated source; skips items that were never written or are already restored; and removes a file only after confirming that a verified copy of the same content still exists. Copy rollback keeps the copy when the source is gone, when no verified backup exists, or when source and destination are the same file.
- Path containment now treats a child named like `..evidence` as inside its root; link-chain checks and item preflight treat `ENOTDIR` like a missing path instead of throwing.
- Transaction manifest schema: optional `approval.plan_sha256` and `approval.evidence_ref`. They are absent from manifests written earlier; validators built from earlier copies of the schema reject manifests that carry them.
- Public-boundary scanning now also flags email addresses, IPv4 addresses outside documentation ranges, mainland China mobile and resident ID numbers, private key blocks, common token formats, JWTs, and URLs with embedded credentials; reported snippets are redacted.
- Packaging: ajv and ajv-formats are runtime `dependencies` because the validator, executor, and credential contract import them; CI runs `npm ci` before the checks; a test rejects runtime imports of undeclared packages.
- The secondary-index CLI test no longer depends on the calendar date.
- Defined the distinction between advisory coordination claims, expiring leases, and enforced mutual exclusion; documented stale-state limits, atomic conflict checks, owner-checked release, fail-closed behavior, and required concurrency tests without claiming host deployment.
- Clarified that the project is a whole-machine file-governance, shared-information, and unified-index framework rather than an unconditional background auto-organizer or a single Agent Skill.
- Added architecture and Agent artifact lifecycle contracts for indexes, workspaces, deliverables, evidence, rollback material, caches, manifests, and private indexes.
- Clarified that vault-backed credential use is a host adapter contract; the public package does not include a vault, plaintext credential, or fictional credential CLI.
- Reframed the bounded transaction executor as an optional, authorized reference path and kept real manifests, inventories, evidence, and machine data outside GitHub.
- Added the versioned task-handoff-v1 contract, semantic handoff validation for artifact relationships and completion state, synthetic workspace-host isolation example, and regression tests for artifact slots and Git/public-boundary separation.
- Added the versioned vault-adapter-v1 request/response/audit/lifecycle contract, stable credential error classes, synthetic boundary-leak tests, safe audit projection, retry/idempotency rules, and rotation/revocation records. No vault, network client, or plaintext credential is included.
- Added inventory-summary-v1 input validation, explicit authorization/coverage/freshness fields, JSONL and gzip JSONL handling, and equivalent linear/secondary path-substring search with explainable old-path, hold, and tombstone hits.

## 0.4.0

- Added maturity criteria, naming/classification criteria, authority/freshness/lifecycle rules, stable schema identifiers, and a stepwise implementation contract.
- Added a bounded transaction executor with dry-run, backup, per-file SHA-256 verification, rollback, and conservative partial-failure recovery.
- Added a rebuildable secondary index with freshness checks, stale fallback, a synthetic benchmark, review-only duplicate clusters, and dry-run classification suggestions.
- Added incremental snapshot refresh with tombstones and reversible pointer switching, a normal-user guide, error catalog, result summaries, and third-party coexistence examples.
- Kept `HANDOFF.md`, `private/`, `tests/`, local inventories, manifests, logs, sessions, and credentials outside the npm publish allowlist and Git.

## 0.3.0

- Added metadata inventory search, dry-run plans, bounded transactions, hash verification, and rollback.

## 0.2.0

- Established the single-source Skill, platform profiles, Downloads scenario, schemas, and the public/private framework boundary.
