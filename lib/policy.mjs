import { lstat, readFile } from "node:fs/promises";
import path from "node:path";

export const POLICY_VERSION = "workspace-governance-policy-v1";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function deepFreeze(value) {
  if (!value || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

export const DEFAULT_GOVERNANCE_POLICY = deepFreeze({
  workspace_topology: {
    prefer_umbrella_layout: true,
    umbrella_pattern: "projects/<group>/<repo-or-client>",
    require_related_paths_when_split: true,
    project_groups: {},
  },
  proactive_hygiene: {
    enabled: true,
    mode: "propose_only",
    never_auto_move: true,
    smells: [
      "split_multi_end_siblings",
      "artifact_boundary_leak",
      "duplicate_or_zombie_dirs",
      "index_or_pointer_drift",
    ],
  },
  path_delivery: {
    require_full_paths: true,
    include_before_after_map_on_relocation: true,
    include_rollback_handle: true,
  },
  temp_scripts: {
    isolate_on_creation: true,
    forbidden_dirs: ["repo_root", "deliverables"],
    converge_on_closeout: true,
    require_three_line_header: true,
    header_fields: ["purpose", "usage", "retention"],
    triage_tiers: ["discard", "archive", "promote"],
    default_action: "propose_triage",
    cooldown_days: 7,
  },
  correction_reflection: {
    enabled: true,
    fix_before_proposing: true,
    max_proposal_lines: 2,
    routes: {
      cross_workspace: "external_knowledge_hub",
      machine_local: "local_core_index",
      project_local: "project_notes_or_docs",
    },
  },
  upstream_customization: {
    order: [
      "external_plugin_or_wrapper",
      "isolated_adapter_layer",
      "minimal_replayable_patch",
    ],
    forbid_unnecessary_fork: true,
  },
  scanner: {
    exclude_dirs: [],
  },
});

const VALID_SECTIONS = new Set(Object.keys(DEFAULT_GOVERNANCE_POLICY));

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepMergePlain(base, override) {
  if (!isPlainObject(base)) {
    if (Array.isArray(override)) return override.map((v) => (isPlainObject(v) ? deepMergePlain({}, v) : v));
    if (isPlainObject(override)) return deepMergePlain({}, override);
    return override === undefined ? base : override;
  }
  const result = {};
  for (const key of Object.keys(base)) {
    result[key] = isPlainObject(base[key])
      ? deepMergePlain(base[key], {})
      : Array.isArray(base[key])
        ? base[key].map((v) => (isPlainObject(v) ? deepMergePlain({}, v) : v))
        : base[key];
  }
  if (!isPlainObject(override)) return result;
  for (const key of Object.keys(override)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const incoming = override[key];
    if (incoming === undefined) continue;
    if (isPlainObject(incoming) && isPlainObject(result[key])) {
      result[key] = deepMergePlain(result[key], incoming);
    } else if (isPlainObject(incoming)) {
      result[key] = deepMergePlain({}, incoming);
    } else if (Array.isArray(incoming)) {
      result[key] = incoming.map((v) => (isPlainObject(v) ? deepMergePlain({}, v) : v));
    } else {
      result[key] = incoming;
    }
  }
  return result;
}

export async function loadPreferencesFile(preferencesFile) {
  if (!preferencesFile) {
    return { ok: true, resolvedPath: null, loaded: false, data: null };
  }
  const resolved = path.resolve(String(preferencesFile));
  const st = await lstat(resolved).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isFile()) {
    return {
      ok: false,
      reason: st?.isSymbolicLink() ? "preferences_file_symlink_rejected" : "preferences_file_not_found",
      resolvedPath: resolved,
      message: `Preferences file must be an existing non-symlink JSON file: ${resolved}`,
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(await readFile(resolved, "utf8"));
  } catch (err) {
    return {
      ok: false,
      reason: "preferences_file_invalid_json",
      resolvedPath: resolved,
      message: err instanceof Error ? err.message : String(err),
    };
  }
  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      reason: "preferences_file_must_be_object",
      resolvedPath: resolved,
      message: "Preferences JSON root must be a plain object.",
    };
  }
  return { ok: true, resolvedPath: resolved, loaded: true, data: parsed };
}

export async function resolveEffectivePolicy(options = {}) {
  const section = options.section ?? null;
  if (section && section !== "all" && !VALID_SECTIONS.has(section)) {
    return {
      ok: false,
      reason: "unknown_policy_section",
      section,
      validSections: [...VALID_SECTIONS],
    };
  }

  const fileRes = await loadPreferencesFile(options.preferencesFile ?? null);
  if (!fileRes.ok) return fileRes;

  let merged = deepMergePlain(DEFAULT_GOVERNANCE_POLICY, fileRes.data ?? {});
  if (isPlainObject(options.overrides)) {
    merged = deepMergePlain(merged, options.overrides);
  }

  const scopedPolicy = section && section !== "all" ? { [section]: merged[section] } : merged;
  const projectGroup = typeof options.projectGroup === "string" && options.projectGroup.trim()
    ? options.projectGroup.trim()
    : null;

  return {
    ok: true,
    policyVersion: POLICY_VERSION,
    sources: {
      defaults: "upstream_builtin",
      preferencesFile: fileRes.resolvedPath,
      preferencesLoaded: fileRes.loaded,
      inlineOverridesApplied: isPlainObject(options.overrides),
    },
    ...(section && section !== "all" ? { section } : {}),
    ...(projectGroup !== null
      ? {
          projectGroup,
          matchedProjectGroup: merged.workspace_topology?.project_groups?.[projectGroup] ?? null,
        }
      : {}),
    policy: scopedPolicy,
  };
}
