import { createRemoteJWKSet, jwtVerify } from "jose";

export const ENGINEERING_RUNNER_OIDC_AUDIENCE = "mantu-engineering-runner";
export const ENGINEERING_RUNNER_UPLOAD_OIDC_AUDIENCE = "mantu-engineering-runner-upload";
export const ENGINEERING_RUNNER_UPLOAD_ENVIRONMENT = "mantu-engineering-runner-upload";
export const ENGINEERING_RUNNER_GITHUB_REPOSITORY = "orghobanik11-ops/Mantu";
export const ENGINEERING_RUNNER_GITHUB_REPOSITORY_ID = "1480627544";
export const ENGINEERING_RUNNER_GITHUB_OWNER_ID = "337343749";
export const ENGINEERING_RUNNER_GITHUB_WORKFLOW_REF =
  "orghobanik11-ops/Mantu/.github/workflows/engineering-runner.yml@refs/heads/main";
export const ENGINEERING_RUNNER_GITHUB_SUBJECT =
  "repo:orghobanik11-ops@337343749/Mantu@1480627544:environment:mantu-engineering-runner";
export const ENGINEERING_RUNNER_GITHUB_LEGACY_SUBJECT =
  "repo:orghobanik11-ops/Mantu:environment:mantu-engineering-runner";
export const ENGINEERING_RUNNER_GITHUB_UPLOAD_SUBJECT =
  "repo:orghobanik11-ops@337343749/Mantu@1480627544:environment:mantu-engineering-runner-upload";
export const ENGINEERING_RUNNER_GITHUB_UPLOAD_LEGACY_SUBJECT =
  "repo:orghobanik11-ops/Mantu:environment:mantu-engineering-runner-upload";

const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";
const GITHUB_JWKS = createRemoteJWKSet(new URL("https://token.actions.githubusercontent.com/.well-known/jwks"));
const SHA40 = /^[a-f0-9]{40}$/i;

export type VerifiedEngineeringRunnerIdentity = {
  repository: string;
  repositoryId: string;
  workflowRef: string;
  workflowSha: string;
  sourceSha: string;
  ref: string;
  eventName: "schedule" | "workflow_dispatch";
  environment: string;
  runnerEnvironment: string;
  runId: number;
  runAttempt: number;
  jti: string;
  actor: string;
  jobWorkflowRef: string | null;
};

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export async function verifyEngineeringRunnerOidcToken(
  token: string,
  options: {
    verify?: typeof jwtVerify;
    jwks?: ReturnType<typeof createRemoteJWKSet>;
    purpose?: "claim" | "upload";
  } = {},
): Promise<VerifiedEngineeringRunnerIdentity | null> {
  if (typeof token !== "string" || token.length < 100 || token.length > 16_384) return null;
  try {
    const verify = options.verify ?? jwtVerify;
    const jwks = options.jwks ?? GITHUB_JWKS;
    const purpose = options.purpose ?? "claim";
    const expectedAudience = purpose === "upload" ? ENGINEERING_RUNNER_UPLOAD_OIDC_AUDIENCE : ENGINEERING_RUNNER_OIDC_AUDIENCE;
    const expectedEnvironment = purpose === "upload" ? ENGINEERING_RUNNER_UPLOAD_ENVIRONMENT : "mantu-engineering-runner";
    const expectedSubjects = purpose === "upload"
      ? [ENGINEERING_RUNNER_GITHUB_UPLOAD_SUBJECT, ENGINEERING_RUNNER_GITHUB_UPLOAD_LEGACY_SUBJECT]
      : [ENGINEERING_RUNNER_GITHUB_SUBJECT, ENGINEERING_RUNNER_GITHUB_LEGACY_SUBJECT];
    const { payload } = await verify(token, jwks, {
      issuer: GITHUB_ISSUER,
      audience: expectedAudience,
      clockTolerance: 5,
    });
    const repository = nonEmptyString(payload.repository);
    const repositoryId = nonEmptyString(payload.repository_id);
    const repositoryOwnerId = nonEmptyString(payload.repository_owner_id);
    const workflowRef = nonEmptyString(payload.workflow_ref);
    const workflowSha = nonEmptyString(payload.workflow_sha);
    const sourceSha = nonEmptyString(payload.sha);
    const ref = nonEmptyString(payload.ref);
    const eventName = nonEmptyString(payload.event_name);
    const environment = nonEmptyString(payload.environment);
    const runnerEnvironment = nonEmptyString(payload.runner_environment);
    const subject = nonEmptyString(payload.sub);
    const actor = nonEmptyString(payload.actor);
    const jti = nonEmptyString(payload.jti);
    const runId = Number(payload.run_id);
    const runAttempt = Number(payload.run_attempt);
    if (repository !== ENGINEERING_RUNNER_GITHUB_REPOSITORY
      || repositoryId !== ENGINEERING_RUNNER_GITHUB_REPOSITORY_ID
      || repositoryOwnerId !== ENGINEERING_RUNNER_GITHUB_OWNER_ID
      || workflowRef !== ENGINEERING_RUNNER_GITHUB_WORKFLOW_REF
      || !expectedSubjects.includes(subject ?? "")
      || ref !== "refs/heads/main"
      || (eventName !== "schedule" && eventName !== "workflow_dispatch")
      || environment !== expectedEnvironment
      || runnerEnvironment !== "github-hosted"
      || !workflowSha || !SHA40.test(workflowSha)
      || !sourceSha || !SHA40.test(sourceSha)
      || !Number.isSafeInteger(runId) || runId < 1
      || !Number.isSafeInteger(runAttempt) || runAttempt < 1
      || !jti || jti.length > 256 || !actor) {
      return null;
    }
    return {
      repository,
      repositoryId,
      workflowRef,
      workflowSha,
      sourceSha,
      ref,
      eventName,
      environment,
      runnerEnvironment,
      runId,
      runAttempt,
      jti,
      actor,
      jobWorkflowRef: nonEmptyString(payload.job_workflow_ref),
    };
  } catch {
    return null;
  }
}
