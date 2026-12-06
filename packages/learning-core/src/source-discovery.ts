export type LearningSourceKind = "documentation" | "research" | "repository" | "educational_media" | "teacher_model" | "practical_test";
export type SourceTrustLabel = "unreviewed" | "owner_submitted" | "known_publisher";
export type SourceDiscoveryRequest = {
  query: string;
  kinds: LearningSourceKind[];
  limit: number;
};
export type DiscoveredSource = {
  id: string;
  title: string;
  uri: string;
  canonicalUri: string;
  publisher: string;
  kind: LearningSourceKind;
  retrievedAt: string;
  trust: SourceTrustLabel;
  contentHash?: string;
};
export type SourceDiscoveryValidation = { valid: boolean; errors: string[] };

const KINDS = new Set<LearningSourceKind>(["documentation", "research", "repository", "educational_media", "teacher_model", "practical_test"]);
const TRUST = new Set<SourceTrustLabel>(["unreviewed", "owner_submitted", "known_publisher"]);
const CONTROL = /[\u0000-\u001f\u007f]/;

export function validateSourceDiscoveryRequest(value: unknown): SourceDiscoveryValidation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { valid: false, errors: ["discovery_request_invalid"] };
  const request = value as Record<string, unknown>;
  const errors: string[] = [];
  if (typeof request.query !== "string" || request.query.trim().length < 2 || request.query.length > 200 || CONTROL.test(request.query)) errors.push("discovery_query_invalid");
  if (!Array.isArray(request.kinds) || request.kinds.length < 1 || request.kinds.length > KINDS.size ||
    request.kinds.some(kind => !KINDS.has(kind as LearningSourceKind)) || new Set(request.kinds).size !== request.kinds.length) errors.push("discovery_kinds_invalid");
  if (!Number.isSafeInteger(request.limit) || (request.limit as number) < 1 || (request.limit as number) > 20) errors.push("discovery_limit_invalid");
  return { valid: errors.length === 0, errors };
}

/** Canonicalization is identity normalization only; it does not fetch or assert source trust. */
export function canonicalizeLearningSourceUrl(raw: string): string {
  if (typeof raw !== "string" || raw.length > 2048 || raw !== raw.trim() || /[\\\u0000-\u0020]/.test(raw)) throw new Error("source_url_invalid");
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("source_url_invalid"); }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hostname.startsWith("[") ||
    hostname.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) ||
    !hostname || hostname === "localhost" || hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") || hostname.endsWith(".internal") || hostname.endsWith(".test") ||
    hostname.endsWith(".invalid")) throw new Error("source_url_not_allowed");
  url.hostname = hostname;
  url.hash = "";
  return url.toString();
}

export function normalizeDiscoveredSource(input: unknown): DiscoveredSource {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("source_metadata_invalid");
  const source = input as Record<string, unknown>;
  const stringField = (key: string, maximum: number): string => {
    const value = source[key];
    if (typeof value !== "string" || !value.trim() || value.length > maximum || CONTROL.test(value)) throw new Error("source_metadata_invalid");
    return value.trim();
  };
  const id = stringField("id", 160);
  const title = stringField("title", 300);
  const uri = stringField("uri", 2048);
  const publisher = stringField("publisher", 200);
  const kind = source.kind;
  if (typeof kind !== "string" || !KINDS.has(kind as LearningSourceKind)) throw new Error("source_kind_invalid");
  const retrievedAt = stringField("retrievedAt", 64);
  if (!Number.isFinite(Date.parse(retrievedAt))) throw new Error("source_timestamp_invalid");
  const trust = source.trust === undefined ? "unreviewed" : source.trust;
  if (typeof trust !== "string" || !TRUST.has(trust as SourceTrustLabel)) throw new Error("source_trust_invalid");
  const contentHash = source.contentHash;
  if (contentHash !== undefined && (typeof contentHash !== "string" || !/^[a-f0-9]{64}$/i.test(contentHash))) throw new Error("source_hash_invalid");
  return {
    id, title, uri, canonicalUri: canonicalizeLearningSourceUrl(uri), publisher,
    kind: kind as LearningSourceKind, retrievedAt: new Date(retrievedAt).toISOString(),
    trust: trust as SourceTrustLabel,
    ...(typeof contentHash === "string" ? { contentHash: contentHash.toLowerCase() } : {}),
  };
}

export function deduplicateDiscoveredSources(sources: DiscoveredSource[]): DiscoveredSource[] {
  if (!Array.isArray(sources) || sources.length > 100) throw new Error("source_collection_invalid");
  const seenUris = new Set<string>();
  const seenHashes = new Set<string>();
  const unique: DiscoveredSource[] = [];
  for (const source of sources) {
    const normalized = normalizeDiscoveredSource(source);
    const uriKey = normalized.canonicalUri.toLowerCase();
    const hashKey = normalized.contentHash ?? "";
    if (seenUris.has(uriKey) || (hashKey && seenHashes.has(hashKey))) continue;
    seenUris.add(uriKey);
    if (hashKey) seenHashes.add(hashKey);
    unique.push(normalized);
  }
  return unique;
}
