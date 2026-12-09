export type FetchedLearningSource = {
  submittedUri: string;
  uri: string;
  title: string;
  publisher: string;
  content: string;
  contentHash: string;
  retrievedAt: string;
  contentType: string;
};

export type SourceFetchResult =
  | { ok: true; source: FetchedLearningSource }
  | { ok: false; uri: string; error: string };

const MAX_SOURCES = 5;
const MAX_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 8_000;

function allowedHost(hostname: string, allowlist: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || host.endsWith(".test") || host.endsWith(".invalid")) return false;
  // Exact host matching avoids silently trusting arbitrary subdomains.
  return allowlist.some(item => item.trim().toLowerCase().replace(/\.$/, "") === host);
}

export function validateLearningSourceUrl(raw: string, allowlist: string[]): URL {
  if (typeof raw !== "string" || raw.length > 2048 || raw !== raw.trim() || /[\\\u0000-\u0020]/.test(raw)) throw new Error("source_url_invalid");
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("source_url_invalid"); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.href.length > 2048 ||
      url.hostname.startsWith("[") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname) ||
      url.hostname.includes(":") || !allowedHost(url.hostname, allowlist)) {
    throw new Error("source_host_not_allowed");
  }
  // Normalize equivalent DNS spellings before fetching, hashing provenance, and deduplicating.
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  url.hash = "";
  return url;
}

function discardResponseBody(response: Response): void {
  // Rejected responses are not parsed; cancel their streams so upstream work is not left unread.
  if (response.body) void response.body.cancel().catch(() => undefined);
}

async function readBounded(response: Response): Promise<string> {
  if (!response.body) throw new Error("source_empty_body");
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_BYTES)) {
    discardResponseBody(response);
    throw new Error("source_too_large");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        // Preserve the size-limit failure even if the upstream stream refuses cancellation.
        void reader.cancel().catch(() => undefined);
        throw new Error("source_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function decodeNumericEntity(entity: string, value: string, radix: 10 | 16): string {
  const codePoint = Number.parseInt(value, radix);
  // Malformed or non-scalar references are preserved instead of aborting ingestion.
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)) return entity;
  return String.fromCodePoint(codePoint);
}


function decodeHtmlEntities(value: string): string {
  return value.replace(/&(?:nbsp|amp|lt|gt|quot|#39|#\d+|#x[0-9a-f]+);/gi, entity => {
    const normalized = entity.toLowerCase();
    if (normalized === "&nbsp;") return " ";
    if (normalized === "&amp;") return "&";
    if (normalized === "&lt;") return "<";
    if (normalized === "&gt;") return ">";
    if (normalized === "&quot;") return '"';
    if (normalized === "&#39;") return "'";
    if (/^&#x/i.test(entity)) return decodeNumericEntity(entity, entity.slice(3, -1), 16);
    if (/^&#/i.test(entity)) return decodeNumericEntity(entity, entity.slice(2, -1), 10);
    return entity;
  });
}

function cleanExtractedText(value: string): string {
  // Keep ordinary whitespace while removing NUL and non-printing C0/C1 controls.
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "");
}

function extractText(raw: string, contentType: string): { title: string; content: string } {
  if (contentType.includes("text/plain")) {
    const content = cleanExtractedText(raw.replace(/\r/g, "")).trim();
    return { title: "", content };
  }
  const titleRaw = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
  const title = cleanExtractedText(decodeHtmlEntities(titleRaw.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ").trim().slice(0, 300));
  const content = cleanExtractedText(decodeHtmlEntities(raw
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|object|template|head)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[a-z][a-z0-9]*\b(?=[^>]*(?:\shidden(?:\s|=|>)|\saria-hidden\s*=\s*(?:"true"|'true'|true)|\sstyle\s*=\s*(?:"[^"]*display\s*:\s*none|'[^']*display\s*:\s*none)))[^>]*>[\s\S]*?<\/[a-z][a-z0-9]*\s*>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/article|\/section)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim());
  return { title, content };
}

export async function fetchLearningSource(
  rawUrl: string,
  allowlist: string[],
  fetcher: typeof fetch = fetch,
): Promise<SourceFetchResult> {
  let url: URL;
  try { url = validateLearningSourceUrl(rawUrl, allowlist); }
  catch (error) { return { ok: false, uri: String(rawUrl).slice(0, 2048), error: error instanceof Error ? error.message : "source_url_invalid" }; }

  try {
    const response = await fetcher(url.toString(), {
      method: "GET",
      redirect: "manual",
      headers: { accept: "text/html, text/plain;q=0.9", "user-agent": "Mantu-LearningMaster/1.0" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (response.status >= 300 && response.status < 400) {
      discardResponseBody(response);
      return { ok: false, uri: url.toString(), error: "source_redirect_rejected" };
    }
    if (!response.ok) {
      discardResponseBody(response);
      return { ok: false, uri: url.toString(), error: "source_http_error" };
    }
    const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (contentType !== "text/html" && contentType !== "text/plain" && contentType !== "application/xhtml+xml") {
      discardResponseBody(response);
      return { ok: false, uri: url.toString(), error: "source_content_type_unsupported" };
    }
    let raw: string;
    try {
      raw = await readBounded(response);
    } catch (error) {
      if (error instanceof Error && error.message === "source_empty_body") {
        return { ok: false, uri: url.toString(), error: "source_empty_body" };
      }
      throw error;
    }
    const extracted = extractText(raw, contentType === "application/xhtml+xml" ? "text/html" : contentType);
    if (extracted.content.length < 80) return { ok: false, uri: url.toString(), error: "source_text_too_short" };
    const content = extracted.content.slice(0, 20_000);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
    const contentHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    return {
      ok: true,
      source: {
        submittedUri: rawUrl,
        uri: url.toString(),
        title: (extracted.title || url.pathname.split("/").filter(Boolean).pop() || url.hostname).slice(0, 300),
        publisher: url.hostname,
        content,
        contentHash,
        retrievedAt: new Date().toISOString(),
        contentType,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, uri: url.toString(), error: message === "source_too_large" ? message : timedOut ? "source_fetch_timeout" : "source_fetch_failed" };
  }
}

export async function fetchLearningSources(
  rawUrls: unknown,
  allowlistValue: string | undefined,
  fetcher: typeof fetch = fetch,
): Promise<{ sources: FetchedLearningSource[]; failures: Array<{ uri: string; error: string }> }> {
  if (!Array.isArray(rawUrls) || rawUrls.length === 0 || rawUrls.length > MAX_SOURCES ||
      rawUrls.some(url => typeof url !== "string")) {
    return { sources: [], failures: [{ uri: "", error: "source_list_must_contain_1_to_5_urls" }] };
  }
  const allowlist = (allowlistValue ?? "").split(",").map(host => host.trim()).filter(Boolean);
  if (allowlist.some(host => host.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*\.?$/i.test(host))) {
    return { sources: [], failures: rawUrls.map(uri => ({ uri: String(uri).slice(0, 2048), error: "source_allowlist_invalid" })) };
  }
  if (!allowlist.length) {
    return { sources: [], failures: rawUrls.map(uri => ({ uri: String(uri).slice(0, 2048), error: "source_allowlist_not_configured" })) };
  }
  const canonicalUrls = new Map<string, string>();
  for (const rawUrl of rawUrls as string[]) {
    try {
      const canonical = validateLearningSourceUrl(rawUrl, allowlist).toString();
      if (!canonicalUrls.has(canonical)) canonicalUrls.set(canonical, rawUrl);
    } catch {
      if (!canonicalUrls.has(rawUrl)) canonicalUrls.set(rawUrl, rawUrl);
    }
  }
  const uniqueUrls = [...canonicalUrls.values()];
  const results = await Promise.all(uniqueUrls.map(url => fetchLearningSource(url, allowlist, fetcher)));
  const seenHashes = new Set<string>();
  const seenUris = new Set<string>();
  const sources = results.flatMap(result => result.ok ? [result.source] : []).filter(source => {
    const uriKey = source.uri.toLowerCase();
    if (seenUris.has(uriKey) || seenHashes.has(source.contentHash)) return false;
    seenUris.add(uriKey);
    seenHashes.add(source.contentHash);
    return true;
  });
  return {
    sources,
    failures: results.flatMap(result => result.ok ? [] : [{ uri: result.uri, error: result.error }]),
  };
}
