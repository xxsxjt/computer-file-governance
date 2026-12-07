#!/usr/bin/env node
import { resolveMcpConfig, runMcpStdioServer } from "../lib/mcp-server.mjs";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  process.stderr.write(
    "Usage: cfg-mcp [--config <path>] [--root <path> ...] [--lock-dir <path>] [--backup-dir <path>] [--summary <path>] [--index <path>] [--post-check <cmd>] [--post-check-cwd <path>] [--leak-profile strict|secrets_only|off]\n",
  );
  process.exit(0);
}

const config = resolveMcpConfig({ argv: args, env: process.env });
runMcpStdioServer(config);
