# Cloudflare Workers hosting check

The web workspace is Next.js 15. Cloudflare's current recommendation for new and existing Next.js projects is vinext on Workers. The migration is designed to be non-destructive, but vinext is still beta; compatibility must be checked before applying it.

A dedicated GitHub Actions workflow runs `npx vinext check` without modifying the app. Do not run `vinext init` or deploy the web app until the compatibility report has been reviewed.

References:
- https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/
- https://developers.cloudflare.com/workers/static-assets/migration-guides/vercel-to-workers/nextjs/

The eventual web Worker needs server environment values `MANTU_API_URL` and `NEXT_PUBLIC_NEON_AUTH_URL`. Add the deployed web origin to Neon Auth trusted origins before production sign-in.

A separate GitHub Actions workflow now runs the non-destructive vinext initializer in an isolated branch, builds it, re-runs backend checks, and opens a review pull request. It does not deploy or overwrite the current Next.js setup on main.

Generated dependencies and build output are excluded from the automated setup branch; only source, configuration, and lockfile changes are committed for review.

The setup workflow now relies on the repository-wide ignore rules when staging generated changes, preventing installed packages from entering the PR.
