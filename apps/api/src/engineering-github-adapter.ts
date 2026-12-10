import type {
  EngineeringGitHubRepositoryAdapter,
  EngineeringGitHubTreeChange,
  EngineeringGitHubTreeSnapshot,
} from "./engineering-github-executor.js";

const API_ROOT = "https://api.github.com";
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_SMALL_RESPONSE_BYTES = 128 * 1024;
const SHA_PATTERN = /^[a-f0-9]{40}$/i;
const ENGINEERING_BRANCH_PATTERN = /^mantu\/engineering\/[a-z0-9][a-z0-9-]{0,62}$/;

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error("engineering_github_response_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

type GitHubAdapterOptions = {
  owner: string;
  repository: string;
  token: string;
  fetcher?: FetchLike;
};

type GitHubBranchResponse = {
  commit?: {
    sha?: string;
    commit?: { tree?: { sha?: string } };
    parents?: Array<{ sha?: string }>;
  };
};

type GitHubCommitResponse = {
  tree?: { sha?: string };
};

type GitHubTreeResponse = {
  sha?: string;
  truncated?: boolean;
  tree?: Array<{ path?: string; mode?: string; type?: string; sha?: string; size?: number }>;
};

function assertSlug(value: string): void {
  if (value === "." || value === ".." || !/^[A-Za-z0-9._-]+$/.test(value)) throw new Error("engineering_github_repository_invalid");
}

export function createEngineeringGitHubAdapter(
  options: GitHubAdapterOptions,
): EngineeringGitHubRepositoryAdapter {
  assertSlug(options.owner);
  assertSlug(options.repository);
  if (typeof options.token !== "string" || options.token.length < 1
    || options.token !== options.token.trim() || /[\u0000-\u001f\u007f]/.test(options.token)) {
    throw new Error("engineering_github_token_missing");
  }

  const fetcher = options.fetcher ?? fetch;
  const base = `${API_ROOT}/repos/${options.owner}/${options.repository}`;

  async function request<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: unknown,
    maxBytes = MAX_SMALL_RESPONSE_BYTES,
  ): Promise<T> {
    const response = await fetcher(`${base}${path}`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${options.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new Error("engineering_github_response_too_large");
    }
    const raw = await readBoundedBody(response, maxBytes);
    if (!response.ok) {
      throw new Error(`engineering_github_api_http_${response.status}`);
    }
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new Error("engineering_github_response_invalid");
    }
  }

  return {
    async readDefaultBranchHead() {
      const data = await request<GitHubBranchResponse>("GET", "/branches/main");
      const commitSha = data.commit?.sha;
      const treeSha = data.commit?.commit?.tree?.sha;
      if (!commitSha || !SHA_PATTERN.test(commitSha) || !treeSha || !SHA_PATTERN.test(treeSha)) {
        throw new Error("engineering_repository_default_branch_response_invalid");
      }
      return { commitSha, treeSha };
    },

    async readBlob(blobSha) {
      if (!SHA_PATTERN.test(blobSha)) throw new Error("engineering_repository_blob_sha_invalid");
      const data = await request<{ content?: string; encoding?: string }>(
        "GET", `/git/blobs/${blobSha}`, undefined, 256 * 1024,
      );
      if (data.encoding !== "base64" || typeof data.content !== "string") {
        throw new Error("engineering_repository_blob_response_invalid");
      }
      const binary = atob(data.content.replace(/\\s/g, ""));
      if (binary.length > 128 * 1024) throw new Error("engineering_repository_blob_too_large");
      const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Error("engineering_repository_blob_not_utf8");
      }
    },

    async readBranchHead(branch) {
      if (!ENGINEERING_BRANCH_PATTERN.test(branch)) {
        throw new Error("engineering_repository_branch_not_allowed");
      }
      const data = await request<GitHubBranchResponse>(
        "GET",
        `/branches/${encodeURIComponent(branch)}`,
      );
      const commitSha = data.commit?.sha;
      const treeSha = data.commit?.commit?.tree?.sha;
      if (!commitSha || !treeSha || !SHA_PATTERN.test(commitSha) || !SHA_PATTERN.test(treeSha)) {
        throw new Error("engineering_repository_head_invalid");
      }
      const parentSha = data.commit?.parents?.[0]?.sha;
      return { commitSha, treeSha, ...(parentSha && SHA_PATTERN.test(parentSha) ? { parentSha } : {}) };
    },

    async readCommitTree(commitSha) {
      if (!SHA_PATTERN.test(commitSha)) throw new Error("engineering_repository_commit_sha_invalid");
      const data = await request<GitHubCommitResponse>(
        "GET", `/git/commits/${encodeURIComponent(commitSha)}`,
      );
      const treeSha = data.tree?.sha;
      if (!treeSha || !SHA_PATTERN.test(treeSha)) throw new Error("engineering_repository_commit_tree_invalid");
      return { treeSha };
    },

    async readRecursiveTree(treeSha): Promise<EngineeringGitHubTreeSnapshot> {
      if (!SHA_PATTERN.test(treeSha)) throw new Error("engineering_repository_tree_sha_invalid");
      const data = await request<GitHubTreeResponse>(
        "GET",
        `/git/trees/${encodeURIComponent(treeSha)}?recursive=1`,
        undefined,
        MAX_RESPONSE_BYTES,
      );
      if (!data.sha || typeof data.truncated !== "boolean" || !Array.isArray(data.tree)) {
        throw new Error("engineering_repository_tree_response_invalid");
      }
      const entries = data.tree.map((entry) => {
        if (typeof entry.path !== "string" || typeof entry.mode !== "string"
          || typeof entry.type !== "string" || typeof entry.sha !== "string"
          || (entry.size !== undefined && (!Number.isSafeInteger(entry.size) || entry.size < 0))) {
          throw new Error("engineering_repository_tree_response_invalid");
        }
        return { path: entry.path, mode: entry.mode, type: entry.type, sha: entry.sha, ...(entry.size === undefined ? {} : { size: entry.size }) };
      });
      return { sha: data.sha, truncated: data.truncated, entries };
    },

    async createBlob(content) {
      if (typeof content !== "string" || new TextEncoder().encode(content).byteLength > 128 * 1024) {
        throw new Error("engineering_repository_blob_content_invalid");
      }
      const data = await request<{ sha?: string }>("POST", "/git/blobs", {
        content,
        encoding: "utf-8",
      });
      if (!data.sha) throw new Error("engineering_repository_blob_invalid");
      return { sha: data.sha };
    },

    async createTree(baseTreeSha, changes: readonly EngineeringGitHubTreeChange[]) {
      if (!SHA_PATTERN.test(baseTreeSha) || !Array.isArray(changes) || changes.length < 1 || changes.length > 20
        || changes.some((change) => {
          if (!change || typeof change.path !== "string" || change.path.length < 1 || change.path.length > 400
            || change.path.startsWith("/") || change.path.endsWith("/") || change.path.includes("\\")
            || change.path.includes("\0") || !["apps", "packages", "docs"].includes(change.path.split("/")[0])
            || change.path.split("/").some((part: string) => !part || part === "." || part === ".." || part.startsWith("."))
            || !["100644", "100755"].includes(change.mode) || change.type !== "blob") return true;
          return change.sha !== null && !SHA_PATTERN.test(change.sha);
        })) {
        throw new Error("engineering_repository_tree_changes_invalid");
      }
      const data = await request<{ sha?: string }>("POST", "/git/trees", {
        base_tree: baseTreeSha,
        tree: changes,
      });
      if (!data.sha) throw new Error("engineering_repository_tree_write_invalid");
      return { sha: data.sha };
    },

    async createCommit(input) {
      if (!SHA_PATTERN.test(input.treeSha) || !SHA_PATTERN.test(input.parentSha)
        || typeof input.message !== "string" || !input.message.trim()
        || input.message.length > 120 || /[\u0000-\u001f\u007f]/.test(input.message)) {
        throw new Error("engineering_repository_commit_input_invalid");
      }
      const data = await request<{ sha?: string }>("POST", "/git/commits", {
        message: input.message,
        tree: input.treeSha,
        parents: [input.parentSha],
      });
      if (!data.sha) throw new Error("engineering_repository_commit_invalid");
      return { sha: data.sha };
    },

    async updateBranchRef(input) {
      if (!ENGINEERING_BRANCH_PATTERN.test(input.branch)) {
        throw new Error("engineering_repository_branch_not_allowed");
      }
      if (!SHA_PATTERN.test(input.newSha) || !SHA_PATTERN.test(input.expectedSha)) {
        throw new Error("engineering_repository_ref_sha_invalid");
      }
      const encodedRef = encodeURIComponent(input.branch);
      const current = await request<{ object?: { sha?: string } }>(
        "GET",
        `/git/ref/heads/${encodedRef}`,
      );
      if (current.object?.sha !== input.expectedSha) {
        throw new Error("engineering_repository_head_mismatch");
      }
      // Never force-update: if the ref advances after the GET, GitHub's
      // non-fast-forward protection rejects this commit rather than overwriting it.
      await request("PATCH", `/git/refs/heads/${encodedRef}`, { sha: input.newSha, force: false });
    },
  };
}
