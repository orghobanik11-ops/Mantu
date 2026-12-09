import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { applyRunnerPatchPayload, validateRunnerPatchPayload } from "./apply-engineering-runner-patch.mjs";

const runId = "11111111-1111-4111-8111-111111111111";
const taskId = "22222222-2222-4222-8222-222222222222";
const targetSha = "a".repeat(40);
const payload = (patch_set) => {
  const canonicalPatches = patch_set.map((patch) => ({
    path: patch.path, operation: patch.operation, content: patch.content ?? null,
  })).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const canonical = JSON.stringify({ baseHeadSha: targetSha, patches: canonicalPatches });
  return {
    session_id: "33333333-3333-4333-8333-333333333333",
    run_id: runId, task_id: taskId, base_head_sha: targetSha,
    patch_sha256: createHash("sha256").update(canonical, "utf8").digest("hex"),
    patch_set,
  };
};
const expected = { runId, taskId, targetSha };

test("accepts a valid task-bound patch set", () => {
  assert.equal(validateRunnerPatchPayload(payload([{ path: "apps/api/src/example.ts", operation: "add", content: "export {};" }]), expected).length, 1);
});
test("rejects traversal, protected paths, duplicate paths and unsupported extensions", () => {
  for (const patch of [
    [{ path: "apps/api/../../outside.ts", operation: "add", content: "x" }],
    [{ path: ".github/workflows/pwn.yml", operation: "add", content: "x" }],
    [{ path: "apps/api/src/a.ts", operation: "add", content: "x" }, { path: "apps/api/src/a.ts", operation: "update", content: "y" }],
    [{ path: "apps/api/src/a.json", operation: "add", content: "x" }],
    [{ path: "apps/api/wrangler.toml", operation: "add", content: "x" }],
  ]) assert.throws(() => validateRunnerPatchPayload(payload(patch), expected));
});
test("rejects a patch set whose canonical digest was altered", () => {
  const claim = payload([{ path: "apps/api/src/a.ts", operation: "add", content: "x" }]);
  assert.throws(() => validateRunnerPatchPayload({ ...claim, patch_sha256: "f".repeat(64) }, expected), /runner_patch_canonical_digest_mismatch/);
});
test("rejects mismatched task and base commit", () => {
  assert.throws(() => validateRunnerPatchPayload({ ...payload([{ path: "apps/api/src/a.ts", operation: "add", content: "x" }]), task_id: "44444444-4444-4444-8444-444444444444" }, expected));
  assert.throws(() => validateRunnerPatchPayload({ ...payload([{ path: "apps/api/src/a.ts", operation: "add", content: "x" }]), base_head_sha: "b".repeat(40) }, expected));
});
test("applies add, update and delete in an isolated workspace", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "mantu-runner-patch-"));
  try {
    mkdirSync(path.join(root, "apps/api/src"), { recursive: true });
    writeFileSync(path.join(root, "apps/api/src/change.ts"), "old");
    writeFileSync(path.join(root, "apps/api/src/remove.ts"), "remove");
    const result = applyRunnerPatchPayload(payload([
      { path: "apps/api/src/change.ts", operation: "update", content: "new" },
      { path: "apps/api/src/new.ts", operation: "add", content: "added" },
      { path: "apps/api/src/remove.ts", operation: "delete" },
    ]), expected, root);
    assert.equal(result.applied, 3);
    assert.equal(readFileSync(path.join(root, "apps/api/src/change.ts"), "utf8"), "new");
    assert.equal(readFileSync(path.join(root, "apps/api/src/new.ts"), "utf8"), "added");
    assert.equal(existsSync(path.join(root, "apps/api/src/remove.ts")), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test("rejects symlink ancestors", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "mantu-runner-link-"));
  const outside = mkdtempSync(path.join(os.tmpdir(), "mantu-runner-outside-"));
  try {
    symlinkSync(outside, path.join(root, "apps"));
    assert.throws(() => applyRunnerPatchPayload(payload([{ path: "apps/api/src/escape.ts", operation: "add", content: "x" }]), expected, root), /runner_patch_symlink_path_rejected/);
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
});
