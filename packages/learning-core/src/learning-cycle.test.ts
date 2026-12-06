import { describe, expect, it } from "vitest";
import { beginCycleObjective, blockCycleObjective, cancelLearningCycle, completeCycleObjective, createLearningCycle, getNextCycleObjective, isLearningCycleTerminal, pauseLearningCycle, resumeLearningCycle, startLearningCycle, summarizeLearningCycle, validateCycleEvent, validateLearningCycle } from "./learning-cycle";
import type { CurriculumNode, LearningEvidence, ObjectiveMastery } from "./learning-progression";
const now = new Date("2026-12-06T12:00:00.000Z");
const nodes: CurriculumNode[] = [
 { id: "basics", title: "Basics", objective: "Learn basics", prerequisites: [], level: 1, estimatedMinutes: 20, tags: ["start"] },
 { id: "next", title: "Next", objective: "Apply basics", prerequisites: ["basics"], level: 2, estimatedMinutes: 30, tags: ["apply"] },
];
const mastery: ObjectiveMastery[] = [];
const cycle = () => createLearningCycle({ id: "cycle-1", ownerId: "owner-1", curriculumId: "math", nodes, mastery, now });
const evidence: LearningEvidence[] = [{ id: "ev-1", objectiveId: "basics", kind: "quiz", score: 90, reliability: 0.9, observedAt: now.toISOString(), reviewer: "teacher" }];
describe("Learning Cycle orchestration", () => {
 it("creates a prerequisite-ordered planned cycle", () => { const c = cycle(); expect(c.objectiveIds).toEqual(["basics", "next"]); expect(c.objectives[0].status).toBe("ready"); });
 it("validates the cycle contract", () => expect(validateLearningCycle(cycle()).valid).toBe(true));
 it("rejects invalid cycle identifiers", () => expect(validateLearningCycle({ ...cycle(), ownerId: "bad id" }).valid).toBe(false));
 it("starts only for the owning user", () => expect(() => startLearningCycle(cycle(), "other", "e1", now)).toThrow("learning_cycle_start_denied"));
 it("starts a planned cycle", () => expect(startLearningCycle(cycle(), "owner-1", "e1", now).cycle.status).toBe("active"));
 it("pauses an active cycle", () => { const a = startLearningCycle(cycle(), "owner-1", "e1", now).cycle; expect(pauseLearningCycle(a, "owner-1", "e2", now).cycle.status).toBe("paused"); });
 it("resumes a paused cycle", () => { const a = pauseLearningCycle(startLearningCycle(cycle(), "owner-1", "e1", now).cycle, "owner-1", "e2", now).cycle; expect(resumeLearningCycle(a, "owner-1", "e3", now).cycle.status).toBe("active"); });
 it("rejects stale versions on objective start", () => { const a = startLearningCycle(cycle(), "owner-1", "e1", now).cycle; expect(() => beginCycleObjective(a, "owner-1", "basics", "e2", 1, now)).toThrow("learning_cycle_objective_start_denied"); });
 it("starts a ready objective and increments attempts", () => { const a = startLearningCycle(cycle(), "owner-1", "e1", now).cycle; const r = beginCycleObjective(a, "owner-1", "basics", "e2", a.version, now); expect(r.cycle.objectives[0].attempts).toBe(1); });
 it("prevents parallel in-progress objectives", () => { const a = startLearningCycle(cycle(), "owner-1", "e1", now).cycle; const b = beginCycleObjective(a, "owner-1", "basics", "e2", a.version, now).cycle; expect(() => beginCycleObjective(b, "owner-1", "next", "e3", b.version, now)).toThrow("learning_cycle_objective_not_ready"); });
 it("requires evidence before objective completion", () => { const a = beginCycleObjective(startLearningCycle(cycle(), "owner-1", "e1", now).cycle, "owner-1", "basics", "e2", 2, now).cycle; expect(() => completeCycleObjective(a, { ownerId:"owner-1", objectiveId:"basics", evidence:[], eventId:"e3", expectedVersion:a.version, now })).toThrow("learning_cycle_objective_completion_denied"); });
 it("rejects low-quality evidence", () => { const a = beginCycleObjective(startLearningCycle(cycle(), "owner-1", "e1", now).cycle, "owner-1", "basics", "e2", 2, now).cycle; expect(() => completeCycleObjective(a, { ownerId:"owner-1", objectiveId:"basics", evidence:[{...evidence[0], score:20}], eventId:"e3", expectedVersion:a.version, now })).toThrow("learning_cycle_evidence_below_threshold"); });
 it("completes an objective with credible evidence", () => { const a = beginCycleObjective(startLearningCycle(cycle(), "owner-1", "e1", now).cycle, "owner-1", "basics", "e2", 2, now).cycle; expect(completeCycleObjective(a, { ownerId:"owner-1", objectiveId:"basics", evidence, eventId:"e3", expectedVersion:a.version, now }).cycle.objectives[0].status).toBe("completed"); });
 it("unlocks the next objective after completion", () => { const a = beginCycleObjective(startLearningCycle(cycle(), "owner-1", "e1", now).cycle, "owner-1", "basics", "e2", 2, now).cycle; expect(completeCycleObjective(a, { ownerId:"owner-1", objectiveId:"basics", evidence, eventId:"e3", expectedVersion:a.version, now }).cycle.objectives[1].status).toBe("ready"); });
 it("blocks an objective", () => { const a = startLearningCycle(cycle(), "owner-1", "e1", now).cycle; expect(blockCycleObjective(a, "owner-1", "basics", "e2", a.version, now).cycle.objectives[0].status).toBe("blocked"); });
 it("cancels an active cycle", () => { const a = startLearningCycle(cycle(), "owner-1", "e1", now).cycle; expect(cancelLearningCycle(a, "owner-1", "e2", a.version, now).cycle.status).toBe("cancelled"); });
 it("does not cancel a completed cycle", () => { const a = { ...cycle(), status:"completed" as const, completedAt:now.toISOString(), objectives: cycle().objectives.map(o=>({...o,status:"completed" as const,completedAt:now.toISOString()})) }; expect(() => cancelLearningCycle(a, "owner-1", "e2", 1, now)).toThrow("learning_cycle_cancel_denied"); });
 it("returns the next ready objective for the owner", () => expect(getNextCycleObjective(cycle(), "owner-1")?.objectiveId).toBe("basics"));
 it("rejects cross-owner progress reads", () => expect(() => summarizeLearningCycle(cycle(), "other")).toThrow("learning_cycle_owner_mismatch"));
 it("summarizes cycle progress", () => expect(summarizeLearningCycle(cycle(), "owner-1").percent).toBe(0));
 it("validates owner-scoped audit events", () => { const e = startLearningCycle(cycle(), "owner-1", "e1", now).event; expect(validateCycleEvent(e, "owner-1")).toBe(true); expect(validateCycleEvent(e, "other")).toBe(false); });
 it("detects terminal cycles", () => { const a = cancelLearningCycle(cycle(), "owner-1", "e1", 1, now).cycle; expect(isLearningCycleTerminal(a)).toBe(true); });
 it("rejects backward timestamps", () => expect(() => startLearningCycle({ ...cycle(), updatedAt:"2026-12-07T00:00:00Z" }, "owner-1", "e1", now)).toThrow("learning_cycle_start_denied"));
 it("rejects duplicate evidence IDs", () => { const a = beginCycleObjective(startLearningCycle(cycle(), "owner-1", "e1", now).cycle, "owner-1", "basics", "e2", 2, now).cycle; expect(() => completeCycleObjective(a, { ownerId:"owner-1", objectiveId:"basics", evidence:[evidence[0], evidence[0]], eventId:"e3", expectedVersion:a.version, now })).toThrow("learning_cycle_evidence_invalid"); });
});
