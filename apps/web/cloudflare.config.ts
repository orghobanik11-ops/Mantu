import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig(({ mode }) => {
  const isStaging = mode === "staging";
  return {
    worker: defineWorker({
      name: isStaging ? "mantu-web-staging" : "mantu-web",
      entrypoint: "vinext/server/fetch-handler",
      compatibilityDate: "2026-12-02",
      previewUrls: false,
      observability: {
        enabled: true,
        headSamplingRate: isStaging ? 1 : 0.1,
        logs: { enabled: true, invocationLogs: true, headSamplingRate: isStaging ? 1 : 0.1, persist: true },
        traces: { enabled: true, headSamplingRate: isStaging ? 1 : 0.1, persist: true },
      },
      assets: {
        htmlHandling: "none",
        notFoundHandling: "none",
        runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
      },
      env: {
        ASSETS: bindings.assets(),
        // Use an internal Worker service binding instead of a same-zone workers.dev fetch.
        MANTU_API: bindings.worker({ worker: isStaging ? "mantu-staging" : "mantu" }),
        NEON_AUTH_UPSTREAM_URL: bindings.text(isStaging
          ? "https://ep-dry-tooth-bitrs33u.neonauth.c-5.ap-southeast-1.aws.neon.tech/mantu/auth"
          : "https://ep-calm-moon-bilul6u6.neonauth.c-5.ap-southeast-1.aws.neon.tech/mantu/auth"),
      },
    }),
  };
});
