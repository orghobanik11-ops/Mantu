import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabase } from "@mantu/db";
import { handleLearningRequest } from "./learning.js";

vi.mock("@mantu/db", () => ({ createDatabase: vi.fn() }));

const ownerId = "00000000-0000-4000-8000-000000000001";
const assessmentId = "00000000-0000-4000-8000-000000000002";
const questions = [
  { id: "q1", prompt: "One plus one?", options: ["1", "2"], correctOptionIndex: 1, explanation: "1 + 1 = 2." },
  { id: "q2", prompt: "Two plus two?", options: ["3", "4"], correctOptionIndex: 1, explanation: "2 + 2 = 4." },
  { id: "q3", prompt: "Three plus three?", options: ["6", "7"], correctOptionIndex: 0, explanation: "3 + 3 = 6." },
];

describe("Learning Master assessment API", () => {
  const calls: { query: string; values: unknown[] }[] = [];
  let sql: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    calls.length = 0;
    sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select a.id, a.topic_id, a.assessment_type")) return [{
        id: assessmentId, topic_id: "00000000-0000-4000-8000-000000000003",
        assessment_type: "quiz", questions, score: null, mastery_threshold: "0.850",
      }];
      if (query.includes("update learning.assessments")) return [{ id: assessmentId }];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
  });

  it("does not expose assessment answer keys before submission", async () => {
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/assessments"),
      { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(200);
    const query = calls.find(call => call.query.includes("from learning.assessments a"));
    expect(query).toBeDefined();
    expect(query!.query).toContain("case when a.score is not null then a.evaluation->'review' else null end");
    expect(query!.query).toContain("'options', question->'options'");
    expect(query!.query).not.toContain("correctOptionIndex");
  });

  it("grades submitted answers on the server and never accepts a client score", async () => {
    const response = await handleLearningRequest(new Request(
      `https://mantu.test/learning/assessments/${assessmentId}/submit`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          answers: [
            { questionId: "q1", selectedOptionIndex: 1 },
            { questionId: "q2", selectedOptionIndex: 1 },
            { questionId: "q3", selectedOptionIndex: 0 },
          ],
          score: 0,
          passed: false,
        }),
      },
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });

    const body = await response!.json() as any;
    expect(response!.status).toBe(200);
    expect(body).toMatchObject({ score: 100, passed: true, correctCount: 3, totalQuestions: 3, verification_status: "unverified" });
    const update = calls.find(call => call.query.includes("update learning.assessments"));
    expect(update).toBeDefined();
    expect(update!.values).toContain(100);
    expect(update!.query).toContain("score is null");
    expect(body.note).toContain("not practical skill verification");
  });

  it("rejects incomplete or forged answer submissions without writing a grade", async () => {
    const response = await handleLearningRequest(new Request(
      `https://mantu.test/learning/assessments/${assessmentId}/submit`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: [{ questionId: "q1", selectedOptionIndex: 99 }] }) },
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });

    const body = await response!.json() as any;
    expect(response!.status).toBe(400);
    expect(body.error).toBe("assessment_answers_incomplete");
    expect(calls.some(call => call.query.includes("update learning.assessments"))).toBe(false);
  });

  it("prevents a second attempt from overwriting an existing result", async () => {
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select a.id, a.topic_id, a.assessment_type")) return [{
        id: assessmentId, topic_id: null, assessment_type: "quiz", questions, score: 100, mastery_threshold: "0.850",
      }];
      return [];
    });
    const response = await handleLearningRequest(new Request(
      `https://mantu.test/learning/assessments/${assessmentId}/submit`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: [] }) },
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(409);
    expect((await response!.json() as any).error).toBe("assessment_already_submitted");
    expect(calls.some(call => call.query.includes("update learning.assessments"))).toBe(false);
  });
});
