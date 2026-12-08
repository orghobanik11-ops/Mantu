import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "mantu-web-staging",
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-12-02",
    previewUrls: false,
    observability: {
      enabled: true,
      headSamplingRate: 1,
      logs: { enabled: true, invocationLogs: true, headSamplingRate: 1, persist: true },
      traces: { enabled: true, headSamplingRate: 1, persist: true },
    },
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      MANTU_API_URL: bindings.text("https://mantu-staging.orghobanik11-ops.workers.dev"),
      NEON_AUTH_UPSTREAM_URL: bindings.text("https://ep-dry-tooth-bitrs33u.neonauth.c-5.ap-southeast-1.aws.neon.tech/mantu/auth"),
    },
  }),
});
