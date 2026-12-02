import { describe, expect, it } from "vitest";
import { buildFoundationalCurriculum, canTransitionJob, selectTeacherPanel, summarizeDebate, transitionLearningJob, validateKnowledgeCandidate, parseAssessmentDraft, gradeAssessment, type LearningJob } from "./index";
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
 it("rejects missing, duplicate, or forged answer IDs", () => {
  const questions = parseAssessmentDraft(valid).questions;
  expect(() => gradeAssessment(questions, [])).toThrow("assessment_answers_incomplete");
  expect(() => gradeAssessment(questions, [
   { questionId: "q1", selectedOptionIndex: 1 },
   { questionId: "q1", selectedOptionIndex: 1 },
   { questionId: "q3", selectedOptionIndex: 0 }
  ])).toThrow("assessment_answer_invalid");
 });
});
