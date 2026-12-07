[English](human-gui.en.md) | [简体中文](human-gui.md)

# Zero-AI Local Human Console (`docs/human-gui.en.md`)

> New to this framework? Read the plain-language [Beginner & AI Collaboration Quickstart](quickstart.md) first.

This document describes the zero-AI local human interface provided by [`bin/wsg-ui.mjs`](../bin/wsg-ui.mjs) and [`lib/ui-server.mjs`](../lib/ui-server.mjs) (0 LLM calls, zero third-party runtime dependencies added, reusing [`lib/*`](../lib/governance-executor.mjs) directly). The web UI includes an interactive **English / 简体中文** toggle in the top bar.

---

## 1. Purpose & Three Core Views

1. **Unified Index Browser (`GET /api/find`)**: Queries authorized local inventory/secondary indexes and explicitly shows `mode`, `freshness`, `staleReasons`, snapshot time, `hold`, `tombstone`, and `explanation`. Never presents a point-in-time snapshot as live disk state.
2. **Duplicate Clusters & Dry-Run Classification Review (`GET /api/duplicates`, `POST /api/suggest`)**: Read-only grouping of matching digests (`REVIEW_ONLY`) and dry-run metadata suggestions. Never moves, overwrites, or deletes files.
3. **Bounded Transaction Approval & One-Click Rollback (`POST /api/tidy/plan`, `POST /api/tidy/apply`, `GET /api/manifests`, `POST /api/tidy/rollback`)**:
   - Step 1 generates a zero-change dry-run preview with `plan_sha256`.
   - Step 2 executes only after human confirmation (`ui_confirmation`) bound to that exact `plan_sha256`.
   - Step B scans valid manifests under `evidence_roots`, lets a human click **Rollback**, and returns readable summaries via [`lib/user-report.mjs`](../lib/user-report.mjs).

---

## 2. Security Controls

- **Loopback-only binding**: Strictly binds `127.0.0.1` (rejects `0.0.0.0` or non-loopback hosts), defaults to ephemeral `--port 0`, and never auto-opens a browser.
- **Static shell & strict CSP**: `/`, `/app.js`, and `/styles.css` embed zero business data and send `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`.
- **Per-process token & DNS-rebinding protection**: Generates a 256-bit random token returned via `#token=...`, strips the URL fragment immediately on load with `history.replaceState`, requires exact `Host` (`127.0.0.1:<port>`) and `X-WSG-UI-Token` (`crypto.timingSafeEqual`) on every `/api/*` request with `Cache-Control: no-store`, and enforces same-origin `Origin` + `application/json` (1 MiB cap) on every `POST`.
- **Filename XSS defense**: Renders all paths, digests, and reports with `createElement` + `textContent` (never `innerHTML`).
- **Fixed boundary**: `authorized_roots` and `evidence_roots` are fixed at startup; HTTP callers cannot widen them.

---

## 3. Starting `wsg-ui` (Synthetic Example)

```bash
node bin/wsg-ui.mjs \
  --root /srv/governance/managed-docs \
  --evidence-root /var/lib/wsg-evidence \
  --evidence-dir /var/lib/wsg-evidence/ui-runs \
  --summary /var/lib/wsg-index/inventory-summary.json
```

You can also pass `--config <path>` (accepting `authorized_roots`, `evidence_roots`, `evidence_dir`, `inventory_summary`, `secondary_index`, `port`) and stop cleanly via `Ctrl+C` (`SIGINT` / `SIGTERM`).
