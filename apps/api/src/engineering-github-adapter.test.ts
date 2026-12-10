import { describe, expect, it, vi } from "vitest";
import { createEngineeringGitHubAdapter } from "./engineering-github-adapter.js";

const SHA = "a".repeat(40);
const TREE = "b".repeat(40);

function jsonResponse(value: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("engineering GitHub REST adapter", () => {
  it("reads branch heads and complete recursive tree snapshots", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        commit: { sha: SHA, commit: { tree: { sha: TREE } }, parents: [{ sha: "c".repeat(40) }] },
      }))
      .mockResolvedValueOnce(jsonResponse({
        sha: TREE,
        truncated: false,
        tree: [{ path: "apps", mode: "040000", type: "tree", sha: "c".repeat(40) }],
      }));
    const adapter = createEngineeringGitHubAdapter({
      owner: "orghobanik11-ops",
      repository: "Mantu",
      token: "test-token",
      fetcher,
    });

    await expect(adapter.readBranchHead("mantu/engineering/run-1"))
      .resolves.toEqual({ commitSha: SHA, treeSha: TREE, parentSha: "c".repeat(40) });
    await expect(adapter.readRecursiveTree(TREE)).resolves.toEqual({
      sha: TREE,
      truncated: false,
      entries: [{ path: "apps", mode: "040000", type: "tree", sha: "c".repeat(40) }],
    });
    expect(fetcher.mock.calls[0][0]).toBe(
      "https://api.github.com/repos/orghobanik11-ops/Mantu/branches/mantu%2Fengineering%2Frun-1",
    );
    expect(fetcher.mock.calls[1][0]).toBe(
      `https://api.github.com/repos/orghobanik11-ops/Mantu/git/trees/${TREE}?recursive=1`,
    );
    expect((fetcher.mock.calls[0][1]?.headers as Record<string, string>).Authorization)
      .toBe("Bearer test-token");
    expect(fetcher.mock.calls[0][1]?.redirect).toBe("error");
    expect(fetcher.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("reads a commit's base tree for safe branch-update recovery", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse({ tree: { sha: TREE } }));
    const adapter = createEngineeringGitHubAdapter({
      owner: "orghobanik11-ops", repository: "Mantu", token: "test-token", fetcher,
    });
    await expect(adapter.readCommitTree(SHA)).resolves.toEqual({ treeSha: TREE });
    expect(fetcher.mock.calls[0][0]).toBe(
      `https://api.github.com/repos/orghobanik11-ops/Mantu/git/commits/${SHA}`,
    );
  });

  it("reads the default branch and bounded UTF-8 blobs for patch planning", async () => {
    const content = "export const safe = true;\n";
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        commit: { sha: SHA, commit: { tree: { sha: TREE } } },
      }))
      .mockResolvedValueOnce(jsonResponse({ encoding: "base64", content: btoa(content) }));
    const adapter = createEngineeringGitHubAdapter({
      owner: "orghobanik11-ops", repository: "Mantu", token: "test-token", fetcher,
    });
    await expect(adapter.readDefaultBranchHead()).resolves.toEqual({ commitSha: SHA, treeSha: TREE });
    await expect(adapter.readBlob(SHA)).resolves.toBe(content);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("rejects non-UTF8 repository blobs", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse({ encoding: "base64", content: btoa(String.fromCharCode(255)) }));
    const adapter = createEngineeringGitHubAdapter({
      owner: "orghobanik11-ops", repository: "Mantu", token: "test-token", fetcher,
    });
    await expect(adapter.readBlob(SHA)).rejects.toThrow("engineering_repository_blob_not_utf8");
  });

  it("creates blobs, trees, commits, and updates refs without force", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ sha: SHA }))
      .mockResolvedValueOnce(jsonResponse({ sha: TREE }))
      .mockResolvedValueOnce(jsonResponse({ sha: "d".repeat(40) }))
      .mockResolvedValueOnce(jsonResponse({ object: { sha: SHA } }))
      .mockResolvedValueOnce(jsonResponse({ ref: "refs/heads/mantu/engineering/run-1" }));
    const adapter = createEngineeringGitHubAdapter({
      owner: "owner",
      repository: "repo",
      token: "token",
      fetcher,
    });

    await adapter.createBlob("source");
    await adapter.createTree(TREE, [
      { path: "apps/api/src/file.ts", mode: "100644", type: "blob", sha: SHA },
      { path: "apps/api/src/remove.ts", mode: "100644", type: "blob", sha: null },
    ]);
    await adapter.createCommit({ message: "safe patch", treeSha: TREE, parentSha: SHA });
    await adapter.updateBranchRef({
      branch: "mantu/engineering/run-1",
      newSha: "d".repeat(40),
      expectedSha: SHA,
    });

    expect(fetcher).toHaveBeenCalledTimes(5);
    const treeBody = JSON.parse(fetcher.mock.calls[1][1]?.body as string);
    expect(treeBody.tree[1]).toEqual({
      path: "apps/api/src/remove.ts", mode: "100644", type: "blob", sha: null,
    });
    const commitBody = JSON.parse(fetcher.mock.calls[2][1]?.body as string);
    expect(commitBody.parents).toEqual([SHA]);
    expect(fetcher.mock.calls[3][0]).toBe(
      "https://api.github.com/repos/owner/repo/git/ref/heads/mantu%2Fengineering%2Frun-1",
    );
    expect(fetcher.mock.calls[4][0]).toBe(
      "https://api.github.com/repos/owner/repo/git/refs/heads/mantu%2Fengineering%2Frun-1",
    );
    const refBody = JSON.parse(fetcher.mock.calls[4][1]?.body as string);
    expect(refBody).toEqual({ sha: "d".repeat(40), force: false });
  });

  it("rejects a changed branch head before attempting a ref update", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse({
      object: { sha: "f".repeat(40) },
    }));
    const adapter = createEngineeringGitHubAdapter({
      owner: "owner", repository: "repo", token: "token", fetcher,
    });
    await expect(adapter.updateBranchRef({
      branch: "mantu/engineering/run-1",
      newSha: "d".repeat(40),
      expectedSha: SHA,
    })).rejects.toThrow("engineering_repository_head_mismatch");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects missing credentials, unsafe repository slugs, and oversized responses", async () => {
    expect(() => createEngineeringGitHubAdapter({
      owner: "owner", repository: "repo", token: "",
    })).toThrow("engineering_github_token_missing");
    expect(() => createEngineeringGitHubAdapter({
      owner: "owner", repository: "repo", token: " token ",
    })).toThrow("engineering_github_token_missing");
    expect(() => createEngineeringGitHubAdapter({
      owner: "../owner", repository: "repo", token: "token",
    })).toThrow("engineering_github_repository_invalid");

    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse(
      { commit: { sha: SHA } }, 200, { "content-length": "200000" },
    ));
    const adapter = createEngineeringGitHubAdapter({
      owner: "owner", repository: "repo", token: "token", fetcher,
    });
    await expect(adapter.readBranchHead("mantu/engineering/run-1"))
      .rejects.toThrow("engineering_github_response_too_large");
  });

  it("rejects malformed GitHub tree response structures", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(jsonResponse({
      sha: TREE, truncated: false, tree: [{ path: "apps", mode: "040000", type: "tree" }],
    }));
    const adapter = createEngineeringGitHubAdapter({
      owner: "owner", repository: "repo", token: "token", fetcher,
    });
    await expect(adapter.readRecursiveTree(TREE))
      .rejects.toThrow("engineering_repository_tree_response_invalid");
  });

  it("bounds streamed response bodies even when content-length is absent", async () => {
    const oversizedBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(140 * 1024));
        controller.close();
      },
    });
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(oversizedBody, { status: 200 }));
    const adapter = createEngineeringGitHubAdapter({
      owner: "owner", repository: "repo", token: "token", fetcher,
    });
    await expect(adapter.readBranchHead("mantu/engineering/run-1"))
      .rejects.toThrow("engineering_github_response_too_large");
  });


  it("enforces feature-branch and SHA boundaries inside the adapter", async () => {
    const fetcher = vi.fn();
    const adapter = createEngineeringGitHubAdapter({
      owner: "owner", repository: "repo", token: "token", fetcher,
    });
    await expect(adapter.updateBranchRef({
      branch: "main", newSha: "d".repeat(40), expectedSha: SHA,
    })).rejects.toThrow("engineering_repository_branch_not_allowed");
    await expect(adapter.updateBranchRef({
      branch: "mantu/engineering/run-1", newSha: "not-a-sha", expectedSha: SHA,
    })).rejects.toThrow("engineering_repository_ref_sha_invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });


  it("rejects invalid direct adapter inputs before GitHub requests", async () => {
    const fetcher = vi.fn();
    const adapter = createEngineeringGitHubAdapter({
      owner: "owner", repository: "repo", token: "token", fetcher,
    });
    await expect(adapter.readBranchHead("main"))
      .rejects.toThrow("engineering_repository_branch_not_allowed");
    await expect(adapter.readRecursiveTree("not-a-sha"))
      .rejects.toThrow("engineering_repository_tree_sha_invalid");
    await expect(adapter.createBlob("x".repeat(128 * 1024 + 1)))
      .rejects.toThrow("engineering_repository_blob_content_invalid");
    await expect(adapter.createTree(SHA, []))
      .rejects.toThrow("engineering_repository_tree_changes_invalid");
    await expect(adapter.createCommit({
      message: "bad", treeSha: "invalid", parentSha: SHA,
    })).rejects.toThrow("engineering_repository_commit_input_invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });


  it("rejects unsafe tree paths before calling GitHub", async () => {
    const fetcher = vi.fn();
    const adapter = createEngineeringGitHubAdapter({
      owner: "owner", repository: "repo", token: "token", fetcher,
    });
    await expect(adapter.createTree(SHA, [{
      path: "apps/../secrets.ts", mode: "100644", type: "blob", sha: SHA,
    }])).rejects.toThrow("engineering_repository_tree_changes_invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });

});
