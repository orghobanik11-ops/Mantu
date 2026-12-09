import { constants as fsConstants } from "node:fs";
import { existsSync, lstatSync, mkdirSync, openSync, closeSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const ROOTS = new Set(["apps", "packages", "docs"]);
const EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".md"]);
const DENIED_SEGMENTS = new Set([".git", ".github", "node_modules", "vendor", "dist", "build", "generated", "migrations", "secrets", "credentials", "certificates"]);
const DENIED_FILES = new Set(["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "wrangler.toml", "render.yaml", "dockerfile", "tsconfig.json"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA40 = /^[a-f0-9]{40}$/i;

function validatePath(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 400
    || value.includes("\0") || value.includes("\\") || value.startsWith("/") || /^[a-z]:/i.test(value)) {
    throw new Error("runner_patch_path_invalid");
  }
  const parts = value.split("/");
  if (parts.length < 2 || parts.length > 12 || !ROOTS.has(parts[0])
    || parts.some((part) => !part || part === "." || part === ".." || part.startsWith(".")
      || part.endsWith(".") || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part))) {
    throw new Error("runner_patch_path_protected");
  }
  if (parts.some((part) => DENIED_SEGMENTS.has(part.toLowerCase()))) throw new Error("runner_patch_path_protected");
  const filename = parts.at(-1).toLowerCase();
  if (DENIED_FILES.has(filename) || /(^|\.)env($|\.)/.test(filename)
    || /\.(pem|key|p12|pfx|crt|cer|der)$/i.test(filename)
    || filename.includes("secret") || filename.includes("credential")
    || !EXTENSIONS.has(filename.slice(filename.lastIndexOf(".")))) {
    throw new Error("runner_patch_file_protected");
  }
  return parts;
}

export function validateRunnerPatchPayload(payload, expected) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || typeof payload.session_id !== "string" || !UUID.test(payload.session_id) || payload.run_id !== expected.runId
    || payload.task_id !== expected.taskId || typeof payload.base_head_sha !== "string"
    || !SHA40.test(payload.base_head_sha) || typeof expected.targetSha !== "string" || !SHA40.test(expected.targetSha)
    || payload.base_head_sha.toLowerCase() !== expected.targetSha.toLowerCase() || !Array.isArray(payload.patch_set)
    || payload.patch_set.length < 1 || payload.patch_set.length > 20) {
    throw new Error("runner_patch_claim_context_invalid");
  }
  const canonicalPatches = payload.patch_set.map((patch) => ({
    path: patch.path,
    operation: patch.operation,
    content: patch.content ?? null,
  })).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const canonical = JSON.stringify({
    baseHeadSha: payload.base_head_sha.toLowerCase(),
    patches: canonicalPatches,
  });
  const canonicalDigest = createHash("sha256").update(canonical, "utf8").digest("hex");
  if (canonicalDigest !== payload.patch_sha256.toLowerCase()) {
    throw new Error("runner_patch_canonical_digest_mismatch");
  }

  const seen = new Set();
  let total = 0;
  const patches = [];
  for (const patch of payload.patch_set) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)
      || Object.keys(patch).some((key) => !["path", "operation", "content"].includes(key))) {
      throw new Error("runner_patch_entry_invalid");
    }
    const parts = validatePath(patch.path);
    const normalized = patch.path.toLowerCase();
    if (seen.has(normalized)) throw new Error("runner_patch_duplicate_path");
    seen.add(normalized);
    if (!["add", "update", "delete"].includes(patch.operation)) throw new Error("runner_patch_operation_invalid");
    if (patch.operation === "delete") {
      if (Object.hasOwn(patch, "content")) throw new Error("runner_patch_delete_content_invalid");
      patches.push({ path: patch.path, operation: patch.operation, parts });
    } else {
      if (typeof patch.content !== "string" || patch.content.includes("\0")) throw new Error("runner_patch_content_invalid");
      const bytes = Buffer.byteLength(patch.content, "utf8");
      if (bytes > 128 * 1024) throw new Error("runner_patch_file_too_large");
      total += bytes;
      if (total > 512 * 1024) throw new Error("runner_patch_set_too_large");
      patches.push({ path: patch.path, operation: patch.operation, content: patch.content, parts });
    }
  }
  return patches;
}

function assertNoSymlinkPath(root, parts, includeLeaf = true) {
  let current = root;
  const limit = includeLeaf ? parts.length : parts.length - 1;
  for (let i = 0; i < limit; i += 1) {
    current = path.join(current, parts[i]);
    if (!existsSync(current)) continue;
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error("runner_patch_symlink_path_rejected");
    if (i < limit - 1 && !stat.isDirectory()) throw new Error("runner_patch_parent_not_directory");
  }
}

export function applyRunnerPatchPayload(payload, expected, workspace = process.cwd()) {
  const patches = validateRunnerPatchPayload(payload, expected);
  const root = realpathSync(workspace);
  for (const patch of patches) {
    const target = path.resolve(root, ...patch.parts);
    if (!target.startsWith(root + path.sep)) throw new Error("runner_patch_path_escape");
    assertNoSymlinkPath(root, patch.parts, true);
    const parent = path.dirname(target);
    mkdirSync(parent, { recursive: true });
    assertNoSymlinkPath(root, patch.parts, false);
    if (patch.operation === "add") {
      const fd = openSync(target, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0), 0o644);
      try { writeFileSync(fd, patch.content, "utf8"); } finally { closeSync(fd); }
    } else if (patch.operation === "update") {
      if (!existsSync(target) || !lstatSync(target).isFile()) throw new Error("runner_patch_update_target_missing");
      const fd = openSync(target, fsConstants.O_WRONLY | fsConstants.O_TRUNC | (fsConstants.O_NOFOLLOW ?? 0));
      try { writeFileSync(fd, patch.content, "utf8"); } finally { closeSync(fd); }
    } else {
      if (!existsSync(target) || !lstatSync(target).isFile()) throw new Error("runner_patch_delete_target_missing");
      unlinkSync(target);
    }
  }
  return { applied: patches.length, sessionId: payload.session_id, baseHeadSha: payload.base_head_sha };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const encoded = process.env.ENGINEERING_RUNNER_CLAIM_B64 ?? "";
  const expected = {
    runId: process.env.ENGINEERING_RUN_ID ?? "",
    taskId: process.env.ENGINEERING_TASK_ID ?? "",
    targetSha: process.env.TARGET_SHA ?? "",
  };
  if (!encoded || encoded.length > 950_000) throw new Error("runner_patch_claim_missing_or_too_large");
  const payload = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  const actualHead = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (actualHead.toLowerCase() !== expected.targetSha.toLowerCase()) throw new Error("runner_patch_checkout_sha_mismatch");
  const result = applyRunnerPatchPayload(payload, expected);
  process.stdout.write(JSON.stringify(result) + "\n");
}
