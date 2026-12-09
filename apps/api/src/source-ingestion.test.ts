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
    "https://2130706433/",
    "https://0x7f000001/",
    "https://[::ffff:127.0.0.1]/",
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
    const result = await fetchLearningSource("https://docs.example.org/guide#section", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source.title).toBe("Trusted Docs 😀");
      expect(result.source.publisher).toBe("docs.example.org");
      expect(result.source.submittedUri).toBe("https://docs.example.org/guide#section");
      expect(result.source.uri).toBe("https://docs.example.org/guide");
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
    expect(result).toMatchObject({ ok: false, error: "source_empty_body" });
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


  it("removes NUL and non-printing control characters from plain text", async () => {
    const fetcher = vi.fn(async () => new Response("Useful\u0000 learning\u0001 material. ".repeat(8), { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/control", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.content).not.toMatch(/[\u0000-\u001F\u007F-\u009F]/);
  });

  it("removes control characters from HTML text and title", async () => {
    const fetcher = vi.fn(async () => new Response("<title>Safe\u0000 title</title><p>" + "Learning\u0001 material. ".repeat(8) + "</p>", { headers: { "content-type": "text/html" } }));
    const result = await fetchLearningSource("https://docs.example.org/control-html", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source.title).toBe("Safe title");
      expect(result.source.content).not.toMatch(/[\u0000-\u001F\u007F-\u009F]/);
    }
  });

  it("preserves ordinary tabs and line breaks in plain text", async () => {
    const text = ("Lesson one.\n\tLesson two. " + "Useful details. ".repeat(8));
    const fetcher = vi.fn(async () => new Response(text, { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/whitespace", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.content).toContain("\n\t");
  });

  it("returns a specific error for a missing response body", async () => {
    const fetcher = vi.fn(async () => new Response(null, { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/no-body", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_empty_body" });
  });

  it("returns a specific empty-body error for HTTP 204", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204, headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/no-content", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_empty_body" });
  });

  it("classifies a timeout without exposing provider error details", async () => {
    const fetcher = vi.fn(async () => { throw new DOMException("private socket detail", "TimeoutError"); });
    const result = await fetchLearningSource("https://docs.example.org/timeout-class", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_fetch_timeout" });
    expect(JSON.stringify(result)).not.toContain("private socket detail");
  });

  it("classifies an aborted upstream request as a timeout", async () => {
    const fetcher = vi.fn(async () => { throw new DOMException("request aborted", "AbortError"); });
    const result = await fetchLearningSource("https://docs.example.org/aborted", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_fetch_timeout" });
  });

  it.each([400, 401, 403, 404, 429, 500, 502, 503])("returns a safe HTTP error for status %s", async status => {
    const fetcher = vi.fn(async () => new Response("private upstream body", { status, headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/http-" + status, ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_http_error" });
    expect(JSON.stringify(result)).not.toContain("private upstream body");
  });

  it.each([301, 302, 303, 307, 308])("rejects redirect status %s", async status => {
    const fetcher = vi.fn(async () => new Response(null, { status, headers: { location: "https://other.example.net/" } }));
    const result = await fetchLearningSource("https://docs.example.org/redirect-" + status, ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_redirect_rejected" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("accepts a plain-text content type with charset parameters", async () => {
    const fetcher = vi.fn(async () => new Response("Learning content. ".repeat(8), { headers: { "content-type": "text/plain; charset=utf-8" } }));
    const result = await fetchLearningSource("https://docs.example.org/charset", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.contentType).toBe("text/plain");
  });

  it("rejects XML content that is not declared as XHTML", async () => {
    const fetcher = vi.fn(async () => new Response("<root>" + "Learning material. ".repeat(8) + "</root>", { headers: { "content-type": "application/xml" } }));
    const result = await fetchLearningSource("https://docs.example.org/xml", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_content_type_unsupported" });
  });

  it("rejects a response with no content type", async () => {
    const fetcher = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode("Learning material. ".repeat(8))); controller.close(); } })));
    const result = await fetchLearningSource("https://docs.example.org/no-type", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_content_type_unsupported" });
  });

  it("does not leak stream reader failures", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new Error("internal stream stack")); },
    });
    const fetcher = vi.fn(async () => new Response(body, { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/stream-error", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_fetch_failed" });
    expect(JSON.stringify(result)).not.toContain("internal stream stack");
  });

  it("produces a stable content hash for identical normalized text", async () => {
    const fetcher = vi.fn(async () => new Response("Same lesson. ".repeat(10), { headers: { "content-type": "text/plain" } }));
    const first = await fetchLearningSource("https://docs.example.org/hash-one", ["docs.example.org"], fetcher as any);
    const second = await fetchLearningSource("https://docs.example.org/hash-two", ["docs.example.org"], fetcher as any);
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) expect(first.source.contentHash).toBe(second.source.contentHash);
  });

  it("hashes sanitized content rather than raw control bytes", async () => {
    const clean = vi.fn(async () => new Response("Lesson content. ".repeat(10), { headers: { "content-type": "text/plain" } }));
    const dirty = vi.fn(async () => new Response("Lesson\u0000 content. ".repeat(10), { headers: { "content-type": "text/plain" } }));
    const first = await fetchLearningSource("https://docs.example.org/hash-clean", ["docs.example.org"], clean as any);
    const second = await fetchLearningSource("https://docs.example.org/hash-dirty", ["docs.example.org"], dirty as any);
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) expect(first.source.contentHash).toBe(second.source.contentHash);
  });

  it("never calls the fetcher for a URL containing encoded line breaks in its host", async () => {
    const fetcher = vi.fn();
    const result = await fetchLearningSource("https://docs%0a.example.org/lesson", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("keeps the original canonical URI in a timeout failure", async () => {
    const fetcher = vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); });
    const result = await fetchLearningSource("https://DOCS.EXAMPLE.ORG./lesson#part", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, uri: "https://docs.example.org/lesson", error: "source_fetch_timeout" });
  });

  it("uses a generic safe failure for non-timeout exceptions", async () => {
    const fetcher = vi.fn(async () => { throw new Error("authorization header leaked"); });
    const result = await fetchLearningSource("https://docs.example.org/network", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_fetch_failed" });
    expect(JSON.stringify(result)).not.toContain("authorization header");
  });

  it("removes control characters before applying the minimum extracted-text check", async () => {
    const fetcher = vi.fn(async () => new Response("\u0000\u0001\u0002" + "Learning material. ".repeat(8), { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/minimum", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.content).toBe("Learning material. ".repeat(8).trim());
  });


  it("accepts a body exactly at the configured byte limit", async () => {
    const payload = "x".repeat(256 * 1024);
    const fetcher = vi.fn(async () => new Response(payload, { headers: { "content-type": "text/plain", "content-length": String(256 * 1024) } }));
    const result = await fetchLearningSource("https://docs.example.org/exact-limit", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.content).toHaveLength(20_000);
  });

  it("cancels a streamed body when the actual bytes exceed the limit", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(128 * 1024)); },
      cancel() { cancelled = true; },
    });
    const fetcher = vi.fn(async () => new Response(body, { headers: { "content-type": "text/plain", "content-length": "1" } }));
    const result = await fetchLearningSource("https://docs.example.org/stream-overflow", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_too_large" });
    await Promise.resolve();
    expect(cancelled).toBe(true);
  });

  it("rejects an empty HTML document after extraction", async () => {
    const fetcher = vi.fn(async () => new Response("<html><head><title>Empty</title></head><body></body></html>", { headers: { "content-type": "text/html" } }));
    const result = await fetchLearningSource("https://docs.example.org/empty-html", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_text_too_short" });
  });

  it("does not treat script-only text as learning content", async () => {
    const fetcher = vi.fn(async () => new Response("<script>" + "secret learning payload ".repeat(20) + "</script>", { headers: { "content-type": "text/html" } }));
    const result = await fetchLearningSource("https://docs.example.org/script-only", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_text_too_short" });
  });

  it("does not treat style-only text as learning content", async () => {
    const fetcher = vi.fn(async () => new Response("<style>" + "secret learning payload ".repeat(20) + "</style>", { headers: { "content-type": "text/html" } }));
    const result = await fetchLearningSource("https://docs.example.org/style-only", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_text_too_short" });
  });

  it("does not include HTML comments in extracted content", async () => {
    const fetcher = vi.fn(async () => new Response("<!-- SECRET COMMENT -->" + "<p>" + "Visible lesson text. ".repeat(8) + "</p>", { headers: { "content-type": "text/html" } }));
    const result = await fetchLearningSource("https://docs.example.org/comments", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.content).not.toContain("SECRET COMMENT");
  });

  it("decodes common HTML entities in visible content", async () => {
    const fetcher = vi.fn(async () => new Response("<p>" + "Learning material. ".repeat(8) + " A &amp; B &lt; C &gt; D &quot;quoted&quot; &nbsp; &#39;ok&#39; </p>", { headers: { "content-type": "text/html" } }));
    const result = await fetchLearningSource("https://docs.example.org/common-entities", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.content).toContain("A & B < C > D \"quoted\" 'ok'");
  });

  it("preserves malformed numeric HTML entities without throwing", async () => {
    const fetcher = vi.fn(async () => new Response("<p>" + "Learning material. ".repeat(8) + " &#xZZ; &#; &#999999999999; </p>", { headers: { "content-type": "text/html" } }));
    const result = await fetchLearningSource("https://docs.example.org/malformed-entities", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.content).toContain("&#999999999999;");
  });

  it("keeps path and query in canonical provenance", async () => {
    const fetcher = vi.fn(async () => new Response("Learning material. ".repeat(8), { headers: { "content-type": "text/plain" } }));
    const result = await fetchLearningSource("https://docs.example.org/course/lesson?lang=en#part", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.source.uri).toBe("https://docs.example.org/course/lesson?lang=en");
  });

  it("rejects non-default ports even when the hostname is trusted", () => {
    expect(() => validateLearningSourceUrl("https://docs.example.org:444/lesson", ["docs.example.org"])).toThrow("source_host_not_allowed");
  });

  it("rejects encoded userinfo tricks before making a request", async () => {
    const fetcher = vi.fn();
    const result = await fetchLearningSource("https://docs.example.org%40evil.example/lesson", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects Unicode lookalike hostnames that are not on the ASCII allowlist", () => {
    expect(() => validateLearningSourceUrl("https://dоcs.example.org/lesson", ["docs.example.org"])).toThrow("source_host_not_allowed");
  });

  it("keeps publisher provenance separate from the page title", async () => {
    const fetcher = vi.fn(async () => new Response("<title>Course title</title><p>" + "Learning material. ".repeat(8) + "</p>", { headers: { "content-type": "text/html" } }));
    const result = await fetchLearningSource("https://docs.example.org/lesson", ["docs.example.org"], fetcher as any);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.source.title).toBe("Course title");
      expect(result.source.publisher).toBe("docs.example.org");
    }
  });

  it("does not fetch when the allowlist contains an invalid label", async () => {
    const fetcher = vi.fn();
    const result = await fetchLearningSources(["https://docs.example.org/lesson"], "docs.example.org, bad_.example", fetcher as any);
    expect(result.failures[0]?.error).toBe("source_allowlist_invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("returns an independent failure for every submitted URL when the allowlist is absent", async () => {
    const result = await fetchLearningSources(["https://docs.example.org/a", "https://docs.example.org/b"], undefined);
    expect(result.sources).toHaveLength(0);
    expect(result.failures).toHaveLength(2);
    expect(result.failures.every(item => item.error === "source_allowlist_not_configured")).toBe(true);
  });

  it("does not fetch a response that declares an unsupported media type", async () => {
    const fetcher = vi.fn(async () => new Response("PDF payload", { headers: { "content-type": "application/pdf" } }));
    const result = await fetchLearningSource("https://docs.example.org/document", ["docs.example.org"], fetcher as any);
    expect(result).toMatchObject({ ok: false, error: "source_content_type_unsupported" });
  });

});

describe("Learning source fingerprint deduplication", () => {
  it("stores only one source when different URLs return identical extracted content", async () => {
    const body = "<html><head><title>Shared lesson</title></head><body><p>" + "The same verified-looking text is still unverified. ".repeat(5) + "</p></body></html>";
    const fetcher = vi.fn(async () => new Response(body, {
      status: 200, headers: { "content-type": "text/html" },
    }));
    const result = await fetchLearningSources([
      "https://docs.example.org/lesson-a", "https://mirror.example.org/lesson-b",
    ], "docs.example.org,mirror.example.org", fetcher as any);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0].contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.failures).toHaveLength(0);
  });
});
