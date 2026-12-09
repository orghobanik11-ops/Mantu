import { createEngineeringGitHubAdapter } from "./engineering-github-adapter.js";

const API_ROOT = "https://api.github.com";
const API_VERSION = "2022-11-28";
const REPOSITORY = "orghobanik11-ops/Mantu";
const REPOSITORY_ID = 1480627544;
const DEFAULT_BRANCH = "main";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA40 = /^[a-f0-9]{40}$/i;
const ENGINEERING_BRANCH = /^mantu\/engineering\/[a-z0-9][a-z0-9-]{0,62}$/;

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type Permissions = Partial<Record<"actions" | "contents" | "pull_requests", "read" | "write">>;

export type EngineeringGitHubAppConfig = {
  appId?: string;
  installationId?: string;
  privateKeyPem?: string;
};

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, item) => sum + item.byteLength, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const item of arrays) { result.set(item, offset); offset += item.byteLength; }
  return result;
}

function derLength(length: number): Uint8Array {
  if (length < 128) return new Uint8Array([length]);
  const bytes: number[] = [];
  let value = length;
  while (value > 0) { bytes.unshift(value & 0xff); value >>>= 8; }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function der(tag: number, body: Uint8Array): Uint8Array {
  return concatBytes(new Uint8Array([tag]), derLength(body.byteLength), body);
}

function decodePem(pem: string): Uint8Array {
  if (typeof pem !== "string" || pem.length > 16_384) throw new Error("github_app_private_key_invalid");
  const match = /-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----([\s\S]+?)-----END \1-----/.exec(pem);
  if (!match) throw new Error("github_app_private_key_invalid");
  let bytes: Uint8Array;
  try {
    const base64 = match[2].replace(/\s+/g, "");
    const binary = atob(base64);
    bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch { throw new Error("github_app_private_key_invalid"); }
  if (match[1] === "PRIVATE KEY") return bytes;
  // GitHub App downloads commonly use PKCS#1 RSA PRIVATE KEY PEM. Wrap the
  // PKCS#1 bytes in the PKCS#8 PrivateKeyInfo envelope for WebCrypto.
  const algorithmIdentifier = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]);
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const privateKeyOctets = der(0x04, bytes);
  return der(0x30, concatBytes(version, algorithmIdentifier, privateKeyOctets));
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function encodeJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function safeIdentifier(value: string | undefined, label: string): string {
  if (!value || !/^[0-9]{1,20}$/.test(value)) throw new Error(`github_app_${label}_invalid`);
  return value;
}

async function readJsonArrayBounded(response: Response, maxBytes = 64 * 1024): Promise<Record<string, unknown>[]> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error("github_app_response_too_large");
  const raw = await response.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) throw new Error("github_app_response_too_large");
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value) || value.some((item) => !item || typeof item !== "object" || Array.isArray(item))) throw new Error();
    return value as Record<string, unknown>[];
  } catch { throw new Error("github_app_response_invalid"); }
}

async function readJsonBounded(response: Response, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error("github_app_response_too_large");
  const raw = await response.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) throw new Error("github_app_response_too_large");
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new Error("github_app_response_invalid"); }
}

/**
 * Worker-side GitHub App client. It mints short-lived installation tokens
 * scoped to this one repository and the minimum permission set per operation.
 * Never pass the App private key or installation token to the isolated runner.
 */
export function createEngineeringGitHubAppClient(
  config: EngineeringGitHubAppConfig,
  options: { fetcher?: FetchLike; now?: () => number } = {},
) {
  const appId = safeIdentifier(config.appId, "id");
  const installationId = safeIdentifier(config.installationId, "installation_id");
  const privateKeyPem = config.privateKeyPem ?? "";
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  let importedKey: Promise<CryptoKey> | null = null;
  const tokenCache = new Map<string, { token: string; expiresAt: number }>();

  async function appJwt(): Promise<string> {
    if (!importedKey) {
      const pkcs8 = decodePem(privateKeyPem);
      const pkcs8Buffer = new ArrayBuffer(pkcs8.byteLength);
      new Uint8Array(pkcs8Buffer).set(pkcs8);
      importedKey = crypto.subtle.importKey(
        "pkcs8", pkcs8Buffer,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
      );
    }
    const header = encodeJson({ alg: "RS256", typ: "JWT" });
    const nowSeconds = Math.floor(now() / 1000);
    const payload = encodeJson({ iat: nowSeconds - 60, exp: nowSeconds + 8 * 60, iss: appId });
    const unsigned = header + "." + payload;
    const key = await importedKey;
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
    return unsigned + "." + base64Url(new Uint8Array(signature));
  }

  async function installationToken(permissions: Permissions): Promise<string> {
    const key = Object.entries(permissions).sort(([a], [b]) => a.localeCompare(b))
      .map(([name, access]) => name + ":" + access).join(",");
    const cached = tokenCache.get(key);
    if (cached && cached.expiresAt > now() + 60_000) return cached.token;
    const jwt = await appJwt();
    const response = await fetcher(`${API_ROOT}/app/installations/${installationId}/access_tokens`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        accept: "application/vnd.github+json",
        authorization: "Bearer " + jwt,
        "content-type": "application/json",
        "x-github-api-version": API_VERSION,
      },
      body: JSON.stringify({ repository_ids: [REPOSITORY_ID], permissions }),
    });
    if (!response.ok) throw new Error(`github_app_installation_token_http_${response.status}`);
    const body = await readJsonBounded(response);
    if (typeof body.token !== "string" || body.token.length < 20
      || typeof body.expires_at !== "string" || !Number.isFinite(Date.parse(body.expires_at))) {
      throw new Error("github_app_installation_token_response_invalid");
    }
    tokenCache.set(key, { token: body.token, expiresAt: Date.parse(body.expires_at) });
    return body.token;
  }

  async function apiRequest(
    token: string,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const response = await fetcher(API_ROOT + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        accept: "application/vnd.github+json",
        authorization: "Bearer " + token,
        "x-github-api-version": API_VERSION,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`github_app_api_http_${response.status}`);
    return readJsonBounded(response);
  }

  async function apiRequestArray(token: string, path: string): Promise<Record<string, unknown>[]> {
    const response = await fetcher(API_ROOT + path, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        accept: "application/vnd.github+json",
        authorization: "Bearer " + token,
        "x-github-api-version": API_VERSION,
      },
    });
    if (!response.ok) throw new Error(`github_app_api_http_${response.status}`);
    return readJsonArrayBounded(response);
  }

  return {
    async dispatchEngineeringWorkflow(input: {
      runId: string; taskId: string; targetRef: string; targetSha: string;
    }): Promise<void> {
      if (!UUID.test(input.runId) || !UUID.test(input.taskId) || !SHA40.test(input.targetSha)
        || !(input.targetRef === DEFAULT_BRANCH || ENGINEERING_BRANCH.test(input.targetRef))) {
        throw new Error("github_app_workflow_dispatch_input_invalid");
      }
      const token = await installationToken({ actions: "write" });
      await apiRequest(token, "POST", `/repos/${REPOSITORY}/actions/workflows/engineering-runner.yml/dispatches`, {
        ref: DEFAULT_BRANCH,
        inputs: {
          run_id: input.runId,
          task_id: input.taskId,
          target_ref: input.targetRef,
          target_sha: input.targetSha.toLowerCase(),
        },
      });
    },

    async createRepositoryAdapter() {
      const token = await installationToken({ contents: "write" });
      return createEngineeringGitHubAdapter({ owner: "orghobanik11-ops", repository: "Mantu", token });
    },

    async ensureEngineeringBranch(branch: string, baseSha: string): Promise<void> {
      if (!ENGINEERING_BRANCH.test(branch) || !SHA40.test(baseSha)) {
        throw new Error("github_app_branch_input_invalid");
      }
      const token = await installationToken({ contents: "write" });
      const refPath = `/repos/${REPOSITORY}/git/ref/heads/${branch}`;
      const verifyExisting = async () => {
        const existing = await apiRequest(token, "GET", refPath);
        const object = existing.object;
        if (!object || typeof object !== "object" || (object as Record<string, unknown>).sha !== baseSha.toLowerCase()) {
          throw new Error("github_app_engineering_branch_head_mismatch");
        }
      };
      try {
        await verifyExisting();
        return;
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "github_app_api_http_404") throw error;
      }
      try {
        await apiRequest(token, "POST", `/repos/${REPOSITORY}/git/refs`, {
          ref: "refs/heads/" + branch,
          sha: baseSha.toLowerCase(),
        });
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "github_app_api_http_422") throw error;
        await verifyExisting();
      }
    },

    async createEngineeringBranch(branch: string, baseSha: string): Promise<void> {
      if (!ENGINEERING_BRANCH.test(branch) || !SHA40.test(baseSha)) {
        throw new Error("github_app_branch_input_invalid");
      }
      const token = await installationToken({ contents: "write" });
      await apiRequest(token, "POST", `/repos/${REPOSITORY}/git/refs`, {
        ref: "refs/heads/" + branch,
        sha: baseSha.toLowerCase(),
      });
    },

    async createEngineeringPullRequest(input: {
      branch: string; title: string; body: string; draft?: boolean;
    }): Promise<{ number: number; url: string }> {
      if (!ENGINEERING_BRANCH.test(input.branch) || typeof input.title !== "string"
        || !input.title.trim() || input.title.length > 200
        || typeof input.body !== "string" || input.body.length > 20_000) {
        throw new Error("github_app_pull_request_input_invalid");
      }
      const token = await installationToken({ contents: "read", pull_requests: "write" });
      const query = new URLSearchParams({
        state: "open",
        head: "orghobanik11-ops:" + input.branch,
        base: DEFAULT_BRANCH,
        per_page: "1",
      });
      const listPath = `/repos/${REPOSITORY}/pulls?${query.toString()}`;
      const existing = await apiRequestArray(token, listPath);
      const asPullRequest = (value: Record<string, unknown>) => {
        if (!Number.isSafeInteger(value.number) || typeof value.html_url !== "string") {
          throw new Error("github_app_pull_request_response_invalid");
        }
        return { number: Number(value.number), url: value.html_url };
      };
      if (existing.length > 0) return asPullRequest(existing[0]);
      try {
        const result = await apiRequest(token, "POST", `/repos/${REPOSITORY}/pulls`, {
          title: input.title.trim(),
          head: input.branch,
          base: DEFAULT_BRANCH,
          body: input.body,
          draft: input.draft ?? true,
        });
        return asPullRequest(result);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "github_app_api_http_422") throw error;
        const raced = await apiRequestArray(token, listPath);
        if (raced.length === 0) throw error;
        return asPullRequest(raced[0]);
      }
    },
  };
}
