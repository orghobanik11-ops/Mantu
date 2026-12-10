import { verifyEngineeringRunnerOidcToken } from "./engineering-runner-oidc.js";
import {
  beginEngineeringRunnerSessionFinalization,
  completeEngineeringRunnerSessionFinalization,
  loadEngineeringRunnerSessionForFinalization,
} from "./engineering-runner-session-store.js";
import {
  ENGINEERING_REQUIRED_RUNNER_COMMANDS,
  verifyEngineeringRunnerAttestation,
  type EngineeringRunnerAttestation,
} from "./engineering-runner-attestation.js";
import { signEngineeringRunnerAttestation } from "./engineering-runner-attestation-sign.js";
import type { EngineeringRunnerArtifactReader } from "./engineering-runner-artifact.js";
import { verifyEngineeringRunnerArtifactBytes } from "./engineering-runner-artifact.js";
import type { LearningSql } from "./engineering-worker.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const MAX_BODY_BYTES = 16 * 1024;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) {
    throw new Error("runner_finalization_request_too_large");
  }
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) return null;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel("runner_finalization_request_too_large").catch(() => undefined);
        throw new Error("runner_finalization_request_too_large");
      }
      if (value.byteLength) chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const owned = new Uint8Array(bytes.byteLength);
  owned.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", owned.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type EvidenceArtifactInput = {
  attestationId: string;
  objectKey: string;
  sha256: string;
  sizeBytes: number;
  command: string;
};

function parseArtifacts(value: unknown, runId: string, taskId: string): EvidenceArtifactInput[] | null {
  if (!Array.isArray(value) || value.length !== ENGINEERING_REQUIRED_RUNNER_COMMANDS.length) return null;
  const commands = new Set<string>();
  const ids = new Set<string>();
  const parsed: EvidenceArtifactInput[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    if (Object.keys(row).sort().join(",") !== "attestationId,command,objectKey,sha256,sizeBytes"
      || typeof row.attestationId !== "string" || !UUID.test(row.attestationId)
      || typeof row.command !== "string" || !(ENGINEERING_REQUIRED_RUNNER_COMMANDS as readonly string[]).includes(row.command)
      || typeof row.sha256 !== "string" || !SHA256.test(row.sha256)
      || !Number.isSafeInteger(row.sizeBytes) || Number(row.sizeBytes) < 1 || Number(row.sizeBytes) > 64 * 1024) return null;
    const objectKey = `runner-evidence/${runId}/${taskId}/${row.attestationId}.json`;
    if (row.objectKey !== objectKey || commands.has(row.command) || ids.has(row.attestationId)) return null;
    commands.add(row.command);
    ids.add(row.attestationId);
    parsed.push({
      attestationId: row.attestationId,
      objectKey,
      sha256: row.sha256.toLowerCase(),
      sizeBytes: Number(row.sizeBytes),
      command: row.command,
    });
  }
  if (commands.size !== ENGINEERING_REQUIRED_RUNNER_COMMANDS.length
    || ENGINEERING_REQUIRED_RUNNER_COMMANDS.some((command) => !commands.has(command))) return null;
  return parsed.sort((a, b) =>
    ENGINEERING_REQUIRED_RUNNER_COMMANDS.indexOf(a.command as typeof ENGINEERING_REQUIRED_RUNNER_COMMANDS[number])
      - ENGINEERING_REQUIRED_RUNNER_COMMANDS.indexOf(b.command as typeof ENGINEERING_REQUIRED_RUNNER_COMMANDS[number]));
}

export async function handleEngineeringRunnerSessionFinalization(
  request: Request,
  dependencies: {
    sql: LearningSql;
    artifactReader: EngineeringRunnerArtifactReader;
    privateKeyPkcs8Base64?: string;
    publicKeyBase64?: string;
    verifyToken?: typeof verifyEngineeringRunnerOidcToken;
    loadSession?: typeof loadEngineeringRunnerSessionForFinalization;
    beginFinalization?: typeof beginEngineeringRunnerSessionFinalization;
    completeFinalization?: typeof completeEngineeringRunnerSessionFinalization;
    signAttestation?: typeof signEngineeringRunnerAttestation;
    verifyAttestation?: typeof verifyEngineeringRunnerAttestation;
    nowMs?: number;
    completionQueue?: { send(message: unknown): Promise<unknown> };
    completionQueueConfigured?: boolean;
    reviewConsumerEnabled?: boolean;
  },
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return json({ error: "content_type_invalid" }, 415);
  }
  const authorization = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+([^\s]+)$/i.exec(authorization);
  if (!match) return json({ error: "oidc_token_required" }, 401);
  const verifyToken = dependencies.verifyToken ?? verifyEngineeringRunnerOidcToken;
  const identity = await verifyToken(match[1], { purpose: "upload" });
  if (!identity) return json({ error: "oidc_token_invalid" }, 401);
  if (!dependencies.completionQueue || !dependencies.completionQueueConfigured || !dependencies.reviewConsumerEnabled) {
    return json({ error: "engineering_review_queue_not_ready" }, 503);
  }
  if (!dependencies.privateKeyPkcs8Base64 || !dependencies.publicKeyBase64) {
    return json({ error: "runner_attestation_signing_not_configured" }, 503);
  }

  let body: Record<string, unknown> | null;
  try { body = await readBody(request); }
  catch { return json({ error: "runner_finalization_request_too_large" }, 413); }
  if (!body || Object.keys(body).sort().join(",") !== "evidenceArtifacts,runId,sessionId,taskId"
    || typeof body.runId !== "string" || !UUID.test(body.runId)
    || typeof body.taskId !== "string" || !UUID.test(body.taskId)
    || typeof body.sessionId !== "string" || !UUID.test(body.sessionId)) {
    return json({ error: "runner_finalization_request_invalid" }, 400);
  }
  const artifacts = parseArtifacts(body.evidenceArtifacts, body.runId, body.taskId);
  if (!artifacts) return json({ error: "runner_finalization_evidence_manifest_invalid" }, 400);

  try {
    const loadSession = dependencies.loadSession ?? loadEngineeringRunnerSessionForFinalization;
    const context = await loadSession(dependencies.sql, identity, body.runId, body.taskId);
    if (context.session.id !== body.sessionId) return json({ error: "runner_finalization_session_mismatch" }, 409);

    const manifest = artifacts.map(({ attestationId, objectKey, sha256, sizeBytes, command }) => ({
      attestationId, objectKey, sha256, sizeBytes, command,
    }));
    const bundleSha256 = await sha256Hex(new TextEncoder().encode(JSON.stringify(manifest)));
    if (context.session.status === "verified") {
      if (context.session.evidence_bundle_sha256 !== bundleSha256
        || context.session.signed_attestations.length !== ENGINEERING_REQUIRED_RUNNER_COMMANDS.length) {
        return json({ error: "runner_finalization_already_completed_with_different_evidence" }, 409);
      }
      if (!dependencies.completionQueue) return json({ error: "engineering_review_queue_not_configured" }, 503);
      await dependencies.completionQueue.send({
        outbox_id: String(context.session.github_run_id),
        owner_user_id: context.session.owner_user_id,
        run_id: body.runId,
        task_id: body.taskId,
        idempotency_key: `runner-completed:${body.runId}:${body.taskId}:${context.session.github_run_id}:${context.session.github_run_attempt}`,
        stage: "runner-completed",
      });
      return json({ status: "verified", review_queued: true, attestation_count: context.session.signed_attestations.length, attestations: context.session.signed_attestations });
    }

    const signed: EngineeringRunnerAttestation[] = [];
    for (const artifact of artifacts) {
      const bytes = await dependencies.artifactReader.readArtifact({
        runId: body.runId,
        taskId: body.taskId,
        attestationId: artifact.attestationId,
        ownerUserId: context.task.owner_user_id,
        leaseToken: context.task.lease_token,
        expectedSha256: artifact.sha256,
      });
      if (bytes === null) return json({ error: "runner_finalization_artifact_missing" }, 409);
      const verifiedBytes = await verifyEngineeringRunnerArtifactBytes(bytes, artifact.sha256, artifact.sizeBytes);
      if (verifiedBytes.sizeBytes !== artifact.sizeBytes) return json({ error: "runner_finalization_artifact_size_mismatch" }, 409);
      let evidence: Record<string, unknown>;
      try {
        const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
        evidence = parsed as Record<string, unknown>;
      } catch { return json({ error: "runner_finalization_evidence_json_invalid" }, 400); }
      const expectedFields = ["base_head_sha", "command", "completed_at", "exit_code", "node_version", "run_id", "runner_container_image", "schema_version", "started_at", "task_id"];
      const startedAtMs = Date.parse(typeof evidence.started_at === "string" ? evidence.started_at : "");
      const completedAtMs = Date.parse(typeof evidence.completed_at === "string" ? evidence.completed_at : "");
      const verificationNowMs = dependencies.nowMs ?? Date.now();
      if (Object.keys(evidence).sort().join(",") !== expectedFields.sort().join(",")
        || evidence.schema_version !== 1 || evidence.run_id !== body.runId || evidence.task_id !== body.taskId
        || evidence.base_head_sha !== context.session.base_head_sha
        || evidence.command !== artifact.command || evidence.exit_code !== 0
        || evidence.runner_container_image !== "node:22.23.5-bookworm@sha256:452a97b71465cc1dfb61eddf8e5f3b6f156bab7de21f37d25d8a61eaccc24844"
        || evidence.node_version !== "v22.23.5"
        || !Number.isFinite(startedAtMs) || !Number.isFinite(completedAtMs)
        || new Date(startedAtMs).toISOString() !== evidence.started_at
        || new Date(completedAtMs).toISOString() !== evidence.completed_at
        || completedAtMs < startedAtMs || completedAtMs > verificationNowMs + 60_000) {
        return json({ error: "runner_finalization_evidence_context_invalid" }, 400);
      }
      const evidenceIssuedAt = new Date(completedAtMs).toISOString();
      const evidenceExpiresAt = new Date(completedAtMs + 15 * 60_000).toISOString();
      if (Date.parse(evidenceExpiresAt) <= verificationNowMs) return json({ error: "runner_finalization_evidence_expired" }, 409);
      const payload = {
        version: 1 as const,
        attestationId: artifact.attestationId,
        runId: body.runId,
        taskId: body.taskId,
        ownerUserId: context.task.owner_user_id,
        baseHeadSha: context.session.base_head_sha,
        patchSha256: context.session.patch_sha256,
        command: artifact.command,
        exitCode: 0 as const,
        evidenceSha256: artifact.sha256,
        issuedAt: evidenceIssuedAt,
        expiresAt: evidenceExpiresAt,
      };
      const sign = dependencies.signAttestation ?? signEngineeringRunnerAttestation;
      const attestation = await sign(payload, dependencies.privateKeyPkcs8Base64, dependencies.nowMs ?? Date.now());
      const verify = dependencies.verifyAttestation ?? verifyEngineeringRunnerAttestation;
      await verify(attestation, {
        runId: body.runId, taskId: body.taskId, ownerUserId: context.task.owner_user_id,
        baseHeadSha: context.session.base_head_sha, patchSha256: context.session.patch_sha256,
      }, dependencies.publicKeyBase64, dependencies.nowMs ?? Date.now());
      signed.push(attestation);
    }

    const begin = dependencies.beginFinalization ?? beginEngineeringRunnerSessionFinalization;
    const begun = await begin(dependencies.sql, context.session.id, identity, bundleSha256);
    if (begun.alreadyVerified) {
      const reloaded = await loadSession(dependencies.sql, identity, body.runId, body.taskId);
      if (reloaded.session.evidence_bundle_sha256 === bundleSha256
        && reloaded.session.signed_attestations.length === ENGINEERING_REQUIRED_RUNNER_COMMANDS.length) {
        // Another finalizer may have committed the verified session but failed
        // before enqueueing the review handoff. Re-send the idempotent message
        // here so this successful retry cannot strand a verified task.
        await dependencies.completionQueue.send({
          outbox_id: String(reloaded.session.github_run_id),
          owner_user_id: reloaded.session.owner_user_id,
          run_id: body.runId,
          task_id: body.taskId,
          idempotency_key: `runner-completed:${body.runId}:${body.taskId}:${reloaded.session.github_run_id}:${reloaded.session.github_run_attempt}`,
          stage: "runner-completed",
        });
        return json({ status: "verified", review_queued: true, attestation_count: reloaded.session.signed_attestations.length, attestations: reloaded.session.signed_attestations });
      }
      return json({ error: "runner_finalization_existing_evidence_mismatch" }, 409);
    }
    const complete = dependencies.completeFinalization ?? completeEngineeringRunnerSessionFinalization;
    await complete(dependencies.sql, context.session.id, identity, bundleSha256, signed);
    if (!dependencies.completionQueue) return json({ error: "engineering_review_queue_not_configured" }, 503);
    await dependencies.completionQueue.send({
      outbox_id: String(identity.runId),
      owner_user_id: context.task.owner_user_id,
      run_id: body.runId,
      task_id: body.taskId,
      idempotency_key: `runner-completed:${body.runId}:${body.taskId}:${identity.runId}:${identity.runAttempt}`,
      stage: "runner-completed",
    });
    return json({ status: "verified", review_queued: true, attestation_count: signed.length, attestations: signed });
  } catch (error) {
    const code = error instanceof Error && error.message.startsWith("engineering_runner_")
      ? error.message : "runner_session_finalization_failed";
    const conflict = /not_found|not_active|lease_|session_|artifact_|patch_|complete_conflict/.test(code);
    return json({ error: code }, conflict ? 409 : 503);
  }
}
