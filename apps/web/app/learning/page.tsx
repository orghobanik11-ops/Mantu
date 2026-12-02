'use client';

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BookOpen, BrainCircuit, CheckCircle2, Clock3, GraduationCap, Plus, RefreshCw } from "lucide-react";
import { authClient } from "@/lib/auth-client";

type Overview = { curricula: number; jobs: number; active_jobs: number; verified_knowledge: number; assessments: number };
type Curriculum = { id: string; title: string; description: string | null; status: string; topic_count: number; mastered_topics: number; created_at: string; topics: { id: string; title: string; level: number; status: string }[] };
type Job = { id: string; job_type: string; status: string; attempts: number; last_error: string | null; created_at: string; output?: { content?: string; verification_status?: string; external_evidence_required?: boolean } | null };
type Knowledge = { id: string; topic: string | null; claim: string; verification_status: string; confidence: number; updated_at: string };
type TeacherSession = { id: string; topic: string | null; provider: string; model_id: string; session_kind: string; result_summary: string | null; created_at: string };

export default function LearningMasterPage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [curricula, setCurricula] = useState<Curriculum[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [knowledge, setKnowledge] = useState<Knowledge[]>([]);
  const [teacherSessions, setTeacherSessions] = useState<TeacherSession[]>([]);
  const [topic, setTopic] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const token = useCallback(async () => {
    const session = await authClient.token() as any;
    return session?.data?.token as string | undefined;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const headers = { authorization: `Bearer ${bearer}` };
      const [o, c, j, k, t] = await Promise.all([
        fetch("/api/learning/overview", { headers, cache: "no-store" }),
        fetch("/api/learning/curricula", { headers, cache: "no-store" }),
        fetch("/api/learning/jobs", { headers, cache: "no-store" }),
        fetch("/api/learning/knowledge", { headers, cache: "no-store" }),
        fetch("/api/learning/teachers", { headers, cache: "no-store" }),
      ]);
      const responses = [o, c, j, k, t];
      const payloads = await Promise.all(responses.map(response => response.json()));
      const failed = responses.findIndex(response => !response.ok);
      if (failed >= 0) throw new Error(payloads[failed]?.detail || payloads[failed]?.error || "Could not load Learning Master data");
      setOverview(payloads[0].overview);
      setCurricula(payloads[1].curricula ?? []);
      setJobs(payloads[2].jobs ?? []);
      setKnowledge(payloads[3].knowledge ?? []);
      setTeacherSessions(payloads[4].teacher_sessions ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load Learning Master");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  async function createCurriculum(event: FormEvent) {
    event.preventDefault();
    if (!topic.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/curricula", {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({ topic: topic.trim(), description: description.trim() }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Could not create curriculum");
      setNotice(`Curriculum created with ${data.topic_count} progressive learning stages.`);
      setTopic("");
      setDescription("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create curriculum");
    } finally {
      setBusy(false);
    }
  }


  async function startJob(topicId: string, level: number) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/jobs", {
        method: "POST",
        headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
        body: JSON.stringify({ topic_id: topicId, job_type: level === 0 ? "discover" : "practice", idempotency_key: crypto.randomUUID(), input: { requested_from: "learning_dashboard" } }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Could not queue learning job");
      setNotice(data.deduplicated ? "This learning request already exists." : "Learning task queued. Teacher-model output remains unverified until evidence is added.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not queue learning job");
    } finally {
      setBusy(false);
    }
  }

  const metrics = [
    { label: "Curricula", value: overview?.curricula ?? 0, icon: BookOpen },
    { label: "Learning jobs", value: overview?.jobs ?? 0, icon: Clock3 },
    { label: "Active jobs", value: overview?.active_jobs ?? 0, icon: RefreshCw },
    { label: "Verified knowledge", value: overview?.verified_knowledge ?? 0, icon: CheckCircle2 },
    { label: "Assessments", value: overview?.assessments ?? 0, icon: GraduationCap },
  ];

  return <main style={{ minHeight: "100vh", padding: "28px clamp(18px, 4vw, 56px)", background: "var(--background, #0b1020)", color: "var(--foreground, #f5f7fb)" }}>
    <div style={{ maxWidth: 1180, margin: "0 auto" }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, marginBottom: 34 }}>
        <div>
          <Link href="/" style={{ display: "inline-flex", alignItems: "center", gap: 8, color: "inherit", opacity: .7, textDecoration: "none", fontSize: 13, marginBottom: 18 }}><ArrowLeft size={15}/> Back to Mantu</Link>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ width: 42, height: 42, display: "grid", placeItems: "center", borderRadius: 14, background: "rgba(124,92,255,.16)", color: "#a99aff" }}><BrainCircuit size={23}/></span>
            <div><div style={{ fontSize: 11, letterSpacing: 2, opacity: .6 }}>MANTU / INDEPENDENT SYSTEM</div><h1 style={{ fontSize: 28, margin: "3px 0 0" }}>Learning Master</h1></div>
          </div>
          <p style={{ opacity: .68, margin: "12px 0 0", maxWidth: 650 }}>A separate learning brain for structured curricula, evidence-backed knowledge and measurable progress.</p>
        </div>
        <button onClick={() => void load()} disabled={loading} style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "10px 14px", borderRadius: 12, border: "1px solid rgba(150,160,190,.25)", background: "transparent", color: "inherit", cursor: "pointer" }}><RefreshCw size={15}/> Refresh</button>
      </header>

      {error && <div role="alert" style={{ padding: 13, borderRadius: 12, background: "rgba(220,70,70,.12)", color: "#ffaaa8", marginBottom: 18 }}>{error}</div>}
      {notice && <div role="status" style={{ padding: 13, borderRadius: 12, background: "rgba(50,180,120,.12)", color: "#8ee0b5", marginBottom: 18 }}>{notice}</div>}

      <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(145px,1fr))", gap: 12, marginBottom: 26 }}>
        {metrics.map(({ label, value, icon: Icon }) => <div key={label} style={{ padding: 17, border: "1px solid rgba(150,160,190,.18)", borderRadius: 16, background: "rgba(255,255,255,.025)" }}><Icon size={18} style={{ opacity: .65 }}/><div style={{ fontSize: 25, fontWeight: 650, marginTop: 12 }}>{value}</div><div style={{ fontSize: 12, opacity: .62, marginTop: 3 }}>{label}</div></div>)}
      </section>

      <section style={{ display: "grid", gridTemplateColumns: "minmax(0,1.2fr) minmax(280px,.8fr)", gap: 18, alignItems: "start" }}>
        <div style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 18, padding: 20, background: "rgba(255,255,255,.025)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 9, marginBottom: 16 }}><BookOpen size={18}/><h2 style={{ fontSize: 17, margin: 0 }}>Learning curricula</h2></div>
          {loading ? <p style={{ opacity: .6 }}>Loading curricula…</p> : curricula.length === 0 ? <p style={{ opacity: .6 }}>No curriculum yet. Create a topic to start a structured learning path.</p> : <div style={{ display: "grid", gap: 10 }}>
            {curricula.map(item => <article key={item.id} style={{ padding: 14, borderRadius: 13, border: "1px solid rgba(150,160,190,.16)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}><strong>{item.title}</strong><span style={{ fontSize: 11, opacity: .6 }}>{item.status}</span></div>
              {item.description && <p style={{ opacity: .65, fontSize: 13 }}>{item.description}</p>}
              <div style={{ fontSize: 12, opacity: .65, marginTop: 10 }}>{item.mastered_topics}/{item.topic_count} stages mastered</div>
              <div style={{ height: 5, borderRadius: 8, background: "rgba(150,160,190,.18)", marginTop: 7, overflow: "hidden" }}><div style={{ height: "100%", width: `${item.topic_count ? item.mastered_topics / item.topic_count * 100 : 0}%`, background: "#8e80ff" }}/></div>

              <div style={{ display: "grid", gap: 7, marginTop: 12 }}>
                {(item.topics ?? []).map(stage => <div key={stage.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, fontSize: 12 }}>
                  <span style={{ opacity: .78 }}>L{stage.level + 1} · {stage.title}</span>
                  <button disabled={busy} onClick={() => void startJob(stage.id, stage.level)} style={{ border: "1px solid rgba(150,160,190,.25)", borderRadius: 8, padding: "5px 9px", background: "transparent", color: "inherit", cursor: "pointer", whiteSpace: "nowrap" }}>Generate lesson</button>
                </div>)}
              </div>
            </article>)}
          </div>}
        </div>

        <form onSubmit={createCurriculum} style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 18, padding: 20, background: "rgba(255,255,255,.025)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 9, marginBottom: 16 }}><Plus size={18}/><h2 style={{ fontSize: 17, margin: 0 }}>Start learning a topic</h2></div>
          <label style={{ display: "block", fontSize: 12, opacity: .7, marginBottom: 7 }}>Topic</label>
          <input value={topic} onChange={event => setTopic(event.target.value)} maxLength={180} placeholder="e.g. Machine learning" required style={{ width: "100%", padding: 12, borderRadius: 10, border: "1px solid rgba(150,160,190,.25)", background: "rgba(0,0,0,.16)", color: "inherit", boxSizing: "border-box" }}/>
          <label style={{ display: "block", fontSize: 12, opacity: .7, margin: "14px 0 7px" }}>Learning goal (optional)</label>
          <textarea value={description} onChange={event => setDescription(event.target.value)} maxLength={1000} rows={3} placeholder="What should the Learning Master be able to understand or do?" style={{ width: "100%", padding: 12, borderRadius: 10, border: "1px solid rgba(150,160,190,.25)", background: "rgba(0,0,0,.16)", color: "inherit", resize: "vertical", boxSizing: "border-box" }}/>
          <button type="submit" disabled={busy || !topic.trim()} style={{ width: "100%", marginTop: 14, display: "inline-flex", justifyContent: "center", alignItems: "center", gap: 8, padding: 12, border: 0, borderRadius: 11, background: "#7566ed", color: "white", fontWeight: 600, cursor: "pointer", opacity: busy ? .6 : 1 }}>{busy ? "Creating…" : "Create curriculum"} <Plus size={16}/></button>
          <p style={{ fontSize: 11, opacity: .55, lineHeight: 1.5, marginBottom: 0 }}>Creates four progressive stages: fundamentals, principles, applied practice and advanced synthesis.</p>
        </form>
      </section>

      <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: 18, marginTop: 18 }}>
        <div style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 18, padding: 20, background: "rgba(255,255,255,.025)" }}>
          <h2 style={{ fontSize: 17, margin: "0 0 14px" }}>Recent learning jobs</h2>
          {jobs.length === 0 ? <p style={{ opacity: .6, fontSize: 13 }}>No learning jobs have been scheduled yet.</p> : jobs.slice(0, 8).map(job => <div key={job.id} style={{ padding: "10px 0", borderBottom: "1px solid rgba(150,160,190,.12)", fontSize: 13 }}><div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}><span>{job.job_type}</span><span style={{ opacity: .65 }}>{job.status}</span></div>{job.output?.content && <p style={{ opacity: .68, fontSize: 12, lineHeight: 1.5, margin: "7px 0 0" }}>{job.output.content.slice(0, 240)}{job.output.content.length > 240 ? "…" : ""}</p>}{job.output?.verification_status && <small style={{ opacity: .5 }}>Output: {job.output.verification_status} · external evidence required</small>}{job.last_error && <small style={{ display: "block", color: "#ffaaa8", marginTop: 5 }}>{job.last_error}</small>}</div>)}
        </div>
        <div style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 18, padding: 20, background: "rgba(255,255,255,.025)" }}>
          <h2 style={{ fontSize: 17, margin: "0 0 14px" }}>Verified knowledge</h2>
          {knowledge.length === 0 ? <p style={{ opacity: .6, fontSize: 13 }}>Verified knowledge will appear here after evidence-backed learning is connected.</p> : knowledge.slice(0, 8).map(item => <div key={item.id} style={{ padding: "10px 0", borderBottom: "1px solid rgba(150,160,190,.12)" }}><div style={{ fontSize: 13 }}>{item.claim}</div><div style={{ fontSize: 11, opacity: .6, marginTop: 5 }}>{item.topic ?? "General"} · {item.verification_status}</div></div>)}
        </div>
      </section>
      <section style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 18, padding: 20, marginTop: 18, background: "rgba(255,255,255,.025)" }}>
        <h2 style={{ fontSize: 17, margin: "0 0 14px" }}>Teacher model sessions</h2>
        {teacherSessions.length === 0 ? <p style={{ opacity: .6, fontSize: 13 }}>Teacher sessions will appear after the first learning job is processed.</p> : <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 12 }}>
          {teacherSessions.slice(0, 12).map(session => <article key={session.id} style={{ padding: 13, borderRadius: 12, border: "1px solid rgba(150,160,190,.14)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12 }}><strong>{session.provider}</strong><span style={{ opacity: .6 }}>{session.session_kind}</span></div>
            <div style={{ fontSize: 12, opacity: .7, marginTop: 5 }}>{session.model_id} · {session.topic ?? "General"}</div>
            {session.result_summary && <p style={{ fontSize: 12, opacity: .65, lineHeight: 1.5, marginBottom: 0 }}>{session.result_summary.slice(0, 240)}{session.result_summary.length > 240 ? "…" : ""}</p>}
          </article>)}
        </div>}
      </section>
    </div>
  </main>;
}
