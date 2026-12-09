import { readFileSync } from "node:fs";

const path = ".github/workflows/engineering-runner.yml";
const source = readFileSync(path, "utf8");
const required = [
  "contents: read",
  "persist-credentials: false",
  "target_ref:",
  "git ls-remote --exit-code origin refs/heads/$TARGET_REF",
  "mantu\\/engineering\\/",
  'refs/heads/main',
  "timeout-minutes: 30",
  "retention-days: 1",
  "node --check apps/storage-function/src/index.mjs",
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
console.log("Engineering runner workflow contract passed.");
