[English](agent-governance-rules.en.md) | [简体中文](agent-governance-rules.md)

# Universal Agent Governance Modules & Soft-Override Policy

This specification defines six host-agnostic behavioral rules layered above `workspace-governance` schemas and tools. Any Agent can inspect the active merged settings (upstream defaults + caller-injected `preferences_file`) through the read-only MCP tool `wsg_get_policy`.

---

## 1. Workspace Topology & Multi-End Linking (`workspace_topology`)

- **Umbrella layout by default**: Place coordinated multi-end/multi-platform components under one logical parent umbrella (e.g. `projects/<group>/<repo-or-client>`) rather than scattering top-level folders.
- **Logical linking when unmerged**: When existing directories cannot be consolidated immediately, declare them under `project_groups` / `related_paths` in your external preferences file so Agents discover sibling contexts automatically via `wsg_get_policy`.

## 2. Proactive Smell Detection vs Confirmed Execution (`proactive_hygiene`)

Strictly separate **spotting & proposing** (always required) from **physical relocation/deletion** (requires explicit human confirmation + dry-run plan):

1. **Four trigger smells to surface proactively**:
   - `split_multi_end_siblings`: related client/server/companion repos split without an umbrella or `project_groups` entry;
   - `artifact_boundary_leak`: scratch files, logs, backups, private indexes, or `*.manifest.json` sitting inside source roots or `deliverables/`;
   - `duplicate_or_zombie_dirs`: parallel stale copies or abandoned directories;
   - `index_or_pointer_drift`: dangling path pointers, `stale` summaries, or drifted cross-repo references.
2. **Propose cleanly without unilateral moves**: Report affected paths and a reversible plan; never move or delete without authorization.

## 3. Full Absolute Paths & Change Receipts (`path_delivery`)

- Always cite full paths (never bare filenames or ambiguous relative fragments) for newly created, edited, moved, or referenced files.
- At cleanup/relocation closeout, provide a `before -> after` path table alongside the rollback handle (`manifestPath` or `wsg-tidy rollback`).

## 4. Temporary Script Isolation, Headers & 3-Tier Triage (`temp_scripts`)

1. **Isolate on creation**: Put one-off helper/diagnostic scripts inside the task's `temporary` / `scratch` slot, never in repository root.
2. **Converge on closeout**: Prune failed intermediate drafts; keep at most the clean final script if needed.
3. **Mandatory 3-line header** on retained scripts: Purpose, Usage, and Retention/Expiry condition.
4. **3-Tier Triage Proposal**:
   - **Discard**: throwaway probes once verified unneeded (honoring configured `cooldown_days` if set);
   - **Archive**: audit/repro scripts kept under restricted `evidence/` (never public source);
   - **Promote**: reusable diagnostics proposed for promotion into a shared toolkit or knowledge hub.

## 5. Correction Reflex & Knowledge Routing (`correction_reflection`)

- When corrected by a user or uncovering a non-obvious pitfall, fix the task first, then append a concise **<= 2-line** knowledge-capture proposal at the end of the reply.
- **Deterministic routing**:
  - `cross_workspace`: reusable lessons across repos -> shared knowledge hub (`routes.cross_workspace`);
  - `machine_local`: host paths, local tools, or client setup -> local core index (`routes.machine_local`);
  - `project_local`: single-project architecture or build quirks -> project local notes/docs (`routes.project_local`).

## 6. Upstream-Friendly Customization (`upstream_customization`)

When extending upstream software: (1) **External companion / plugin / config wrapper** (zero upstream edits) -> (2) **Isolated adapter module** -> (3) **Minimal replayable patch** only when strictly unavoidable.
