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
  "actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09",
  "timeout-minutes: 10",
  "timeout-minutes: 3",
  "node --check apps/storage-function/src/index.mjs",
  "node --check apps/storage-function/src/engineering-evidence.mjs",
  "npm run typecheck --workspace @mantu/api",
  "npm run build --workspace @mantu/api",
  "npm run build --workspace @mantu/web",
  "npm run typecheck --workspace @mantu/learning-core",
  "npm install --ignore-scripts --no-audit --no-fund --package-lock=false",
  "npm test",
  "runner-session-claim:",
  "environment:",
  "name: mantu-engineering-runner",
  "id-token: write",
  "https://mantu-staging.orghobanik11.workers.dev",
  "/engineering/runner/session/claim",
  "needs: [workflow-contract, runner-session-claim]",
  "ENGINEERING_RUNNER_CLAIM_B64",
  "node --test .mantu-runner-tools/scripts/apply-engineering-runner-patch.node-test.mjs",
  "node .mantu-runner-tools/scripts/apply-engineering-runner-patch.mjs",
  "runner-evidence-upload:",
  "ENGINEERING_SESSION_ID",
  "/engineering/runner/artifacts/capability/oidc",
  "/engineering/runner/session/finalize",
  "finalized.attestation_count !== requirements.length",
  "runner-evidence/",
  "actions: read",
  "GITHUB_TOKEN: ${{ github.token }}",
  "/actions/runs/",
  "/jobs?per_page=100",
  "Ephemeral task validation",
  "validationJob.conclusion !== \"success\"",
  "workflowRun.head_sha !== process.env.GITHUB_SHA",
  "workflowRun.head_branch !== \"main\"",
  "step.status !== \"completed\"",
  "step.conclusion !== \"success\"",
  "step.started_at",
  "step.completed_at",
  "mantu-engineering-runner-upload",
  "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
  "docker pull node:22.23.5-bookworm@sha256:452a97b71465cc1dfb61eddf8e5f3b6f156bab7de21f37d25d8a61eaccc24844",
  "docker run --network=none",
  "run-engineering-offline.sh",
  "npm rebuild --no-audit --no-fund",
  "Checkout runner patch tooling snapshot",
  "node scripts/validate-engineering-runner-workflow.mjs",
  "docker run --network=none --rm --volume",
  "Verify security contract without network access",
  "Test task-scoped patch application without network access",
];
for (const value of required) {
  if (!source.includes(value)) throw new Error(`engineering_runner_workflow_contract_missing:${value}`);
}
const patchStore = readFileSync("apps/api/src/engineering-runner-patch-store.ts", "utf8");
const wranglerConfig = readFileSync("apps/api/wrangler.toml", "utf8");
for (const value of [
  'binding = "ENGINEERING_QUEUE"',
  'queue = "mantu-staging-engineering"',
  'dead_letter_queue = "mantu-staging-engineering-dlq"',
  'ENGINEERING_CONSUMER_ENABLED = "false"',
  'ENGINEERING_QUEUE_CONSUMER_CONFIGURED = "true"',
]) {
  if (!wranglerConfig.includes(value)) throw new Error(`engineering_runner_staging_queue_contract_missing:${value}`);
}
const apiIndex = readFileSync("apps/api/src/index.ts", "utf8");
for (const value of [
  "createEngineeringAutonomousExecutor",
  "consumeEngineeringQueueMessage",
  "ENGINEERING_CONSUMER_ENABLED",
  "ENGINEERING_QUEUE_CONSUMER_CONFIGURED",
  "createEngineeringRunnerR2ObjectStore",
  "ENGINEERING_RUNNER_ATTESTATION_PUBLIC_KEY",
]) {
  if (!apiIndex.includes(value)) throw new Error(`engineering_runner_queue_wiring_contract_missing:${value}`);
}
const patchPlannerSource = readFileSync("apps/api/src/engineering-patch-planner.ts", "utf8");
for (const value of [
  "planEngineeringPatchSet",
  "validateEngineeringPatchSet",
  "context.recordUsage",
  "MAX_CONTEXT_FILES",
  "MAX_CONTEXT_BYTES",
]) {
  if (!patchPlannerSource.includes(value)) throw new Error(`engineering_patch_planner_contract_missing:${value}`);
}
const githubAdapterSource = readFileSync("apps/api/src/engineering-github-adapter.ts", "utf8");
if (!githubAdapterSource.includes("readDefaultBranchHead") || !githubAdapterSource.includes("readBlob")) {
  throw new Error("engineering_patch_planner_repository_read_contract_missing");
}
const consumerSource = readFileSync("apps/api/src/engineering-consumer.ts", "utf8");
if (!consumerSource.includes("claimVerifiedEngineeringTaskForReview")
  || !consumerSource.includes("loadRunnerAttestations")) {
  throw new Error("engineering_runner_review_stage_contract_missing");
}
const finalizationSource = readFileSync("apps/api/src/engineering-runner-finalization-handler.ts", "utf8");
if (!finalizationSource.includes('stage: "runner-completed"')
  || !finalizationSource.includes("completionQueue.send")) {
  throw new Error("engineering_runner_review_enqueue_contract_missing");
}
const patchRunnerScript = readFileSync("scripts/apply-engineering-runner-patch.mjs", "utf8");
if (!patchRunnerScript.includes("runner_patch_canonical_digest_mismatch")
  || !patchRunnerScript.includes("payload.patch_sha256")) {
  throw new Error("engineering_runner_canonical_patch_digest_script_contract_missing");
}
for (const value of [
  "patchObjectSha256",
  "engineering_runner_patch_object_digest_mismatch",
  "engineering_runner_patch_canonical_digest_mismatch",
]) {
  if (!patchStore.includes(value)) throw new Error(`engineering_runner_patch_digest_contract_missing:${value}`);
}
if (/\$\{\{\s*secrets\./i.test(source)) {
  throw new Error("engineering_runner_workflow_must_not_receive_secrets");
}
const oidcPermissionCount = (source.match(/id-token:\s*write/g) ?? []).length;
const claimJobStart = source.indexOf("  runner-session-claim:");
const validationJobStart = source.indexOf("  isolated-validation:");
const uploadJobStart = source.indexOf("  runner-evidence-upload:");
const claimJob = claimJobStart >= 0 && validationJobStart > claimJobStart
  ? source.slice(claimJobStart, validationJobStart)
  : "";
const validationJob = validationJobStart >= 0 && uploadJobStart > validationJobStart
  ? source.slice(validationJobStart, uploadJobStart)
  : "";
const uploadJob = uploadJobStart >= 0 ? source.slice(uploadJobStart) : "";
const hasOidcEnvironment = (job, name) => job.includes("environment:\n      name: " + name)
  && job.includes("id-token: write");
if (oidcPermissionCount !== 2
  || !hasOidcEnvironment(claimJob, "mantu-engineering-runner")
  || !hasOidcEnvironment(uploadJob, "mantu-engineering-runner-upload")
  || source.slice(0, claimJobStart).includes("id-token: write")
  || validationJob.includes("id-token: write")) {
  throw new Error("engineering_runner_oidc_permission_must_be_scoped_to_trusted_control_jobs");
}
if (!claimJob.includes("ACTIONS_ID_TOKEN_REQUEST_URL") || !claimJob.includes("ACTIONS_ID_TOKEN_REQUEST_TOKEN")
  || !claimJob.includes('tokenUrl.searchParams.set("audience", "mantu-engineering-runner")')
  || !claimJob.includes("/engineering/runner/session/claim")
  || !uploadJob.includes("ACTIONS_ID_TOKEN_REQUEST_URL")
  || !uploadJob.includes("ACTIONS_ID_TOKEN_REQUEST_TOKEN")
  || !uploadJob.includes('tokenUrl.searchParams.set("audience", "mantu-engineering-runner-upload")')
  || !uploadJob.includes("GITHUB_TOKEN: ${{ github.token }}")
  || !uploadJob.includes("/actions/runs/")
  || !uploadJob.includes("/engineering/runner/artifacts/capability/oidc")) {
  throw new Error("engineering_runner_oidc_exchange_or_upload_missing");
}
if (validationJob.includes("continue-on-error")) {
  throw new Error("engineering_runner_validation_steps_must_fail_closed");
}
if (validationJob.includes("container:")
  || !validationJob.includes("docker run --network=none")
  || !validationJob.includes("npm install --ignore-scripts")
  || !validationJob.includes("npm rebuild --no-audit --no-fund")
  || !validationJob.includes("docker pull node:22.23.5-bookworm@sha256:452a97b71465cc1dfb61eddf8e5f3b6f156bab7de21f37d25d8a61eaccc24844")) {
  throw new Error("engineering_runner_validation_must_execute_offline_without_package_scripts");
}
const workflowContractJob = source.slice(source.indexOf("  workflow-contract:"), claimJobStart);
if (!workflowContractJob.includes("docker run --network=none")
  || !workflowContractJob.includes("node scripts/validate-engineering-runner-workflow.mjs")
  || !workflowContractJob.includes("node --test scripts/apply-engineering-runner-patch.node-test.mjs")
  || !workflowContractJob.includes("github.event_name == 'push'")
  || !workflowContractJob.includes("github.event_name == 'workflow_dispatch'")) {
  throw new Error("engineering_runner_pr_contract_must_run_without_network_access");
}
if (!validationJob.includes("github.event_name == 'push'")
  || !validationJob.includes("github.sha")
  || !validationJob.includes("needs.workflow-contract.result == 'success'")) {
  throw new Error("engineering_runner_offline_validation_must_run_on_branch_pushes");
}
if (!claimJob.includes("needs: [workflow-contract]")
  || !claimJob.includes("needs.workflow-contract.result == 'success'")) {
  throw new Error("engineering_runner_oidc_claim_must_wait_for_contract_validation");
}
const remoteHeadCheckStep = validationJob.slice(
  validationJob.indexOf("      - name: Verify checked out snapshot"),
  validationJob.indexOf("      - name: Verify pinned Node toolchain"),
);
if (!remoteHeadCheckStep.includes("if: github.event_name == 'workflow_dispatch'")) {
  throw new Error("engineering_runner_remote_head_check_must_be_dispatch_only");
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
if (!defaultConfig.includes('NEON_FILES_FUNCTION_URL = "https://br-green-poetry-bif4ealm-mantufiles.compute.c-5.ap-southeast-1.aws.neon.tech/"')) {
  throw new Error("production_worker_must_use_production_neon_storage_branch");
}
if (!stagingConfig.includes('NEON_FILES_FUNCTION_URL = "https://br-ancient-bread-bixvpx2b-mantufiles.compute.c-5.ap-southeast-1.aws.neon.tech/"')) {
  throw new Error("staging_worker_must_use_staging_neon_storage_branch");
}

const productionDeployWorkflow = readFileSync(".github/workflows/deploy-worker.yml", "utf8");
if (!productionDeployWorkflow.includes("inputs.confirm_production == true")
  || !productionDeployWorkflow.includes("github.event_name == 'workflow_dispatch'")) {
  throw new Error("production_deployment_must_require_explicit_manual_confirmation");
}

const migrationPath = "packages/learning-core/migrations/011_engineering_runner_sessions.sql";
const migration = readFileSync(migrationPath, "utf8");
const requiredMigration = [
  "CREATE TABLE IF NOT EXISTS learning.engineering_runner_sessions",
  "workflow_sha text NOT NULL CHECK (workflow_sha ~",
  "source_sha text NOT NULL CHECK (source_sha ~",
  "claim_jti text NOT NULL CHECK (length(claim_jti) BETWEEN 8 AND 256)",
  "UNIQUE (github_run_id, github_run_attempt)",
  "FOREIGN KEY (run_id, owner_user_id)",
  "FOREIGN KEY (task_id, run_id, owner_user_id)",
  "engineering_runner_sessions_status_expiry_idx",
  "engineering_runner_sessions_task_idx",
  "signed_attestations jsonb NOT NULL DEFAULT '[]'::jsonb",
  "GRANT SELECT, INSERT, UPDATE ON TABLE learning.engineering_runner_sessions TO mantu_app;",
];
for (const value of requiredMigration) {
  if (!migration.includes(value)) throw new Error(`engineering_runner_migration_contract_missing:${value}`);
}
if (!migration.startsWith("BEGIN;\n") || !migration.endsWith("COMMIT;\n")
  || (migration.match(/^COMMIT;$/gm) ?? []).length !== 1
  || migration.includes("\n),\n")) {
  throw new Error("engineering_runner_migration_sql_structure_invalid");
}

const ttlMigrationPath = "packages/learning-core/migrations/013_engineering_runner_session_ttl.sql";
const ttlMigration = readFileSync(ttlMigrationPath, "utf8");
if (!ttlMigration.includes("interval '30 minutes'")
  || !ttlMigration.includes("engineering_runner_sessions_expiry_check")) {
  throw new Error("engineering_runner_session_ttl_migration_contract_missing");
}
const workerSource = readFileSync("apps/api/src/engineering-worker.ts", "utf8");
const sessionStoreSource = readFileSync("apps/api/src/engineering-runner-session-store.ts", "utf8");
if (!workerSource.includes("leaseSeconds > 1800")
  || !sessionStoreSource.includes("interval '30 minutes'")) {
  throw new Error("engineering_runner_lease_window_contract_missing");
}

const leaseMigrationPath = "packages/learning-core/migrations/014_engineering_runner_lease_binding.sql";
const leaseMigration = readFileSync(leaseMigrationPath, "utf8");
for (const value of [
  "ADD COLUMN IF NOT EXISTS lease_token uuid",
  "engineering_runner_sessions_lease_token_required",
  "CHECK (lease_token IS NOT NULL) NOT VALID",
  "engineering_runner_sessions_lease_idx",
]) {
  if (!leaseMigration.includes(value)) throw new Error(`engineering_runner_lease_migration_contract_missing:${value}`);
}
if (!leaseMigration.startsWith("BEGIN;\n") || !leaseMigration.endsWith("COMMIT;\n")
  || (leaseMigration.match(/^COMMIT;$/gm) ?? []).length !== 1) {
  throw new Error("engineering_runner_lease_migration_sql_structure_invalid");
}
const sessionStore = readFileSync("apps/api/src/engineering-runner-session-store.ts", "utf8");
for (const value of [
  "s.lease_token = t.lease_token",
  "t.lease_token = s.lease_token",
  "lease_token, github_run_id",
]) {
  if (!sessionStore.includes(value)) throw new Error(`engineering_runner_session_lease_fence_missing:${value}`);
}
if (!workerSource.includes("active_session.lease_token = t.lease_token")) {
  throw new Error("engineering_runner_completion_lease_fence_missing");
}

const signedMigrationPath = "packages/learning-core/migrations/012_engineering_runner_signed_attestations.sql";
const signedMigration = readFileSync(signedMigrationPath, "utf8");
const requiredSignedMigration = [
  "ADD COLUMN IF NOT EXISTS signed_attestations jsonb NOT NULL DEFAULT '[]'::jsonb",
  "DROP CONSTRAINT IF EXISTS engineering_runner_sessions_signed_attestations_check",
  "ADD CONSTRAINT engineering_runner_sessions_signed_attestations_check",
  "DROP CONSTRAINT IF EXISTS engineering_runner_sessions_finalized_check",
  "jsonb_array_length(signed_attestations) = 7",
];
for (const value of requiredSignedMigration) {
  if (!signedMigration.includes(value)) throw new Error(`engineering_runner_signed_migration_contract_missing:${value}`);
}
if (!signedMigration.startsWith("BEGIN;\n") || !signedMigration.endsWith("COMMIT;\n")
  || (signedMigration.match(/^COMMIT;$/gm) ?? []).length !== 1) {
  throw new Error("engineering_runner_signed_migration_sql_structure_invalid");
}

console.log("Engineering runner workflow, migration, and environment isolation contracts passed.");
