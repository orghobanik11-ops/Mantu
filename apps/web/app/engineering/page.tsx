'use client';

import { FormEvent, useCallback, useEffect, useState, type CSSProperties } from "react";
import Link from "next/link";
import { ArrowLeft, Bot, CirclePause, Play, RefreshCw, Square } from "lucide-react";
import { authClient, getApiToken } from "@/lib/auth-client";
import { AuthGate } from "@/components/auth-gate";

type EngineeringTask = {
  id: string;
  sequence: number;
  title: string;
  status: string;
  attempts: number;
  max_attempts: number;
  last_error?: string | null;
  commit_sha?: string | null;
  has_checkpoint?: boolean;
  has_runner_patch?: boolean;
  has_github_commit?: boolean;
};
type EngineeringEvent = {
  id: string;
  actor: string;
  action: string;
  resource_type: string;
  resource_id?: string | null;
  details?: Record<string, unknown>;
  created_at: string;
};
type EngineeringProviderUsage = {
  provider: string;
  model_id: string;
  request_count: number;
  cost_usd: number | string;
  input_tokens: number;
  output_tokens: number;
};
type EngineeringReview = {
  task_id: string;
  provider: string;
  model_id: string;
  verdict: string;
  acceptance_criteria_covered: boolean;
  findings_count: number;
  unsupported_claims_count: number;
  created_at: string;
};
type EngineeringEvidenceSummary = {
  total_count: number;
  ready_count: number;
  pending_count: number;
  total_bytes: number | string;
  latest_ready_at?: string | null;
};
type EngineeringRunnerSession = {
  github_run_id: string;
  github_run_attempt: number;
  status: string;
  created_at: string;
  finalized_at?: string | null;
  evidence_count: number;
};
type EngineeringRun = {
  id: string;
  goal: string;
  repository: string;
  base_ref: string;
  work_branch: string;
  status: string;
  max_tasks: number;
  max_runtime_seconds: number;
  max_provider_cost: number;
  tasks_completed: number;
  tasks_failed: number;
  budget_used: number;
  created_at: string;
  tasks: EngineeringTask[];
  events?: EngineeringEvent[];
  provider_usage?: EngineeringProviderUsage[];
  reviews?: EngineeringReview[];
  evidence_summary?: EngineeringEvidenceSummary;
  runner_sessions?: EngineeringRunnerSession[];
};

const defaultTasks = [
  {
    id: "inspect",
    title: "Inspect repository and define verified next steps",
    instructions: "Inspect the approved repository and report concrete issues, dependencies, and acceptance criteria. Do not modify files.",
    acceptance_criteria: ["Findings refer to actual repository files", "Unknowns and blockers are explicit"],
  },
  {
    id: "implementation",
    title: "Prepare the first bounded implementation",
    instructions: "Propose a small, testable patch for the highest-priority issue. Do not merge or deploy.",
    depends_on: ["inspect"],
    acceptance_criteria: ["Patch is narrowly scoped", "Tests and rollback notes are included"],
  },
];

function formatEngineeringAction(action: string) {
  return action.replace(/^engineering_/, "").replace(/[._]/g, " ");
}

function formatEngineeringTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function isReconciliationEvent(event: EngineeringEvent) {
  return /reconcil|recovery|propagat/.test(event.actor)
    || /budget_blocked|lease_recovered|blocked_by_dependency/.test(event.action);
}

function latestReconciliationEvent(events?: EngineeringEvent[]) {
  return events?.find(isReconciliationEvent);
}

function formatBytes(value: number | string) {
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type EngineeringApiPayload = {
  error?: string;
  runs?: EngineeringRun[];
  run_id?: string;
  task_count?: number;
  ready_task_count?: number;
  status?: string;
};

async function readEngineeringApiResponse(response: Response): Promise<EngineeringApiPayload> {
  const body = await response.text();
  try {
    return JSON.parse(body) as EngineeringApiPayload;
  } catch {
    const preview = body.slice(0, 240).replace(/\\s+/g, " ").trim();
    throw new Error(
      preview
        ? `Engineering API returned non-JSON (HTTP ${response.status}): ${preview}`
        : `Engineering API returned an empty response (HTTP ${response.status}).`,
    );
  }
}

function EngineeringAgentContent() {
  const [runs, setRuns] = useState<EngineeringRun[]>([]);
  const [goal, setGoal] = useState("Continue building Mantu's resumable autonomous Engineering Agent safely.");
  const [repository, setRepository] = useState("orghobanik11-ops/Mantu");
  const [baseRef, setBaseRef] = useState("main");
  const [workBranch, setWorkBranch] = useState("mantu/engineering/phase3-acceptance");
  const [tasksJson, setTasksJson] = useState(JSON.stringify(defaultTasks, null, 2));
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const token = useCallback(async () => {
    return await getApiToken();
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/engineering-runs", {
        headers: { authorization: `Bearer ${bearer}` },
        cache: "no-store",
      });
      const data = await readEngineeringApiResponse(response);
      if (!response.ok) throw new Error(data.error || "Could not load engineering runs");
      setRuns(data.runs ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load engineering runs");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  async function createRun(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setNotice("");
    try {
      const tasks = JSON.parse(tasksJson);
      if (!Array.isArray(tasks)) throw new Error("Tasks must be a JSON array.");
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/engineering-runs", {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({
          goal, repository, base_ref: baseRef, work_branch: workBranch, tasks,
          max_tasks: 20, max_attempts_per_task: 3, max_runtime_seconds: 3600, max_provider_cost: 5,
        }),
      });
      const data = await readEngineeringApiResponse(response);
      if (!response.ok) throw new Error(data.error || "Could not create engineering run");
      setNotice(`Run ${data.run_id} saved with ${data.task_count} tasks. ${data.ready_task_count} task(s) are waiting in the dispatch outbox.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create engineering run");
    } finally {
      setBusy(false);
    }
  }

  async function runAction(runId: string, action: "pause" | "resume" | "cancel") {
    setBusy(true); setError(""); setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch(`/api/learning/engineering-runs/${runId}/${action}`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}` },
      });
      const data = await readEngineeringApiResponse(response);
      if (!response.ok) throw new Error(data.error || `Could not ${action} run`);
      setNotice(`Engineering run status: ${data.status}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not ${action} run`);
    } finally {
      setBusy(false);
    }
  }

  const panel: CSSProperties = { border: "1px solid rgba(150,160,190,.18)", borderRadius: 16, padding: 18, background: "rgba(255,255,255,.025)" };
  const field: React.CSSProperties = { width: "100%", padding: 10, borderRadius: 8, border: "1px solid rgba(150,160,190,.25)", background: "#111827", color: "inherit" };
  const actionStyle: React.CSSProperties = { padding: "7px 10px", borderRadius: 8, border: "1px solid rgba(150,160,190,.3)", background: "transparent", color: "inherit", cursor: "pointer" };

  return <main style={{ minHeight: "100vh", padding: "28px 18px 60px", color: "var(--foreground, #e5e7eb)" }}>
    <div style={{ maxWidth: 1040, margin: "0 auto", display: "grid", gap: 18 }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <Link href="/learning" style={{ color: "inherit", opacity: .7, display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13, textDecoration: "none" }}><ArrowLeft size={15} /> Learning Master</Link>
          <h1 style={{ fontSize: 28, margin: "12px 0 4px", display: "flex", gap: 9, alignItems: "center" }}><Bot /> Engineering Agent</h1>
          <p style={{ opacity: .65, margin: 0, fontSize: 13 }}>Durable task planning, checkpoints and owner-controlled run lifecycle.</p>
        </div>
        <button onClick={() => void load()} disabled={loading || busy} style={actionStyle}><RefreshCw size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />Refresh</button>
      </header>

      <aside style={{ ...panel, borderColor: "rgba(220,170,90,.35)" }}>
        <strong style={{ fontSize: 13 }}>Execution boundary</strong>
        <p style={{ fontSize: 12, lineHeight: 1.6, opacity: .75, marginBottom: 0 }}>The queue consumer, isolated GitHub Actions runner, evidence verification, independent review and feature-branch commit pipeline are wired in the Phase 3 code. Staging dispatch and consumer flags remain disabled until the owner-controlled security gates and live end-to-end acceptance pass. Saving a run does not execute code while those gates are closed. Pull-request merge and production deployment remain manual-approval-only.</p>
      </aside>

      {error && <div role="alert" style={{ ...panel, color: "#ffaaa8" }}>{error}</div>}
      {notice && <div role="status" style={{ ...panel, color: "#a7e2bb" }}>{notice}</div>}

      <form onSubmit={createRun} style={{ ...panel, display: "grid", gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 17 }}>Create an engineering run</h2>
        <label style={{ display: "grid", gap: 5, fontSize: 12 }}>Goal<textarea required maxLength={8000} rows={3} value={goal} onChange={event => setGoal(event.target.value)} style={field} /></label>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 10 }}>
          <label style={{ display: "grid", gap: 5, fontSize: 12 }}>Repository<input required value={repository} onChange={event => setRepository(event.target.value)} style={field} /></label>
          <label style={{ display: "grid", gap: 5, fontSize: 12 }}>Base branch<input required value={baseRef} onChange={event => setBaseRef(event.target.value)} style={field} /></label>
          <label style={{ display: "grid", gap: 5, fontSize: 12 }}>Work branch<input required value={workBranch} onChange={event => setWorkBranch(event.target.value)} style={field} /></label>
        </div>
        <label style={{ display: "grid", gap: 5, fontSize: 12 }}>Task plan (JSON)<textarea required rows={12} value={tasksJson} onChange={event => setTasksJson(event.target.value)} spellCheck={false} style={{ ...field, fontFamily: "monospace", fontSize: 12 }} /></label>
        <button type="submit" disabled={busy} style={{ ...actionStyle, background: "#334155", justifySelf: "start", padding: "10px 15px" }}>{busy ? "Saving…" : "Save durable plan"}</button>
      </form>

      <section style={{ display: "grid", gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 17 }}>Saved runs</h2>
        {loading ? <p style={{ opacity: .65 }}>Loading…</p> : runs.length === 0 ? <div style={panel}><p style={{ margin: 0, opacity: .65, fontSize: 13 }}>No engineering runs yet.</p></div> : runs.map(run => <article key={run.id} style={panel}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start", gap: 12, flexWrap: "wrap" }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <strong>{run.goal}</strong>
              <div style={{ fontSize: 11, opacity: .6, marginTop: 5 }}>{run.repository} · {run.base_ref} → {run.work_branch}</div>
              <div style={{ fontSize: 12, marginTop: 8 }}>Status: <strong>{run.status}</strong> · Tasks: {run.tasks_completed} completed / {run.tasks_failed} failed · Budget: {run.budget_used}/{run.max_provider_cost}</div>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {run.status === "running" || run.status === "queued" ? <button disabled={busy} onClick={() => void runAction(run.id, "pause")} style={actionStyle}><CirclePause size={13} style={{ verticalAlign: "middle" }} /> Pause</button> : null}
              {run.status === "paused" ? <button disabled={busy} onClick={() => void runAction(run.id, "resume")} style={actionStyle}><Play size={13} style={{ verticalAlign: "middle" }} /> Resume</button> : null}
              {["draft","queued","running","paused","blocked"].includes(run.status) ? <button disabled={busy} onClick={() => void runAction(run.id, "cancel")} style={{ ...actionStyle, color: "#ffaaa8" }}><Square size={12} style={{ verticalAlign: "middle" }} /> Cancel</button> : null}
            </div>
          </div>
          <div style={{ display: "grid", gap: 7, marginTop: 12 }}>
            {(run.tasks ?? []).map(task => <div key={task.id} style={{ padding: 10, borderRadius: 9, background: "rgba(255,255,255,.035)", display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12 }}>
              <span>{task.sequence + 1}. {task.title}</span><span style={{ opacity: .65, whiteSpace: "nowrap" }}>{task.status} · {task.attempts}/{task.max_attempts}{task.has_runner_patch ? " · patch" : ""}{task.has_github_commit ? " · commit" : ""}</span>
            </div>)}
          </div>
          <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 9, marginTop: 12 }}>
            <div style={{ padding: 10, borderRadius: 9, background: "rgba(255,255,255,.035)", fontSize: 12 }}>
              <strong>Provider usage</strong>
              {(run.provider_usage ?? []).length ? (run.provider_usage ?? []).map(usage => <div key={`${usage.provider}:${usage.model_id}`} style={{ marginTop: 5, opacity: .75 }}>
                {usage.provider} · {usage.request_count} requests · ${Number(usage.cost_usd).toFixed(4)}
              </div>) : <div style={{ marginTop: 5, opacity: .55 }}>No provider calls recorded.</div>}
            </div>
            <div style={{ padding: 10, borderRadius: 9, background: "rgba(255,255,255,.035)", fontSize: 12 }}>
              <strong>Runner evidence</strong>
              <div style={{ marginTop: 5, opacity: .75 }}>
                {run.evidence_summary?.ready_count ?? 0}/{run.evidence_summary?.total_count ?? 0} ready · {formatBytes(run.evidence_summary?.total_bytes ?? 0)}
              </div>
              {run.evidence_summary?.latest_ready_at ? <div style={{ marginTop: 4, opacity: .55 }}>Latest: {formatEngineeringTime(run.evidence_summary.latest_ready_at)}</div> : null}
            </div>
            <div style={{ padding: 10, borderRadius: 9, background: "rgba(255,255,255,.035)", fontSize: 12 }}>
              <strong>Independent reviews</strong>
              {(run.reviews ?? []).length ? (run.reviews ?? []).slice(0, 4).map(review => <div key={`${review.task_id}:${review.provider}:${review.created_at}`} style={{ marginTop: 5, opacity: .75 }}>
                {review.provider} · {review.verdict} · {review.findings_count} findings
              </div>) : <div style={{ marginTop: 5, opacity: .55 }}>No reviews recorded.</div>}
            </div>
            <div style={{ padding: 10, borderRadius: 9, background: "rgba(255,255,255,.035)", fontSize: 12 }}>
              <strong>Runner logs</strong>
              {(run.runner_sessions ?? []).length ? (run.runner_sessions ?? []).map(session => <div key={`${session.github_run_id}:${session.github_run_attempt}`} style={{ marginTop: 5 }}>
                <a href={`https://github.com/${run.repository}/actions/runs/${session.github_run_id}`} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>
                  Run {session.github_run_id} · attempt {session.github_run_attempt}
                </a>
                <span style={{ opacity: .6 }}> · {session.status} · {session.evidence_count} signed evidence</span>
              </div>) : <div style={{ marginTop: 5, opacity: .55 }}>No runner sessions recorded.</div>}
            </div>
          </section>
          {latestReconciliationEvent(run.events) ? <div style={{ marginTop: 10, fontSize: 12, opacity: .75 }}>
            <strong>Latest reconciliation/recovery:</strong> {formatEngineeringAction(latestReconciliationEvent(run.events)!.action)} · {formatEngineeringTime(latestReconciliationEvent(run.events)!.created_at)}
          </div> : null}
          <section style={{ marginTop: 12, padding: 11, borderRadius: 9, background: "rgba(255,255,255,.025)" }}>
            <strong style={{ fontSize: 12 }}>Notifications & activity</strong>
            {(run.events ?? []).length ? <div style={{ display: "grid", gap: 7, marginTop: 8 }}>
              {(run.events ?? []).slice(0, 6).map(event => <div key={event.id} style={{ fontSize: 11, borderTop: "1px solid rgba(150,160,190,.12)", paddingTop: 7 }}>
                <strong>{formatEngineeringAction(event.action)}</strong>
                <span style={{ opacity: .6 }}> · {event.actor} · {formatEngineeringTime(event.created_at)}</span>
                {typeof event.details?.reason === "string" ? <div style={{ opacity: .6, marginTop: 3 }}>{event.details.reason}</div> : null}
              </div>)}
            </div> : <div style={{ fontSize: 11, opacity: .55, marginTop: 6 }}>No durable activity events recorded yet.</div>}
          </section>
        </article>)}
      </section>
    </div>
  </main>;
}


export default function EngineeringAgentPage() {
  return <AuthGate>{() => <EngineeringAgentContent />}</AuthGate>;
}
