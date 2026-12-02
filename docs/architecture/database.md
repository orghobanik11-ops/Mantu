# Database Runtime

- Database: Neon PostgreSQL 17, project `bold-sky-58931013`, database `mantu`.
- Runtime role: `mantu_app` (read/write on application schema).
- Tables provisioned: app_users, workspaces, projects, conversations, messages, memories, files, knowledge_sources, agents, workflow_runs, agent_tasks, task_dependencies, model_configs, model_usage, connectors, approval_requests, audit_logs, skills, skill_versions.
- Runtime driver: `@neondatabase/serverless` HTTP query client with Drizzle ORM.
- Cloudflare Worker secret: `DATABASE_URL`. Use the pooled endpoint for request traffic.
- Do not run migrations during request startup. Schema changes must be versioned and applied as explicit migrations.
- The Neon MCP connection using `mantu_app` has been tested; Cloudflare-to-Neon runtime connectivity still needs an end-to-end Worker test.
