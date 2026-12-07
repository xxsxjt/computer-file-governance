import { execFile } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { checkPathContainment, hasLinkOnChain, scanLeaksWithProfile } from "./governance-validator.mjs";

const execFileAsync = promisify(execFile);

const VALID_SCOPES = new Set(["tracked", "staged", "all"]);
const VALID_PROFILES = new Set(["public", "private"]);

const DEFAULT_MAX_FILE_KB = 500;

const DEFAULT_BINARY_EXTENSIONS = new Set([
  ".jar",
  ".war",
  ".ear",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".7z",
  ".rar",
  ".mp4",
  ".mov",
  ".avi",
  ".mkv",
  ".mp3",
  ".wav",
  ".bundle",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".iso",
  ".dmg",
  ".pkg",
  ".msi",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".pyc",
  ".class",
]);

const ENV_TEMPLATE_NAMES = new Set([".env.example", ".env.sample", ".env.template"]);
const ISOLATED_DIR_SEGMENTS = new Set(["temporary", "working", "evidence", "private", "cache"]);

const RECOMMENDED_GITIGNORE_GROUPS = [
  { label: ".env", match: (line) => /^\.env(?:\.\*)?$/.test(line) || line === ".env*" },
  { label: "private/", match: (line) => /^(?:\*\*\/)?private\/?$/.test(line) },
  { label: "temporary/", match: (line) => /^(?:\*\*\/)?temporary\/?$/.test(line) },
  { label: "working/", match: (line) => /^(?:\*\*\/)?working\/?$/.test(line) },
  { label: "evidence/", match: (line) => /^(?:\*\*\/)?evidence\/?$/.test(line) },
  { label: "cache/", match: (line) => /^(?:\*\*\/)?cache\/?$/.test(line) },
  { label: "*.log", match: (line) => /^(?:\*\*\/)?\*\.log$/.test(line) },
];

function toPosixPath(value) {
  return String(value ?? "").replace(/\\/g, "/");
}

function globToRegex(pattern) {
  const normalized = toPosixPath(pattern).replace(/^\/+/, "");
  if (!normalized) return null;
  const escaped = normalized.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const wildcarded = escaped
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/__DOUBLE_STAR__/g, ".*");
  const suffix = normalized.endsWith("/") ? ".*" : "(?:/.*)?";
  return new RegExp(`^${wildcarded}${suffix}$`);
}

function normalizeExtensions(list) {
  const out = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const raw = String(item ?? "").trim().toLowerCase();
    if (!raw) continue;
    out.add(raw.startsWith(".") ? raw : `.${raw}`);
  }
  return out;
}

async function loadPolicyConfig(configPath, inlinePolicy = {}) {
  let filePolicy = {};
  if (configPath) {
    filePolicy = JSON.parse(await readFile(path.resolve(configPath), "utf8"));
  }
  const merged = { ...filePolicy, ...inlinePolicy };
  const rawIgnores = merged.ignore_paths ?? merged.ignorePaths ?? [];
  const rawAllows = merged.allow_extensions ?? merged.allowExtensions ?? [];
  const rawMaxKb = merged.max_file_kb ?? merged.maxFileKb;
  return {
    ignoreMatchers: (Array.isArray(rawIgnores) ? rawIgnores : []).map(globToRegex).filter(Boolean),
    allowExtensions: normalizeExtensions(rawAllows),
    maxFileKb: Number.isFinite(Number(rawMaxKb)) && Number(rawMaxKb) > 0 ? Number(rawMaxKb) : null,
  };
}

function checkArtifactBoundary(relPosixPath) {
  const parts = relPosixPath.split("/").filter(Boolean);
  const baseName = parts[parts.length - 1] ?? "";
  const dirParts = parts.slice(0, -1);

  for (const segment of dirParts) {
    if (ISOLATED_DIR_SEGMENTS.has(segment)) {
      return { rule: "isolated_artifact_directory", message: `Isolated directory '${segment}/' must stay out of repository tracking.` };
    }
    if (/^local-(?:inventory|manifests)/.test(segment)) {
      return { rule: "local_inventory_directory", message: `Local metadata directory '${segment}/' must not be tracked.` };
    }
  }
  if (relPosixPath.startsWith("reports/private")) {
    return { rule: "private_reports_directory", message: "Private report directory must stay untracked." };
  }
  if (baseName === "HANDOFF.md") {
    return { rule: "local_handoff_file", message: "HANDOFF.md must remain local and untracked." };
  }
  if (/\.local\.(?:md|json)$/i.test(baseName)) {
    return { rule: "local_override_file", message: "Local override files (*.local.md / *.local.json) must stay untracked." };
  }
  if (/\.bak$/i.test(baseName)) {
    return { rule: "backup_file", message: "Backup file (*.bak) must not be tracked in repository history." };
  }
  if (/\.log$/i.test(baseName)) {
    return { rule: "log_file", message: "Runtime log file (*.log) must not be tracked." };
  }
  if (/\.manifest\.json$/i.test(baseName)) {
    return { rule: "transaction_manifest_file", message: "Transaction manifest (*.manifest.json) belongs in evidence_roots, not Git." };
  }
  if ((baseName === ".env" || baseName.startsWith(".env.")) && !ENV_TEMPLATE_NAMES.has(baseName)) {
    return { rule: "dotenv_secret_file", message: "Environment secret file (.env*) must not be tracked; keep only .env.example." };
  }
  return null;
}

async function execGit(args, cwd, { encoding = "utf8" } = {}) {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    encoding,
    maxBuffer: 32 * 1024 * 1024,
  });
  return stdout;
}

function splitNulPaths(raw) {
  return String(raw).split("\0").filter(Boolean).map(toPosixPath);
}

async function walkNonGitFiles(rootDir) {
  const collected = [];
  async function visit(currentDir, relPrefix) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name === ".git" || entry.name === "node_modules") continue;
      const fullPath = path.join(currentDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await visit(fullPath, rel);
      } else if (entry.isFile()) {
        collected.push(rel);
      }
    }
  }
  await visit(rootDir, "");
  return collected.sort();
}

async function inspectGitState(resolvedRoot) {
  try {
    const top = await execGit(["rev-parse", "--show-toplevel"], resolvedRoot);
    return { isGitRepo: true, topLevel: path.resolve(top.trim()) };
  } catch {
    return { isGitRepo: false, topLevel: null };
  }
}

async function collectFiles(resolvedRoot, gitState, scope, allowNonGitFallback) {
  if (!gitState.isGitRepo) {
    if (scope !== "all" && !allowNonGitFallback) {
      return {
        ok: false,
        reason: "not_a_git_repository",
        message: "Target is not a Git repository; pass --scope all (or allowNonGitFallback: true) to scan non-Git directories.",
      };
    }
    return { ok: true, files: await walkNonGitFiles(resolvedRoot), readFromIndex: false };
  }

  if (scope === "staged") {
    const out = await execGit(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z", "--relative"], resolvedRoot);
    return { ok: true, files: splitNulPaths(out), readFromIndex: true };
  }
  if (scope === "tracked") {
    const out = await execGit(["ls-files", "--cached", "-z"], resolvedRoot);
    return { ok: true, files: [...new Set(splitNulPaths(out))], readFromIndex: false };
  }
  const out = await execGit(["ls-files", "--cached", "--others", "--exclude-standard", "-z"], resolvedRoot);
  return { ok: true, files: [...new Set(splitNulPaths(out))], readFromIndex: false };
}

async function inspectGitignore(resolvedRoot, gitState) {
  const candidates = [path.join(resolvedRoot, ".gitignore")];
  if (gitState.topLevel && gitState.topLevel !== resolvedRoot) {
    candidates.push(path.join(gitState.topLevel, ".gitignore"));
  }
  let content = null;
  for (const candidate of candidates) {
    try {
      content = await readFile(candidate, "utf8");
      break;
    } catch {
      // Try next .gitignore location.
    }
  }
  if (content === null) {
    return [
      {
        rule: "gitignore_missing_file",
        missingPatterns: RECOMMENDED_GITIGNORE_GROUPS.map((g) => g.label),
        message: "No .gitignore found; recommend adding .env and artifact isolation patterns.",
      },
    ];
  }
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const missingPatterns = RECOMMENDED_GITIGNORE_GROUPS.filter((group) => !lines.some((line) => group.match(line))).map(
    (group) => group.label,
  );
  if (missingPatterns.length === 0) return [];
  return [
    {
      rule: "gitignore_missing_patterns",
      missingPatterns,
      message: `.gitignore is missing recommended governance isolation patterns: ${missingPatterns.join(", ")}`,
    },
  ];
}

function summarizeByCategory(findings) {
  const counts = {
    leak: 0,
    artifact_boundary: 0,
    binary_extension: 0,
    oversized_file: 0,
  };
  for (const item of findings) {
    if (Object.hasOwn(counts, item.category)) {
      counts[item.category] += 1;
    }
  }
  return counts;
}

export async function runRepoPreflight(repoRoot, options = {}) {
  const scope = options.scope ?? "tracked";
  const profile = options.profile ?? "public";
  if (!VALID_SCOPES.has(scope)) {
    return { ok: false, status: "failed", reason: "invalid_scope", message: `Unsupported scope: ${String(scope)}` };
  }
  if (!VALID_PROFILES.has(profile)) {
    return { ok: false, status: "failed", reason: "invalid_profile", message: `Unsupported profile: ${String(profile)}` };
  }
  if (!repoRoot || typeof repoRoot !== "string") {
    return { ok: false, status: "failed", reason: "repo_root_required", message: "repoRoot is required." };
  }

  const resolvedRoot = path.resolve(repoRoot);
  if (Array.isArray(options.authorizedRoots)) {
    if (options.authorizedRoots.length === 0) {
      return { ok: false, status: "failed", reason: "authorized_roots_required", message: "No authorizedRoots configured." };
    }
    const containment = checkPathContainment(resolvedRoot, options.authorizedRoots);
    if (!containment.contained) {
      return {
        ok: false,
        status: "failed",
        reason: "path_outside_authorized_roots",
        message: `Target path '${resolvedRoot}' is outside configured authorized_roots.`,
      };
    }
    const chain = await hasLinkOnChain(path.parse(resolvedRoot).root, resolvedRoot);
    if (chain.hasLink) {
      return { ok: false, status: "failed", reason: "link_on_chain", linkPath: chain.linkPath };
    }
  }

  const rootStat = await lstat(resolvedRoot).catch(() => null);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return { ok: false, status: "failed", reason: "invalid_repo_root", message: "Target must be an existing non-symlink directory." };
  }

  let effectiveConfigPath = options.configPath ?? null;
  if (!effectiveConfigPath) {
    const defaultPolicyPath = path.join(resolvedRoot, ".wsg-preflight.json");
    const policyStat = await lstat(defaultPolicyPath).catch(() => null);
    if (policyStat && policyStat.isFile() && !policyStat.isSymbolicLink()) {
      effectiveConfigPath = defaultPolicyPath;
    }
  }
  const policy = await loadPolicyConfig(effectiveConfigPath, options.policy ?? {});
  const explicitKb = Number(options.maxFileKb);
  const maxFileKb = Number.isFinite(explicitKb) && explicitKb > 0 ? explicitKb : policy.maxFileKb ?? DEFAULT_MAX_FILE_KB;
  const maxFileBytes = maxFileKb * 1024;

  const gitState = await inspectGitState(resolvedRoot);
  const collection = await collectFiles(resolvedRoot, gitState, scope, options.allowNonGitFallback === true);
  if (!collection.ok) {
    return {
      ok: false,
      status: "failed",
      repoRoot: resolvedRoot,
      isGitRepo: gitState.isGitRepo,
      scope,
      profile,
      maxFileKb,
      ...collection,
    };
  }

  const findings = [];
  let filesScanned = 0;
  let exemptedCount = 0;

  for (const relPath of collection.files) {
    if (policy.ignoreMatchers.some((re) => re.test(relPath))) {
      exemptedCount += 1;
      continue;
    }

    let buf = null;
    let byteLength = 0;
    if (collection.readFromIndex) {
      const prefix = gitState.topLevel ? toPosixPath(path.relative(gitState.topLevel, resolvedRoot)) : "";
      const indexSpec = prefix ? `${prefix}/${relPath}` : relPath;
      buf = await execGit(["show", `:${indexSpec}`], gitState.topLevel ?? resolvedRoot, { encoding: "buffer" }).catch(() => null);
      if (!buf) continue;
      byteLength = buf.length;
    } else {
      const absPath = path.join(resolvedRoot, relPath);
      const containment = checkPathContainment(absPath, [resolvedRoot]);
      if (!containment.contained) continue;
      const chain = await hasLinkOnChain(resolvedRoot, absPath);
      if (chain.hasLink) continue;
      const st = await lstat(absPath).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isFile()) continue;
      byteLength = st.size;
    }

    filesScanned += 1;

    const boundaryIssue = checkArtifactBoundary(relPath);
    if (boundaryIssue) {
      findings.push({
        category: "artifact_boundary",
        rule: boundaryIssue.rule,
        path: relPath,
        message: boundaryIssue.message,
      });
    }

    const ext = path.posix.extname(relPath).toLowerCase();
    const isBinaryExt = DEFAULT_BINARY_EXTENSIONS.has(ext) && !policy.allowExtensions.has(ext);
    if (isBinaryExt) {
      findings.push({
        category: "binary_extension",
        rule: "disallowed_binary_extension",
        path: relPath,
        bytes: byteLength,
        message: `Non-source binary extension '${ext}' should not be committed without explicit policy exemption.`,
      });
    }

    if (byteLength > maxFileBytes) {
      findings.push({
        category: "oversized_file",
        rule: "file_exceeds_max_file_kb",
        path: relPath,
        bytes: byteLength,
        limitBytes: maxFileBytes,
        message: `File size (${byteLength} B) exceeds ${maxFileKb} KiB limit (${maxFileBytes} B).`,
      });
    }

    if (isBinaryExt || byteLength > maxFileBytes) {
      continue;
    }

    if (!buf) {
      buf = await readFile(path.join(resolvedRoot, relPath));
    }
    if (buf.subarray(0, 8192).includes(0)) {
      continue;
    }
    const leakProfile = profile === "private" ? "secrets_only" : "strict";
    const leaks = scanLeaksWithProfile(buf.toString("utf8"), leakProfile);
    for (const leak of leaks) {
      findings.push({
        category: "leak",
        rule: leak.rule,
        path: relPath,
        line: leak.line,
        snippet: leak.snippet,
        message: `Potential ${leak.rule} leak detected under '${profile}' profile.`,
      });
    }
  }

  const warnings = await inspectGitignore(resolvedRoot, gitState);
  const ok = findings.length === 0;
  return {
    ok,
    status: ok ? "passed" : "failed",
    repoRoot: resolvedRoot,
    isGitRepo: gitState.isGitRepo,
    scope,
    profile,
    maxFileKb,
    filesScanned,
    exemptedCount,
    findings,
    warnings,
    summary: {
      findingCount: findings.length,
      warningCount: warnings.length,
      byCategory: summarizeByCategory(findings),
    },
    limits: [
      "Read-only preflight inspection; target files and .gitignore are never modified.",
      "Scanning relies on deterministic pattern, boundary, extension, and size gates and complements human review.",
    ],
  };
}
