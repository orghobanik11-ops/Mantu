import { describe, expect, it, vi } from "vitest";
import { fetchLearningSource, fetchLearningSources, validateLearningSourceUrl } from "./source-ingestion";

describe("Learning Master source ingestion safety", () => {
  it("requires HTTPS and an exact configured hostname", () => {
    expect(() => validateLearningSourceUrl("http://docs.example.org/a", ["docs.example.org"])).toThrow("source_host_not_allowed");
    expect(() => validateLearningSourceUrl("https://sub.docs.example.org/a", ["docs.example.org"])).toThrow("source_host_not_allowed");
    expect(validateLearningSourceUrl("https://docs.example.org/a#section", ["docs.example.org"]).hash).toBe("");
  });

  it.each([
    "https://localhost/",
    "https://127.0.0.1/",
    "https://192.168.1.10/",
    "https://[::1]/",
    "https://metadata.google.internal/",
    "https://user:pass@docs.example.org/",
    "https://docs.example.org:8443/",
  ])("rejects unsafe URL %s", url => {
    expect(() => validateLearningSourceUrl(url, ["docs.example.org"])).toThrow();
  });

  it("rejects redirects instead of following them to an unchecked host", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, { status: 302, headers: { location: "https://127.0.0.1/" } });
    });
    const result = await fetchLearningSource("https://docs.example.org/start", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_redirect_rejected" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("extracts text, hashes it, and records the source hostname", async () => {
    const fetcher = vi.fn(async () => new Response(
      "<html><head><title>Trusted &#68;ocs &#x1F600;</title></head><body><script>ignore()</script><iframe>ignoreframe</iframe><h1>Heading</h1><p>" + "Useful learning material. ".repeat(12) + "</p></body></html>",
      { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
    ));
    const result = await fetchLearningSource("https://docs.example.org/guide", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source.title).toBe("Trusted Docs 😀");
      expect(result.source.publisher).toBe("docs.example.org");
      expect(result.source.content).not.toContain("ignore()");
      expect(result.source.content).not.toContain("ignoreframe");
      expect(result.source.contentHash).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it("decodes valid numeric entities and preserves invalid code points", async () => {
    const fetcher = vi.fn(async () => new Response(
      "<p>" + "Learning text. ".repeat(8) + " decimal &#128512; hex &#x1F642; invalid &#999999999999; surrogate &#55296; escaped &#65; &amp;#66; &amp;lt;</p>",
      { headers: { "content-type": "text/html" } },
    ));
    const result = await fetchLearningSource("https://docs.example.org/entities", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source.content).toContain("😀");
      expect(result.source.content).toContain("🙂");
      expect(result.source.content).toContain("&#999999999999;");
      expect(result.source.content).toContain("&#55296;");
      expect(result.source.content).toContain("escaped A &#66; &lt;");
    }
  });

  it("rejects unsupported content types and enforces the exact host allowlist", async () => {
    const fetcher = vi.fn(async () => new Response("binary", { headers: { "content-type": "application/pdf" } }));
    const unsupported = await fetchLearningSource("https://docs.example.org/file.pdf", ["docs.example.org"], fetcher as any);
    expect(unsupported).toMatchObject({ ok: false, error: "source_content_type_unsupported" });
    const blocked = await fetchLearningSource("https://evil.example.net/", ["docs.example.org"], fetcher as any);
    expect(blocked).toMatchObject({ ok: false, error: "source_host_not_allowed" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("cancels response streams rejected by status or content type", async () => {
    for (const response of [
      { status: 503, headers: { "content-type": "text/plain" } },
      { status: 200, headers: { "content-type": "application/pdf" } },
    ]) {
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ cancel });
      const fetcher = vi.fn(async () => new Response(body, response));
      const result = await fetchLearningSource("https://docs.example.org/rejected", ["docs.example.org"], fetcher as any);
      expect(result.ok).toBe(false);
      await Promise.resolve();
      expect(cancel).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects oversized response bodies", async () => {
    const fetcher = vi.fn(async () => new Response("x".repeat(257 * 1024), { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/large", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_too_large" });
  });

  it("preserves the oversized-source error when stream cancellation fails", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(257 * 1024));
      },
      cancel() {
        throw new Error("upstream cancellation failed");
      },
    });
    const fetcher = vi.fn(async () => new Response(body, { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/large", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_too_large" });
  });

  it("requires one to five URLs and an explicit allowlist", async () => {
    expect(await fetchLearningSources([], "docs.example.org")).toMatchObject({ sources: [], failures: [{ error: "source_list_must_contain_1_to_5_urls" }] });
    expect(await fetchLearningSources(["https://docs.example.org/"], undefined)).toMatchObject({ sources: [], failures: [{ error: "source_allowlist_not_configured" }] });
  });

  it("rejects ambiguous whitespace and backslash URL inputs", () => {
    expect(() => validateLearningSourceUrl(" https://docs.example.org/a", ["docs.example.org"])).toThrow("source_url_invalid");
    expect(() => validateLearningSourceUrl("https://docs.example.org\\@evil.example/a", ["docs.example.org"])).toThrow();
    expect(() => validateLearningSourceUrl("https://docs.example.org/a\n", ["docs.example.org"])).toThrow("source_url_invalid");
  });

  it("rejects invalid or oversized declared content lengths before reading", async () => {
    for (const length of ["not-a-number", String(257 * 1024)]) {
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ cancel });
      const fetcher = vi.fn(async () => new Response(body, { headers: { "content-type": "text/plain", "content-length": length } }));
      const result = await fetchLearningSource("https://docs.example.org/length", ["docs.example.org"], fetcher as any);
      expect(result).toMatchObject({ ok: false, error: "source_too_large" });
      await Promise.resolve();
      expect(cancel).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects malformed host allowlist entries", async () => {
    const result = await fetchLearningSources(["https://docs.example.org/"], "docs.example.org/path");
    expect(result).toMatchObject({ sources: [], failures: [{ error: "source_allowlist_invalid" }] });
  });

  it("fetches duplicate source URLs only once", async () => {
    const fetcher = vi.fn(async () => new Response("<p>" + "Learning material. ".repeat(10) + "</p>", { headers: { "content-type": "text/html" } }));
    const result = await fetchLearningSources(
      ["https://docs.example.org/a", "https://docs.example.org/a"],
      "docs.example.org",
      fetcher as any,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.sources).toHaveLength(1);
  });


  it("omits hidden HTML sections from extracted learning text", async () => {
    const fetcher = vi.fn(async () => new Response(
      "<html><head><title>Visible</title></head><body>" +
      "<div hidden>SECRET HIDDEN " + "x".repeat(100) + "</div>" +
      "<section aria-hidden='true'>SECRET ARIA " + "x".repeat(100) + "</section>" +
      "<p style='display:none'>SECRET CSS " + "x".repeat(100) + "</p>" +
      "<p>" + "Visible learning content. ".repeat(8) + "</p></body></html>",
      { headers: { "content-type": "text/html" } },
    ));
    const result = await fetchLearningSource("https://docs.example.org/hidden", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source.content).not.toContain("SECRET");
      expect(result.source.content).toContain("Visible learning content");
    }
  });

  it("rejects malformed DNS allowlist labels", async () => {
    for (const allowlist of ["-bad.example", "bad_.example", "bad..example", "a".repeat(64) + ".example"]) {
      const result = await fetchLearningSources(["https://docs.example.org/"], allowlist);
      expect(result.failures[0]?.error).toBe("source_allowlist_invalid");
    }
  });

  it("deduplicates source URLs after fragment normalization", async () => {
    const fetcher = vi.fn(async () => new Response("<p>" + "Learning material. ".repeat(10) + "</p>", { headers: { "content-type": "text/html" } }));
    const result = await fetchLearningSources(
      ["https://docs.example.org/a#one", "https://docs.example.org/a#two"],
      "docs.example.org",
      fetcher as any,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.sources).toHaveLength(1);
  });


  it("canonicalizes hostname case and a terminal DNS dot", () => {
    const url = validateLearningSourceUrl("https://DOCS.EXAMPLE.ORG./guide", ["docs.example.org"]);
    expect(url.hostname).toBe("docs.example.org");
    expect(url.toString()).toBe("https://docs.example.org/guide");
  });

  it("normalizes an explicit default HTTPS port", () => {
    expect(validateLearningSourceUrl("https://docs.example.org:443/guide", ["docs.example.org"]).port).toBe("");
  });

  it("preserves query parameters while removing fragments", () => {
    const url = validateLearningSourceUrl("https://docs.example.org/guide?version=2#section", ["docs.example.org"]);
    expect(url.search).toBe("?version=2");
    expect(url.hash).toBe("");
  });

  it("deduplicates case and trailing-dot variants of the same source", async () => {
    const fetcher = vi.fn(async () => new Response("<p>" + "Learning material. ".repeat(10) + "</p>", { headers: { "content-type": "text/html" } }));
    const result = await fetchLearningSources(
      ["https://DOCS.EXAMPLE.ORG./guide#one", "https://docs.example.org/guide#two"],
      "docs.example.org",
      fetcher as any,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]?.uri).toBe("https://docs.example.org/guide");
  });

  it("accepts XHTML and extracts its text as HTML", async () => {
    const fetcher = vi.fn(async () => new Response("<html><head><title>XHTML guide</title></head><body><p>" + "Useful XHTML lesson. ".repeat(8) + "</p></body></html>", { headers: { "content-type": "application/xhtml+xml" } }));
    const result = await fetchLearningSource("https://docs.example.org/xhtml", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.title).toBe("XHTML guide");
  });

  it("rejects an empty response body", async () => {
    const fetcher = vi.fn(async () => new Response(null, { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/empty", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_fetch_failed" });
  });

  it("rejects extracted text shorter than the minimum", async () => {
    const fetcher = vi.fn(async () => new Response("Only a few words.", { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/short", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_text_too_short" });
  });

  it("enforces the streamed byte limit when content-length understates the body", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(257 * 1024)); },
    });
    const fetcher = vi.fn(async () => new Response(body, { headers: { "content-type": "text/plain", "content-length": "1" } }));
    const result = await fetchLearningSource("https://docs.example.org/underreported", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_too_large" });
  });

  it("rejects a source list containing more than five URLs before fetching", async () => {
    const fetcher = vi.fn();
    const result = await fetchLearningSources(Array.from({ length: 6 }, (_, i) => `https://docs.example.org/${i}`), "docs.example.org", fetcher as any);
    expect(result.failures[0]?.error).toBe("source_list_must_contain_1_to_5_urls");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects non-string URL entries before fetching", async () => {
    const fetcher = vi.fn();
    const result = await fetchLearningSources(["https://docs.example.org/", null], "docs.example.org", fetcher as any);
    expect(result.failures[0]?.error).toBe("source_list_must_contain_1_to_5_urls");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reports malformed URLs independently without calling the fetcher", async () => {
    const fetcher = vi.fn();
    const result = await fetchLearningSources(["not a URL"], "docs.example.org", fetcher as any);
    expect(result.sources).toHaveLength(0);
    expect(result.failures[0]?.error).toBe("source_url_invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("passes an abort signal to the upstream fetch and hides transport details", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      throw new Error("socket details must not escape");
    });
    const result = await fetchLearningSource("https://docs.example.org/timeout", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_fetch_failed" });
  });

  it("bounds fallback titles derived from long URL path segments", async () => {
    const segment = "a".repeat(500);
    const fetcher = vi.fn(async () => new Response("Learning text. ".repeat(8), { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource(`https://docs.example.org/${segment}`, ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.title).toHaveLength(300);
  });

  it("caps extracted source content at twenty thousand characters", async () => {
    const fetcher = vi.fn(async () => new Response("Learning material. ".repeat(2_000), { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/long", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.content).toHaveLength(20_000);
  });

  it("uses the normalized hostname as the provenance publisher", async () => {
    const fetcher = vi.fn(async () => new Response("Learning material. ".repeat(8), { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://DOCS.EXAMPLE.ORG./guide", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.publisher).toBe("docs.example.org");
  });

  it.each([
    "ftp://docs.example.org/guide",
    "https://docs.example.org:444/guide",
    "https://docs.example.org\\\\@evil.example/guide",
  ])("rejects unsafe or non-HTTPS source URL variant %s", url => {
    expect(() => validateLearningSourceUrl(url, ["docs.example.org"])).toThrow();
  });

  it("accepts a configured allowlist hostname with a terminal dot", async () => {
    const fetcher = vi.fn(async () => new Response("Learning material. ".repeat(8), { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSources(["https://docs.example.org/"], "docs.example.org.", fetcher as any);
    expect(result.sources).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not fetch any URL when the allowlist is malformed", async () => {
    const fetcher = vi.fn();
    const result = await fetchLearningSources(["https://docs.example.org/"], "docs.example.org/path", fetcher as any);
    expect(result.failures[0]?.error).toBe("source_allowlist_invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses a stable canonical URI in the returned source record", async () => {
    const fetcher = vi.fn(async () => new Response("Learning material. ".repeat(8), { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://DOCS.EXAMPLE.ORG./lesson#part", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.uri).toBe("https://docs.example.org/lesson");
  });

});
