import { describe, expect, it } from "vitest";
import {
  canonicalizeLearningSourceUrl, deduplicateDiscoveredSources, normalizeDiscoveredSource, validateSourceDiscoveryRequest,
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
});
