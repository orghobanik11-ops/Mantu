import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  moduleLoaded: false,
  createAuthClient: vi.fn(),
}));

vi.mock("@neon/auth", () => {
  mocks.moduleLoaded = true;
  return { createAuthClient: mocks.createAuthClient };
});

describe("browser-only Neon Auth initialization", () => {
  it("does not load the Neon Auth SDK while importing during SSR", async () => {
    vi.resetModules();
    const { getApiToken } = await import("./auth-client");

    expect(mocks.moduleLoaded).toBe(false);
    await expect(getApiToken()).resolves.toBeUndefined();
    expect(mocks.moduleLoaded).toBe(false);
    expect(mocks.createAuthClient).not.toHaveBeenCalled();
  });
});
