import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createAuthClient: vi.fn(() => {
    throw new Error("createAuthClient must not run during server module evaluation");
  }),
}));

vi.mock("@neon/auth", () => ({
  createAuthClient: mocks.createAuthClient,
}));

describe("browser-only Neon Auth initialization", () => {
  it("does not initialize the auth SDK while importing during SSR", async () => {
    vi.resetModules();
    const { getApiToken } = await import("./auth-client");

    expect(mocks.createAuthClient).not.toHaveBeenCalled();
    await expect(getApiToken()).resolves.toBeUndefined();
    expect(mocks.createAuthClient).not.toHaveBeenCalled();
  });
});
