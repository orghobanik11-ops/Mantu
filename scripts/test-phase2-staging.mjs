const apiUrl = new URL(process.env.MANTU_STAGING_API_URL ?? "https://mantu-staging.orghobanik11.workers.dev");
const token = process.env.MANTU_STAGING_AUTH_TOKEN;
if (process.env.MANTU_STAGING_E2E_CONFIRM !== "YES") {
  throw new Error("Set MANTU_STAGING_E2E_CONFIRM=YES to create one staging workflow for end-to-end verification.");
}
if (!token) throw new Error("MANTU_STAGING_AUTH_TOKEN is required.");
if (!apiUrl.hostname.startsWith("mantu-staging.") || !apiUrl.hostname.endsWith(".workers.dev")) {
  throw new Error("Refusing to run: MANTU_STAGING_API_URL must point to the Mantu staging Worker.");
}
apiUrl.pathname = apiUrl.pathname.replace(/\/$/, "");

async function api(path, options = {}) {
  const response = await fetch(new URL(path, apiUrl), {
    ...options,
    headers: {
      authorization: `Bearer ${token}`,
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; }
  catch { throw new Error(`Staging API returned non-JSON (${response.status}): ${text.slice(0, 500)}`); }
  if (!response.ok) throw new Error(`Staging API ${path} failed (${response.status}): ${JSON.stringify(body).slice(0, 1200)}`);
  return body;
}

const prompt = [
  "Research and compare three practical approaches to securing a small personal AI web application.",
  "Use clear criteria, explain trade-offs, identify risks, and cite verifiable sources.",
  "Then synthesize the findings into a concise recommendation and verify important claims.",
].join(" ");

const created = await api("/tasks", { method: "POST", body: JSON.stringify({ prompt, priority: "normal" }) });
if (!created.workflow_run_id || !created.task_id || !created.conversation_id || !created.reviewer_task_id || !created.plan?.review_required) {
  throw new Error(`Expected a persisted workflow with an independent Reviewer task: ${JSON.stringify(created).slice(0, 1200)}`);
}
console.log(`Created staging workflow ${created.workflow_run_id}; polling persisted task and Reviewer results...`);

const deadline = Date.now() + 5 * 60_000;
let completed;
while (Date.now() < deadline) {
  const { workflows } = await api("/workflows");
  completed = workflows?.find(workflow => workflow.id === created.workflow_run_id);
  if (completed?.status === "failed" || (completed?.failed_tasks ?? 0) > 0) {
    throw new Error(`Staging workflow failed: ${JSON.stringify(completed).slice(0, 3000)}`);
  }
  if (completed?.status === "completed") break;
  await new Promise(resolve => setTimeout(resolve, 3_000));
}

if (!completed || completed.status !== "completed") {
  throw new Error(`Timed out waiting for staging workflow ${created.workflow_run_id}; inspect GET /workflows and workflow events.`);
}
if (!completed.result || !["approved", "needs_attention", "unstructured"].includes(completed.result.review_decision)
  || !Array.isArray(completed.result.review_concerns) || !Array.isArray(completed.result.unverified_claims)) {
  throw new Error(`Reviewer decision/concerns were not persisted distinctly: ${JSON.stringify(completed.result).slice(0, 1500)}`);
}
if (!Array.isArray(completed.tasks) || completed.tasks.some(task => task.status !== "completed")) {
  throw new Error(`Not every workflow task reached completed: ${JSON.stringify(completed.tasks).slice(0, 2000)}`);
}
const { messages } = await api(`/conversations/${created.conversation_id}/messages`);
const finalMessage = [...(messages ?? [])].reverse().find(message => message.role === "assistant" && typeof message.content === "string" && message.content.trim());
if (!finalMessage) throw new Error("No persisted assistant response found in the workflow conversation.");

console.log(JSON.stringify({
  workflow_run_id: completed.id,
  status: completed.status,
  task_count: completed.task_count,
  completed_tasks: completed.completed_tasks,
  review_decision: completed.result.review_decision,
  concern_count: completed.result.review_concerns.length,
  unverified_claim_count: completed.result.unverified_claims.length,
  final_answer_persisted: true,
}, null, 2));
