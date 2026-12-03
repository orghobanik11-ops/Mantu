import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  buckets: {
    "mantu-files": { access: "private" },
    "mantu-engineering-artifacts": { access: "private" },
  },
  functions: {
    mantufiles: {
      name: "Mantu File Storage",
      source: "apps/storage-function/src/index.mjs",
    },
  },
});
