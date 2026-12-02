# Mantu Database Package

Uses Neon's serverless HTTP driver for Cloudflare/edge request workloads. Use pooled Neon connection strings for application traffic. Keep direct connections for migrations and administrative operations.

`DATABASE_URL` must be provided as a server-side secret. Never expose it to client bundles or logs.

The current Neon database schema is provisioned and verified separately. This package provides the runtime connection factory and a minimal connectivity probe; it does not run schema mutations at startup.
