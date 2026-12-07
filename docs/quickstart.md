[English](quickstart.md) | [简体中文](quickstart.zh-CN.md)

# Beginner & AI Collaboration Quickstart

If you have never used a CLI governance tool before, start here. This guide explains what **Computer File Governance** does in everyday terms, how to click through the local browser UI without an AI, how to connect your AI assistant safely, and how AI assistants should coach new users.

---

## 1. What is this tool in plain English?

Think of it as **a safety belt + search bar + undo button** for important folders on your computer:

- **Never touches folders you didn't approve**: You give it an allowlist (`authorized_roots`). Anything outside that list is blocked automatically.
- **Preview before moving (`Dry-Run`)**: Before moving or renaming a file, it creates a zero-change preview ticket with a checksum (`plan_sha256`). Nothing moves until you confirm.
- **One-click undo (`Rollback`)**: Every change writes a receipt (`manifest.json`) and backs up the original bytes first. Changed your mind? One click restores the file.
- **No blind auto-deletion**: Duplicate scans are strictly `REVIEW_ONLY`. Unknown or sensitive files stay in `hold`.

---

## 2. Which interface should I use?

| If you want to... | Use this | Needs AI? | Plain-language summary |
| --- | --- | --- | --- |
| Click buttons in a browser, preview moves, and click Undo | **Local Human GUI** (`bin/cfg-ui.mjs`) | **No (0 LLM)** | Safest way for humans to search indexes, inspect duplicates, approve one move, and roll back visually |
| Let your AI assistant find files, check rules, and safely edit docs | **MCP Server** (`bin/cfg-mcp.mjs`) + [`SKILL.md`](../SKILL.md) | **Yes** | Gives AI safe read/write tools with mutex locks, secret leak checks, backups, and auto-rollback |
| Run quick terminal commands or scripts | **CLI** (`cfg-find`, `cfg-suggest`, `cfg-duplicates`, `cfg-tidy`) | Optional | Fast one-shot lookups, dry-run tagging, or scripted transactions |

---

## 3. Beginner 3-Minute Walkthrough: Using the Browser UI (`cfg-ui`)

> Prerequisites: Node.js 20+ installed, and dependencies installed once in the repository folder (`npm install`).

### Step 1: Pick 2 safe folders
Before starting, decide on:
1. **Your Managed Folder** (`--root`): e.g. `/srv/governance/managed-docs` — the only folder `cfg-ui` is allowed to read/move files inside.
2. **Your Receipt Folder** (`--evidence-root` and `--evidence-dir`): e.g. `/var/lib/cfg-evidence` — a separate folder where undo receipts and backups are stored.
3. *(Optional)* **An Index Summary File** (`--summary`): if you already have a local index snapshot (`inventory-summary.json`), pass it so Tab 1 & Tab 2 can search files and detect duplicates.

### Step 2: Start the local console
Run inside the repository folder:

```bash
node bin/cfg-ui.mjs \
  --root /srv/governance/managed-docs \
  --evidence-root /var/lib/cfg-evidence \
  --evidence-dir /var/lib/cfg-evidence/ui-runs
```

The terminal prints a JSON block with a one-time URL like:

```text
http://127.0.0.1:<port>/#token=<64-char-hex-token>
```

Copy that entire URL (including `#token=...`) into your browser.
- The top bar has a **简体中文 / English** toggle button.
- Once connected, the page immediately removes `#token=...` from your browser address bar so browser history does not keep the token.
- Leave the terminal window open while using the UI; press `Ctrl+C` in the terminal when finished.

### Step 3: What each of the 3 tabs does
1. **Tab 1 — Index Browser**: Type a filename keyword (for example `report`) to search your local index snapshot. Note: it searches your snapshot, not a live disk crawl, and tells you if the snapshot is `fresh` or `stale`.
2. **Tab 2 — Duplicates & Classification**:
   - Click **Analyze Manifest Fingerprints** to group identical SHA-256 files as `REVIEW_ONLY` candidates (nothing is moved or deleted).
   - Use **Dry-Run Classification Suggest** to test what category a filename would get without modifying anything on disk.
3. **Tab 3 — Plan, Apply & Rollback**:
   - **Step A (Preview)**: Choose `move` / `copy` / `rename` / `archive`, enter source & destination inside your Managed Folder, and click **1. Build Dry-Run Plan**. **Zero files are moved yet**—you get a `plan_sha256` verification code.
   - **Step A (Approve)**: Double-check source, destination, and file size, then click **2. Confirm (`ui_confirmation`) & Apply**.
   - **Step B (Undo)**: Your transaction appears under **Evidence Manifests & Rollback**. Click **Rollback** at any time to restore the original file and delete the moved copy safely.

---

## 4. How to Give This to Your AI ("怎么给 AI 用")

There are two ways to connect this framework to an AI assistant—and they work best together:

### Method A: Teach the AI the Rules (`SKILL.md`)
Do **not** copy files into hidden AI config folders. Keep **one canonical clone** of this repository, and simply tell your AI assistant the repository path using a prompt like:

```text
Please read /path/to/computer-file-governance/SKILL.md and onboard this skill for this agent following docs/agent-onboarding.en.md. Keep only a pointer in my global instructions—do not copy or duplicate the repo files.
```

What happens next:
- The AI reads [`SKILL.md`](../SKILL.md) and saves only a short pointer in your active AI client's global rules (see [`docs/agent-onboarding.en.md`](agent-onboarding.en.md)).
- Every future update to the repository automatically applies to all connected AI agents.

### Method B: Give the AI Safe Live Tools (`cfg-mcp`)
If your AI client supports **MCP (Model Context Protocol)** (such as Claude Code, Codex CLI, OpenCode, Gemini CLI, Antigravity, or Pi), create a small external config file (outside this repo) declaring your allowed folders and hook it up to `bin/cfg-mcp.mjs`:

1. Create `workspace.mcp.json`:
   ```json
   {
     "authorized_roots": ["/srv/governance/managed-docs"],
     "lock_dir": "/var/lib/cfg-mcp/locks",
     "backup_dir": "/var/lib/cfg-mcp/backups",
     "leak_profile": "strict",
     "require_lf": true
   }
   ```
2. Register `cfg-mcp` in your AI client's MCP settings (see [`docs/mcp-server.en.md`](mcp-server.en.md) for JSON & TOML examples):
   - JSON clients (`mcpServers`): `"command": "node"`, `"args": ["/opt/computer-file-governance/bin/cfg-mcp.mjs", "--config", "/etc/cfg-mcp/workspace.mcp.json"]`
   - TOML clients: `command = "node"`, `args = ["/opt/computer-file-governance/bin/cfg-mcp.mjs", "--config", "/etc/cfg-mcp/workspace.mcp.json"]`

Your AI now gets **8 bounded tools**:
- **6 Read-Only Tools**: `cfg_find`, `cfg_duplicates`, `cfg_suggest`, `cfg_validate`, `cfg_managed_lookup`, `cfg_repo_preflight` (pre-commit/pre-push repository safety check; see [Repository Preflight Guide](repo-preflight.md))
- **2 Protected Write Tools**: `cfg_managed_write` (single file) and `cfg_managed_write_batch` (atomic multi-file transaction with sorted locks, secret leak scan, SHA-256 backup, optional post-write validator, and automatic rollback if validation fails).

---

## 5. How AI Should Coach Everyday Users ("让 AI 教小白用")

When an AI loads [`SKILL.md`](../SKILL.md) and interacts with a non-technical user, it follows these coaching rules:

1. **Speak in everyday analogies first, tool flags second**:
   - Instead of leading with `plan_sha256` or `authorized_roots`, say: *"I've locked editing to this one folder only, generated a no-change preview receipt first, and prepared a one-click undo backup."*
2. **Recommend the right interface for the human**:
   - Human wants to visually browse, check duplicates, or approve moves personally? -> Give a ready-to-run `cfg-ui` command for their folder and explain the 3 tabs in 3 lines.
   - Human wants the AI to maintain docs/indexes cleanly? -> Help wire `cfg-mcp` with a separate `authorized_roots` config and test one safe lookup first.
3. **Never dump raw JSON without a 3-line summary**:
   - Always state first: **(1) What happened (or didn't change yet), (2) Exact affected paths, (3) How to undo or what to check next**.
4. **Never train users to bypass safety checks**:
   - Explain *why* `hold`, `destination_exists_conflict`, `stale index`, or `CFG_E_PATH_CONTAINMENT` triggered, and offer the safe resolution instead of weakening rules.

### Copy-Paste Prompts Beginners Can Send to Their AI
- *"Help me start the local `cfg-ui` browser console for my folder `<your-folder>`, and explain step-by-step how to preview moving one file and roll it back."*
- *"Check if my folder `<your-folder>` is safe to organize without touching any `hold` or unknown files, and give me a plain-language summary first."*
- *"Help me connect `bin/cfg-mcp.mjs` to this AI client so you can only read and edit inside `<your-folder>`, with automatic backups."*

---

## 6. Plain-Language Troubleshooting

- **Why did it refuse my path (`CFG_E_PATH_CONTAINMENT` / outside root)?**
  The path is outside the folders you listed in `--root` / `authorized_roots`, or passes through a symlink/junction. Put both source and destination inside the authorized folder.
- **Why does Tab 1 say `stale`?**
  Your index snapshot file (`inventory-summary.json`) was generated earlier than the secondary index or the underlying manifest changed. Rebuild the secondary index or refresh your local snapshot—never treat a stale snapshot as live disk truth.
- **Why is a duplicate cluster labeled `REVIEW_ONLY` with no delete button?**
  Two files having identical bytes does not automatically prove one should be deleted (one could be a backup or referenced by a project). Humans always decide whether to keep, archive, or remove.
- **What if the browser asks for a Session Token?**
  You opened `http://127.0.0.1:<port>/` without the `#token=...` part printed in the terminal. Copy the 64-character hex string after `#token=` from your terminal and click **Connect**.
