# Universal Workspace Governance Host Trigger (English Snippet)

> Embed the 16-line block below into a client's global `AGENTS.md` / `GEMINI.md` / `CLAUDE.md`, keeping all details in [`SKILL.md`](../../../SKILL.md) and active overrides in `wsg_get_policy`.

```markdown
## Workspace Governance Resident Rules
1. Query `wsg_get_policy` (when `wsg-mcp` is active) before planning or editing to read active `project_groups`, triage defaults, and knowledge routing.
2. Output full normalized paths for every created, edited, moved, or cited file; attach a before->after map and rollback handle after relocations.
3. Proactively report topology/artifact/duplicate/index smells with a safe proposal, never moving or deleting files without explicit approval.
4. Keep temporary scripts in task `scratch`/`temporary` slots (never repo root); keep only the final version with a 3-line Purpose/Usage/Retention header and propose `Discard` / `Archive` / `Promote` triage on closeout.
5. After any user correction or non-obvious pitfall, fix the task first and append a <= 2-line capture proposal (`cross_workspace` / `machine_local` / `project_local`).
6. Extend upstream repos via external plugins/configs first, isolated adapters second, or minimal replayable patches last; run `wsg_repo_preflight` / `wsg-validate --repo` before push.
```
