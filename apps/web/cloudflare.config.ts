import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "mantu-web-staging",
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-12-02",
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      MANTU_API_URL: bindings.text("https://mantu-staging.orghobanik11.workers.dev"),
    },
  }),
});
