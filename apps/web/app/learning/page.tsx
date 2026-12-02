'use client';

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BookOpen, Bot, BrainCircuit, CheckCircle2, Clock3, GraduationCap, MessageSquare, Plus, RefreshCw } from "lucide-react";
import { authClient } from "@/lib/auth-client";

type Overview = { curricula: number; jobs: number; active_jobs: number; verified_knowledge: number; assessments: number };
type Curriculum = { id: string; title: string; description: string | null; status: string; topic_count: number; mastered_topics: number; created_at: string; topics: { id: string; title: string; level: number; status: string }[] };
type Job = { id: string; job_type: string; status: string; attempts: number; last_error: string | null; created_at: string; output?: { content?: string; verification_status?: string; external_evidence_required?: boolean; fetched_source_count?: number; source_fetch_failures?: { uri: string; error: string }[]; assessment_title?: string; assessment_question_count?: number } | null };
type Knowledge = { id: string; topic: string | null; claim: string; explanation?: string; verification_status: string; confidence: number; evidence_count: number; evidence?: { title: string; publisher: string; uri: string; excerpt?: string; license?: string | null; created_at: string }[]; updated_at: string };
type TeacherSession = { id: string; topic: string | null; provider: string; model_id: string; session_kind: string; result_summary: string | null; created_at: string };
type Assessment = { id: string; topic_id: string; topic: string | null; title: string | null; instructions: string | null; assessment_type: string; score: number | null; max_score: number; passed: boolean | null; assessed_at: string; questions: { id: string; prompt: string; options: string[] }[]; review?: { questionId: string; correct: boolean; correctOptionIndex: number; explanation: string }[] | null };
type PracticalAssessment = { id: string; title: string; instructions: string; tasks: { id: string; prompt: string; expectedArtifact: string; acceptanceCriteria: string[] }[]; artifacts: { taskId: string; artifactType: "text" | "code" | "url"; artifact: string }[] | null; rubric: { id: string; description: string; weight: number }[]; practical_status: string; review_summary?: { eligibleForHumanApproval: boolean; reasons: string[]; averageScore: number | null; independentProviderCount: number } | null; reviews?: { provider: string; modelId: string; score: number; evidence: string[]; majorConcerns: string[]; limitations: string[] }[]; skill_id: string; skill_name: string; skill_status: string; runtime_execution?: { status: string; language?: string; network?: string; results?: { task_id: string; success: boolean; result: unknown; logs: string[]; error?: string }[]; error?: string; note?: string } | null; approval?: { basis: string; sandbox_execution: string } | null };

export default function LearningMasterPage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [curricula, setCurricula] = useState<Curriculum[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [knowledge, setKnowledge] = useState<Knowledge[]>([]);
  const [teacherSessions, setTeacherSessions] = useState<TeacherSession[]>([]);
  const [assessments, setAssessments] = useState<Assessment[]>([]);
  const [practicalAssessments, setPracticalAssessments] = useState<PracticalAssessment[]>([]);
  const [practicalSkillName, setPracticalSkillName] = useState("");
  const [practicalSkillDescription, setPracticalSkillDescription] = useState("");
  const [practicalChallengeDraft, setPracticalChallengeDraft] = useState(JSON.stringify({
    title: "Practical task",
    instructions: "Complete the tasks and submit your own work.",
    tasks: [{ id: "task_1", prompt: "Describe the practical work to complete.", expectedArtifact: "Code, text, or a secure HTTPS URL", acceptanceCriteria: ["Meets the stated requirements", "Explains important decisions"] }],
    rubric: [{ id: "correctness", description: "Correctness and completeness", weight: 60 }, { id: "reasoning", description: "Reasoning and clarity", weight: 40 }],
  }, null, 2));
  const [practicalArtifactDrafts, setPracticalArtifactDrafts] = useState<Record<string, string>>({});
  const [staticApprovalAcknowledged, setStaticApprovalAcknowledged] = useState<Record<string, boolean>>({});
  const [assessmentAnswers, setAssessmentAnswers] = useState<Record<string, Record<string, number>>>({});
  const [topic, setTopic] = useState("");
  const [description, setDescription] = useState("");
  const [ingestTopicId, setIngestTopicId] = useState("");
  const [sourceUrls, setSourceUrls] = useState("");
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
      const [o, c, j, k, t, a, p] = await Promise.all([
        fetch("/api/learning/overview", { headers, cache: "no-store" }),
        fetch("/api/learning/curricula", { headers, cache: "no-store" }),
        fetch("/api/learning/jobs", { headers, cache: "no-store" }),
        fetch("/api/learning/knowledge", { headers, cache: "no-store" }),
        fetch("/api/learning/teachers", { headers, cache: "no-store" }),
        fetch("/api/learning/assessments", { headers, cache: "no-store" }),
        fetch("/api/learning/practical-assessments", { headers, cache: "no-store" }),
      ]);
      const responses = [o, c, j, k, t, a, p];
      const payloads = await Promise.all(responses.map(response => response.json()));
      const failed = responses.findIndex(response => !response.ok);
      if (failed >= 0) throw new Error(payloads[failed]?.detail || payloads[failed]?.error || "Could not load Learning Master data");
      setOverview(payloads[0].overview);
      setCurricula(payloads[1].curricula ?? []);
      setJobs(payloads[2].jobs ?? []);
      setKnowledge(payloads[3].knowledge ?? []);
      setTeacherSessions(payloads[4].teacher_sessions ?? []);
      setAssessments(payloads[5].assessments ?? []);
      setPracticalAssessments(payloads[6].practical_assessments ?? []);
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

  async function startAssessment(topicId: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/jobs", {
        method: "POST",
        headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
        body: JSON.stringify({ topic_id: topicId, job_type: "assess", idempotency_key: crypto.randomUUID(), input: { assessment_format: "objective_mcq" } }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not queue assessment");
      setNotice("Knowledge check queued. The assessment will appear here when the teacher models finish generating it.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not queue assessment"); }
    finally { setBusy(false); }
  }

  async function submitAssessment(assessment: Assessment) {
    const answers = assessment.questions.map(question => ({ questionId: question.id, selectedOptionIndex: assessmentAnswers[assessment.id]?.[question.id] }));
    if (answers.some(answer => !Number.isInteger(answer.selectedOptionIndex))) { setError("Answer every question before submitting."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/assessments/" + assessment.id + "/submit", {
        method: "POST",
        headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
        body: JSON.stringify({ answers }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not submit assessment");
      setNotice("Knowledge check: " + data.score + "% · " + (data.passed ? "passed" : "not passed") + ". This is not practical skill verification.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not submit assessment"); }
    finally { setBusy(false); }
  }


  async function createPracticalAssessment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(""); setNotice("");
    try {
      const challenge = JSON.parse(practicalChallengeDraft);
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/practical-assessments", {
        method: "POST",
        headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
        body: JSON.stringify({ skill_name: practicalSkillName.trim(), description: practicalSkillDescription.trim(), challenge }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Could not create practical assessment");
      setNotice("Practical challenge created. Submit your artifact when ready; no code will be executed.");
      setPracticalSkillName(""); setPracticalSkillDescription("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Challenge JSON is invalid.");
    } finally { setBusy(false); }
  }

  async function submitPracticalArtifacts(assessment: PracticalAssessment) {
    let artifacts: unknown;
    try { artifacts = JSON.parse(practicalArtifactDrafts[assessment.id] ?? "[]"); }
    catch { setError("Artifact submission must be valid JSON."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/practical-assessments/" + assessment.id + "/submit", {
        method: "POST",
        headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
        body: JSON.stringify({ artifacts }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Could not submit practical artifacts");
      setNotice("Artifacts saved. The system has not executed your code.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not submit practical artifacts"); }
    finally { setBusy(false); }
  }

  async function reviewPracticalAssessment(assessmentId: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/practical-assessments/" + assessmentId + "/review", {
        method: "POST", headers: { authorization: "Bearer " + bearer },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Could not review practical work");
      setNotice(data.eligibleForHumanApproval
        ? "Two independent static reviews are complete. Human approval is now available; runtime execution was not performed."
        : "The reviews found concerns or missing evidence. Revise the artifact and submit it again.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not review practical work"); }
    finally { setBusy(false); }
  }

  async function executePracticalAssessment(assessmentId: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/practical-assessments/" + assessmentId + "/execute", {
        method: "POST", headers: { authorization: "Bearer " + bearer },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Could not execute practical code");
      setNotice(data.runtime_execution?.status === "completed"
        ? "JavaScript ran in an isolated, network-disabled worker. Output is evidence only; it does not verify mastery."
        : "The sandbox run failed or reported an execution error. Review the runtime output and revise your code.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not execute practical code"); }
    finally { setBusy(false); }
  }

  async function approvePracticalAssessment(assessmentId: string) {
    if (!staticApprovalAcknowledged[assessmentId]) {
      setError("Acknowledge that this is static review only and no sandbox execution occurred.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/practical-assessments/" + assessmentId + "/approve", {
        method: "POST",
        headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
        body: JSON.stringify({ acknowledge_static_review_only: true }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Could not approve skill");
      setNotice("Skill approved on the basis of static artifact review only—not sandbox-tested mastery.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not approve skill"); }
    finally { setBusy(false); }
  }

  async function startIngestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const sources = sourceUrls.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    if (!ingestTopicId || sources.length < 1 || sources.length > 5) {
      setError("Choose a curriculum stage and provide 1–5 HTTPS source URLs, one per line.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/jobs", {
        method: "POST",
        headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
        body: JSON.stringify({ topic_id: ingestTopicId, job_type: "ingest", idempotency_key: crypto.randomUUID(), input: { sources, requested_from: "learning_dashboard" } }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error === "source_allowlist_not_configured" ? "Source ingestion is disabled until LEARNING_SOURCE_HOSTS is configured in Cloudflare." : data.error === "source_url_not_allowed" ? "A submitted URL is not HTTPS or its hostname is not on the configured allowlist." : data.detail || data.error || "Could not queue source ingestion");
      setSourceUrls("");
      setNotice("Source ingestion queued. Only configured HTTPS hostnames can be fetched; collected material and AI conclusions remain unverified.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not queue source ingestion"); }
    finally { setBusy(false); }
  }

  async function addEvidence(event: FormEvent<HTMLFormElement>, knowledgeId: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/evidence", {
        method: "POST",
        headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
        body: JSON.stringify({
          knowledge_id: knowledgeId,
          source_kind: values.get("source_kind"),
          uri: values.get("uri"),
          title: values.get("title"),
          publisher: values.get("publisher"),
          license: values.get("license"),
          excerpt: values.get("excerpt"),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Could not add evidence");
      form.reset();
      setNotice("Evidence saved with a SHA-256 excerpt fingerprint. The knowledge remains unverified until reviewed.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add evidence");
    } finally {
      setBusy(false);
    }
  }

  async function reviewKnowledge(knowledgeId: string, action: "corroborate" | "reject") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/knowledge/" + knowledgeId + "/review", {
        method: "POST",
        headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Could not review knowledge");
      setNotice(action === "corroborate" ? "Knowledge marked corroborated after independent-source review." : "Knowledge candidate rejected.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not review knowledge");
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
        <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
          <Link href="/engineering" style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "10px 14px", borderRadius: 12, border: "1px solid rgba(150,160,190,.25)", background: "transparent", color: "inherit", textDecoration: "none" }}><Bot size={15}/> Engineering Agent</Link>
          <Link href="/learning/chat" style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "10px 14px", borderRadius: 12, border: "1px solid rgba(120,150,230,.4)", background: "rgba(90,120,210,.13)", color: "inherit", textDecoration: "none" }}><MessageSquare size={15}/> Talk to Learning Master</Link>
          <button onClick={() => void load()} disabled={loading} style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "10px 14px", borderRadius: 12, border: "1px solid rgba(150,160,190,.25)", background: "transparent", color: "inherit", cursor: "pointer" }}><RefreshCw size={15}/> Refresh</button>
        </div>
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
                  <button disabled={busy} onClick={() => void startJob(stage.id, stage.level)} style={{ border: "1px solid rgba(150,160,190,.25)", borderRadius: 8, padding: "5px 9px", background: "transparent", color: "inherit", cursor: "pointer", whiteSpace: "nowrap" }}>Generate lesson</button><button disabled={busy} onClick={() => void startAssessment(stage.id)} style={{ border: "1px solid rgba(150,160,190,.25)", borderRadius: 8, padding: "5px 9px", background: "transparent", color: "inherit", cursor: "pointer", whiteSpace: "nowrap" }}>Knowledge check</button>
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

      <section style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 18, padding: 20, marginTop: 18, background: "rgba(255,255,255,.025)" }}>
        <h2 style={{ fontSize: 17, margin: "0 0 8px" }}>Collect learning sources</h2>
        <p style={{ fontSize: 12, opacity: .65, lineHeight: 1.5 }}>Submit 1–5 HTTPS pages. The worker fetches only exact hostnames configured by the Mantu operator, rejects redirects and unsupported files, and stores the retrieved text as unverified evidence.</p>
        <form onSubmit={startIngestion} style={{ display: "grid", gap: 9 }}>
          <select required value={ingestTopicId} onChange={event => setIngestTopicId(event.target.value)} style={{ padding: 10, borderRadius: 8, background: "#111827", color: "inherit", border: "1px solid rgba(150,160,190,.25)" }}>
            <option value="">Choose curriculum stage…</option>
            {curricula.flatMap(item => item.topics.map(stage => <option key={stage.id} value={stage.id}>{item.title} · {stage.title}</option>))}
          </select>
          <textarea value={sourceUrls} onChange={event => setSourceUrls(event.target.value)} rows={4} placeholder={"https://docs.example.org/guide\\nhttps://research.example.org/paper"} style={{ width: "100%", boxSizing: "border-box", padding: 11, borderRadius: 9, border: "1px solid rgba(150,160,190,.25)", background: "rgba(0,0,0,.16)", color: "inherit", resize: "vertical" }} />
          <button type="submit" disabled={busy || !ingestTopicId || !sourceUrls.trim()} style={{ justifySelf: "start", padding: "9px 14px", borderRadius: 8, border: 0, background: "#355b9b", color: "white", cursor: "pointer" }}>Queue source ingestion</button>
        </form>
      </section>

      <section style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 18, padding: 20, marginTop: 18, background: "rgba(255,255,255,.025)" }}>
        <h2 style={{ fontSize: 17, margin: "0 0 8px" }}>Knowledge checks</h2>
        <p style={{ fontSize: 12, opacity: .62, marginTop: 0 }}>Teacher-generated multiple-choice checks are graded server-side. Passing a quiz does not mark a practical skill as mastered.</p>
        {assessments.length === 0 ? <p style={{ opacity: .6, fontSize: 13 }}>No assessments yet. Choose “Knowledge check” beside a curriculum stage.</p> : <div style={{ display: "grid", gap: 14 }}>
          {assessments.map(assessment => <article key={assessment.id} style={{ padding: 14, borderRadius: 12, border: "1px solid rgba(150,160,190,.16)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}><strong style={{ fontSize: 14 }}>{assessment.title || assessment.topic || "Knowledge check"}</strong><span style={{ fontSize: 11, opacity: .65 }}>{assessment.score === null ? "not attempted" : `${assessment.score}% · ${assessment.passed ? "passed" : "not passed"}`}</span></div>
            {assessment.instructions && <p style={{ fontSize: 12, opacity: .68 }}>{assessment.instructions}</p>}
            {assessment.score === null ? <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
              {assessment.questions.map((question, index) => <div key={question.id}>
                <strong style={{ fontSize: 13 }}>{index + 1}. {question.prompt}</strong>
                <div style={{ display: "grid", gap: 6, marginTop: 7 }}>
                  {question.options.map((option, optionIndex) => <label key={optionIndex} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12, padding: "7px 9px", borderRadius: 8, background: "rgba(255,255,255,.025)" }}>
                    <input type="radio" name={`${assessment.id}-${question.id}`} checked={assessmentAnswers[assessment.id]?.[question.id] === optionIndex} onChange={() => setAssessmentAnswers(previous => ({ ...previous, [assessment.id]: { ...previous[assessment.id], [question.id]: optionIndex } }))} />{option}
                  </label>)}
                </div>
              </div>)}
              <button type="button" disabled={busy} onClick={() => void submitAssessment(assessment)} style={{ justifySelf: "start", padding: "9px 13px", borderRadius: 8, border: 0, background: "#355b9b", color: "white", cursor: "pointer" }}>Submit answers</button>
            </div> : <p style={{ fontSize: 12, opacity: .65 }}>Submitted {new Date(assessment.assessed_at).toLocaleString()} · {assessment.passed ? "Pass" : "Review and retry with a new assessment"}.</p>}{assessment.review?.map(result => { const question = assessment.questions.find(item => item.id === result.questionId); return <div key={result.questionId} style={{ fontSize: 12, padding: "8px 0", borderTop: "1px solid rgba(150,160,190,.12)" }}><strong>{result.correct ? "Correct" : "Incorrect"}</strong>{question && <span> · {question.options[result.correctOptionIndex]}</span>}<p style={{ opacity: .65, margin: "4px 0 0" }}>{result.explanation}</p></div>; })}
          </article>)}
        </div>}
      </section>


      <section style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 18, padding: 20, marginTop: 18, background: "rgba(255,255,255,.025)" }}>
        <h2 style={{ fontSize: 17, margin: "0 0 8px" }}>Practical skill assessments</h2>
        <p style={{ fontSize: 12, opacity: .65, marginTop: 0 }}>Submit real work for two independent static AI reviews. JavaScript code artifacts can also run in a fresh, network-disabled isolate (50 ms CPU cap); text and URL artifacts are never executed or fetched. Execution output is evidence only, not proof of mastery.</p>
        <form onSubmit={createPracticalAssessment} style={{ display: "grid", gap: 9, padding: 14, border: "1px solid rgba(150,160,190,.14)", borderRadius: 12, marginBottom: 16 }}>
          <strong style={{ fontSize: 13 }}>Create a practical challenge</strong>
          <input value={practicalSkillName} onChange={event => setPracticalSkillName(event.target.value)} required maxLength={120} placeholder="Skill name" style={{ padding: 9, borderRadius: 8, background: "#111827", color: "inherit", border: "1px solid rgba(150,160,190,.25)" }} />
          <input value={practicalSkillDescription} onChange={event => setPracticalSkillDescription(event.target.value)} required maxLength={1200} placeholder="What should this skill demonstrate?" style={{ padding: 9, borderRadius: 8, background: "#111827", color: "inherit", border: "1px solid rgba(150,160,190,.25)" }} />
          <label style={{ fontSize: 12, opacity: .7 }}>Challenge JSON (tasks, acceptance criteria and a rubric totaling 100 points)</label>
          <textarea value={practicalChallengeDraft} onChange={event => setPracticalChallengeDraft(event.target.value)} required rows={12} spellCheck={false} style={{ width: "100%", boxSizing: "border-box", padding: 10, borderRadius: 8, background: "#0b1220", color: "inherit", border: "1px solid rgba(150,160,190,.25)", fontFamily: "monospace", fontSize: 11 }} />
          <button type="submit" disabled={busy} style={{ justifySelf: "start", padding: "9px 13px", borderRadius: 8, border: 0, background: "#355b9b", color: "white", cursor: "pointer" }}>Create practical challenge</button>
        </form>
        {practicalAssessments.length === 0 ? <p style={{ opacity: .6, fontSize: 13 }}>No practical challenges yet.</p> : <div style={{ display: "grid", gap: 12 }}>
          {practicalAssessments.map(assessment => <article key={assessment.id} style={{ padding: 14, borderRadius: 12, border: "1px solid rgba(150,160,190,.16)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <strong style={{ fontSize: 14 }}>{assessment.skill_name || assessment.title}</strong>
              <span style={{ fontSize: 11, opacity: .7 }}>{assessment.skill_status} · {assessment.practical_status.replaceAll("_", " ")}</span>
            </div>
            <p style={{ fontSize: 12, opacity: .68 }}>{assessment.instructions}</p>
            <div style={{ display: "grid", gap: 8 }}>
              {assessment.tasks.map((task, index) => <div key={task.id} style={{ padding: 10, borderRadius: 8, background: "rgba(255,255,255,.025)" }}>
                <strong style={{ fontSize: 12 }}>{index + 1}. {task.prompt}</strong>
                <div style={{ fontSize: 11, opacity: .65, marginTop: 4 }}>Expected: {task.expectedArtifact}</div>
                <ul style={{ fontSize: 11, opacity: .65, margin: "5px 0 0", paddingLeft: 18 }}>{task.acceptanceCriteria.map((criterion, i) => <li key={i}>{criterion}</li>)}</ul>
              </div>)}
            </div>
            <div style={{ fontSize: 11, opacity: .65, marginTop: 9 }}>Rubric: {assessment.rubric.map(item => item.description + " (" + item.weight + "%)").join(" · ")}</div>
            {(assessment.practical_status === "awaiting_submission" || assessment.practical_status === "review_needs_revision") && <>
              <label style={{ display: "block", fontSize: 12, marginTop: 12 }}>Submit one JSON artifact per task. Use artifactType: text, code, or url. Code runs as a synchronous JavaScript snippet only (no imports, exports, TypeScript, or async work).</label>
              <textarea value={practicalArtifactDrafts[assessment.id] ?? JSON.stringify(assessment.artifacts?.length ? assessment.artifacts : assessment.tasks.map(task => ({ taskId: task.id, artifactType: "code", artifact: "" })), null, 2)} onChange={event => setPracticalArtifactDrafts(previous => ({ ...previous, [assessment.id]: event.target.value }))} rows={7} spellCheck={false} style={{ width: "100%", boxSizing: "border-box", marginTop: 6, padding: 10, borderRadius: 8, background: "#0b1220", color: "inherit", border: "1px solid rgba(150,160,190,.25)", fontFamily: "monospace", fontSize: 11 }} />
              <button type="button" disabled={busy} onClick={() => void submitPracticalArtifacts(assessment)} style={{ marginTop: 8, padding: "8px 12px", borderRadius: 8, border: 0, background: "#355b9b", color: "white", cursor: "pointer" }}>Submit / revise artifacts</button>
            </>}
            {assessment.practical_status === "submitted" && assessment.artifacts?.some(item => item.artifactType === "code") && <button type="button" disabled={busy} onClick={() => void executePracticalAssessment(assessment.id)} style={{ marginTop: 10, marginRight: 8, padding: "8px 12px", borderRadius: 8, border: "1px solid rgba(90,180,130,.45)", background: "transparent", color: "inherit", cursor: "pointer" }}>Run JavaScript in isolated sandbox</button>}
            {assessment.runtime_execution && <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: "rgba(255,255,255,.025)", fontSize: 11 }}><strong>Runtime: {assessment.runtime_execution.status} · {assessment.runtime_execution.language ?? "JavaScript"} · network {assessment.runtime_execution.network ?? "disabled"}</strong>{assessment.runtime_execution.results?.map((result, index) => <div key={result.task_id + index} style={{ marginTop: 7, whiteSpace: "pre-wrap" }}><strong>{result.task_id}: {result.success ? "executed" : "error"}</strong>{result.error && <div>{result.error}</div>}{result.result !== null && <div>Result: {JSON.stringify(result.result).slice(0, 1200)}</div>}{result.logs.map((line, i) => <div key={i}>Log: {line}</div>)}</div>)}{assessment.runtime_execution.error && <div>{assessment.runtime_execution.error}</div>}<p style={{ marginBottom: 0, opacity: .65 }}>Execution output is untrusted evidence only; mastery is not verified.</p></div>}
            {assessment.practical_status === "submitted" && <button type="button" disabled={busy} onClick={() => void reviewPracticalAssessment(assessment.id)} style={{ marginTop: 10, padding: "8px 12px", borderRadius: 8, border: 0, background: "#355b9b", color: "white", cursor: "pointer" }}>Request two independent AI reviews</button>}
            {assessment.review_summary && <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: "rgba(255,255,255,.025)", fontSize: 12 }}>
              <strong>Review average: {assessment.review_summary.averageScore ?? "—"} · independent providers: {assessment.review_summary.independentProviderCount}</strong>
              {assessment.review_summary.reasons?.length > 0 && <ul style={{ margin: "6px 0 0", paddingLeft: 18, opacity: .7 }}>{assessment.review_summary.reasons.map(reason => <li key={reason}>{reason.replaceAll("_", " ")}</li>)}</ul>}
            </div>}
            {assessment.reviews?.map((review, index) => <div key={review.provider + review.modelId + index} style={{ fontSize: 11, opacity: .7, marginTop: 8, paddingTop: 8, borderTop: "1px solid rgba(150,160,190,.12)" }}>
              <strong>{review.provider} · {review.modelId} · {review.score}/100</strong>
              {review.evidence.map((item, i) => <div key={i}>Evidence: “{item}”</div>)}
              {review.majorConcerns.map((item, i) => <div key={i}>Concern: {item}</div>)}
              {review.limitations.map((item, i) => <div key={i}>Limitation: {item}</div>)}
            </div>)}
            {assessment.practical_status === "review_ready_for_human_approval" && <div style={{ marginTop: 12, padding: 10, borderRadius: 8, background: "rgba(255,255,255,.025)" }}>
              <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12 }}>
                <input type="checkbox" checked={!!staticApprovalAcknowledged[assessment.id]} onChange={event => setStaticApprovalAcknowledged(previous => ({ ...previous, [assessment.id]: event.target.checked }))} />
                I understand this approval is based on static artifact review only. A sandbox run is not proof of correctness or mastery.
              </label>
              <button type="button" disabled={busy || !staticApprovalAcknowledged[assessment.id]} onClick={() => void approvePracticalAssessment(assessment.id)} style={{ marginTop: 9, padding: "8px 12px", borderRadius: 8, border: 0, background: "#355b9b", color: "white", cursor: "pointer" }}>Approve static review only</button>
            </div>}
            {assessment.practical_status === "human_approved_static_review_only" && <p style={{ fontSize: 12, opacity: .7, marginBottom: 0 }}>Human-approved on static evidence only. Runtime output, if present, was not used as proof of mastery.</p>}
          </article>)}
        </div>}
      </section>

      <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: 18, marginTop: 18 }}>
        <div style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 18, padding: 20, background: "rgba(255,255,255,.025)" }}>
          <h2 style={{ fontSize: 17, margin: "0 0 14px" }}>Recent learning jobs</h2>
          {jobs.length === 0 ? <p style={{ opacity: .6, fontSize: 13 }}>No learning jobs have been scheduled yet.</p> : jobs.slice(0, 8).map(job => <div key={job.id} style={{ padding: "10px 0", borderBottom: "1px solid rgba(150,160,190,.12)", fontSize: 13 }}><div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}><span>{job.job_type}</span><span style={{ opacity: .65 }}>{job.status}</span></div>{job.output?.content && <p style={{ opacity: .68, fontSize: 12, lineHeight: 1.5, margin: "7px 0 0" }}>{job.output.content.slice(0, 240)}{job.output.content.length > 240 ? "…" : ""}</p>}{job.output?.verification_status && <small style={{ opacity: .5 }}>Output: {job.output.verification_status} · external evidence required</small>}{job.output?.fetched_source_count !== undefined && <><small style={{ display: "block", opacity: .6, marginTop: 4 }}>Fetched sources: {job.output.fetched_source_count} · failures: {job.output.source_fetch_failures?.length ?? 0}</small>{job.output.source_fetch_failures?.slice(0, 3).map((failure, index) => <small key={failure.uri + failure.error + index} style={{ display: "block", opacity: .55, marginTop: 3 }}>{failure.error}: {failure.uri}</small>)}</>}{job.last_error && <small style={{ display: "block", color: "#ffaaa8", marginTop: 5 }}>{job.last_error}</small>}</div>)}
        </div>
        <div style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 18, padding: 20, background: "rgba(255,255,255,.025)" }}>
          <h2 style={{ fontSize: 17, margin: "0 0 14px" }}>Knowledge review</h2>
          {knowledge.length === 0 ? <p style={{ opacity: .6, fontSize: 13 }}>Teacher-generated learning candidates will appear here. They are not trusted by the Platform until evidence is reviewed.</p> : knowledge.slice(0, 8).map(item => <article key={item.id} style={{ padding: "12px 0", borderBottom: "1px solid rgba(150,160,190,.12)" }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>{item.claim}</div>
            {item.explanation && <p style={{ fontSize: 12, lineHeight: 1.55, opacity: .72, whiteSpace: "pre-wrap" }}>{item.explanation.slice(0, 700)}{item.explanation.length > 700 ? "…" : ""}</p>}
            <div style={{ fontSize: 11, opacity: .65, margin: "6px 0 10px" }}>{item.topic ?? "General"} · {item.verification_status} · {item.evidence_count ?? 0} evidence sources</div>
            {item.evidence?.map((source, index) => <div key={source.uri + index} style={{ padding: 9, marginBottom: 7, borderRadius: 8, background: "rgba(255,255,255,.025)", fontSize: 11 }}>
              <a href={source.uri} target="_blank" rel="noreferrer" style={{ color: "inherit", textDecoration: "underline" }}>{source.title}</a>
              <div style={{ opacity: .65, marginTop: 3 }}>{source.publisher}{source.license ? " · " + source.license : ""}</div>
              {source.excerpt && <p style={{ whiteSpace: "pre-wrap", opacity: .75, lineHeight: 1.45, marginBottom: 0 }}>{source.excerpt.slice(0, 500)}{source.excerpt.length > 500 ? "…" : ""}</p>}
            </div>)}
            {item.verification_status === "unverified" && <form onSubmit={(event) => addEvidence(event, item.id)} style={{ display: "grid", gap: 7, padding: 10, borderRadius: 10, background: "rgba(255,255,255,.025)" }}>
              <strong style={{ fontSize: 12 }}>Add an independent source you have reviewed</strong>
              <select name="source_kind" defaultValue="documentation" style={{ width: "100%", padding: 8, borderRadius: 7, background: "#111827", color: "inherit", border: "1px solid rgba(150,160,190,.25)" }}>
                <option value="documentation">Official documentation</option><option value="research">Research paper</option><option value="repository">Code repository</option><option value="educational_media">Educational material</option><option value="other">Other</option>
              </select>
              <input name="title" required maxLength={300} placeholder="Source title" style={{ padding: 8, borderRadius: 7, background: "#111827", color: "inherit", border: "1px solid rgba(150,160,190,.25)" }} />
              <input name="publisher" required maxLength={180} placeholder="Publisher / organization (e.g. W3C)" style={{ padding: 8, borderRadius: 7, background: "#111827", color: "inherit", border: "1px solid rgba(150,160,190,.25)" }} />
              <input name="uri" type="url" required placeholder="https:// source URL" style={{ padding: 8, borderRadius: 7, background: "#111827", color: "inherit", border: "1px solid rgba(150,160,190,.25)" }} />
              <input name="license" maxLength={300} placeholder="License (optional)" style={{ padding: 8, borderRadius: 7, background: "#111827", color: "inherit", border: "1px solid rgba(150,160,190,.25)" }} />
              <textarea name="excerpt" required minLength={40} maxLength={8000} rows={3} placeholder="Paste the relevant excerpt (40–8000 characters)" style={{ padding: 8, borderRadius: 7, background: "#111827", color: "inherit", border: "1px solid rgba(150,160,190,.25)" }} />
              <button type="submit" disabled={busy} style={{ padding: "8px 12px", borderRadius: 7, border: 0, background: "#334155", color: "white", cursor: "pointer" }}>Save evidence</button>
            </form>}
            {item.verification_status === "unverified" && <button type="button" disabled={busy || (item.evidence_count ?? 0) < 2} onClick={() => reviewKnowledge(item.id, "corroborate")} style={{ marginTop: 8, marginRight: 8, padding: "7px 10px", borderRadius: 7, border: "1px solid rgba(90,180,130,.45)", background: "transparent", color: "inherit", cursor: "pointer", opacity: (item.evidence_count ?? 0) < 2 ? .45 : 1 }}>Review & corroborate</button>}
            {item.verification_status === "unverified" && <button type="button" disabled={busy} onClick={() => reviewKnowledge(item.id, "reject")} style={{ marginTop: 8, padding: "7px 10px", borderRadius: 7, border: "1px solid rgba(220,100,100,.35)", background: "transparent", color: "inherit", cursor: "pointer" }}>Reject</button>}
          </article>)}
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
