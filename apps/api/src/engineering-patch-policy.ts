import { isNativeAgentPathAllowed, type MantuAgentId } from "@mantu/orchestrator";

export type EngineeringPatchOperation = "add" | "update" | "delete";

export type EngineeringPatch = {
  path: string;
  operation: EngineeringPatchOperation;
  content?: string;
};

export type ValidatedEngineeringPatch = {
  path: string;
  operation: EngineeringPatchOperation;
  content?: string;
};

const MAX_PATCHES = 20;
const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024;
const ALLOWED_ROOTS = new Set(["apps", "packages", "docs"]);
const ALLOWED_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".md"]);
const DENIED_SEGMENTS = new Set([
  ".git", ".github", "node_modules", "vendor", "dist", "build", "generated",
  "migrations", "secrets", "credentials", "certificates",
]);
const DENIED_FILES = new Set([
  "package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb",
  "wrangler.toml", "render.yaml", "dockerfile", "tsconfig.json",
]);

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function validatePath(path: unknown): asserts path is string {
  if (typeof path !== "string" || path.length < 1 || path.length > 400) {
    throw new Error("engineering_patch_path_invalid");
  }
  if (path.includes("\0") || path.includes("\\") || path.startsWith("/") || /^[a-z]:/i.test(path)) {
    throw new Error("engineering_patch_path_invalid");
  }
  const segments = path.split("/");
  if (segments.length < 2 || segments.length > 12 || segments.some((segment) =>
    !segment || segment === "." || segment === ".." || segment.startsWith(".")
      || segment.endsWith(".") || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment)
  )) {
    throw new Error("engineering_patch_path_invalid");
  }
  if (!ALLOWED_ROOTS.has(segments[0])) throw new Error("engineering_patch_path_outside_workspace");
  if (segments.some((segment) => DENIED_SEGMENTS.has(segment.toLowerCase()))) {
    throw new Error("engineering_patch_path_protected");
  }
  const filename = segments.at(-1)!.toLowerCase();
  const windowsDeviceName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename);
  if (windowsDeviceName || DENIED_FILES.has(filename) || /(^|\.)env($|\.)/.test(filename)
    || /\.(pem|key|p12|pfx|crt|cer|der)$/i.test(filename)
    || filename.includes("secret") || filename.includes("credential")) {
    throw new Error("engineering_patch_file_protected");
  }
  const extension = filename.slice(filename.lastIndexOf("."));
  if (!ALLOWED_EXTENSIONS.has(extension)) throw new Error("engineering_patch_file_type_unsupported");
}

export function validateEngineeringPatchSet(value: unknown): ValidatedEngineeringPatch[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PATCHES) {
    throw new Error("engineering_patch_set_size_invalid");
  }
  const seen = new Set<string>();
  let totalBytes = 0;
  const validated: ValidatedEngineeringPatch[] = [];

  for (const candidate of value) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new Error("engineering_patch_invalid");
    }
    const patch = candidate as Record<string, unknown>;
    const keys = Object.keys(patch);
    if (keys.some((key) => !["path", "operation", "content"].includes(key))) {
      throw new Error("engineering_patch_fields_invalid");
    }
    validatePath(patch.path);
    const normalizedPath = patch.path.toLowerCase();
    if (seen.has(normalizedPath)) throw new Error("engineering_patch_duplicate_path");
    seen.add(normalizedPath);

    if (patch.operation !== "add" && patch.operation !== "update" && patch.operation !== "delete") {
      throw new Error("engineering_patch_operation_invalid");
    }
    if (patch.operation === "delete") {
      if ("content" in patch) throw new Error("engineering_patch_delete_content_invalid");
      validated.push({ path: patch.path, operation: "delete" });
      continue;
    }
    if (typeof patch.content !== "string" || patch.content.includes("\0")) {
      throw new Error("engineering_patch_content_invalid");
    }
    const bytes = utf8Bytes(patch.content);
    if (bytes > MAX_FILE_BYTES) throw new Error("engineering_patch_file_too_large");
    totalBytes += bytes;
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error("engineering_patch_set_too_large");
    validated.push({ path: patch.path, operation: patch.operation, content: patch.content });
  }
  return validated;
}

export type EngineeringRepositoryTreeEntry = {
  path: string;
  mode: string;
  type: string;
};

/**
 * Validates patch targets against a recursive Git tree snapshot.
 * Git symlinks (mode 120000) are rejected both at the target and in
 * every parent directory so writes cannot escape the repository workspace.
 */
export function validateEngineeringPatchTreeTargets(
  patches: readonly ValidatedEngineeringPatch[],
  treeEntries: readonly EngineeringRepositoryTreeEntry[],
): void {
  const entries = new Map<string, EngineeringRepositoryTreeEntry>();
  for (const entry of treeEntries) {
    if (!entry || typeof entry.path !== "string" || typeof entry.mode !== "string"
      || typeof entry.type !== "string" || entry.path.length === 0
      || entry.path.startsWith("/") || entry.path.endsWith("/")
      || entry.path.includes("\\") || entry.path.includes("\0")
      || entry.path.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
      throw new Error("engineering_patch_tree_snapshot_invalid");
    }
    const validModeType = (entry.mode === "040000" && entry.type === "tree")
      || ((entry.mode === "100644" || entry.mode === "100755" || entry.mode === "120000")
        && entry.type === "blob")
      || (entry.mode === "160000" && entry.type === "commit");
    if (!validModeType || entries.has(entry.path)) {
      throw new Error("engineering_patch_tree_snapshot_invalid");
    }
    entries.set(entry.path, entry);
  }

  for (const patch of patches) {
    validatePath(patch.path);
    if (patch.operation !== "add" && patch.operation !== "update" && patch.operation !== "delete") {
      throw new Error("engineering_patch_operation_invalid");
    }
    const segments = patch.path.split("/");
    for (let index = 1; index < segments.length; index += 1) {
      const ancestor = entries.get(segments.slice(0, index).join("/"));
      if (ancestor?.mode === "120000") {
        throw new Error("engineering_patch_symlink_ancestor");
      }
      // A recursive Git tree response must include every parent directory.
      // Missing or non-tree ancestors indicate an incomplete/inconsistent snapshot;
      // fail closed rather than attempting to write against it.
      if (!ancestor || ancestor.type !== "tree" || ancestor.mode !== "040000") {
        throw new Error("engineering_patch_tree_ancestor_invalid");
      }
    }
    const target = entries.get(patch.path);
    if (target?.mode === "120000") throw new Error("engineering_patch_symlink_target");
    if (patch.operation === "add" && target) throw new Error("engineering_patch_add_target_exists");
    if ((patch.operation === "update" || patch.operation === "delete")
      && (!target || target.type !== "blob" || target.mode !== "100644" && target.mode !== "100755")) {
      throw new Error("engineering_patch_target_not_regular_file");
    }
  }
}


/** Enforces specialist ownership after the general patch safety policy. */
export function validateEngineeringAgentPatchSet(
  agentId: MantuAgentId,
  value: unknown,
): ValidatedEngineeringPatch[] {
  const patches = validateEngineeringPatchSet(value);
  for (const patch of patches) {
    if (!isNativeAgentPathAllowed(agentId, patch.path)) {
      throw new Error("engineering_patch_outside_agent_scope");
    }
  }
  return patches;
}
