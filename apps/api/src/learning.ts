import { createDatabase } from "@mantu/db";
import { buildFoundationalCurriculum } from "@mantu/learning-core";

type LearningEnv = { DATABASE_URL?: string };
type Identity = { subject: string; name: string | null; email: string | null };

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
});

async function resolveOwner(sql: ReturnType<typeof createDatabase>["sql"], identity: Identity): Promise<string> {
  const rows = await sql`
    insert into public.app_users (auth_subject, display_name)
    values (${identity.subject}, ${identity.name ?? identity.email})
    on conflict (auth_subject) do update set updated_at = now()
    returning id
  `;
  return String(rows[0].id);
}

export async function handleLearningRequest(request: Request, env: LearningEnv, identity: Identity): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/learning/")) return null;
  if (!env.DATABASE_URL) return json({ error: "database_not_configured" }, 503);

  try {
    const { sql } = createDatabase(env.DATABASE_URL);
    const ownerId = await resolveOwner(sql, identity);

    if (url.pathname === "/learning/overview" && request.method === "GET") {
      const rows = await sql`
        select
          (select count(*)::int from learning.curricula where owner_user_id = ${ownerId}::uuid and status <> 'archived') as curricula,
          (select count(*)::int from learning.jobs where owner_user_id = ${ownerId}::uuid) as jobs,
          (select count(*)::int from learning.jobs where owner_user_id = ${ownerId}::uuid and status in ('queued','claimed','collecting','verifying','assessing')) as active_jobs,
          (select count(*)::int from learning.knowledge_items where owner_user_id = ${ownerId}::uuid and verification_status in ('corroborated','tested')) as verified_knowledge,
          (select count(*)::int from learning.assessments where owner_user_id = ${ownerId}::uuid) as assessments
      `;
      return json({ overview: rows[0] });
    }

    if (url.pathname === "/learning/curricula" && request.method === "GET") {
      const curricula = await sql`
        select c.id, c.title, c.description, c.status, c.created_at, c.updated_at,
          count(t.id)::int as topic_count,
          count(t.id) filter (where t.status = 'mastered')::int as mastered_topics
        from learning.curricula c
        left join learning.curriculum_topics t on t.curriculum_id = c.id
        where c.owner_user_id = ${ownerId}::uuid
        group by c.id
        order by c.updated_at desc
        limit 100
      `;
      return json({ curricula });
    }

    if (url.pathname === "/learning/curricula" && request.method === "POST") {
      let body: { topic?: unknown; description?: unknown };
      try { body = await request.json() as typeof body; }
      catch { return json({ error: "invalid_json" }, 400); }
      if (typeof body.topic !== "string" || !body.topic.trim() || body.topic.trim().length > 180) {
        return json({ error: "topic_must_be_1_to_180_characters" }, 400);
      }
      const topic = body.topic.trim();
      const description = typeof body.description === "string" ? body.description.trim().slice(0, 1000) : "";
      const units = buildFoundationalCurriculum(topic);
      const result = await sql`
        with created as (
          insert into learning.curricula (owner_user_id, title, description, status)
          values (${ownerId}::uuid, ${topic}, ${description || null}, 'active')
          returning id
        ),
        inserted_topics as (
          insert into learning.curriculum_topics
            (curriculum_id, title, description, level, sequence, prerequisites)
          select created.id, unit.title, unit.objective, unit.level, unit.level,
                 to_jsonb(unit.prerequisites)
          from created
          cross join jsonb_to_recordset(${JSON.stringify(units)}::jsonb)
            as unit(title text, objective text, level integer, prerequisites text[])
          returning id
        )
        select created.id, (select count(*)::int from inserted_topics) as topic_count
        from created
      `;
      const curriculumId = String(result[0].id);
      await sql`
        insert into learning.audit_events (owner_user_id, actor, action, resource_type, resource_id, details)
        values (${ownerId}::uuid, 'user', 'curriculum.created', 'curriculum', ${curriculumId},
          ${JSON.stringify({ topic, topic_count: Number(result[0].topic_count) })}::jsonb)
      `;
      return json({ curriculum_id: curriculumId, topic_count: Number(result[0].topic_count), status: "created" }, 201);
    }

    if (url.pathname === "/learning/jobs" && request.method === "GET") {
      const jobs = await sql`
        select id, topic_id, job_type, status, priority, attempts, max_attempts,
          checkpoint, output, last_error, next_run_at, created_at, updated_at, completed_at
        from learning.jobs
        where owner_user_id = ${ownerId}::uuid
        order by created_at desc
        limit 100
      `;
      return json({ jobs });
    }

    if (url.pathname === "/learning/knowledge" && request.method === "GET") {
      const items = await sql`
        select k.id, k.topic_id, t.title as topic, k.claim, k.explanation,
          k.verification_status, k.confidence, k.version, k.provenance, k.reviewed_at,
          k.created_at, k.updated_at
        from learning.knowledge_items k
        left join learning.curriculum_topics t on t.id = k.topic_id
        where k.owner_user_id = ${ownerId}::uuid
        order by k.updated_at desc
        limit 100
      `;
      return json({ knowledge: items });
    }

    return json({ error: "method_not_allowed_or_route_not_found" }, 404);
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 180) : "unknown_error";
    return json({ error: "learning_request_failed", detail }, 502);
  }
}
