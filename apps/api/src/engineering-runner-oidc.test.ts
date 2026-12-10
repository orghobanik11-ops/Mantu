import { describe, expect, it, vi } from "vitest";
import {
  ENGINEERING_RUNNER_GITHUB_REPOSITORY,
  ENGINEERING_RUNNER_GITHUB_REPOSITORY_ID,
  ENGINEERING_RUNNER_GITHUB_OWNER_ID,
  ENGINEERING_RUNNER_GITHUB_SUBJECT,
  ENGINEERING_RUNNER_GITHUB_LEGACY_SUBJECT,
  ENGINEERING_RUNNER_GITHUB_UPLOAD_SUBJECT,
  ENGINEERING_RUNNER_GITHUB_UPLOAD_LEGACY_SUBJECT,
  ENGINEERING_RUNNER_GITHUB_WORKFLOW_REF,
  ENGINEERING_RUNNER_UPLOAD_ENVIRONMENT,
  ENGINEERING_RUNNER_UPLOAD_OIDC_AUDIENCE,
  verifyEngineeringRunnerOidcToken,
} from "./engineering-runner-oidc.js";

const payload = {
  repository: ENGINEERING_RUNNER_GITHUB_REPOSITORY,
  repository_id: ENGINEERING_RUNNER_GITHUB_REPOSITORY_ID,
  repository_owner_id: ENGINEERING_RUNNER_GITHUB_OWNER_ID,
  repository_owner: "orghobanik11-ops",
  workflow_ref: ENGINEERING_RUNNER_GITHUB_WORKFLOW_REF,
  workflow_sha: "a".repeat(40),
  sha: "b".repeat(40),
  ref: "refs/heads/main",
  event_name: "workflow_dispatch",
  environment: "mantu-engineering-runner",
  runner_environment: "github-hosted",
  sub: ENGINEERING_RUNNER_GITHUB_SUBJECT,
  actor: "orghobanik11",
  run_id: "123456789",
  run_attempt: "2",
  jti: "github-oidc-token-jti-1234567890",
  job_workflow_ref: ENGINEERING_RUNNER_GITHUB_WORKFLOW_REF,
};

function verifier(returned: Record<string, unknown> = payload) {
  return vi.fn(async (_token: string, _jwks: unknown, options: unknown) => ({
    payload: returned,
    protectedHeader: { alg: "RS256" },
  }));
}

describe("GitHub Actions runner OIDC verification", () => {
  it("accepts only a signed token from the trusted repository, workflow, branch, event and environment", async () => {
    const verify = verifier();
    const result = await verifyEngineeringRunnerOidcToken("x".repeat(200), { verify: verify as any });
    expect(result).toMatchObject({
      repository: ENGINEERING_RUNNER_GITHUB_REPOSITORY,
      repositoryId: ENGINEERING_RUNNER_GITHUB_REPOSITORY_ID,
      workflowRef: ENGINEERING_RUNNER_GITHUB_WORKFLOW_REF,
      workflowSha: "a".repeat(40),
      sourceSha: "b".repeat(40),
      ref: "refs/heads/main",
      eventName: "workflow_dispatch",
      environment: "mantu-engineering-runner",
      runnerEnvironment: "github-hosted",
      runId: 123456789,
      runAttempt: 2,
    });
    expect(verify).toHaveBeenCalledWith("x".repeat(200), expect.anything(), expect.objectContaining({
      issuer: "https://token.actions.githubusercontent.com",
      audience: "mantu-engineering-runner",
    }));
  });

  it("accepts GitHub's default environment subject when immutable repository IDs and workflow claims match", async () => {
    const verify = verifier({ ...payload, sub: ENGINEERING_RUNNER_GITHUB_LEGACY_SUBJECT });
    await expect(verifyEngineeringRunnerOidcToken("x".repeat(200), { verify: verify as any })).resolves.toMatchObject({
      repositoryId: ENGINEERING_RUNNER_GITHUB_REPOSITORY_ID,
      ref: "refs/heads/main",
      environment: "mantu-engineering-runner",
    });
  });


  it("separates artifact-upload OIDC from the session-claim job", async () => {
    const uploadPayload = {
      ...payload,
      environment: ENGINEERING_RUNNER_UPLOAD_ENVIRONMENT,
      sub: ENGINEERING_RUNNER_GITHUB_UPLOAD_SUBJECT,
    };
    const verify = verifier(uploadPayload);
    await expect(verifyEngineeringRunnerOidcToken("x".repeat(200), {
      verify: verify as any, purpose: "upload",
    })).resolves.toMatchObject({ environment: ENGINEERING_RUNNER_UPLOAD_ENVIRONMENT });
    expect(verify).toHaveBeenCalledWith("x".repeat(200), expect.anything(), expect.objectContaining({
      audience: ENGINEERING_RUNNER_UPLOAD_OIDC_AUDIENCE,
    }));
    await expect(verifyEngineeringRunnerOidcToken("x".repeat(200), {
      verify: verifier(uploadPayload) as any,
    })).resolves.toBeNull();
    await expect(verifyEngineeringRunnerOidcToken("x".repeat(200), {
      verify: verifier(payload) as any, purpose: "upload",
    })).resolves.toBeNull();
  });

  it("accepts the legacy subject only for the matching upload environment", async () => {
    const uploadPayload = {
      ...payload,
      environment: ENGINEERING_RUNNER_UPLOAD_ENVIRONMENT,
      sub: ENGINEERING_RUNNER_GITHUB_UPLOAD_LEGACY_SUBJECT,
    };
    await expect(verifyEngineeringRunnerOidcToken("x".repeat(200), {
      verify: verifier(uploadPayload) as any, purpose: "upload",
    })).resolves.toMatchObject({ environment: ENGINEERING_RUNNER_UPLOAD_ENVIRONMENT });
  });

  it.each([
    ["wrong repository", { repository: "attacker/repo" }],
    ["wrong repository id", { repository_id: "1" }],
    ["wrong owner id", { repository_owner_id: "1" }],
    ["wrong workflow", { workflow_ref: "attacker/repo/.github/workflows/evil.yml@refs/heads/main" }],
    ["wrong workflow ref", { ref: "refs/heads/feature" }],
    ["pull request event", { event_name: "pull_request" }],
    ["unconfigured scheduled event", { event_name: "schedule" }],
    ["wrong environment", { environment: "production" }],
    ["wrong runner", { runner_environment: "self-hosted" }],
    ["wrong subject", { sub: "repo:attacker/repo:environment:mantu-engineering-runner" }],
    ["malformed run id", { run_id: "0" }],
    ["missing jti", { jti: "" }],
    ["malformed workflow sha", { workflow_sha: "not-a-sha" }],
    ["malformed source sha", { sha: "not-a-sha" }],
  ])("rejects %s", async (_label, override) => {
    const verify = verifier({ ...payload, ...override });
    await expect(verifyEngineeringRunnerOidcToken("x".repeat(200), { verify: verify as any })).resolves.toBeNull();
  });

  it("rejects malformed or unverifiable tokens", async () => {
    await expect(verifyEngineeringRunnerOidcToken("short")).resolves.toBeNull();
    const verify = vi.fn(async () => { throw new Error("invalid_signature"); });
    await expect(verifyEngineeringRunnerOidcToken("x".repeat(200), { verify: verify as any })).resolves.toBeNull();
  });
});
