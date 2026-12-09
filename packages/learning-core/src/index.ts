export type LearningJobStatus = "queued" | "claimed" | "collecting" | "verifying" | "assessing" | "published" | "rejected" | "failed";
export type EvidenceKind = "documentation" | "research" | "repository" | "educational_media" | "teacher_model" | "practical_test";
export type VerificationStatus = "unverified" | "corroborated" | "tested" | "rejected";
export type TeacherProvider = "gemini" | "xai" | "openrouter";
export type EvidenceSource = { id: string; kind: EvidenceKind; uri?: string; title: string; publisher?: string; retrievedAt: string; license?: string; contentHash?: string };
export type KnowledgeCandidate = { id: string; topic: string; claim: string; explanation: string; sources: EvidenceSource[]; verification: VerificationStatus; confidence: number; reviewedAt?: string };
export type DebatePosition = { participant: string; claim: string; evidenceSourceIds: string[]; uncertainty: string[] };
export type LearningJob = { id: string; topic: string; status: LearningJobStatus; attempts: number; checkpoint?: string; idempotencyKey: string };
export type CurriculumUnit = { title: string; objective: string; prerequisites: string[]; level: number; practiceTasks: string[] };
export type TeacherDescriptor = { provider: TeacherProvider; modelId: string; enabled: boolean; role: "instructor" | "critic" | "examiner" | "reviewer" };

function isSafeHttpsUri(value: string): boolean {
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; }
  catch { return false; }
}

const transitions: Record<LearningJobStatus, LearningJobStatus[]> = {
  queued: ["claimed", "failed"], claimed: ["collecting", "queued", "failed"],
  collecting: ["verifying", "queued", "failed"], verifying: ["assessing", "queued", "failed"],
  assessing: ["published", "rejected", "queued", "failed"], published: [], rejected: [], failed: ["queued"],
};
export function canTransitionJob(from: LearningJobStatus, to: LearningJobStatus): boolean {
  return Object.prototype.hasOwnProperty.call(transitions, from) &&
    Object.prototype.hasOwnProperty.call(transitions, to) && transitions[from].includes(to);
}
export function transitionLearningJob(job: LearningJob, next: LearningJobStatus, checkpoint?: string): LearningJob {
  if (!job || typeof job !== "object" || typeof job.status !== "string" ||
      !Number.isInteger(job.attempts) || job.attempts < 0 || job.attempts > 100 ||
      typeof job.id !== "string" || !job.id.trim() || job.id.length > 160 ||
      typeof job.topic !== "string" || !job.topic.trim() || job.topic.length > 180 ||
      typeof job.idempotencyKey !== "string" || !job.idempotencyKey.trim() || job.idempotencyKey.length > 512) {
    throw new Error("learning_job_invalid");
  }
  if (!canTransitionJob(job.status, next)) throw new Error(`Invalid learning job transition: ${job.status} -> ${next}`);
  if (checkpoint !== undefined && (typeof checkpoint !== "string" || checkpoint.length > 2_000)) {
    throw new Error("learning_checkpoint_invalid");
  }
  return { ...job, status: next, attempts: next === "queued" && job.status !== "queued" ? job.attempts + 1 : job.attempts, ...(checkpoint !== undefined ? { checkpoint } : {}) };
}
export function validateKnowledgeCandidate(candidate: KnowledgeCandidate): { accepted: boolean; reasons: string[] } {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { accepted: false, reasons: ["candidate_invalid"] };
  }
  const reasons: string[] = [];
  if (typeof candidate.id !== "string" || !/^[a-z0-9_-]{1,80}$/i.test(candidate.id)) reasons.push("candidate_id_invalid");
  if (typeof candidate.topic !== "string" || !candidate.topic.trim() || candidate.topic.length > 180 || /[\u0000-\u001f\u007f]/.test(candidate.topic)) reasons.push("missing_topic");
  if (typeof candidate.claim !== "string" || !candidate.claim.trim() || candidate.claim.length > 2_000 || /[\u0000-\u001f\u007f]/.test(candidate.claim)) reasons.push("missing_claim");
  if (typeof candidate.explanation !== "string" || !candidate.explanation.trim() || candidate.explanation.length > 8_000 || /[\u0000-\u001f\u007f]/.test(candidate.explanation)) reasons.push("missing_explanation");
  const sources = Array.isArray(candidate.sources) ? candidate.sources : [];
  if (!Array.isArray(candidate.sources) || sources.length > 20) reasons.push("invalid_provenance");
  if (!sources.length) reasons.push("missing_provenance");
  if (candidate.reviewedAt !== undefined && (typeof candidate.reviewedAt !== "string" || !Number.isFinite(Date.parse(candidate.reviewedAt)))) reasons.push("review_timestamp_invalid");
  if (!["unverified", "corroborated", "tested", "rejected"].includes(candidate.verification)) {
    reasons.push("verification_status_invalid");
  }
  if (!Number.isFinite(candidate.confidence) || candidate.confidence < 0 || candidate.confidence > 1) reasons.push("confidence_out_of_range");
  if (candidate.verification === "unverified" || candidate.verification === "rejected") reasons.push("not_verified");
  const validSources = sources.filter(source => !!source && typeof source === "object" && !Array.isArray(source) &&
    typeof source.id === "string" && !!source.id.trim() && source.id.length <= 160 && !/[\u0000-\u001f\u007f]/.test(source.id) &&
    typeof source.kind === "string" && ["documentation", "research", "repository", "educational_media", "teacher_model", "practical_test"].includes(source.kind) &&
    typeof source.title === "string" && source.title.length <= 300 && !/[\u0000-\u001f\u007f]/.test(source.title) && typeof source.retrievedAt === "string" &&
    (source.publisher === undefined || (typeof source.publisher === "string" && source.publisher.length <= 200 && !/[\u0000-\u001f\u007f]/.test(source.publisher))) &&
    (source.license === undefined || (typeof source.license === "string" && source.license.length <= 200 && !/[\u0000-\u001f\u007f]/.test(source.license))) &&
    (source.contentHash === undefined || (typeof source.contentHash === "string" && /^[a-f0-9]{64}$/i.test(source.contentHash))) &&
    (source.uri === undefined || (typeof source.uri === "string" && isSafeHttpsUri(source.uri))));
  if (validSources.length !== sources.length || validSources.some(source => !source.title.trim() || !source.retrievedAt.trim() || !Number.isFinite(Date.parse(source.retrievedAt))) ||
      new Set(validSources.map(source => source.id.trim().toLowerCase())).size !== validSources.length) {
    reasons.push("incomplete_source_metadata");
  }
  if (candidate.verification === "corroborated") {
    const publishers = new Set(validSources.map(source => typeof source.publisher === "string" ? source.publisher.trim().toLowerCase() : "").filter(Boolean));
    if (publishers.size < 2) reasons.push("needs_independent_corroboration");
  }
  if (candidate.verification === "tested" && !validSources.some(source => source.kind === "practical_test")) {
    reasons.push("tested_claim_requires_test_evidence");
  }
  return { accepted: reasons.length === 0, reasons: [...new Set(reasons)] };
}
export function summarizeDebate(positions: DebatePosition[]) {
  const valid = Array.isArray(positions) ? positions.slice(0, 20).filter(position =>
    !!position && typeof position === "object" &&
    typeof position.participant === "string" && !!position.participant.trim() &&
    typeof position.claim === "string" && !!position.claim.trim() &&
    position.participant.length <= 160 && position.claim.length <= 2_000 &&
    !/[\u0000-\u001f\u007f]/.test(position.participant) && !/[\u0000-\u001f\u007f]/.test(position.claim) &&
    Array.isArray(position.evidenceSourceIds) && position.evidenceSourceIds.length <= 50 &&
    position.evidenceSourceIds.every(id => typeof id === "string" && id.length <= 160 && !/[\u0000-\u001f\u007f]/.test(id)) &&
    Array.isArray(position.uncertainty) && position.uncertainty.length <= 20 &&
    position.uncertainty.every(item => typeof item === "string" && item.length <= 500 && !/[\u0000-\u001f\u007f]/.test(item))
  ) : [];
  const evidenceIds = new Set(valid.flatMap(position => position.evidenceSourceIds.map(id => id.trim().toLowerCase()).filter(Boolean)));
  const unsupported = valid.filter(position => !position.evidenceSourceIds.some(id => id.trim())).map(position => position.participant.trim());
  const uncertainties = [...new Set(valid.flatMap(position => position.uncertainty.map(item => item.trim()).filter(Boolean)))];
  return { participantCount: valid.length, distinctEvidenceCount: evidenceIds.size, unsupportedParticipants: unsupported, unresolvedUncertainties: uncertainties, requiresHumanReview: valid.length > 1 && (unsupported.length > 0 || uncertainties.length > 0) };
}
export function buildFoundationalCurriculum(topic: string): CurriculumUnit[] {
  if (typeof topic !== "string") throw new Error("topic_required");
  const normalized = topic.trim();
  if (!normalized || normalized.length > 180 || /[\u0000-\u001f]/.test(normalized)) throw new Error("topic_required");
  return [
    { title: `${normalized}: fundamentals`, objective: "Define core terms, concepts and boundaries.", prerequisites: [], level: 0, practiceTasks: ["Explain key terms without notes", "Identify common misconceptions"] },
    { title: `${normalized}: working principles`, objective: "Explain mechanisms and relationships between core concepts.", prerequisites: ["fundamentals"], level: 1, practiceTasks: ["Answer why/how questions", "Describe the process"] },
    { title: `${normalized}: applied practice`, objective: "Apply concepts to representative real-world tasks.", prerequisites: ["working principles"], level: 2, practiceTasks: ["Complete a guided practical task", "Diagnose a flawed example"] },
    { title: `${normalized}: advanced synthesis`, objective: "Compare approaches, evaluate evidence and solve unfamiliar problems.", prerequisites: ["applied practice"], level: 3, practiceTasks: ["Complete an independent project", "Defend a solution against counterarguments"] },
  ];
}
/** Model IDs only: credentials remain in server-side provider secrets. */
export function selectTeacherPanel(teachers: TeacherDescriptor[], roles: TeacherDescriptor["role"][] = ["instructor", "critic", "examiner"]): TeacherDescriptor[] {
  if (!Array.isArray(teachers) || teachers.length > 100 || !Array.isArray(roles) || roles.length > 4) return [];
  const valid = teachers.filter(item => !!item && typeof item === "object" &&
    item.enabled === true && ["gemini", "xai", "openrouter"].includes(item.provider) &&
    typeof item.modelId === "string" && !!item.modelId.trim() &&
    ["instructor", "critic", "examiner", "reviewer"].includes(item.role));
  const selected: TeacherDescriptor[] = [], seen = new Set<string>();
  for (const role of roles) {
    if (!["instructor", "critic", "examiner", "reviewer"].includes(role)) continue;
    const teacher = valid.find(item => item.role === role && !seen.has(`${item.provider}:${item.modelId.trim().toLowerCase()}`));
    if (teacher) { selected.push(teacher); seen.add(`${teacher.provider}:${teacher.modelId.trim().toLowerCase()}`); }
  }
  return selected;
}

export type LearningRetryPolicy = { maxAttempts: number; baseDelaySeconds: number; maxDelaySeconds: number };
export type WorkerLease = { workerId: string; expiresAt: string };
/** Stable key prevents duplicate learning tasks when schedulers retry enqueue operations. */
export function createLearningIdempotencyKey(ownerId: string, topicId: string, jobType: string, curriculumVersion: number): string {
  const parts = [ownerId, topicId, jobType];
  if (!parts.every(value => typeof value === "string" && !!value.trim() && value.length <= 160 && !/[\u0000-\u001f]/.test(value) && !value.includes(":")) ||
      !Number.isInteger(curriculumVersion) || curriculumVersion < 1) {
    throw new Error("invalid_learning_idempotency_parts");
  }
  return [...parts.map(value => value.trim()), curriculumVersion].join(":");
}
export function calculateLearningRetryDelay(attempt: number, policy: LearningRetryPolicy): number {
  if (!policy || typeof policy !== "object" || !Number.isInteger(attempt) || attempt < 1 || !Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1 || policy.maxAttempts > 20 ||
      !Number.isFinite(policy.baseDelaySeconds) || policy.baseDelaySeconds < 1 || policy.baseDelaySeconds > 3600 ||
      !Number.isFinite(policy.maxDelaySeconds) || policy.maxDelaySeconds < policy.baseDelaySeconds || policy.maxDelaySeconds > 86400) {
    throw new Error("invalid_learning_retry_policy");
  }
  if (attempt >= policy.maxAttempts) return 0;
  return Math.min(policy.maxDelaySeconds, policy.baseDelaySeconds * (2 ** (attempt - 1)));
}
export function isLearningLeaseExpired(lease: WorkerLease, now = Date.now()): boolean {
  if (!lease || typeof lease !== "object" || typeof lease.workerId !== "string" ||
      !lease.workerId.trim() || lease.workerId.length > 160 || typeof lease.expiresAt !== "string" || lease.expiresAt.length > 64 || !Number.isFinite(now)) return true;
  const expiry = Date.parse(lease.expiresAt);
  return !Number.isFinite(expiry) || expiry <= now;
}


export type AssessmentQuestion = {
  id: string;
  prompt: string;
  options: string[];
  correctOptionIndex: number;
  explanation: string;
};
export type AssessmentAnswer = { questionId: string; selectedOptionIndex: number };
export type AssessmentGrade = {
  score: number;
  maxScore: number;
  passed: boolean;
  correctCount: number;
  totalQuestions: number;
  review: { questionId: string; correct: boolean; correctOptionIndex: number; explanation: string }[];
};

/** Parse a model-generated objective assessment without trusting malformed or oversized output. */
export function parseAssessmentDraft(raw: string): { title: string; instructions: string; questions: AssessmentQuestion[] } {
  if (typeof raw !== "string") throw new Error("assessment_output_must_be_json");
  if (raw.length > 40_000) throw new Error("assessment_output_too_large");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("assessment_output_must_be_json"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("assessment_output_invalid");
  const draft = parsed as Record<string, unknown>;
  if (typeof draft.title !== "string" || !draft.title.trim() || draft.title.length > 180 || /[\u0000-\u001f\u007f]/.test(draft.title)) throw new Error("assessment_title_invalid");
  if (typeof draft.instructions !== "string" || !draft.instructions.trim() || draft.instructions.length > 1000 || /[\u0000-\u001f\u007f]/.test(draft.instructions)) throw new Error("assessment_instructions_invalid");
  if (!Array.isArray(draft.questions) || draft.questions.length < 3 || draft.questions.length > 20) throw new Error("assessment_question_count_invalid");
  const ids = new Set<string>();
  const questions = draft.questions.map((item): AssessmentQuestion => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("assessment_question_invalid");
    const question = item as Record<string, unknown>;
    if (typeof question.id !== "string" || !/^[a-z0-9_-]{1,40}$/i.test(question.id) || ids.has(question.id.toLowerCase())) throw new Error("assessment_question_id_invalid");
    ids.add(question.id.toLowerCase());
    if (typeof question.prompt !== "string" || !question.prompt.trim() || question.prompt.length > 1200 || /[\u0000-\u001f\u007f]/.test(question.prompt)) throw new Error("assessment_question_prompt_invalid");
    if (!Array.isArray(question.options) || question.options.length < 2 || question.options.length > 6 ||
        question.options.some(option => typeof option !== "string" || !option.trim() || option.length > 300 || /[\u0000-\u001f\u007f]/.test(option)) ||
        new Set(question.options.map(option => typeof option === "string" ? option.trim().toLowerCase() : "")).size !== question.options.length) {
      throw new Error("assessment_options_invalid");
    }
    if (!Number.isInteger(question.correctOptionIndex) || Number(question.correctOptionIndex) < 0 || Number(question.correctOptionIndex) >= question.options.length) throw new Error("assessment_answer_key_invalid");
    if (typeof question.explanation !== "string" || !question.explanation.trim() || question.explanation.length > 1000 || /[\u0000-\u001f\u007f]/.test(question.explanation)) throw new Error("assessment_explanation_invalid");
    return { id: question.id, prompt: question.prompt.trim(), options: (question.options as string[]).map(option => option.trim()), correctOptionIndex: Number(question.correctOptionIndex), explanation: question.explanation.trim() };
  });
  return { title: draft.title.trim(), instructions: draft.instructions.trim(), questions };
}

/** Server-side deterministic grading. Client-supplied scores are never accepted. */
export function gradeAssessment(questions: AssessmentQuestion[], answers: AssessmentAnswer[], threshold = 85): AssessmentGrade {
  if (!Number.isFinite(threshold) || threshold < 1 || threshold > 100 ||
      !Array.isArray(questions) || questions.length < 1 || questions.length > 20 ||
      questions.some(question => !question || typeof question.id !== "string" ||
        !/^[a-z0-9_-]{1,40}$/i.test(question.id) || !question.id.trim() ||
        typeof question.prompt !== "string" || !question.prompt.trim() || question.prompt.length > 1200 || /[\u0000-\u001f\u007f]/.test(question.prompt) ||
        !Array.isArray(question.options) || question.options.length < 2 || question.options.length > 6 ||
        question.options.some(option => typeof option !== "string" || !option.trim() || option.length > 300 || /[\u0000-\u001f\u007f]/.test(option)) ||
        new Set(question.options.map(option => option.trim().toLowerCase())).size !== question.options.length ||
        !Number.isInteger(question.correctOptionIndex) ||
        question.correctOptionIndex < 0 || question.correctOptionIndex >= question.options.length ||
        typeof question.explanation !== "string" || !question.explanation.trim() || question.explanation.length > 1000 || /[\u0000-\u001f\u007f]/.test(question.explanation))) throw new Error("assessment_grading_config_invalid");
  if (new Set(questions.map(question => question.id.toLowerCase())).size !== questions.length) {
    throw new Error("assessment_grading_config_invalid");
  }
  if (!Array.isArray(answers) || answers.length !== questions.length) throw new Error("assessment_answers_incomplete");
  if (answers.some(answer => !answer || typeof answer.questionId !== "string" || answer.questionId.length > 40 || /[\u0000-\u001f\u007f]/.test(answer.questionId) ||
      !Number.isInteger(answer.selectedOptionIndex))) throw new Error("assessment_answer_invalid");
  const expected = new Map(questions.map(question => [question.id, question]));
  const seen = new Set<string>();
  for (const answer of answers) {
    const question = expected.get(answer.questionId);
    if (!question || seen.has(answer.questionId) || !Number.isInteger(answer.selectedOptionIndex) ||
        answer.selectedOptionIndex < 0 || answer.selectedOptionIndex >= question.options.length) throw new Error("assessment_answer_invalid");
    seen.add(answer.questionId);
  }
  const review = questions.map(question => ({
    questionId: question.id,
    correct: answers.find(answer => answer.questionId === question.id)!.selectedOptionIndex === question.correctOptionIndex,
    correctOptionIndex: question.correctOptionIndex,
    explanation: question.explanation,
  }));
  const correctCount = review.filter(item => item.correct).length;
  const score = Math.round((correctCount / questions.length) * 10000) / 100;
  return { score, maxScore: 100, passed: score >= threshold, correctCount, totalQuestions: questions.length, review };
}


/**
 * Practical assessments collect real learner artifacts. These helpers validate
 * structure and reviewer independence only; they never certify skill mastery.
 */
export type PracticalTask = {
  id: string;
  prompt: string;
  expectedArtifact: string;
  acceptanceCriteria: string[];
};
export type PracticalRubricDimension = { id: string; description: string; weight: number };
export type PracticalChallenge = {
  title: string;
  instructions: string;
  tasks: PracticalTask[];
  rubric: PracticalRubricDimension[];
};
export type PracticalArtifact = { taskId: string; artifact: string; artifactType: "text" | "code" | "url" };
export type PracticalReview = {
  reviewerId: string;
  provider: string;
  modelId: string;
  score: number;
  evidence: string[];
  majorConcerns: string[];
  limitations: string[];
};
export type PracticalReviewSummary = {
  reviewCount: number;
  independentProviderCount: number;
  averageScore: number | null;
  eligibleForHumanApproval: boolean;
  reasons: string[];
};

/** Strictly parses a practical task and weighted rubric without accepting model claims as results. */
export function parsePracticalChallengeDraft(raw: string): PracticalChallenge {
  if (typeof raw !== "string") throw new Error("practical_challenge_must_be_json");
  if (raw.length > 30_000) throw new Error("practical_challenge_too_large");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("practical_challenge_must_be_json"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("practical_challenge_invalid");
  const draft = parsed as Record<string, unknown>;
  if (typeof draft.title !== "string" || !draft.title.trim() || draft.title.length > 180 || /[\u0000-\u001f\u007f]/.test(draft.title)) throw new Error("practical_title_invalid");
  if (typeof draft.instructions !== "string" || !draft.instructions.trim() || draft.instructions.length > 1500 || /[\u0000-\u001f\u007f]/.test(draft.instructions)) throw new Error("practical_instructions_invalid");
  if (!Array.isArray(draft.tasks) || draft.tasks.length < 1 || draft.tasks.length > 5) throw new Error("practical_task_count_invalid");
  const taskIds = new Set<string>();
  const tasks = draft.tasks.map((value): PracticalTask => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("practical_task_invalid");
    const task = value as Record<string, unknown>;
    if (typeof task.id !== "string" || !/^[a-z0-9_-]{1,40}$/i.test(task.id) || taskIds.has(task.id.toLowerCase())) throw new Error("practical_task_id_invalid");
    taskIds.add(task.id.toLowerCase());
    if (typeof task.prompt !== "string" || !task.prompt.trim() || task.prompt.length > 2000 || /[\u0000-\u001f\u007f]/.test(task.prompt)) throw new Error("practical_task_prompt_invalid");
    if (typeof task.expectedArtifact !== "string" || !task.expectedArtifact.trim() || task.expectedArtifact.length > 300 || /[\u0000-\u001f\u007f]/.test(task.expectedArtifact)) throw new Error("practical_expected_artifact_invalid");
    if (!Array.isArray(task.acceptanceCriteria) || task.acceptanceCriteria.length < 2 || task.acceptanceCriteria.length > 8 ||
        task.acceptanceCriteria.some(item => typeof item !== "string" || !item.trim() || item.length > 300 || /[\u0000-\u001f\u007f]/.test(item))) throw new Error("practical_acceptance_criteria_invalid");
    return { id: task.id, prompt: task.prompt.trim(), expectedArtifact: task.expectedArtifact.trim(), acceptanceCriteria: (task.acceptanceCriteria as string[]).map(item => item.trim()) };
  });
  if (!Array.isArray(draft.rubric) || draft.rubric.length < 2 || draft.rubric.length > 6) throw new Error("practical_rubric_invalid");
  const rubricIds = new Set<string>();
  const rubric = draft.rubric.map((value): PracticalRubricDimension => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("practical_rubric_dimension_invalid");
    const dimension = value as Record<string, unknown>;
    if (typeof dimension.id !== "string" || !/^[a-z0-9_-]{1,40}$/i.test(dimension.id) || rubricIds.has(dimension.id.toLowerCase())) throw new Error("practical_rubric_id_invalid");
    rubricIds.add(dimension.id.toLowerCase());
    if (typeof dimension.description !== "string" || !dimension.description.trim() || dimension.description.length > 500 || /[\u0000-\u001f\u007f]/.test(dimension.description)) throw new Error("practical_rubric_description_invalid");
    if (!Number.isInteger(dimension.weight) || Number(dimension.weight) < 1 || Number(dimension.weight) > 100) throw new Error("practical_rubric_weight_invalid");
    return { id: dimension.id, description: dimension.description.trim(), weight: Number(dimension.weight) };
  });
  if (rubric.reduce((sum, item) => sum + item.weight, 0) !== 100) throw new Error("practical_rubric_weights_must_total_100");
  return { title: draft.title.trim(), instructions: draft.instructions.trim(), tasks, rubric };
}

/** Validates that a learner supplied an artifact for every task; it does not grade quality. */
export function validatePracticalSubmission(challenge: PracticalChallenge, artifacts: PracticalArtifact[]): { accepted: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!challenge || typeof challenge !== "object" || Array.isArray(challenge) ||
      typeof challenge.title !== "string" || !challenge.title.trim() || challenge.title.length > 180 || /[\u0000-\u001f\u007f]/.test(challenge.title) ||
      typeof challenge.instructions !== "string" || !challenge.instructions.trim() || challenge.instructions.length > 1500 || /[\u0000-\u001f\u007f]/.test(challenge.instructions) ||
      !Array.isArray(challenge.tasks) || challenge.tasks.length < 1 || challenge.tasks.length > 5 ||
      challenge.tasks.some(task => !task || typeof task.id !== "string" || !/^[a-z0-9_-]{1,40}$/i.test(task.id) ||
        typeof task.prompt !== "string" || !task.prompt.trim() || task.prompt.length > 2000 || /[\u0000-\u001f\u007f]/.test(task.prompt) ||
        typeof task.expectedArtifact !== "string" || !task.expectedArtifact.trim() || task.expectedArtifact.length > 500 || /[\u0000-\u001f\u007f]/.test(task.expectedArtifact) ||
        !Array.isArray(task.acceptanceCriteria) || task.acceptanceCriteria.length < 2 || task.acceptanceCriteria.length > 8 ||
        task.acceptanceCriteria.some(item => typeof item !== "string" || !item.trim() || item.length > 500 || /[\u0000-\u001f\u007f]/.test(item))) ||
      new Set(challenge.tasks.map(task => task.id.toLowerCase())).size !== challenge.tasks.length ||
      !Array.isArray(challenge.rubric) || challenge.rubric.length < 2 || challenge.rubric.length > 6 ||
      challenge.rubric.some(item => !item || typeof item.id !== "string" || !/^[a-z0-9_-]{1,40}$/i.test(item.id) ||
        typeof item.description !== "string" || !item.description.trim() || item.description.length > 500 || /[\u0000-\u001f\u007f]/.test(item.description) ||
        !Number.isInteger(item.weight) || item.weight < 1 || item.weight > 100) ||
      new Set(challenge.rubric.map(item => item.id.toLowerCase())).size !== challenge.rubric.length ||
      challenge.rubric.reduce((sum, item) => sum + item.weight, 0) !== 100) {
    return { accepted: false, reasons: ["practical_challenge_invalid"] };
  }
  if (!Array.isArray(artifacts) || artifacts.length !== challenge.tasks.length || artifacts.some(item => !item || typeof item !== "object" || Array.isArray(item))) return { accepted: false, reasons: ["practical_artifacts_incomplete"] };
  const expected = new Set(challenge.tasks.map(task => task.id.toLowerCase()));
  const seen = new Set<string>();
  let totalArtifactCharacters = 0;
  for (const item of artifacts) {
    if (!item || typeof item.taskId !== "string" || item.taskId.length > 40 || /[\u0000-\u001f\u007f]/.test(item.taskId) || !expected.has(item.taskId.toLowerCase()) || seen.has(item.taskId.toLowerCase())) { reasons.push("practical_artifact_task_invalid"); continue; }
    seen.add(item.taskId.toLowerCase());
    if (!["text", "code", "url"].includes(item.artifactType)) reasons.push("practical_artifact_type_invalid");
    if (typeof item.artifact !== "string" || item.artifact.trim().length < 40 || item.artifact.length > 20_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(item.artifact)) reasons.push("practical_artifact_size_invalid");
    else {
      totalArtifactCharacters += item.artifact.length;
      if (totalArtifactCharacters > 30_000) reasons.push("practical_artifacts_total_too_large");
    }
    if (item.artifactType === "url") {
      try {
        const url = new URL(item.artifact);
        if (url.protocol !== "https:" || url.username || url.password || url.port || url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname.endsWith(".local") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname) || url.hostname.startsWith("[")) reasons.push("practical_artifact_url_invalid");
      } catch { reasons.push("practical_artifact_url_invalid"); }
    }
  }
  if (seen.size !== expected.size) reasons.push("practical_artifacts_incomplete");
  return { accepted: reasons.length === 0, reasons: [...new Set(reasons)] };
}

/**
 * Two different providers must independently review the submitted work.
 * Even a positive result only permits a separate human approval step.
 */
export function summarizePracticalReviews(reviews: PracticalReview[], threshold = 85): PracticalReviewSummary {
  const reasons: string[] = [];
  if (!Number.isFinite(threshold) || threshold < 1 || threshold > 100) throw new Error("practical_review_threshold_invalid");
  const tooManyReviews = Array.isArray(reviews) && reviews.length > 20;
  const valid = Array.isArray(reviews) ? reviews.slice(0, 20).filter(review =>
    !!review && typeof review.reviewerId === "string" && !!review.reviewerId.trim() && review.reviewerId.length <= 160 &&
    !/[\u0000-\u001f\u007f]/.test(review.reviewerId) &&
    typeof review.provider === "string" && !!review.provider.trim() && review.provider.length <= 80 &&
    !/[\u0000-\u001f\u007f]/.test(review.provider) &&
    typeof review.modelId === "string" && !!review.modelId.trim() && review.modelId.length <= 160 &&
    !/[\u0000-\u001f\u007f]/.test(review.modelId) &&
    Number.isFinite(review.score) && review.score >= 0 && review.score <= 100 &&
    Array.isArray(review.evidence) && review.evidence.length > 0 && review.evidence.length <= 20 &&
    review.evidence.every(item => typeof item === "string" && !!item.trim() && item.length <= 2_000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(item)) &&
    Array.isArray(review.majorConcerns) && review.majorConcerns.length <= 20 && review.majorConcerns.every(item => typeof item === "string" && !!item.trim() && item.length <= 500 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(item)) &&
    Array.isArray(review.limitations) && review.limitations.length <= 20 && review.limitations.every(item => typeof item === "string" && !!item.trim() && item.length <= 500 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(item))
  ) : [];
  const reviewerKey = (review: PracticalReview) => review.reviewerId.trim().toLowerCase();
  const providerKey = (review: PracticalReview) => review.provider.trim().toLowerCase();
  const modelKey = (review: PracticalReview) => `${providerKey(review)}:${review.modelId.trim().toLowerCase()}`;
  const reviewers = new Set(valid.map(reviewerKey));
  const uniqueReviewerReviews = valid.filter((review, index) => valid.findIndex(candidate => reviewerKey(candidate) === reviewerKey(review)) === index);
  const providers = new Set(valid.map(providerKey));
  const models = new Set(valid.map(modelKey));
  if (tooManyReviews) reasons.push("too_many_practical_reviews");
  if (valid.length < 2 || reviewers.size < 2) reasons.push("needs_two_independent_reviews");
  if (reviewers.size !== valid.length) reasons.push("duplicate_reviewer_submissions");
  if (providers.size < 2 || models.size < 2) reasons.push("needs_two_independent_providers");
  if (valid.some(review => review.majorConcerns.length > 0)) reasons.push("reviewers_report_major_concerns");
  if (valid.some(review => review.limitations.length > 0)) reasons.push("review_has_unresolved_limitations");
  // Duplicate submissions from one reviewer never increase that reviewer's weight.
  const averageScore = uniqueReviewerReviews.length ? Math.round((uniqueReviewerReviews.reduce((sum, review) => sum + review.score, 0) / uniqueReviewerReviews.length) * 100) / 100 : null;
  if (averageScore !== null && averageScore < threshold) reasons.push("practical_review_below_threshold");
  return {
    reviewCount: valid.length,
    independentProviderCount: providers.size,
    averageScore,
    eligibleForHumanApproval: reasons.length === 0,
    reasons,
  };
}


export type SandboxCodeArtifact = { taskId: string; artifact: string; artifactType: "code" };
export type SandboxExecutionPolicy = {
  language: "javascript";
  maxArtifacts: 3;
  maxCodeBytes: 8_000;
  maxOutputBytes: 12_000;
  maxLogEntries: 20;
  maxLogEntryBytes: 1_000;
  cpuMs: 50;
  wallTimeoutMs: 2_000;
  network: "disabled";
};
/** Fixed server policy: callers cannot raise limits or request network access. */
export const PRACTICAL_SANDBOX_POLICY: SandboxExecutionPolicy = Object.freeze({
  language: "javascript", maxArtifacts: 3, maxCodeBytes: 8_000,
  maxOutputBytes: 12_000, maxLogEntries: 20, maxLogEntryBytes: 1_000,
  cpuMs: 50, wallTimeoutMs: 2_000, network: "disabled",
});
export function validateSandboxCodeArtifacts(artifacts: unknown): { accepted: boolean; reasons: string[]; codeArtifacts: SandboxCodeArtifact[] } {
  if (!Array.isArray(artifacts)) return { accepted: false, reasons: ["sandbox_artifacts_invalid"], codeArtifacts: [] };
  if (artifacts.length > 20) return { accepted: false, reasons: ["sandbox_too_many_code_artifacts"], codeArtifacts: [] };
  const codeArtifacts = artifacts.filter((item): item is SandboxCodeArtifact =>
    !!item && typeof item === "object" && !Array.isArray(item) && (item as Record<string, unknown>).artifactType === "code"
  );
  const reasons: string[] = [];
  if (codeArtifacts.length === 0) reasons.push("sandbox_no_code_artifacts");
  if (codeArtifacts.length > PRACTICAL_SANDBOX_POLICY.maxArtifacts) reasons.push("sandbox_too_many_code_artifacts");
  const taskIds = new Set<string>();
  for (const item of codeArtifacts) {
    if (typeof item.taskId !== "string" || !/^[a-z0-9_-]{1,40}$/i.test(item.taskId) || taskIds.has(typeof item.taskId === "string" ? item.taskId.toLowerCase() : "")) reasons.push("sandbox_artifact_task_invalid");
    taskIds.add(typeof item.taskId === "string" ? item.taskId.toLowerCase() : "");
    if (typeof item.artifact !== "string" || !item.artifact.trim()) reasons.push("sandbox_code_empty");
    else if (new TextEncoder().encode(item.artifact).byteLength > PRACTICAL_SANDBOX_POLICY.maxCodeBytes) reasons.push("sandbox_code_too_large");
  }
  return { accepted: reasons.length === 0, reasons: [...new Set(reasons)], codeArtifacts };
}

export * from "./source-discovery";

export * from "./learning-progression";

export * from "./skill-publication";

export * from "./learning-practice";

export * from "./learner-profile";

export * from "./learning-cycle";

export * from "./learning-cycle-store";
