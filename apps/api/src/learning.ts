import { createDatabase } from "@mantu/db";
import { buildFoundationalCurriculum } from "@mantu/learning-core";

type LearningEnv = { DATABASE_URL?: string; LEARNING_DATABASE_URL?: string; LEARNING_QUEUE?: { send(message: unknown, options?: { contentType?: "json" | "text" | "bytes" | "v8" }): Promise<void> } };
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
  const databaseUrl = env.LEARNING_DATABASE_URL ?? env.DATABASE_URL;
  if (!databaseUrl) return json({ error: "learning_database_not_configured" }, 503);

  try {
    const { sql } = createDatabase(databaseUrl);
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
          count(t.id) filter (where t.status = 'mastered')::int as mastered_topics,
          coalesce(json_agg(json_build_object('id', t.id, 'title', t.title, 'level', t.level, 'status', t.status)
            order by t.sequence) filter (where t.id is not null), '[]'::json) as topics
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

    if (url.pathname === "/learning/jobs" && request.method === "POST") {
      if (!env.LEARNING_QUEUE) return json({ error: "learning_queue_not_configured" }, 503);
      let body: { topic_id?: unknown; job_type?: unknown; idempotency_key?: unknown; input?: unknown };
      try { body = await request.json() as typeof body; }
      catch { return json({ error: "invalid_json" }, 400); }
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      const jobTypes = new Set(["discover", "ingest", "compare", "verify", "practice", "assess", "review"]);
      if (typeof body.topic_id !== "string" || !uuid.test(body.topic_id)) return json({ error: "invalid_topic_id" }, 400);
      if (typeof body.job_type !== "string" || !jobTypes.has(body.job_type)) return json({ error: "invalid_job_type" }, 400);
      if (typeof body.idempotency_key !== "string" || body.idempotency_key.length < 8 || body.idempotency_key.length > 120) {
        return json({ error: "idempotency_key_must_be_8_to_120_characters" }, 400);
      }
      const input = body.input && typeof body.input === "object" && !Array.isArray(body.input) ? body.input : {};
      if (JSON.stringify(input).length > 10_000) return json({ error: "job_input_too_large" }, 413);
      const ownedTopic = await sql`
        select t.id, t.title, t.description
        from learning.curriculum_topics t
        inner join learning.curricula c on c.id = t.curriculum_id
        where t.id = ${body.topic_id}::uuid and c.owner_user_id = ${ownerId}::uuid
        limit 1
      `;
      if (!ownedTopic.length) return json({ error: "topic_not_found" }, 404);
      const inserted = await sql`
        insert into learning.jobs (owner_user_id, topic_id, job_type, status, idempotency_key, input)
        values (${ownerId}::uuid, ${body.topic_id}::uuid, ${body.job_type}, 'queued',
          ${body.idempotency_key}, ${JSON.stringify({ ...input, topic_title: ownedTopic[0].title, topic_description: ownedTopic[0].description })}::jsonb)
        on conflict (owner_user_id, idempotency_key) do nothing
        returning id
      `;
      const jobId = inserted.length
        ? String(inserted[0].id)
        : String((await sql`select id from learning.jobs where owner_user_id = ${ownerId}::uuid and idempotency_key = ${body.idempotency_key} limit 1`)[0]?.id ?? "");
      if (!jobId) return json({ error: "job_create_failed" }, 502);
      if (inserted.length) {
        try {
          await env.LEARNING_QUEUE.send({ job_id: jobId, owner_user_id: ownerId }, { contentType: "json" });
          await sql`
            insert into learning.audit_events (owner_user_id, actor, action, resource_type, resource_id, details)
            values (${ownerId}::uuid, 'user', 'learning_job.queued', 'learning_job', ${jobId},
              ${JSON.stringify({ job_type: body.job_type, topic_id: body.topic_id })}::jsonb)
          `;
        } catch {
          await sql`update learning.jobs set status = 'failed', last_error = 'Queue dispatch failed', completed_at = now(), updated_at = now() where id = ${jobId}::uuid and owner_user_id = ${ownerId}::uuid`;
          return json({ error: "learning_job_dispatch_failed" }, 502);
        }
      }
      return json({ job_id: jobId, status: inserted.length ? "queued" : "already_exists", deduplicated: !inserted.length }, inserted.length ? 202 : 200);
    }

    if (url.pathname === "/learning/teachers" && request.method === "GET") {
      const sessions = await sql`
        select s.id, s.topic_id, t.title as topic, s.provider, s.model_id,
          s.session_kind, s.result_summary, s.created_at
        from learning.teacher_sessions s
        left join learning.curriculum_topics t on t.id = s.topic_id
        where s.owner_user_id = ${ownerId}::uuid
        order by s.created_at desc
        limit 100
      `;
      return json({ teacher_sessions: sessions });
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
