#!/usr/bin/env node
import { resolveUiConfig, startUiServer } from "../lib/ui-server.mjs";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  process.stderr.write(
    "Usage: cfg-ui [--config <path>] [--port <n>] [--host 127.0.0.1] [--root <path> ...] [--evidence-root <path> ...] [--evidence-dir <path>] [--summary <path>] [--index <path>]\n",
  );
  process.exit(0);
}

const config = resolveUiConfig({ argv: args, env: process.env });
const instance = await startUiServer(config);

process.stdout.write(
  JSON.stringify(
    {
      ok: true,
      mode: "zero_ai_human_gui",
      host: instance.host,
      port: instance.port,
      url: instance.url,
      authorizedRoots: config.authorizedRoots,
      evidenceRoots: config.evidenceRoots,
    },
    null,
    2,
  ) + "\n",
);

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  process.stderr.write(`cfg-ui shutting down (${signal})...\n`);
  try {
    await instance.close();
  } finally {
    process.exit(0);
  }
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
