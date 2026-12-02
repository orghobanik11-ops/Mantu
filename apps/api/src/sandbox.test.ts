import { describe, expect, it } from "vitest";
import { executeJavaScriptInIsolate, type DynamicWorkerLoader } from "./sandbox.js";

describe("isolated JavaScript practical runner", () => {
  it("creates a fresh network-disabled worker with a strict CPU cap", async () => {
    let options: Parameters<DynamicWorkerLoader["load"]>[0] | undefined;
    const loader: DynamicWorkerLoader = {
      load(value) {
        options = value;
        return { getEntrypoint: () => ({ run: async () => ({
          success: true, result: 42, logs: ["hello"],
        }) }) };
      },
    };
    const result = await executeJavaScriptInIsolate(loader, "return 42;");
    expect(options?.globalOutbound).toBeNull();
    expect(options?.limits.cpuMs).toBe(50);
    expect(options?.modules["guest.js"]).toContain("return 42;");
    expect(options?.modules["code.js"]).toContain("import runGuest from \"./guest.js\";");
    expect(options?.modules["code.js"]).toContain("async_apis_not_supported");
    expect(options?.modules["code.js"]).toContain("const bounded =");
    expect(options?.modules["code.js"]).toContain("const output = Object.create(null);");
    expect(options?.modules["code.js"]).toContain("for (const key of Object.keys(value))");
    expect(options?.modules["code.js"]).not.toContain("for (const key in value)");
    expect(options?.modules["guest.js"]).toContain("setInterval");
    expect(options?.modules["code.js"]).not.toContain("return 42;");
    expect(result).toMatchObject({
      success: true, result: 42, logs: ["hello"],
      runtime: "cloudflare_dynamic_worker", language: "javascript", network: "disabled",
    });
  });

  it("rejects empty and oversized source before creating an isolate", async () => {
    let calls = 0;
    const loader: DynamicWorkerLoader = {
      load() { calls += 1; return { getEntrypoint: () => ({ run: async () => ({}) }) }; },
    };
    await expect(executeJavaScriptInIsolate(loader, "  ")).rejects.toThrow("sandbox_code_empty");
    await expect(executeJavaScriptInIsolate(loader, "x".repeat(8_001))).rejects.toThrow("sandbox_code_too_large");
    expect(calls).toBe(0);
  });
});
