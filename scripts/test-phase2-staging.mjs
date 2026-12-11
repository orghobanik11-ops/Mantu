const apiUrl = new URL(process.env.MANTU_STAGING_API_URL ?? "https://mantu-staging.orghobanik11.workers.dev");
const authBase = new URL(process.env.MANTU_STAGING_AUTH_URL ?? "https://ep-nameless-glade-bi94yj4i.neonauth.c-5.ap-southeast-1.aws.neon.tech/mantu/auth/");
if (process.env.MANTU_STAGING_E2E_CONFIRM !== "YES") {
  throw new Error("Set MANTU_STAGING_E2E_CONFIRM=YES to create an isolated staging auth user and workflow.");
}
if (!apiUrl.hostname.startsWith("mantu-staging.") || !apiUrl.hostname.endsWith(".workers.dev")) {
  throw new Error("Refusing to run: MANTU_STAGING_API_URL must point to the Mantu staging Worker.");
}
if (!authBase.hostname.endsWith(".neonauth.c-5.ap-southeast-1.aws.neon.tech") || !authBase.pathname.endsWith("/mantu/auth/")) {
  throw new Error("Refusing to run: MANTU_STAGING_AUTH_URL must point to the Mantu staging Neon Auth endpoint.");
}
apiUrl.pathname = apiUrl.pathname.replace(/\/$/, "");
const origin = "https://mantu-web-staging.orghobanik11.workers.dev";

function cookiesFrom(response) {
  const values = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") ?? ""];
  return values.map(value => value.split(";")[0]).filter(Boolean).join("; ");
}

async function authCall(path, options = {}) {
  const response = await fetch(new URL(path, authBase), {
    ...options,
    headers: {
      origin,
      accept: "application/json",
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; }
  catch { throw new Error(`Neon Auth returned non-JSON for ${path} (${response.status}).`); }
  if (!response.ok) throw new Error(`Neon Auth ${path} failed (${response.status}): ${JSON.stringify(body).slice(0, 800)}`);
  return { response, body };
}

const testEmail = `mantu-e2e-${crypto.randomUUID()}@example.com`;
const testPassword = `Mantu-E2E-${crypto.randomUUID()}-Aa9!`;
let sessionCookie = "";
let token = "";
let activeWorkflowRunId = "";
let workflowCompleted = false;

async function createStagingSession() {
  const signup = await authCall("sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email: testEmail, password: testPassword, name: "Mantu Phase 2 E2E" }),
  });
  sessionCookie = cookiesFrom(signup.response);
  if (!sessionCookie) {
    const signin = await authCall("sign-in/email", {
      method: "POST",
      body: JSON.stringify({ email: testEmail, password: testPassword, rememberMe: true }),
    });
    sessionCookie = cookiesFrom(signin.response);
  }
  if (!sessionCookie) throw new Error("Neon Auth did not return a staging session cookie after sign-up/sign-in.");

  const session = await authCall("get-session", { headers: { cookie: sessionCookie } });
  token = session.response.headers.get("set-auth-jwt") ?? session.body?.data?.session?.access_token ?? session.body?.session?.access_token ?? "";
  if (typeof token !== "string" || token.length < 40) throw new Error("Neon Auth did not issue a JWT in the get-session response.");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Neon Auth returned a malformed JWT.");
  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  console.log("Staging JWT verification diagnostics:", JSON.stringify({
    alg: header.alg,
    kid_present: typeof header.kid === "string",
    issuer: claims.iss ?? null,
    audience: claims.aud ?? null,
    subject_present: typeof claims.sub === "string",
    expires_at: typeof claims.exp === "number" ? new Date(claims.exp * 1000).toISOString() : null,
  }));
}

async function api(path, options = {}, timeoutMs = 20_000) {
  const response = await fetch(new URL(path, apiUrl), {
    ...options,
    headers: {
      authorization: `Bearer ${token}`,
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; }
  catch { throw new Error(`Staging API returned non-JSON (${response.status}): ${text.slice(0, 500)}`); }
  if (!response.ok) throw new Error(`Staging API ${path} failed (${response.status}): ${JSON.stringify(body).slice(0, 1200)}`);
  return body;
}

async function approvePendingForWorkflow(workflowRunId) {
  const { approvals = [] } = await api("/approvals");
  const pending = approvals.filter(item => item.workflow_run_id === workflowRunId && item.status === "pending");
  for (const approval of pending) {
    await api(`/approvals/${approval.id}/decision`, {
      method: "POST",
      body: JSON.stringify({ decision: "approved", note: "Approved by isolated Phase 2 staging E2E test." }),
    });
    console.log(`Approved staging test action: ${approval.tool_id}.`);
  }
  return approvals.filter(item => item.workflow_run_id === workflowRunId);
}

async function signOutStagingSession() {
  if (!sessionCookie) return;
  try {
    await authCall("sign-out", {
      method: "POST",
      headers: { cookie: sessionCookie },
      body: JSON.stringify({}),
    });
  } catch { /* The short-lived staging session is isolated; cleanup is best-effort. */ }
}
async function cleanupStagingE2E() {
  if (activeWorkflowRunId && !workflowCompleted) {
    try {
      await api(`/workflows/${activeWorkflowRunId}/cancel`, { method: "POST" });
      console.log("Cancelled incomplete staging E2E workflow and released its task reservations.");
    } catch { /* A terminal workflow is already safe; cancellation is best-effort. */ }
  }
  await signOutStagingSession();
}

for (const [signal, exitCode] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  process.once(signal, () => {
    void cleanupStagingE2E().finally(() => process.exit(exitCode));
  });
}

await createStagingSession();
console.log("Created an isolated Neon Auth staging user and obtained its short-lived JWT.");
const chatSmoke = await api("/chat", {
  method: "POST",
  body: JSON.stringify({ message: "Reply with exactly MANTU_STAGING_CHAT_OK" }),
}, 90_000);
if (!chatSmoke.conversation_id || !chatSmoke.message?.content?.includes("MANTU_STAGING_CHAT_OK")) {
  throw new Error("Direct chat smoke test failed to return the expected response.");
}
const chatHistory = await api(`/conversations/${chatSmoke.conversation_id}/messages`);
if (!Array.isArray(chatHistory.messages)
  || !chatHistory.messages.some(message => message.role === "user")
  || !chatHistory.messages.some(message => message.role === "assistant")) {
  throw new Error("Direct chat history was not persisted.");
}
console.log("Direct chat and conversation history passed.");


try {
  const providerCheck = await api("/providers/verify", { method: "POST" });
  const usableKeys = (providerCheck.key_checks ?? []).filter(item => item.status === "valid");
  console.log(JSON.stringify({
    provider_key_counts: providerCheck.provider_key_counts,
    provider_checks: (providerCheck.key_checks ?? []).map(item => ({
      provider: item.provider, key_name: item.key_name, status: item.status, http_status: item.http_status,
    })),
  }));
  if (!usableKeys.length) throw new Error("No staging AI provider key passed its non-generative authentication check.");
  const prompt = [
    "Focused check of Mantu's agent runtime. Do not answer until both tools succeed.",
    "Call memory.save exactly once with only these arguments: category='project'; content='Mantu Phase 2 staging E2E test completed its approval and handoff verification.' Do not add fields.",
    "Then call workflow.handoff with only these arguments: target_agent_type='researcher'; prompt='Identify three concrete security controls for a personal AI service and return concise findings with a brief reason for each.' Do not add context or evidence_refs.",
    "After the handoff result returns, synthesize the findings. The independent Reviewer must validate the final answer. Never invent a tool result.",
  ].join(" ");

  const created = await api("/tasks", { method: "POST", body: JSON.stringify({ prompt, priority: "normal" }) });
  if (!created.workflow_run_id || !created.task_id || !created.conversation_id || !created.reviewer_task_id || !created.plan?.review_required) {
    throw new Error(`Expected a persisted workflow with an independent Reviewer task: ${JSON.stringify(created).slice(0, 1200)}`);
  }
  activeWorkflowRunId = created.workflow_run_id;
  console.log(`Created staging workflow ${created.workflow_run_id}; monitoring approvals, handoff, queue completion and Reviewer...`);

  const deadline = Date.now() + 8 * 60_000;
  let completed;
  let approvals = [];
  while (Date.now() < deadline) {
    approvals = await approvePendingForWorkflow(created.workflow_run_id);
    const { workflows } = await api("/workflows");
    completed = workflows?.find(workflow => workflow.id === created.workflow_run_id);
    if (completed?.status === "failed" || (completed?.failed_tasks ?? 0) > 0) {
      const diagnosticEvents = await api(`/workflows/${created.workflow_run_id}/events`).catch(() => ({ events: [] }));
      const failures = (diagnosticEvents.events ?? [])
        .filter(event => ["task.retrying", "task.failed", "workflow.failed"].includes(event.event_type))
        .map(event => ({ event: event.event_type, task_id: event.task_id, error: event.payload?.error ?? event.payload?.reason ?? event.message }))
        .slice(-12);
      throw new Error(`Staging workflow failed: ${JSON.stringify({ workflow: completed, failure_events: failures }).slice(0, 5000)}`);
    }
    if (completed?.status === "completed") break;
    await new Promise(resolve => setTimeout(resolve, 3_000));
  }

  if (!completed || completed.status !== "completed") {
    throw new Error(`Timed out waiting for staging workflow ${created.workflow_run_id}; inspect GET /workflows and workflow events.`);
  }
  workflowCompleted = true;
  if (!completed.result || !["approved", "revised", "needs_attention"].includes(completed.result.review_decision)
    || !Array.isArray(completed.result.review_concerns) || !Array.isArray(completed.result.unverified_claims)) {
    throw new Error(`Reviewer did not persist a valid structured decision: ${JSON.stringify(completed.result).slice(0, 1500)}`);
  }
  if (!Array.isArray(completed.tasks) || completed.tasks.some(task => task.status !== "completed")) {
    throw new Error(`Not every workflow task reached completed: ${JSON.stringify(completed.tasks).slice(0, 2000)}`);
  }

  const { events = [] } = await api(`/workflows/${created.workflow_run_id}/events`);
  const { approvals: finalApprovals = [] } = await api("/approvals");
  approvals = finalApprovals.filter(item => item.workflow_run_id === created.workflow_run_id);
  const approvalEvents = events.filter(event => event.event_type === "approval.requested");
  const handoffEvents = events.filter(event => event.event_type === "agent.handoff");
  if (approvalEvents.length < 2) throw new Error(`Expected both memory-save and handoff owner approvals; observed ${approvalEvents.length}.`);
  if (handoffEvents.length < 1) throw new Error("Expected a durable agent.handoff event but none was persisted.");
  if (!approvals.some(item => item.tool_id === "memory.save" && item.status === "approved")
    || !approvals.some(item => item.tool_id === "workflow.handoff" && item.status === "approved")) {
    throw new Error("Expected approved memory.save and workflow.handoff approval records.");
  }

  const { messages } = await api(`/conversations/${created.conversation_id}/messages`);
  const finalMessage = [...(messages ?? [])].reverse().find(message => message.role === "assistant" && typeof message.content === "string" && message.content.trim());
  if (!finalMessage) throw new Error("No persisted assistant response found in the workflow conversation.");
  const memoryState = await api("/memories");
  if (!Array.isArray(memoryState.memories) || !memoryState.memories.some(item =>
    item.content === "Mantu Phase 2 staging E2E test completed its approval and handoff verification."
  )) {
    throw new Error("memory.save did not persist the expected owner-scoped memory.");
  }
  console.log("Memory save persistence passed for the owning user.");


  console.log(JSON.stringify({
    workflow_run_id: completed.id,
    status: completed.status,
    task_count: completed.task_count,
    completed_tasks: completed.completed_tasks,
    approved_memory_save: true,
    approved_handoff: true,
    handoff_event_count: handoffEvents.length,
    review_decision: completed.result.review_decision,
    concern_count: completed.result.review_concerns.length,
    unverified_claim_count: completed.result.unverified_claims.length,
    final_answer_persisted: true,
  }, null, 2));
} finally {
  await cleanupStagingE2E();
}
