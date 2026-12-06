import { describe, expect, it } from "vitest";
import { validateEngineeringPatchSet, validateEngineeringPatchTreeTargets, validateEngineeringAgentPatchSet } from "./engineering-patch-policy.js";

describe("engineering repository patch policy", () => {
  it("accepts bounded source and documentation changes", () => {
    expect(validateEngineeringPatchSet([
      { path: "apps/api/src/example.ts", operation: "update", content: "export const value = 1;" },
      { path: "docs/architecture/example.md", operation: "add", content: "# Example" },
      { path: "packages/core/src/old.ts", operation: "delete" },
    ])).toEqual([
      { path: "apps/api/src/example.ts", operation: "update", content: "export const value = 1;" },
      { path: "docs/architecture/example.md", operation: "add", content: "# Example" },
      { path: "packages/core/src/old.ts", operation: "delete" },
    ]);
  });

  it("rejects traversal, absolute paths, hidden paths, and paths outside approved roots", () => {
    for (const path of [
      "../outside.ts", "apps/../outside.ts", "/apps/api/src/file.ts",
      "C:/apps/api/src/file.ts", "apps\\api\\src\\file.ts",
      "apps/.github/workflows/ci.ts", "infra/deploy.ts",
    ]) {
      expect(() => validateEngineeringPatchSet([{ path, operation: "add", content: "" }])).toThrow();
    }
  });

  it("rejects encoded or ambiguous paths, excessive depth, and reserved Windows device names", () => {
    for (const path of [
      "apps/api/src/bad%2fpath.ts",
      "apps/api/src/with space.ts",
      "apps/api/src/con.ts",
      "apps/api/src/CON.txt",
      "apps/api/src/deep/one/two/three/four/five/six/seven/eight/nine/ten/eleven/file.ts",
    ]) {
      expect(() => validateEngineeringPatchSet([{ path, operation: "add", content: "" }])).toThrow();
    }
  });

  it("protects migrations, generated output, manifests, deployment files, and secrets", () => {
    for (const path of [
      "packages/core/migrations/001_init.ts",
      "apps/api/src/generated/client.ts",
      "apps/web/package.json",
      "apps/api/src/.env.local",
      "apps/api/src/service.pem",
      "apps/api/src/credentials.ts",
      "apps/api/wrangler.toml",
      "apps/api/Dockerfile",
    ]) {
      expect(() => validateEngineeringPatchSet([{ path, operation: "update", content: "x" }])).toThrow();
    }
  });

  it("rejects unsupported file types and malformed operations", () => {
    expect(() => validateEngineeringPatchSet([{ path: "apps/api/src/data.json", operation: "add", content: "{}" }]))
      .toThrow("engineering_patch_file_type_unsupported");
    expect(() => validateEngineeringPatchSet([{ path: "apps/api/src/main.ts", operation: "move", content: "" }]))
      .toThrow("engineering_patch_operation_invalid");
    expect(() => validateEngineeringPatchSet([{ path: "apps/api/src/main.ts", operation: "delete", content: "" }]))
      .toThrow("engineering_patch_delete_content_invalid");
    expect(() => validateEngineeringPatchSet([{ path: "apps/api/src/main.ts", operation: "add", content: "a\0b" }]))
      .toThrow("engineering_patch_content_invalid");
  });

  it("rejects case-insensitive duplicate paths and unknown patch fields", () => {
    expect(() => validateEngineeringPatchSet([
      { path: "apps/api/src/main.ts", operation: "add", content: "" },
      { path: "apps/api/src/main.ts", operation: "update", content: "" },
    ])).toThrow("engineering_patch_duplicate_path");
    expect(() => validateEngineeringPatchSet([
      { path: "apps/api/src/Main.ts", operation: "add", content: "" },
      { path: "apps/api/src/main.ts", operation: "update", content: "" },
    ])).toThrow("engineering_patch_duplicate_path");
    expect(() => validateEngineeringPatchSet([
      { path: "apps/api/src/main.ts", operation: "add", content: "", force: true },
    ])).toThrow("engineering_patch_fields_invalid");
  });

  it("enforces specialist-owned file scopes after general patch validation", () => {
    expect(validateEngineeringAgentPatchSet("backend_api", [
      { path: "apps/api/src/routes/chat.ts", operation: "add", content: "export {};" },
    ])).toHaveLength(1);
    expect(() => validateEngineeringAgentPatchSet("backend_api", [
      { path: "apps/web/app/page.tsx", operation: "update", content: "export {};" },
    ])).toThrow("engineering_patch_outside_agent_scope");
    expect(validateEngineeringAgentPatchSet("agent_runtime", [
      { path: "packages/orchestrator/src/runtime.ts", operation: "add", content: "export {};" },
    ])).toHaveLength(1);
    expect(() => validateEngineeringAgentPatchSet("devops_deployment", [
      { path: "docs/engineering/runbook.md", operation: "add", content: "# Runbook" },
    ])).toThrow("engineering_patch_outside_agent_scope");
  });

  it("rejects trailing-dot paths that normalize ambiguously on Windows", () => {
    expect(() => validateEngineeringPatchSet([
      { path: "apps/api/src/folder./file.ts", operation: "add", content: "" },
    ])).toThrow("engineering_patch_path_invalid");
  });

  it("checks target existence and blocks symlink ancestors or targets", () => {
    const update = validateEngineeringPatchSet([
      { path: "apps/api/src/module.ts", operation: "update", content: "safe" },
    ]);
    expect(() => validateEngineeringPatchTreeTargets(update, [
      { path: "apps", mode: "040000", type: "tree" },
      { path: "apps/api", mode: "040000", type: "tree" },
      { path: "apps/api/src", mode: "120000", type: "blob" },
      { path: "apps/api/src/module.ts", mode: "100644", type: "blob" },
    ])).toThrow("engineering_patch_symlink_ancestor");

    expect(() => validateEngineeringPatchTreeTargets(update, [
      { path: "apps", mode: "040000", type: "tree" },
      { path: "apps/api", mode: "040000", type: "tree" },
      { path: "apps/api/src", mode: "040000", type: "tree" },
      { path: "apps/api/src/module.ts", mode: "120000", type: "blob" },
    ])).toThrow("engineering_patch_symlink_target");

    expect(() => validateEngineeringPatchTreeTargets(update, [
      { path: "apps", mode: "040000", type: "tree" },
      { path: "apps/api", mode: "040000", type: "tree" },
      { path: "apps/api/src", mode: "040000", type: "tree" },
    ])).toThrow("engineering_patch_target_not_regular_file");

    expect(() => validateEngineeringPatchTreeTargets(update, [
      { path: "apps", mode: "040000", type: "tree" },
      { path: "apps/api", mode: "040000", type: "tree" },
      { path: "apps/api/src/module.ts", mode: "100644", type: "blob" },
    ])).toThrow("engineering_patch_tree_ancestor_invalid");

    expect(() => validateEngineeringPatchTreeTargets(update, [
      { path: "apps", mode: "040000", type: "tree" },
      { path: "apps/api", mode: "040000", type: "tree" },
      { path: "apps/api/src", mode: "100644", type: "blob" },
      { path: "apps/api/src/module.ts", mode: "100644", type: "blob" },
    ])).toThrow("engineering_patch_tree_ancestor_invalid");

    expect(() => validateEngineeringPatchTreeTargets(update, [
      { path: "apps", mode: "040000", type: "tree" },
      { path: "apps/api", mode: "040000", type: "tree" },
      { path: "apps/api/src", mode: "040000", type: "tree" },
      { path: "apps", mode: "040000", type: "tree" },
      { path: "apps/api", mode: "040000", type: "tree" },
      { path: "apps/api/src", mode: "040000", type: "tree" },
      { path: "apps/api/src/module.ts", mode: "100644", type: "blob" },
    ])).toThrow("engineering_patch_tree_snapshot_invalid");

    expect(() => validateEngineeringPatchTreeTargets(
      validateEngineeringPatchSet([{ path: "apps/api/src/new.ts", operation: "add", content: "" }]),
      [
        { path: "apps", mode: "040000", type: "tree" },
        { path: "apps/api", mode: "040000", type: "tree" },
        { path: "apps/api/src", mode: "040000", type: "tree" },
        { path: "apps/api/src/new.ts", mode: "100644", type: "blob" },
      ],
    )).toThrow("engineering_patch_add_target_exists");

    expect(() => validateEngineeringPatchTreeTargets(
      validateEngineeringPatchSet([{ path: "apps/api/src/new.ts", operation: "add", content: "" }]),
      [{ path: "apps", mode: "040000", type: "tree" },
      { path: "apps/api", mode: "040000", type: "tree" },
      { path: "apps/api/src", mode: "040000", type: "tree" }],
    )).not.toThrow();
  });

  it("rejects malformed Git tree entry paths and mode/type combinations", () => {
    const update = validateEngineeringPatchSet([
      { path: "apps/api/src/module.ts", operation: "update", content: "safe" },
    ]);
    const validParents = [
      { path: "apps", mode: "040000", type: "tree" },
      { path: "apps/api", mode: "040000", type: "tree" },
      { path: "apps/api/src", mode: "040000", type: "tree" },
      { path: "apps/api/src/module.ts", mode: "100644", type: "blob" },
    ];
    for (const invalidEntry of [
      { path: "../escape", mode: "100644", type: "blob" },
      { path: "apps\\api", mode: "100644", type: "blob" },
      { path: "apps/api/src/bad\0name.ts", mode: "100644", type: "blob" },
      { path: "apps/api/src/module.ts", mode: "040000", type: "blob" },
      { path: "apps/api/src/module.ts", mode: "100644", type: "tree" },
      { path: "apps/api/src/module.ts", mode: "100664", type: "blob" },
    ]) {
      expect(() => validateEngineeringPatchTreeTargets(update, [...validParents, invalidEntry]))
        .toThrow("engineering_patch_tree_snapshot_invalid");
    }
  });

  it("enforces patch count, per-file, and aggregate byte limits", () => {
    expect(() => validateEngineeringPatchSet([])).toThrow("engineering_patch_set_size_invalid");
    expect(() => validateEngineeringPatchSet(Array.from({ length: 21 }, (_, i) => ({
      path: `apps/api/src/file${i}.ts`, operation: "add", content: "",
    })))).toThrow("engineering_patch_set_size_invalid");
    expect(() => validateEngineeringPatchSet([{
      path: "apps/api/src/large.ts", operation: "add", content: "x".repeat(128 * 1024 + 1),
    }])).toThrow("engineering_patch_file_too_large");
    expect(() => validateEngineeringPatchSet(Array.from({ length: 5 }, (_, i) => ({
      path: `apps/api/src/file${i}.ts`, operation: "add", content: "x".repeat(110 * 1024),
    })))).toThrow("engineering_patch_set_too_large");
  });
});
