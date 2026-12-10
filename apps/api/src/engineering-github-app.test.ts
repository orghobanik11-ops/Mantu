import { describe, expect, it, vi } from "vitest";
import { createEngineeringGitHubAppClient } from "./engineering-github-app.js";

function base64(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}
async function testKeyPem(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: "SHA-256" }, true, ["sign","verify"]);
  const der = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  return `-----BEGIN PRIVATE KEY-----\n${base64(der)}\n-----END PRIVATE KEY-----`;
}
function response(body: unknown, status = 201) {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function decodePart(token: string) {
  const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(part + "=".repeat((4 - part.length % 4) % 4)));
}

describe("Engineering GitHub App client", () => {
  it("mints a repository-scoped Actions token and dispatches the trusted workflow", async () => {
    const pem = await testKeyPem();
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ token: "ghs_short_lived_installation_token", expires_at: "2026-12-09T19:00:00Z" }))
      .mockResolvedValueOnce(response(null, 204));
    const client = createEngineeringGitHubAppClient({ appId: "12345", installationId: "67890", privateKeyPem: pem }, { fetcher, now: () => Date.parse("2026-12-09T18:00:00Z") });
    await client.dispatchEngineeringWorkflow({
      runId: "11111111-1111-4111-8111-111111111111",
      taskId: "22222222-2222-4222-8222-222222222222",
      targetRef: "mantu/engineering/11111111-1111-4111-8111-111111111111",
      targetSha: "a".repeat(40),
    });
    const tokenRequest = fetcher.mock.calls[0][1] as RequestInit;
    expect(tokenRequest.headers).toMatchObject({ authorization: expect.stringMatching(/^Bearer /) });
    const appJwt = (tokenRequest.headers as Record<string,string>).authorization.slice(7);
    expect(decodePart(appJwt)).toMatchObject({ iss: "12345", iat: 1796839140, exp: 1796839680 });
    expect(JSON.parse(String(tokenRequest.body))).toEqual({
      repository_ids: [1480627544], permissions: { actions: "write" },
    });
    expect(fetcher.mock.calls[1][0]).toContain("/repos/orghobanik11-ops/Mantu/actions/workflows/engineering-runner.yml/dispatches");
    expect(JSON.parse(String((fetcher.mock.calls[1][1] as RequestInit).body))).toMatchObject({
      ref: "main",
      inputs: { run_id: "11111111-1111-4111-8111-111111111111", task_id: "22222222-2222-4222-8222-222222222222", target_ref: "mantu/engineering/11111111-1111-4111-8111-111111111111", target_sha: "a".repeat(40) },
    });
  });
  it("caches tokens only within the requested permission set", async () => {
    const pem = await testKeyPem();
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ token: "ghs_short_lived_installation_token", expires_at: "2026-12-09T19:00:00Z" }))
      .mockResolvedValueOnce(response({}))
      .mockResolvedValueOnce(response({}));
    const client = createEngineeringGitHubAppClient({ appId: "12345", installationId: "67890", privateKeyPem: pem }, { fetcher, now: () => Date.parse("2026-12-09T18:00:00Z") });
    await client.createEngineeringBranch("mantu/engineering/11111111-1111-4111-8111-111111111111", "a".repeat(40));
    await client.createEngineeringBranch("mantu/engineering/22222222-2222-4222-8222-222222222222", "b".repeat(40));
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("creates a missing feature branch and verifies the expected base SHA", async () => {
    const pem = await testKeyPem();
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ token: "ghs_short_lived_installation_token", expires_at: "2026-12-09T19:00:00Z" }))
      .mockResolvedValueOnce(response({ message: "Not Found" }, 404))
      .mockResolvedValueOnce(response({ ref: "refs/heads/mantu/engineering/11111111-22222222" }, 201));
    const client = createEngineeringGitHubAppClient({ appId: "12345", installationId: "67890", privateKeyPem: pem }, { fetcher, now: () => Date.parse("2026-12-09T18:00:00Z") });
    await client.ensureEngineeringBranch("mantu/engineering/11111111-22222222", "a".repeat(40));
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[1][0]).toContain("/git/ref/heads/mantu/engineering/11111111-22222222");
    expect(JSON.parse(String((fetcher.mock.calls[2][1] as RequestInit).body))).toEqual({
      ref: "refs/heads/mantu/engineering/11111111-22222222", sha: "a".repeat(40),
    });
  });
  it("returns an existing draft PR instead of creating a duplicate", async () => {
    const pem = await testKeyPem();
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ token: "ghs_short_lived_installation_token", expires_at: "2026-12-09T19:00:00Z" }))
      .mockResolvedValueOnce(response([{ number: 42, html_url: "https://github.com/orghobanik11-ops/Mantu/pull/42" }], 200));
    const client = createEngineeringGitHubAppClient({ appId: "12345", installationId: "67890", privateKeyPem: pem }, { fetcher, now: () => Date.parse("2026-12-09T18:00:00Z") });
    await expect(client.createEngineeringPullRequest({
      branch: "mantu/engineering/11111111-22222222",
      title: "Montu engineering task",
      body: "Automated, reviewed change.",
      draft: true,
    })).resolves.toEqual({ number: 42, url: "https://github.com/orghobanik11-ops/Mantu/pull/42" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("rejects non-engineering refs and invalid workflow inputs before network access", async () => {
    const fetcher = vi.fn();
    const client = createEngineeringGitHubAppClient({ appId: "12345", installationId: "67890", privateKeyPem: "invalid" }, { fetcher });
    await expect(client.createEngineeringBranch("main", "a".repeat(40))).rejects.toThrow("github_app_branch_input_invalid");
    await expect(client.dispatchEngineeringWorkflow({
      runId: "bad", taskId: "22222222-2222-4222-8222-222222222222",
      targetRef: "main", targetSha: "a".repeat(40),
    })).rejects.toThrow("github_app_workflow_dispatch_input_invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
