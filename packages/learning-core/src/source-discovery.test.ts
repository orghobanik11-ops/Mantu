import { describe, expect, it } from "vitest";
import {
  assessSourceFreshness, canonicalizeLearningSourceUrl, createSourceReviewEnvelope, deduplicateDiscoveredSources, normalizeDiscoveredSource, validateSourceDiscoveryRequest,
} from "./source-discovery";

describe("Learning source discovery contracts", () => {
  it("validates bounded discovery requests and source kinds", () => {
    expect(validateSourceDiscoveryRequest({ query: "linear algebra", kinds: ["documentation", "research"], limit: 10 }).valid).toBe(true);
    expect(validateSourceDiscoveryRequest({ query: "x", kinds: ["unknown"], limit: 100 }).valid).toBe(false);
    expect(validateSourceDiscoveryRequest(null).valid).toBe(false);
  });

  it("canonicalizes equivalent HTTPS URLs without fragments", () => {
    expect(canonicalizeLearningSourceUrl("https://Example.org/path?q=1#section"))
      .toBe("https://example.org/path?q=1");
    expect(canonicalizeLearningSourceUrl("https://example.org:443/a")).toBe("https://example.org/a");
  });

  it.each([
    "http://example.org",
    "https://user:pass@example.org",
    "https://localhost/path",
    "https://127.0.0.1/path",
    "https://example.org:8443/path",
    "https://example.org/path with spaces",
  ])("rejects unsafe source URL: %s", url => {
    expect(() => canonicalizeLearningSourceUrl(url)).toThrow();
  });

  it("normalizes source metadata but never upgrades unreviewed trust", () => {
    const source = normalizeDiscoveredSource({
      id: "src-1", title: "Reference", uri: "https://Example.org/a#part", publisher: "Example",
      kind: "documentation", retrievedAt: "2026-12-06T00:00:00Z",
    });
    expect(source.canonicalUri).toBe("https://example.org/a");
    expect(source.trust).toBe("unreviewed");
  });

  it("rejects invalid dates, hashes and control characters", () => {
    const valid = {
      id: "src-1", title: "Reference", uri: "https://example.org/a", publisher: "Example",
      kind: "documentation", retrievedAt: "2026-12-06T00:00:00Z",
    };
    expect(() => normalizeDiscoveredSource({ ...valid, retrievedAt: "not-a-date" })).toThrow("source_timestamp_invalid");
    expect(() => normalizeDiscoveredSource({ ...valid, contentHash: "bad" })).toThrow("source_hash_invalid");
    expect(() => normalizeDiscoveredSource({ ...valid, publisher: "Example\u0000" })).toThrow("source_metadata_invalid");
  });

  it("deduplicates equivalent URLs and identical content fingerprints", () => {
    const base = {
      title: "Reference", publisher: "Example", kind: "documentation" as const,
      retrievedAt: "2026-12-06T00:00:00Z",
    };
    const sources = [
      { ...base, id: "one", uri: "https://example.org/a#x", contentHash: "a".repeat(64) },
      { ...base, id: "two", uri: "https://example.org/a#y", contentHash: "b".repeat(64) },
      { ...base, id: "three", uri: "https://mirror.example.org/a", contentHash: "a".repeat(64) },
    ];
    expect(deduplicateDiscoveredSources(sources as any).map(source => source.id)).toEqual(["one"]);
  });

  it("rejects unbounded deduplication input", () => {
    expect(() => deduplicateDiscoveredSources(Array(101).fill({}))).toThrow("source_collection_invalid");
  });
  it("labels stale evidence and rejects future or malformed timestamps", () => {
    const now = new Date("2026-12-06T00:00:00Z");
    expect(assessSourceFreshness("2026-12-05T00:00:00Z", now, 30).status).toBe("fresh");
    expect(assessSourceFreshness("2025-01-01T00:00:00Z", now, 30).status).toBe("stale");
    expect(assessSourceFreshness("2027-01-01T00:00:00Z", now, 30).status).toBe("invalid");
    expect(assessSourceFreshness("bad", now, 30).status).toBe("invalid");
  });

  it("creates an owner/job-scoped review envelope that marks excerpts untrusted", () => {
    const source = {
      id: "src-1", title: "Reference", uri: "https://example.org/a", publisher: "Example",
      kind: "documentation", retrievedAt: "2026-12-06T00:00:00Z", contentHash: "a".repeat(64),
    };
    const envelope = createSourceReviewEnvelope(
      "123e4567-e89b-42d3-a456-426614174000", "123e4567-e89b-42d3-a456-426614174001", source, "Quoted source excerpt",
    );
    expect(envelope).toMatchObject({
      sourceId: "src-1", contentTrust: "untrusted", auditAction: "source_review_queued",
      excerpt: "Quoted source excerpt",
    });
    expect(envelope.idempotencyKey).toContain(envelope.ownerId);
  });

  it("rejects unscoped, oversized and hashless source review envelopes", () => {
    const source = {
      id: "src-1", title: "Reference", uri: "https://example.org/a", publisher: "Example",
      kind: "documentation", retrievedAt: "2026-12-06T00:00:00Z", contentHash: "a".repeat(64),
    };
    expect(() => createSourceReviewEnvelope("owner", "job", source, "excerpt")).toThrow("source_review_envelope_invalid");
    expect(() => createSourceReviewEnvelope(
      "123e4567-e89b-42d3-a456-426614174000", "123e4567-e89b-42d3-a456-426614174001", source, "x".repeat(4_001),
    )).toThrow("source_review_envelope_invalid");
    const { contentHash: _hash, ...hashless } = source;
    expect(() => createSourceReviewEnvelope(
      "123e4567-e89b-42d3-a456-426614174000", "123e4567-e89b-42d3-a456-426614174001", hashless, "excerpt",
    )).toThrow("source_review_hash_required");
  });

});
