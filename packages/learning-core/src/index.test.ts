import { describe, expect, it } from "vitest";
import { buildFoundationalCurriculum, canTransitionJob, selectTeacherPanel, summarizeDebate, transitionLearningJob, validateKnowledgeCandidate, parseAssessmentDraft, gradeAssessment, parsePracticalChallengeDraft, validatePracticalSubmission, summarizePracticalReviews, validateSandboxCodeArtifacts, PRACTICAL_SANDBOX_POLICY, calculateLearningRetryDelay, createLearningIdempotencyKey, isLearningLeaseExpired, type LearningJob } from "./index";
describe("learning retry policy", () => {
 it("does not schedule another retry after the final allowed attempt", () => {
  const policy = { maxAttempts: 3, baseDelaySeconds: 30, maxDelaySeconds: 1800 };
  expect(calculateLearningRetryDelay(1, policy)).toBe(30);
  expect(calculateLearningRetryDelay(2, policy)).toBe(60);
  expect(calculateLearningRetryDelay(3, policy)).toBe(0);
  expect(calculateLearningRetryDelay(4, policy)).toBe(0);
 });
});
describe("learning job lifecycle", () => {
 const job: LearningJob = { id:"job-1", topic:"testing", status:"queued", attempts:0, idempotencyKey:"topic:testing:v1" };
 it("supports checkpointed progress",()=>{ expect(canTransitionJob("queued","claimed")).toBe(true); expect(transitionLearningJob(job,"claimed","lease").checkpoint).toBe("lease"); });
 it("rejects skipping verification",()=>{ expect(canTransitionJob("collecting","published")).toBe(false); expect(()=>transitionLearningJob({...job,status:"collecting"},"published")).toThrow(/Invalid learning job transition/); });
 it("counts retries",()=>{ expect(transitionLearningJob({...job,status:"failed"},"queued").attempts).toBe(1); });
});
describe("evidence gates",()=>{
 const source=(id:string,publisher:string,kind:"documentation"|"practical_test"="documentation")=>({id,kind,title:"Evidence",publisher,retrievedAt:"2026-12-02T00:00:00Z"});
 const candidate=(sources:ReturnType<typeof source>[],verification:"unverified"|"corroborated"|"tested"="corroborated")=>({id:"k",topic:"t",claim:"c",explanation:"e",sources,verification,confidence:.8});
 it("rejects unverified teacher output",()=>expect(validateKnowledgeCandidate(candidate([source("1","a")],"unverified")).accepted).toBe(false));
 it("requires distinct publishers",()=>expect(validateKnowledgeCandidate(candidate([source("1","same"),source("2","same")])).reasons).toContain("needs_independent_corroboration"));
 it("accepts independently corroborated claims",()=>expect(validateKnowledgeCandidate(candidate([source("1","a"),source("2","b")])).accepted).toBe(true));
 it("fails closed on malformed provenance and unknown verification states", () => {
  const malformed = candidate([], "corroborated") as any;
  malformed.sources = null;
  expect(validateKnowledgeCandidate(malformed).reasons).toContain("invalid_provenance");
  const unknown = candidate([source("1", "a"), source("2", "b")]) as any;
  unknown.verification = "teacher_says_verified";
  expect(validateKnowledgeCandidate(unknown).reasons).toContain("verification_status_invalid");
  expect(validateKnowledgeCandidate(null as any).reasons).toContain("candidate_invalid");
 });

 it("requires practical evidence for tested claims",()=>expect(validateKnowledgeCandidate(candidate([source("1","a")],"tested")).reasons).toContain("tested_claim_requires_test_evidence"));
 it("accepts practical evidence",()=>expect(validateKnowledgeCandidate(candidate([source("1","test","practical_test")],"tested")).accepted).toBe(true));
});
describe("curriculum and teacher panel",()=>{
 it("creates progressive foundation-to-advanced units",()=>{const units=buildFoundationalCurriculum("programming");expect(units).toHaveLength(4);expect(units[0].level).toBe(0);expect(units[3].level).toBe(3);expect(()=>buildFoundationalCurriculum(" ")).toThrow("topic_required");});
 it("selects distinct enabled teachers by role",()=>{const selected=selectTeacherPanel([
 {provider:"gemini",modelId:"a",enabled:true,role:"instructor"},{provider:"gemini",modelId:"a",enabled:true,role:"critic"},
 {provider:"xai",modelId:"b",enabled:true,role:"critic"},{provider:"openrouter",modelId:"c",enabled:false,role:"examiner"},
 {provider:"openrouter",modelId:"d",enabled:true,role:"examiner"}]);expect(selected.map(x=>x.modelId)).toEqual(["a","b","d"]);expect(JSON.stringify(selected)).not.toMatch(/api.?key|secret/i);});
 it("records evidence gaps in debates",()=>{const r=summarizeDebate([{participant:"Mantu",claim:"A",evidenceSourceIds:["s1"],uncertainty:["uncertain"]},{participant:"Teacher",claim:"B",evidenceSourceIds:[],uncertainty:[]}]);expect(r.unsupportedParticipants).toEqual(["Teacher"]);expect(r.requiresHumanReview).toBe(true);});
 it("rejects control characters in debate claims and evidence metadata",()=>{
  for (const position of [
   {participant:"Mantu\u0000",claim:"A",evidenceSourceIds:["s1"],uncertainty:[]},
   {participant:"Mantu",claim:"A\u001b",evidenceSourceIds:["s1"],uncertainty:[]},
   {participant:"Mantu",claim:"A",evidenceSourceIds:["s1\u0000"],uncertainty:[]},
   {participant:"Mantu",claim:"A",evidenceSourceIds:["s1"],uncertainty:["bad\u0007"]},
  ]) expect(summarizeDebate([position]).participantCount).toBe(0);
 });
 it("normalizes evidence IDs before counting distinct sources",()=>{
  const result=summarizeDebate([
   {participant:"A",claim:"claim",evidenceSourceIds:["Source-1"],uncertainty:[]},
   {participant:"B",claim:"claim",evidenceSourceIds:[" source-1 "],uncertainty:[]},
  ]);
  expect(result.distinctEvidenceCount).toBe(1);
 });

});


describe("assessment parsing and grading", () => {
 const valid = JSON.stringify({
  title: "Foundations check",
  instructions: "Choose one answer for each question.",
  questions: [
   { id: "q1", prompt: "One plus one?", options: ["1", "2"], correctOptionIndex: 1, explanation: "1 + 1 = 2." },
   { id: "q2", prompt: "Two plus two?", options: ["3", "4"], correctOptionIndex: 1, explanation: "2 + 2 = 4." },
   { id: "q3", prompt: "Three plus three?", options: ["6", "7"], correctOptionIndex: 0, explanation: "3 + 3 = 6." }
  ]
 });
 it("accepts a bounded, well-formed objective assessment", () => {
  const draft = parseAssessmentDraft(valid);
  expect(draft.questions).toHaveLength(3);
  expect(draft.questions[0].correctOptionIndex).toBe(1);
 });
 it("rejects duplicate answer option labels regardless of case or whitespace", () => {
  const duplicate = JSON.parse(valid);
  duplicate.questions[0].options = ["Yes", " yes "];
  expect(() => parseAssessmentDraft(JSON.stringify(duplicate))).toThrow("assessment_options_invalid");
 });
 it("rejects malformed JSON, duplicate IDs, and invalid answer keys", () => {
  expect(() => parseAssessmentDraft("not json")).toThrow("assessment_output_must_be_json");
  const duplicate = JSON.parse(valid); duplicate.questions[1].id = "q1";
  expect(() => parseAssessmentDraft(JSON.stringify(duplicate))).toThrow("assessment_question_id_invalid");
  const invalidKey = JSON.parse(valid); invalidKey.questions[0].correctOptionIndex = 5;
  expect(() => parseAssessmentDraft(JSON.stringify(invalidKey))).toThrow("assessment_answer_key_invalid");
 });
 it("grades answers on the server and applies the mastery threshold", () => {
  const questions = parseAssessmentDraft(valid).questions;
  const grade = gradeAssessment(questions, [
   { questionId: "q1", selectedOptionIndex: 1 },
   { questionId: "q2", selectedOptionIndex: 1 },
   { questionId: "q3", selectedOptionIndex: 0 }
  ]);
  expect(grade).toMatchObject({ score: 100, passed: true, correctCount: 3, totalQuestions: 3 });
  expect(gradeAssessment(questions, [
   { questionId: "q1", selectedOptionIndex: 0 },
   { questionId: "q2", selectedOptionIndex: 1 },
   { questionId: "q3", selectedOptionIndex: 1 }
  ]).passed).toBe(false);
 });
 it("rejects duplicate question IDs and malformed grading configurations", () => {
  const questions = parseAssessmentDraft(valid).questions;
  expect(() => gradeAssessment([{ ...questions[0] }, { ...questions[0] }], [
   { questionId: "q1", selectedOptionIndex: 1 },
   { questionId: "q1", selectedOptionIndex: 1 }
  ])).toThrow("assessment_grading_config_invalid");
  expect(() => gradeAssessment(Array.from({ length: 21 }, (_, i) => ({
   ...questions[i % questions.length], id: "q" + i
  })), [])).toThrow("assessment_grading_config_invalid");
  expect(() => gradeAssessment([{ ...questions[0], correctOptionIndex: 9 }], [])).toThrow("assessment_grading_config_invalid");
 });
 it("rejects missing, duplicate, or forged answer IDs", () => {
  const questions = parseAssessmentDraft(valid).questions;
  expect(() => gradeAssessment(questions, [])).toThrow("assessment_answers_incomplete");
  expect(() => gradeAssessment(questions, [null, null, null] as any)).toThrow("assessment_answer_invalid");
  expect(() => gradeAssessment(questions, [
   { questionId: "q1", selectedOptionIndex: 1 },
   { questionId: "q1", selectedOptionIndex: 1 },
   { questionId: "q3", selectedOptionIndex: 0 }
  ])).toThrow("assessment_answer_invalid");
 });
});


describe("evidence-gated practical assessments", () => {
  const challenge = {
    title: "Build a small feature",
    instructions: "Complete each task and submit the requested artifact.",
    tasks: [{
      id: "implementation",
      prompt: "Implement the feature and explain the design.",
      expectedArtifact: "Source code and a short design note",
      acceptanceCriteria: ["The feature behaves as specified", "The implementation includes a relevant test"],
    }],
    rubric: [
      { id: "correctness", description: "Correctness and coverage", weight: 60 },
      { id: "reasoning", description: "Quality of explanation", weight: 40 },
    ],
  };
  it("parses bounded practical tasks and a 100-point rubric", () => {
    const parsed = parsePracticalChallengeDraft(JSON.stringify(challenge));
    expect(parsed.tasks).toHaveLength(1);
    expect(parsed.rubric.reduce((sum, item) => sum + item.weight, 0)).toBe(100);
  });
  it("rejects task IDs that differ only by case", () => {
    const duplicate = structuredClone(challenge);
    duplicate.tasks.push({ ...duplicate.tasks[0], id: duplicate.tasks[0].id.toUpperCase() });
    expect(() => parsePracticalChallengeDraft(JSON.stringify(duplicate))).toThrow("practical_task_id_invalid");
  });
  it("rejects duplicate tasks and invalid rubric totals", () => {
    const duplicate = structuredClone(challenge);
    duplicate.tasks.push({ ...duplicate.tasks[0] });
    expect(() => parsePracticalChallengeDraft(JSON.stringify(duplicate))).toThrow("practical_task_id_invalid");
    const invalidWeights = structuredClone(challenge);
    invalidWeights.rubric[0].weight = 50;
    expect(() => parsePracticalChallengeDraft(JSON.stringify(invalidWeights))).toThrow("practical_rubric_weights_must_total_100");
  });
  it("fails closed when a practical submission challenge is malformed", () => {
    expect(validatePracticalSubmission(null as any, [])).toMatchObject({
      accepted: false, reasons: ["practical_challenge_invalid"],
    });
    expect(validatePracticalSubmission({ ...challenge, tasks: [{ id: "same" }, { id: "same" }] } as any, [])).toMatchObject({
      accepted: false, reasons: ["practical_challenge_invalid"],
    });
  });
  it("requires an artifact for every task and validates secure artifact URLs", () => {
    const parsed = parsePracticalChallengeDraft(JSON.stringify(challenge));
    expect(validatePracticalSubmission(parsed, []).reasons).toContain("practical_artifacts_incomplete");
    expect(validatePracticalSubmission(parsed, [{
      taskId: "implementation", artifactType: "text", artifact: "A".repeat(60),
    }]).accepted).toBe(true);
    expect(validatePracticalSubmission(parsed, [{
      taskId: "implementation", artifactType: "url", artifact: "http://example.com/" + "a".repeat(50),
    }]).reasons).toContain("practical_artifact_url_invalid");
    const twoTask = parsePracticalChallengeDraft(JSON.stringify({
      ...challenge,
      tasks: [...challenge.tasks, { ...challenge.tasks[0], id: "documentation" }],
    }));
    const oversized = [
      { taskId: "implementation", artifactType: "code" as const, artifact: "A".repeat(16_000) },
      { taskId: "documentation", artifactType: "text" as const, artifact: "B".repeat(16_000) },
    ];
    expect(validatePracticalSubmission(twoTask, oversized).reasons).toContain("practical_artifacts_total_too_large");
  });
  it("normalizes reviewer identities and rejects malformed review evidence", () => {
    const sameReviewer = [
      { reviewerId: "Reviewer-A", provider: "Gemini", modelId: "Model-X", score: 95,
        evidence: ["artifact:implementation"], majorConcerns: [], limitations: [] },
      { reviewerId: " reviewer-a ", provider: "OpenRouter", modelId: "Model-Y", score: 90,
        evidence: ["artifact:implementation"], majorConcerns: [], limitations: [] },
    ];
    expect(summarizePracticalReviews(sameReviewer).reasons).toContain("needs_two_independent_reviews");
    const malformed = [
      { ...sameReviewer[0], reviewerId: "one" },
      { ...sameReviewer[1], reviewerId: "two", evidence: "not-an-array" as unknown as string[] },
    ];
    expect(summarizePracticalReviews(malformed).reviewCount).toBe(1);
  });
  it("does not let one reviewer inflate the practical review average", () => {
    const duplicateReviewer = [
      { reviewerId: "same-reviewer", provider: "gemini", modelId: "a", score: 100,
        evidence: ["artifact:implementation"], majorConcerns: [], limitations: [] },
      { reviewerId: "same-reviewer", provider: "openrouter", modelId: "b", score: 100,
        evidence: ["artifact:implementation"], majorConcerns: [], limitations: [] },
    ];
    expect(summarizePracticalReviews(duplicateReviewer).eligibleForHumanApproval).toBe(false);
    expect(summarizePracticalReviews(duplicateReviewer).reasons).toContain("duplicate_reviewer_submissions");
  });
  it("treats provider and model identity comparisons as case-insensitive", () => {
    const reviews = [
      { reviewerId: "a", provider: "Gemini", modelId: "Model-X", score: 95,
        evidence: ["artifact:implementation"], majorConcerns: [], limitations: [] },
      { reviewerId: "b", provider: " gemini ", modelId: "model-x", score: 90,
        evidence: ["artifact:implementation"], majorConcerns: [], limitations: [] },
    ];
    expect(summarizePracticalReviews(reviews).reasons).toContain("needs_two_independent_providers");
  });
  it("requires independent evidence-backed reviews and never auto-approves mastery", () => {
    const oneReview = [{
      reviewerId: "reviewer-1", provider: "gemini", modelId: "model-a", score: 95,
      evidence: ["artifact:implementation"], majorConcerns: [], limitations: [],
    }];
    expect(summarizePracticalReviews(oneReview).eligibleForHumanApproval).toBe(false);
    const independent = [
      ...oneReview,
      { reviewerId: "reviewer-2", provider: "openrouter", modelId: "model-b", score: 90,
        evidence: ["artifact:implementation"], majorConcerns: [], limitations: [] },
    ];
    expect(summarizePracticalReviews(independent)).toMatchObject({
      reviewCount: 2, independentProviderCount: 2, averageScore: 92.5, eligibleForHumanApproval: true, reasons: [],
    });
    expect(summarizePracticalReviews([
      ...independent.slice(0, 1),
      { ...independent[1], majorConcerns: ["Test evidence is missing"] },
    ]).reasons).toContain("reviewers_report_major_concerns");
  });
});


describe("practical sandbox execution policy", () => {
  it("only accepts bounded JavaScript code artifacts and fixes network/CPU limits", () => {
    const result = validateSandboxCodeArtifacts([
      { taskId: "task_1", artifactType: "code", artifact: "export const answer = 42; // bounded" },
      { taskId: "task_2", artifactType: "text", artifact: "not executable text artifact" },
    ]);
    expect(result.accepted).toBe(true);
    expect(result.codeArtifacts).toHaveLength(1);
    expect(PRACTICAL_SANDBOX_POLICY).toMatchObject({ language: "javascript", maxArtifacts: 3, maxCodeBytes: 8_000, maxOutputBytes: 12_000, maxLogEntries: 20, cpuMs: 50, network: "disabled" });
  });
  it("rejects missing code, duplicate task IDs, too many artifacts and oversized code", () => {
    expect(validateSandboxCodeArtifacts([{ taskId: "t", artifactType: "text", artifact: "x" }]).reasons).toContain("sandbox_no_code_artifacts");
    expect(validateSandboxCodeArtifacts([
      { taskId: "t", artifactType: "code", artifact: "const a = 1;" },
      { taskId: "t", artifactType: "code", artifact: "const b = 2;" },
    ]).reasons).toContain("sandbox_artifact_task_invalid");
    const tooMany = [1,2,3,4].map(n => ({ taskId: "t"+n, artifactType: "code", artifact: "const value = "+n+";" }));
    expect(validateSandboxCodeArtifacts(tooMany).reasons).toContain("sandbox_too_many_code_artifacts");
    expect(validateSandboxCodeArtifacts([{ taskId: "large", artifactType: "code", artifact: "x".repeat(8_001) }]).reasons).toContain("sandbox_code_too_large");
  });
});


describe("Learning Core defensive input boundaries", () => {
  it("returns false for unknown job lifecycle states", () => {
    expect(canTransitionJob("unknown" as any, "queued")).toBe(false);
    expect(canTransitionJob("queued", "unknown" as any)).toBe(false);
  });
  it("rejects malformed job records and oversized checkpoints", () => {
    const valid: LearningJob = { id: "j", topic: "t", status: "queued", attempts: 0, idempotencyKey: "k" };
    expect(() => transitionLearningJob({ ...valid, attempts: -1 }, "claimed")).toThrow("learning_job_invalid");
    expect(() => transitionLearningJob(valid, "claimed", "x".repeat(2_001))).toThrow("learning_checkpoint_invalid");
  });
  it("rejects delimiter-colliding idempotency components and trims valid parts", () => {
    expect(createLearningIdempotencyKey(" owner ", "topic", "quiz", 2)).toBe("owner:topic:quiz:2");
    expect(() => createLearningIdempotencyKey("owner:other", "topic", "quiz", 2)).toThrow("invalid_learning_idempotency_parts");
  });
  it("treats malformed or invalid-clock leases as expired", () => {
    expect(isLearningLeaseExpired(null as any)).toBe(true);
    expect(isLearningLeaseExpired({ workerId: "", expiresAt: "2030-01-01T00:00:00Z" })).toBe(true);
    expect(isLearningLeaseExpired({ workerId: "w", expiresAt: "2030-01-01T00:00:00Z" }, Number.NaN)).toBe(true);
  });
  it("ignores malformed debate positions and normalizes evidence identifiers", () => {
    const result = summarizeDebate([
      null as any,
      { participant: " A ", claim: "claim", evidenceSourceIds: [" s1 ", "s1"], uncertainty: [" uncertain "] },
      { participant: "B", claim: "claim", evidenceSourceIds: [], uncertainty: [] },
    ]);
    expect(result).toMatchObject({
      participantCount: 2, distinctEvidenceCount: 1,
      unsupportedParticipants: ["B"], unresolvedUncertainties: ["uncertain"], requiresHumanReview: true,
    });
  });
  it("filters malformed teacher descriptors and normalizes duplicate model identities", () => {
    const selected = selectTeacherPanel([
      null as any,
      { provider: "gemini", modelId: " Model-A ", enabled: true, role: "instructor" },
      { provider: "gemini", modelId: "model-a", enabled: true, role: "critic" },
      { provider: "xai", modelId: "Model-B", enabled: true, role: "critic" },
    ]);
    expect(selected.map(item => item.modelId)).toEqual([" Model-A ", "Model-B"]);
  });
  it("rejects malformed options and case-colliding question IDs during grading", () => {
    const questions = parseAssessmentDraft(validAssessmentFixture()).questions;
    expect(() => gradeAssessment([{ ...questions[0], options: ["A", 2] as any }], [
      { questionId: questions[0].id, selectedOptionIndex: 0 },
    ])).toThrow("assessment_grading_config_invalid");
    expect(() => gradeAssessment([
      { ...questions[0], id: "Q1" }, { ...questions[1], id: "q1" },
    ], [
      { questionId: "Q1", selectedOptionIndex: 0 }, { questionId: "q1", selectedOptionIndex: 0 },
    ])).toThrow("assessment_grading_config_invalid");
  });
  it("matches practical artifact task IDs case-insensitively", () => {
    const task = { id: "Build", prompt: "Do it", expectedArtifact: "Code", acceptanceCriteria: ["Works", "Tested"] };
    const challenge = { tasks: [task] } as any;
    expect(validatePracticalSubmission(challenge, [
      { taskId: "build", artifactType: "text", artifact: "A sufficiently long artifact description for validation." },
    ]).accepted).toBe(true);
  });
});


describe("Learning Core additional boundary regressions", () => {
  it("rejects case-colliding assessment IDs during parsing", () => {
    const draft = JSON.parse(validAssessmentFixture());
    draft.questions[1].id = "Q1";
    expect(() => parseAssessmentDraft(JSON.stringify(draft))).toThrow("assessment_question_id_invalid");
  });

  it("rejects case-colliding practical rubric identifiers", () => {
    const draft = {
      title: "Challenge", instructions: "Complete the work.",
      tasks: [{ id: "t1", prompt: "Do this", expectedArtifact: "A report", acceptanceCriteria: ["One", "Two"] }],
      rubric: [
        { id: "Quality", description: "Quality", weight: 50 },
        { id: "quality", description: "Accuracy", weight: 50 },
      ],
    };
    expect(() => parsePracticalChallengeDraft(JSON.stringify(draft))).toThrow("practical_rubric_id_invalid");
  });

  it("rejects malformed artifacts and invalid task identifiers in practical submissions", () => {
    const challenge = { tasks: [{ id: "valid_task" }] } as any;
    expect(validatePracticalSubmission(challenge, [null as any]).accepted).toBe(false);
    expect(validatePracticalSubmission({ tasks: [{ id: "bad id" }] } as any, []).reasons).toContain("practical_challenge_invalid");
  });

  it("rejects malformed review concern and limitation entries", () => {
    const reviews = [
      { reviewerId: "r1", provider: "gemini", modelId: "m1", score: 90, evidence: ["e"], majorConcerns: [null], limitations: [] },
      { reviewerId: "r2", provider: "openrouter", modelId: "m2", score: 90, evidence: ["e"], majorConcerns: [], limitations: [] },
    ] as any;
    expect(summarizePracticalReviews(reviews).reviewCount).toBe(1);
    expect(summarizePracticalReviews(reviews).eligibleForHumanApproval).toBe(false);
  });

  it("rejects unreasonable retry policy ceilings", () => {
    expect(() => calculateLearningRetryDelay(1, { maxAttempts: 21, baseDelaySeconds: 1, maxDelaySeconds: 2 })).toThrow("invalid_learning_retry_policy");
    expect(() => calculateLearningRetryDelay(1, { maxAttempts: 2, baseDelaySeconds: 3601, maxDelaySeconds: 4000 })).toThrow("invalid_learning_retry_policy");
  });

  it("rejects control characters and oversized identity components", () => {
    expect(() => createLearningIdempotencyKey("owner\nx", "topic", "quiz", 1)).toThrow("invalid_learning_idempotency_parts");
    expect(() => createLearningIdempotencyKey("o".repeat(161), "topic", "quiz", 1)).toThrow("invalid_learning_idempotency_parts");
  });

  it("rejects malformed or overlong lease identities", () => {
    expect(isLearningLeaseExpired({ workerId: "w".repeat(161), expiresAt: "2030-01-01T00:00:00Z" })).toBe(true);
    expect(isLearningLeaseExpired({ workerId: "w", expiresAt: "x".repeat(65) })).toBe(true);
  });

  it("normalizes sandbox task identifiers before duplicate detection", () => {
    const result = validateSandboxCodeArtifacts([
      { taskId: "Build", artifactType: "code", artifact: "const a = 1;" },
      { taskId: "build", artifactType: "code", artifact: "const b = 2;" },
    ]);
    expect(result.accepted).toBe(false);
    expect(result.reasons).toContain("sandbox_artifact_task_invalid");
  });

  it("rejects blank debate claims and caps foundational topic size", () => {
    expect(summarizeDebate([{ participant: "A", claim: "  ", evidenceSourceIds: ["s"], uncertainty: [] } as any]).participantCount).toBe(0);
    expect(() => buildFoundationalCurriculum("x".repeat(181))).toThrow("topic_required");
  });
});


describe("Knowledge provenance identity", () => {
  it("rejects duplicate source IDs even when publisher labels differ", () => {
    const candidate = {
      id: "k1", topic: "topic", claim: "claim", explanation: "explanation",
      verification: "corroborated", confidence: 0.9,
      sources: [
        { id: "same-source", kind: "documentation", title: "A", publisher: "Publisher A", retrievedAt: "2026-01-01T00:00:00Z" },
        { id: " SAME-SOURCE ", kind: "research", title: "B", publisher: "Publisher B", retrievedAt: "2026-01-02T00:00:00Z" },
      ],
    } as any;
    expect(validateKnowledgeCandidate(candidate)).toMatchObject({ accepted: false, reasons: ["incomplete_source_metadata"] });
  });


  it("rejects oversized practical review evidence and finding payloads", () => {
    const reviews = [
      { reviewerId: "r1", provider: "gemini", modelId: "m1", score: 90, evidence: ["x".repeat(2_001)], majorConcerns: [], limitations: [] },
      { reviewerId: "r2", provider: "openrouter", modelId: "m2", score: 90, evidence: ["valid"], majorConcerns: [], limitations: [] },
    ] as any;
    expect(summarizePracticalReviews(reviews).reviewCount).toBe(1);
    reviews[0].evidence = ["valid"];
    reviews[0].majorConcerns = ["x".repeat(501)];
    expect(summarizePracticalReviews(reviews).reviewCount).toBe(1);
  });
});



describe("Learning Core bounded-input regressions", () => {
  it("rejects non-string assessment and practical challenge payloads", () => {
    expect(() => parseAssessmentDraft(null as any)).toThrow("assessment_output_must_be_json");
    expect(() => parsePracticalChallengeDraft(null as any)).toThrow("practical_challenge_must_be_json");
  });

  it("rejects knowledge candidates with invalid IDs and oversized claims", () => {
    const candidate = {
      id: "bad id", topic: "topic", claim: "x".repeat(2_001), explanation: "explanation",
      sources: [{ id: "s1", kind: "documentation", title: "Doc", publisher: "A", retrievedAt: "2026-12-01T00:00:00Z" },
        { id: "s2", kind: "research", title: "Paper", publisher: "B", retrievedAt: "2026-12-01T00:00:00Z" }],
      verification: "corroborated", confidence: 0.9,
    } as any;
    expect(validateKnowledgeCandidate(candidate)).toMatchObject({ accepted: false });
  });

  it("rejects malformed provenance URI and content hashes", () => {
    const candidate = {
      id: "k1", topic: "topic", claim: "claim", explanation: "explanation",
      sources: [
        { id: "s1", kind: "documentation", title: "A", publisher: "A", retrievedAt: "2026-12-01T00:00:00Z", uri: "http://example.org", contentHash: "bad" },
        { id: "s2", kind: "research", title: "B", publisher: "B", retrievedAt: "2026-12-01T00:00:00Z" },
      ],
      verification: "corroborated", confidence: 0.9,
    } as any;
    expect(validateKnowledgeCandidate(candidate).reasons).toContain("incomplete_source_metadata");
  });

  it("rejects invalid review timestamps", () => {
    const candidate = {
      id: "k1", topic: "topic", claim: "claim", explanation: "explanation",
      sources: [
        { id: "s1", kind: "documentation", title: "A", publisher: "A", retrievedAt: "2026-12-01T00:00:00Z" },
        { id: "s2", kind: "research", title: "B", publisher: "B", retrievedAt: "2026-12-01T00:00:00Z" },
      ],
      verification: "corroborated", confidence: 0.9, reviewedAt: "not-a-date",
    } as any;
    expect(validateKnowledgeCandidate(candidate).reasons).toContain("review_timestamp_invalid");
  });

  it("rejects jobs with unreasonable retry counts and oversized identifiers", () => {
    const valid: LearningJob = { id: "j", topic: "t", status: "queued", attempts: 0, idempotencyKey: "k" };
    expect(() => transitionLearningJob({ ...valid, attempts: 101 }, "claimed")).toThrow("learning_job_invalid");
    expect(() => transitionLearningJob({ ...valid, id: "j".repeat(161) }, "claimed")).toThrow("learning_job_invalid");
  });

  it("bounds debate evidence and uncertainty payloads", () => {
    const result = summarizeDebate([{
      participant: "A", claim: "claim", evidenceSourceIds: Array.from({ length: 51 }, (_, i) => "s" + i), uncertainty: [],
    } as any]);
    expect(result.participantCount).toBe(0);
    expect(summarizeDebate(Array.from({ length: 21 }, (_, i) => ({
      participant: "p" + i, claim: "claim", evidenceSourceIds: ["s"], uncertainty: [],
    }))).participantCount).toBe(20);
  });

  it("rejects role requests that exceed the supported teacher panel size", () => {
    const teacher = { provider: "gemini", modelId: "m", enabled: true, role: "instructor" };
    expect(selectTeacherPanel([teacher], ["instructor", "critic", "examiner", "reviewer", "instructor"] as any)).toEqual([]);
  });

  it("fails closed when a practical review batch exceeds its limit", () => {
    const reviews = Array.from({ length: 21 }, (_, i) => ({
      reviewerId: "r" + i, provider: i % 2 ? "gemini" : "openrouter", modelId: "m" + i,
      score: 95, evidence: ["artifact"], majorConcerns: [], limitations: [],
    }));
    const summary = summarizePracticalReviews(reviews);
    expect(summary.eligibleForHumanApproval).toBe(false);
    expect(summary.reasons).toContain("too_many_practical_reviews");
  });

  it("rejects malformed retry policy objects without throwing a type error", () => {
    expect(() => calculateLearningRetryDelay(1, null as any)).toThrow("invalid_learning_retry_policy");
  });
});


describe("bounded collection-size guards", () => {
  it("rejects excessive teacher descriptor arrays", () => {
    const teachers = Array.from({ length: 101 }, (_, i) => ({
      provider: "gemini", modelId: "model-" + i, enabled: true, role: "instructor",
    }));
    expect(selectTeacherPanel(teachers as any)).toEqual([]);
  });

  it("rejects excessive sandbox input arrays before scanning every artifact", () => {
    const artifacts = Array.from({ length: 21 }, (_, i) => ({
      taskId: "task-" + i, artifactType: "code", artifact: "const x = 1;",
    }));
    expect(validateSandboxCodeArtifacts(artifacts).reasons).toContain("sandbox_too_many_code_artifacts");
  });
});

function validAssessmentFixture(): string {
  return JSON.stringify({
    title: "Fixture", instructions: "Choose one answer.",
    questions: [
      { id: "q1", prompt: "One?", options: ["A", "B"], correctOptionIndex: 0, explanation: "A." },
      { id: "q2", prompt: "Two?", options: ["C", "D"], correctOptionIndex: 1, explanation: "D." },
      { id: "q3", prompt: "Three?", options: ["E", "F"], correctOptionIndex: 0, explanation: "E." },
    ],
  });
}

describe("practical review independence and metadata", () => {
  const review = (reviewerId: string, provider: string, score: number) => ({
    reviewerId, provider, modelId: provider + "-model", score,
    evidence: ["Reviewed the artifact and its acceptance evidence."],
    majorConcerns: [], limitations: [],
  });

  it("does not let duplicate reviewer submissions increase their score weight", () => {
    const summary = summarizePracticalReviews([
      review("reviewer-a", "gemini", 100),
      review("reviewer-a", "xai", 0),
      review("reviewer-b", "openrouter", 80),
    ]);
    expect(summary.reviewCount).toBe(3);
    expect(summary.averageScore).toBe(90);
    expect(summary.eligibleForHumanApproval).toBe(false);
    expect(summary.reasons).toContain("duplicate_reviewer_submissions");
  });

  it("rejects control characters in reviewer identity and evidence fields", () => {
    const invalidIdentity = review("reviewer\nforged", "gemini", 90);
    expect(summarizePracticalReviews([invalidIdentity, review("reviewer-b", "xai", 90)]).reasons)
      .toContain("needs_two_independent_reviews");
    const invalidEvidence = review("reviewer-a", "gemini", 90);
    invalidEvidence.evidence = ["Evidence\u0000injected"];
    expect(summarizePracticalReviews([invalidEvidence, review("reviewer-b", "xai", 90)]).reasons)
      .toContain("needs_two_independent_reviews");
  });

  it("rejects control characters in concerns and limitations", () => {
    const badConcern = { ...review("reviewer-a", "gemini", 90), majorConcerns: ["bad\u0007concern"] };
    expect(summarizePracticalReviews([badConcern, review("reviewer-b", "xai", 90)]).reasons)
      .toContain("needs_two_independent_reviews");
    const badLimitation = { ...review("reviewer-a", "gemini", 90), limitations: ["bad\u001flimitation"] };
    expect(summarizePracticalReviews([badLimitation, review("reviewer-b", "xai", 90)]).reasons)
      .toContain("needs_two_independent_reviews");
  });
});


describe("knowledge and assessment text hygiene", () => {
  it("rejects control characters in knowledge claims and source metadata", () => {
    const source = { id: "src-1", kind: "documentation" as const, title: "Docs", publisher: "Publisher", retrievedAt: "2026-12-02T00:00:00Z" };
    const candidate = (claim: string, sources = [source]) => ({
      id: "knowledge-1", topic: "topic", claim, explanation: "Explanation",
      sources, verification: "corroborated" as const, confidence: 0.9,
    });
    expect(validateKnowledgeCandidate(candidate("claim\u0000injected")).reasons).toContain("missing_claim");
    expect(validateKnowledgeCandidate(candidate("valid", [{ ...source, publisher: "Publisher\nspoof" }, { ...source, id: "src-2", publisher: "Other" }])).reasons)
      .toContain("incomplete_source_metadata");
    expect(validateKnowledgeCandidate(candidate("valid", [{ ...source, title: "Docs\u007f" }, { ...source, id: "src-2", publisher: "Other" }])).reasons)
      .toContain("incomplete_source_metadata");
  });

  it("rejects control characters in assessment titles, prompts, options and explanations", () => {
    const valid = {
      title: "Quiz", instructions: "Choose one",
      questions: [
        { id: "q1", prompt: "Prompt", options: ["A", "B"], correctOptionIndex: 0, explanation: "Reason" },
        { id: "q2", prompt: "Prompt", options: ["A", "B"], correctOptionIndex: 0, explanation: "Reason" },
        { id: "q3", prompt: "Prompt", options: ["A", "B"], correctOptionIndex: 0, explanation: "Reason" },
      ],
    };
    for (const mutate of [
      (draft: any) => { draft.title = "Quiz\u0000"; },
      (draft: any) => { draft.instructions = "Choose\none"; },
      (draft: any) => { draft.questions[0].prompt = "Prompt\u007f"; },
      (draft: any) => { draft.questions[0].options[0] = "A\u0001"; },
      (draft: any) => { draft.questions[0].explanation = "Reason\u001f"; },
    ]) {
      const draft = structuredClone(valid);
      mutate(draft);
      expect(() => parseAssessmentDraft(JSON.stringify(draft))).toThrow();
    }
  });
});



describe("additional adversarial learning input cases", () => {
  const assessment = parseAssessmentDraft(JSON.stringify({
    title: "Assessment",
    instructions: "Answer all questions.",
    questions: [
      { id: "q1", prompt: "Question one?", options: ["A", "B"], correctOptionIndex: 0, explanation: "A is correct." },
      { id: "q2", prompt: "Question two?", options: ["A", "B"], correctOptionIndex: 1, explanation: "B is correct." },
      { id: "q3", prompt: "Question three?", options: ["A", "B"], correctOptionIndex: 0, explanation: "A is correct." },
    ],
  }));
  const answers = [
    { questionId: "q1", selectedOptionIndex: 0 },
    { questionId: "q2", selectedOptionIndex: 1 },
    { questionId: "q3", selectedOptionIndex: 0 },
  ];
  it.each([
    ["question prompt control", { prompt: "Question\u0000one?" }],
    ["question option control", { options: ["A\u0007", "B"] }],
    ["question explanation control", { explanation: "Bad\u001b explanation" }],
    ["question option overflow", { options: ["A".repeat(301), "B"] }],
  ])("rejects corrupted grading configuration: %s", (_name, patch) => {
    const questions = structuredClone(assessment.questions);
    Object.assign(questions[0], patch);
    expect(() => gradeAssessment(questions, answers)).toThrow("assessment_grading_config_invalid");
  });
  it.each([
    ["answer ID control", "q1\u0000"],
    ["answer ID too long", "q".repeat(41)],
    ["unknown answer ID", "q4"],
  ])("rejects malformed answer identity: %s", (_name, questionId) => {
    const submitted = structuredClone(answers);
    submitted[0].questionId = questionId;
    expect(() => gradeAssessment(assessment.questions, submitted)).toThrow("assessment_answer_invalid");
  });

  const challenge = parsePracticalChallengeDraft(JSON.stringify({
    title: "Practical",
    instructions: "Complete the task.",
    tasks: [{ id: "task", prompt: "Build a feature.", expectedArtifact: "Working code", acceptanceCriteria: ["Works", "Tested"] }],
    rubric: [
      { id: "quality", description: "Quality", weight: 60 },
      { id: "testing", description: "Testing", weight: 40 },
    ],
  }));
  it.each([
    ["challenge title control", (value: any) => { value.title = "Bad\u0000title"; }],
    ["challenge instructions control", (value: any) => { value.instructions = "Bad\u001b instructions"; }],
    ["task expected artifact control", (value: any) => { value.tasks[0].expectedArtifact = "Bad\u0007artifact"; }],
    ["acceptance criterion control", (value: any) => { value.tasks[0].acceptanceCriteria[0] = "Bad\u0000criterion"; }],
    ["rubric description control", (value: any) => { value.rubric[0].description = "Bad\u001b rubric"; }],
    ["rubric duplicate ID", (value: any) => { value.rubric[1].id = value.rubric[0].id; }],
    ["rubric invalid weight total", (value: any) => { value.rubric[0].weight = 50; }],
  ])("rejects unsafe practical challenge draft fields: %s", (_name, mutate) => {
    const corrupted = {
      title: "Practical", instructions: "Complete the task.",
      tasks: [{ id: "task", prompt: "Build a feature.", expectedArtifact: "Working code", acceptanceCriteria: ["Works", "Tested"] }],
      rubric: [{ id: "quality", description: "Quality", weight: 60 }, { id: "testing", description: "Testing", weight: 40 }],
    };
    mutate(corrupted);
    expect(() => parsePracticalChallengeDraft(JSON.stringify(corrupted))).toThrow();
  });
  it.each([
    ["challenge title control", (value: any) => { value.title = "Bad\u0000title"; }],
    ["challenge instructions control", (value: any) => { value.instructions = "Bad\u001b instructions"; }],
    ["task expected artifact control", (value: any) => { value.tasks[0].expectedArtifact = "Bad\u0007artifact"; }],
    ["acceptance criterion control", (value: any) => { value.tasks[0].acceptanceCriteria[0] = "Bad\u0000criterion"; }],
    ["rubric description control", (value: any) => { value.rubric[0].description = "Bad\u001b rubric"; }],
    ["rubric duplicate ID", (value: any) => { value.rubric[1].id = value.rubric[0].id; }],
    ["rubric invalid weight total", (value: any) => { value.rubric[0].weight = 50; }],
  ])("rejects unsafe practical challenge draft fields: %s", (_name, mutate) => {
    const corrupted = {
      title: "Practical", instructions: "Complete the task.",
      tasks: [{ id: "task", prompt: "Build a feature.", expectedArtifact: "Working code", acceptanceCriteria: ["Works", "Tested"] }],
      rubric: [{ id: "quality", description: "Quality", weight: 60 }, { id: "testing", description: "Testing", weight: 40 }],
    };
    mutate(corrupted);
    expect(() => parsePracticalChallengeDraft(JSON.stringify(corrupted))).toThrow();
  });
  it.each([
    ["task prompt control", (value: any) => { value.tasks[0].prompt = "Bad\u0000prompt"; }],
    ["expected artifact empty", (value: any) => { value.tasks[0].expectedArtifact = " "; }],
    ["acceptance criteria missing", (value: any) => { delete value.tasks[0].acceptanceCriteria; }],
    ["acceptance criteria too many", (value: any) => { value.tasks[0].acceptanceCriteria = Array(11).fill("criterion"); }],
    ["task ID malformed", (value: any) => { value.tasks[0].id = "bad id"; }],
  ])("rejects malformed practical challenge at submission time: %s", (_name, mutate) => {
    const corrupted = structuredClone(challenge) as any;
    mutate(corrupted);
    expect(validatePracticalSubmission(corrupted, [{
      taskId: "task", artifactType: "text", artifact: "A".repeat(60),
    }]).reasons).toContain("practical_challenge_invalid");
  });
  it.each([
    ["unknown artifact type", "binary", "A".repeat(60), "practical_artifact_type_invalid"],
    ["localhost artifact URL", "url", "https://localhost/" + "a".repeat(50), "practical_artifact_url_invalid"],
    ["private IPv4 artifact URL", "url", "https://192.168.1.2/" + "a".repeat(50), "practical_artifact_url_invalid"],
    ["non-default port artifact URL", "url", "https://example.org:8443/" + "a".repeat(50), "practical_artifact_url_invalid"],
    ["artifact control character", "text", "A".repeat(45) + "\u0000", "practical_artifact_size_invalid"],
    ["artifact task ID control", "text", "A".repeat(60), "practical_artifact_task_invalid"],
  ])("rejects unsafe practical artifact: %s", (_name, artifactType, artifact, reason) => {
    const taskId = _name === "artifact task ID control" ? "task\u0000" : "task";
    expect(validatePracticalSubmission(challenge, [{ taskId, artifactType, artifact } as any]).reasons).toContain(reason);
  });

  it.each([
    ["source ID control", { id: "source\u0000id", publisher: "publisher" }],
    ["source publisher control", { id: "source-id", publisher: "publisher\u001b" }],
  ])("rejects corrupted provenance metadata: %s", (_name, source) => {
    const candidate = {
      id: "knowledge", topic: "topic", claim: "claim", explanation: "explanation",
      sources: [{ ...source, kind: "documentation", title: "Evidence", retrievedAt: "2026-12-01T00:00:00Z" },
        { id: "second", kind: "documentation", title: "Other evidence", publisher: "other", retrievedAt: "2026-12-01T00:00:00Z" }],
      verification: "corroborated", confidence: 0.9,
    };
    expect(validateKnowledgeCandidate(candidate as any).accepted).toBe(false);
  });
});
