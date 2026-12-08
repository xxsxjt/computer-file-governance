[English](scanner.en.md) | [简体中文](scanner.md)

# AI-First Safe Bounded Scanner (`wsg-scan` / `wsg_scan`)

This guide covers [`lib/scanner.mjs`](../lib/scanner.mjs), [`bin/wsg-scan.mjs`](../bin/wsg-scan.mjs), and the read-only MCP tool `wsg_scan`. It gives AI agents a fast, context-budget-safe overview of authorized folders without ever traversing symlinks/junctions or mutating files.

---

## 1. Safety & Performance Design

- **Strict containment & link safety**: Scans only explicit target roots (and checks `authorized_roots` in MCP mode); symlinks and junctions are skipped cleanly (`symlinkOrJunctionSkipped`), never followed.
- **Built-in exclusions & high-SNR rules**: Skips `.git`, `.gradle`, `.cache`, `node_modules`, `.pnpm-store`, `.venv`, `venv`, `__pycache__`, `.next`, `dist`, `build`, `target`, `$RECYCLE.BIN`, `System Volume Information`, and `.Trash` by default, extensible via `--exclude`, `--config`, or `scanner.exclude_dirs` in external preferences; excludes unit-test files inside `test/`, `tests/`, `__tests__/`, `spec/` from `tempScriptCandidates`, and aggregates `.log` files under `logs/` / `logs.pre-*` per directory so root `.bak`/`.log` leaks stay visible in `samples`.
- **Two-phase hashing**: Groups non-empty files by byte size first, computes head+tail 8 KiB fingerprints for multi-file candidates (>16 KiB), and only runs full streaming SHA-256 on surviving matches.
- **Isolated index emission (`--out` / `outputDir`)**: Refuses to write inside scanned roots; emits schema-valid `inventory-summary.json`, `manifest.jsonl`, and `secondary-index.json` ready for `wsg-validate`, `wsg-find`, `wsg-duplicates`, and `wsg-ui`.
- **Directory-level aggregation**: Files inside isolated slots (`tmp/`, `temporary/`, `scratch/`, `working/`, `evidence/`, `cache/`, `private/`) are grouped by their outermost isolated directory in `aggregatedIsolatedDirs`; `logs/` / `logs.pre-*` go to `aggregatedLogDirs`; `samples` keeps only scattered `.bak` / `.log` files. `tempScriptCandidates.topDirectories` groups temp scripts per directory with stale/unannotated counts.
- **Build artifacts vs real redundancy**: Duplicate clusters whose every copy sits under `obj/`, `out/`, `release/`, `publish/`, or `bin/Release|Debug` are marked `buildArtifactOnly`, reported under `duplicates.buildArtifacts`, and kept out of `topClusters`; `reviewReclaimableBytes` counts only duplicates that need human review. A bare `bin/` is not treated as build output.
- **Narrower `test-` rule**: `test-*` / `test_*` scripts count as temp scripts only when loose at the scan root or inside an isolated slot.
- **Visible truncation**: The `coverage` field reports stop reasons (`max_entries` / `max_depth`) plus complete / partial / not-visited / depth-limited counts and lists (`partialDirs`, `notVisitedDirs`) for the scan root's direct sub-directories, so agents can re-scan exactly what was missed.

---

## 2. Quick CLI Usage

```bash
node bin/wsg-scan.mjs --root /srv/governance/managed-docs --json

node bin/wsg-scan.mjs \
  --root /srv/governance/managed-docs \
  --out /var/lib/wsg-index/run-1 \
  --large-file-kb 1024 \
  --stale-days 7 \
  --json
```

---

## 3. Standard AI Execution Playbook

1. Call read-only `wsg_scan` to get a capped, token-safe aggregate summary (`totals`, `byDirectory`, `byExtension`, `duplicates.topClusters`, `largeFiles`, `tempScriptCandidates`, `smells`).
2. Group proposals clearly for the human (duplicates `REVIEW_ONLY`, `temp_scripts` `Discard`/`Archive`/`Promote`, and topology/boundary smells with full paths).
3. Wait for one concise confirmation from the user.
4. Execute via `wsg-tidy` (`plan` -> `apply`) or `wsg_managed_write_batch` and return full before/after paths plus the exact rollback handle.
