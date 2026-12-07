[English](user-guide.en.md) | [简体中文](user-guide.md)

# User Operations Guide

> Want a plain-language visual walkthrough first? See [Beginner & AI Collaboration Quickstart](quickstart.md) or the [Zero-AI Local Human Console](human-gui.en.md).

This page boils low-level CLI commands down to three everyday questions: **Where is a file?**, **Is a change safe?**, and **How do I undo a mistake?**. All paths come from your own local manifests; the framework never hardcodes machine paths or requires everyday users to memorize JSON schemas.

## Search (Read-Only)

```bash
node bin/cfg-find.mjs <keyword> --summary <local-summary.json> [--index <local-index.json>] [--json]
```

Output shows matching path, `root`, `kind`, `bytes`, `mtime` (explicitly empty if absent), plus search `mode` and index `freshness`. Stale indexes automatically fall back to linear scan and list `staleReasons`.

## Preview & Classification Hints (Read-Only)

Both commands are strictly read-only. `cfg-suggest` always returns `DRY_RUN_SUGGESTION_ONLY` and `cfg-duplicates` always returns `REVIEW_ONLY`; neither moves, overwrites, or deletes files.

```bash
node bin/cfg-suggest.mjs <candidates.json> --json
node bin/cfg-duplicates.mjs <index-records.json> --json
```

## Undo / Rollback

Keep the `manifestPath` printed when a bounded transaction runs, then undo with the same authorized root and evidence root:

```bash
node bin/cfg-tidy.mjs rollback <manifestPath> --root <authorized-root> --evidence-root <evidence-root>
```

Rollback never trusts a manifest blindly: the manifest must sit inside `--evidence-root`, pass JSON Schema validation, match `<transaction_id>.manifest.json`, and every source/destination must sit inside `--root` without symlinks/junctions. On any conflict (e.g. a new file appeared at source or target contents changed), rollback rejects cleanly without partial damage.

Check the manifest `status`:
- `verified`: Apply finished cleanly; run rollback above if you want to undo.
- `staged`: Apply is still running or was interrupted. Confirm no apply process is active, then run rollback.
- `outcome_unknown`: Apply stopped mid-way and auto-restored what it could. Inspect real disk state first, then roll back remaining items.
- `failed`: Stopped before touching any governed file; nothing to undo.
- `rolled_back`: Already undone; running again is a safe no-op.

## Error Codes

| Code | Meaning | Next Step |
| --- | --- | --- |
| `CFG_E_AUTH_SCOPE` | Insufficient authorization scope | Stop and add explicit scope |
| `CFG_E_PATH_CONTAINMENT` | Path outside authorized root | Re-plan inside `--root` / `authorized_roots` |
| `CFG_E_LINK_OR_MOUNT` | Symlink, junction, or mount boundary | Keep `hold`, inspect boundary separately |
| `CFG_E_TARGET_CONFLICT` | Destination already exists | Never overwrite; pick a new destination or keep `hold` |
| `CFG_E_STALE_INDEX` | Index snapshot is stale | Rebuild index; do not treat stale results as live disk truth |
| `CFG_E_PARTIAL_UNKNOWN` | Partial outcome unknown | Verify real filesystem state, then roll back via manifest |
| `CFG_E_SCHEMA_ONLY` | Schema-valid only | Check runtime preflight and actual evidence |
| `CFG_E_REVIEW_ONLY` | Review candidate only | Human reviewer decides before separate authorization |

Developers can use `describeError(code)` and `summarizeResult(result, { language: "en" | "zh" })` in [`lib/user-report.mjs`](../lib/user-report.mjs) for human-readable summaries.
