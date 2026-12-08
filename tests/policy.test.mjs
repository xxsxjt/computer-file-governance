import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_GOVERNANCE_POLICY, POLICY_VERSION, resolveEffectivePolicy } from "../lib/policy.mjs";

test("resolveEffectivePolicy returns built-in defaults for all 6 modules when no preferences file is given", async () => {
  const res = await resolveEffectivePolicy();
  assert.equal(res.ok, true);
  assert.equal(res.policyVersion, POLICY_VERSION);
  assert.equal(res.sources.preferencesLoaded, false);
  assert.deepEqual(res.policy, DEFAULT_GOVERNANCE_POLICY);
  assert.equal(res.policy.path_delivery.require_full_paths, true);
  assert.equal(res.policy.temp_scripts.cooldown_days, 7);
  assert.equal(res.policy.correction_reflection.max_proposal_lines, 2);
});

test("resolveEffectivePolicy deep-merges external preferences JSON without mutating defaults or leaking prototype keys", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wsg-policy-test-"));
  try {
    const prefPath = path.join(dir, "prefs.json");
    const raw =
      '{"workspace_topology":{"project_groups":{"sample-suite":{"mode":"split_linked","related_paths":["/srv/suite/app","/srv/suite/docs"]}}},"temp_scripts":{"cooldown_days":3},"__proto__":{"polluted":true}}';
    await writeFile(prefPath, raw, "utf8");

    const res = await resolveEffectivePolicy({ preferencesFile: prefPath });
    assert.equal(res.ok, true);
    assert.equal(res.sources.preferencesLoaded, true);
    assert.equal(res.policy.temp_scripts.cooldown_days, 3);
    assert.equal(res.policy.temp_scripts.require_three_line_header, true);
    assert.deepEqual(res.policy.workspace_topology.project_groups["sample-suite"].related_paths, [
      "/srv/suite/app",
      "/srv/suite/docs",
    ]);
    assert.equal({}.polluted, undefined);
    assert.equal(DEFAULT_GOVERNANCE_POLICY.temp_scripts.cooldown_days, 7);

    const groupRes = await resolveEffectivePolicy({
      preferencesFile: prefPath,
      section: "workspace_topology",
      projectGroup: "sample-suite",
    });
    assert.equal(groupRes.ok, true);
    assert.equal(groupRes.matchedProjectGroup.mode, "split_linked");

    await writeFile(prefPath, JSON.stringify({ scanner: { exclude_dirs: ["custom-dist"] } }), "utf8");
    const scanPolicyRes = await resolveEffectivePolicy({ preferencesFile: prefPath, section: "scanner" });
    assert.equal(scanPolicyRes.ok, true);
    assert.deepEqual(scanPolicyRes.policy.scanner, { exclude_dirs: ["custom-dist"] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveEffectivePolicy fails closed on missing or invalid section/preferences file", async () => {
  const badSection = await resolveEffectivePolicy({ section: "nonexistent" });
  assert.equal(badSection.ok, false);
  assert.equal(badSection.reason, "unknown_policy_section");

  const missingFile = await resolveEffectivePolicy({ preferencesFile: path.join(os.tmpdir(), "missing-wsg-prefs-xyz.json") });
  assert.equal(missingFile.ok, false);
  assert.equal(missingFile.reason, "preferences_file_not_found");
});
