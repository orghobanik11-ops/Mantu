import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  accountId: "8bce093018af0f96b547eccf476d7214",
  worker: defineWorker({
    name: "mantu-web",
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-12-02",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: true,
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      MANTU_API_URL: bindings.text(process.env.MANTU_API_URL ?? "https://mantu.orghobanik11.workers.dev"),
    },
  }),
});
