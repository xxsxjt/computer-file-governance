#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { rollbackTransaction, runTransaction } from "../lib/governance-executor.mjs";

const USAGE = [
  "Usage: wsg-tidy plan <plan.json> --evidence-root <dir> [--out <result.json>]",
  "       wsg-tidy apply <plan.json> --evidence-root <dir> --approval <approval.json> [--out <result.json>]",
  "       wsg-tidy rollback <manifest.json> --root <dir> [--root <dir> ...] --evidence-root <dir> [--out <result.json>]",
  "--evidence-root may repeat; when omitted, WSG_EVIDENCE_ROOT is used.",
  "approval.json: { method, approved_at, plan_sha256 [, approver_ref, evidence_ref] }; plan_sha256 comes from the plan output.",
].join("\n") + "\n";

function usage(code = 2) {
  process.stderr.write(USAGE);
  process.exit(code);
}

const args = process.argv.slice(2);
const mode = args.shift();
if (!["plan", "apply", "rollback"].includes(mode)) usage();
const opts = { out: null, approval: null, roots: [], evidenceRoots: [], positional: [] };
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  const value = () => {
    const v = args[++i];
    if (v === undefined || v.startsWith("--")) usage();
    return v;
  };
  if (a === "--out") opts.out = value();
  else if (a === "--approval") opts.approval = value();
  else if (a === "--root") opts.roots.push(path.resolve(value()));
  else if (a === "--evidence-root") opts.evidenceRoots.push(path.resolve(value()));
  else if (a.startsWith("--")) usage();
  else opts.positional.push(a);
}
if (opts.positional.length !== 1) usage();
if (opts.approval && mode !== "apply") usage();
if (opts.roots.length > 0 && mode !== "rollback") usage();
if (opts.evidenceRoots.length === 0 && process.env.WSG_EVIDENCE_ROOT) opts.evidenceRoots.push(path.resolve(process.env.WSG_EVIDENCE_ROOT));

try {
  let out;
  if (mode === "rollback") {
    out = await rollbackTransaction(path.resolve(opts.positional[0]), { authorizedRoots: opts.roots, evidenceRoots: opts.evidenceRoots });
  } else {
    const plan = JSON.parse(await readFile(path.resolve(opts.positional[0]), "utf8"));
    const approval = opts.approval ? JSON.parse(await readFile(path.resolve(opts.approval), "utf8")) : undefined;
    out = await runTransaction(plan, { execute: mode === "apply", evidenceRoots: opts.evidenceRoots, approval });
  }
  const rendered = JSON.stringify({ mode, ...out }, null, 2) + "\n";
  if (opts.out) await writeFile(path.resolve(opts.out), rendered, "utf8");
  process.stdout.write(rendered);
  if (!out.ok) process.exitCode = 1;
} catch (error) {
  process.stderr.write("ERROR: " + error.message + "\n");
  process.exitCode = 1;
}
