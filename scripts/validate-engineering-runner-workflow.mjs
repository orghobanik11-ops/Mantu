import { readFileSync } from "node:fs";

const path = ".github/workflows/engineering-runner.yml";
const source = readFileSync(path, "utf8");
const required = [
  "contents: read",
  "persist-credentials: false",
  "git config --global --add safe.directory \"$GITHUB_WORKSPACE\"",
  "target_ref:",
  "git ls-remote --exit-code origin refs/heads/$TARGET_REF",
  "mantu\\/engineering\\/",
  'refs/heads/main',
  "runs-on: ubuntu-24.04",
  "image: node:22.23.5-bookworm@sha256:452a97b71465cc1dfb61eddf8e5f3b6f156bab7de21f37d25d8a61eaccc24844",
  "node --version",
  "runner_host_label: \"ubuntu-24.04\"",
  "runner_container_os: containerOs",
  "actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09",
  "actions/upload-artifact@330a01c490aca151604b8cf639adc76d48f6c5d4",
  "timeout-minutes: 30",
  "retention-days: 1",
  "node --check apps/storage-function/src/index.mjs",
  "node --check apps/storage-function/src/engineering-evidence.mjs",
  "npm run typecheck --workspace @mantu/api",
  "npm run build --workspace @mantu/api",
  "npm run build --workspace @mantu/web",
  "npm run typecheck --workspace @mantu/learning-core",
  "npm install --no-audit --no-fund",
  "npm test",
  "Unsigned runner report",
];
for (const value of required) {
  if (!source.includes(value)) throw new Error(`engineering_runner_workflow_contract_missing:${value}`);
}
if (/\$\{\{\s*secrets\./i.test(source)) {
  throw new Error("engineering_runner_workflow_must_not_receive_secrets");
}
if (/id-token:\s*write/.test(source)) {
  throw new Error("engineering_runner_workflow_must_not_mint_oidc_tokens");
}
const actionRefs = [...source.matchAll(/^\s*uses:\s*[^@\s]+@([^\s#]+).*$/gm)];
if (actionRefs.length < 3 || actionRefs.some((match) => !/^[a-f0-9]{40}$/i.test(match[1]))) {
  throw new Error("engineering_runner_actions_must_be_pinned_to_full_commit_sha");
}
if (!source.includes("workflow_dispatch:") || !source.includes("pull_request:")) {
  throw new Error("engineering_runner_workflow_events_missing");
}
const wrangler = readFileSync("apps/api/wrangler.toml", "utf8");
const defaultConfig = wrangler.split("[env.staging]")[0] ?? "";
const stagingConfig = wrangler.split("[env.staging.vars]")[1] ?? "";
if (!defaultConfig.includes('NEON_FILES_FUNCTION_URL = "https://br-wispy-truth-bifce53z-mantufiles.compute.c-5.ap-southeast-1.aws.neon.tech/"')) {
  throw new Error("production_worker_must_use_production_neon_storage_branch");
}
if (!stagingConfig.includes('NEON_FILES_FUNCTION_URL = "https://br-green-poetry-bif4ealm-mantufiles.compute.c-5.ap-southeast-1.aws.neon.tech/"')) {
  throw new Error("staging_worker_must_use_staging_neon_storage_branch");
}
console.log("Engineering runner workflow and environment isolation contracts passed.");
