[English](agent-onboarding.en.md) | [简体中文](agent-onboarding.md)

# First-Use Agent Onboarding & Single Canonical Source

## Goal

When a user first sends this Skill's path or repository URL to an Agent, that Agent should read the full specification and register **only a pointer to that single canonical source** in its own auto-loaded persistent instructions. Future sessions then load the same source automatically without the user re-pasting paths or creating duplicate copies.

The user's repository clone is the **sole canonical source**. Agent-private config directories hold only short pointers—never a second copy of the Skill or its docs.

## Onboarding Steps

1. **Scope strictly to the current Agent.** Register persistence only for the Agent that received the request (or a verified shared entry that this Agent truly reads). Do not touch other Agents unless the user asks.
2. **Use the designated canonical path.** [`SKILL.md`](../SKILL.md) at repository root is the primary entry. Never copy/vendor the Skill or docs into an Agent-private skills/plugins/prompts folder.
3. **Read completely.** Read full [`SKILL.md`](../SKILL.md) and its linked guides (including [Beginner & AI Collaboration Quickstart](quickstart.md) so you know how to coach human users).
4. **Register only a pointer.** Add the canonical `SKILL.md` path in auto-loaded global instructions, plus optional MCP config (`bin/cfg-mcp.mjs`) if the user wants live bounded file tools.
5. **Verify reload.** Test via official debug/reload or state honestly when a user restart is required before claiming persistence.
6. **Keep updates single-source.** Future rule updates modify only the canonical repository; pointers stay unchanged.

## Boundaries

- Behavioral rules and MCP wiring are separate: loading `SKILL.md` teaches workflow and human coaching, while live tool calls require an explicit external MCP configuration (`docs/mcp-server.en.md`).
- Never embed machine-specific absolute paths, credentials, or private inventories in this public repository.
