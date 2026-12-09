import { describe, expect, it } from "vitest";
import { beginCycleObjective, blockCycleObjective, buildCycleCheckpoint, canApplyCycleCommand, cancelLearningCycle, completeCycleObjective, createLearningCycle, cycleEventIdempotencyKey, getCycleObjective, getNextCycleObjective, isLearningCycleTerminal, listCycleObjectives, pauseLearningCycle, resumeLearningCycle, retryCycleObjective, startLearningCycle, summarizeLearningCycle, unblockCycleObjective, validateCycleCommandEnvelope, validateCycleEvent, validateCycleEventBatch, validateCycleEventForCycle, validateLearningCycle } from "./learning-cycle";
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
 it("rejects active cycles with missing startedAt", () => expect(validateLearningCycle({ ...cycle(), status:"active" }).valid).toBe(false));
 it("rejects completed objectives without completion timestamps", () => { const c=cycle(); c.objectives[0].status="completed"; expect(validateLearningCycle(c).valid).toBe(false); });
 it("rejects cancellation timestamps on active cycles", () => expect(validateLearningCycle({ ...cycle(), status:"active", startedAt:now.toISOString(), cancelledAt:now.toISOString() }).valid).toBe(false));
 it("does not mutate the original cycle when evidence fails", () => { const a=beginCycleObjective(startLearningCycle(cycle(),"owner-1","e1",now).cycle,"owner-1","basics","e2",2,now).cycle; expect(()=>completeCycleObjective(a,{ownerId:"owner-1",objectiveId:"basics",evidence:[{...evidence[0],score:10}],eventId:"e3",expectedVersion:a.version,now})).toThrow(); expect(a.objectives[0].status).toBe("in_progress"); });
 it("retries a failed in-progress attempt without resetting attempts", () => { const a=beginCycleObjective(startLearningCycle(cycle(),"owner-1","e1",now).cycle,"owner-1","basics","e2",2,now).cycle; const r=retryCycleObjective(a,{ownerId:"owner-1",objectiveId:"basics",eventId:"e3",expectedVersion:a.version,now}); expect(r.cycle.objectives[0].status).toBe("ready"); expect(r.cycle.objectives[0].attempts).toBe(1); });
 it("rejects retry of a non-active objective", () => expect(()=>retryCycleObjective(cycle(),{ownerId:"owner-1",objectiveId:"basics",eventId:"e1",expectedVersion:1,now})).toThrow("learning_cycle_retry_denied"));
 it("rejects unblocking before prerequisites are complete", () => { const a=blockCycleObjective(startLearningCycle(cycle(),"owner-1","e1",now).cycle,"owner-1","next","e2",2,now).cycle; expect(()=>unblockCycleObjective(a,"owner-1","next","e3",a.version,now)).toThrow("learning_cycle_prerequisites_unmet"); });
 it("unblocks an objective after prerequisites complete", () => { const a=blockCycleObjective(startLearningCycle(cycle(),"owner-1","e1",now).cycle,"owner-1","next","e2",2,now).cycle; const b=beginCycleObjective(a,"owner-1","basics","e3",a.version,now).cycle; const c=completeCycleObjective(b,{ownerId:"owner-1",objectiveId:"basics",evidence,eventId:"e4",expectedVersion:b.version,now}).cycle; expect(unblockCycleObjective(c,"owner-1","next","e5",c.version,now).cycle.objectives[1].status).toBe("ready"); });
 it("returns defensive objective copies", () => { const item=getCycleObjective(cycle(),"owner-1","next")!; item.prerequisiteIds.push("bad"); expect(getCycleObjective(cycle(),"owner-1","next")!.prerequisiteIds).toEqual(["basics"]); });
 it("paginates objectives with a bounded limit", () => expect(listCycleObjectives(cycle(),"owner-1",0,1).nextOffset).toBe(1));
 it("rejects excessive page limits", () => expect(()=>listCycleObjectives(cycle(),"owner-1",0,101)).toThrow("learning_cycle_page_invalid"));
 it("validates event binding to cycle and timestamps", () => { const r=startLearningCycle(cycle(),"owner-1","e1",now); expect(validateCycleEventForCycle(r.event,r.cycle)).toBe(true); expect(validateCycleEventForCycle({...r.event,cycleId:"other"},r.cycle)).toBe(false); });
 it("rejects objective event references outside cycle", () => { const r=startLearningCycle(cycle(),"owner-1","e1",now); expect(validateCycleEventForCycle({...r.event,objectiveId:"missing"},r.cycle)).toBe(false); });
 it("rejects event IDs with control characters", () => expect(()=>startLearningCycle(cycle(),"owner-1","bad\\n",now)).toThrow("learning_cycle_event_invalid"));
 it("does not expose mutable arrays from objective pages", () => { const page=listCycleObjectives(cycle(),"owner-1",0,1); page.items[0].evidenceIds.push("fake"); expect(listCycleObjectives(cycle(),"owner-1",0,1).items[0].evidenceIds).toEqual([]); });
 it("returns invalid for null objective records without throwing", () => { const c=cycle(); (c.objectives as unknown[])[0]=null; expect(validateLearningCycle(c).valid).toBe(false); });
 it("returns invalid for malformed prerequisite arrays without throwing", () => { const c=cycle(); (c.objectives[1].prerequisiteIds as unknown[])[0]=null; expect(validateLearningCycle(c).valid).toBe(false); });
 it("rejects duplicate mastery objective records", () => expect(()=>createLearningCycle({id:"cycle-2",ownerId:"owner-1",curriculumId:"math",nodes,mastery:[{objectiveId:"basics",status:"mastered",score:90,confidence:0.9,evidenceCount:3},{objectiveId:"basics",status:"mastered",score:90,confidence:0.9,evidenceCount:3}],now})).toThrow("learning_cycle_mastery_mapping_invalid"));
 it("rejects mastery for an objective outside the curriculum", () => expect(()=>createLearningCycle({id:"cycle-2",ownerId:"owner-1",curriculumId:"math",nodes,mastery:[{objectiveId:"outside",status:"mastered",score:90,confidence:0.9,evidenceCount:3}],now})).toThrow("learning_cycle_mastery_mapping_invalid"));
 it("rejects null completion input with a stable error", () => { const a=beginCycleObjective(startLearningCycle(cycle(),"owner-1","e1",now).cycle,"owner-1","basics","e2",2,now).cycle; expect(()=>completeCycleObjective(a,null as never)).toThrow("learning_cycle_objective_completion_denied"); });
 it("rejects null retry input with a stable error", () => expect(()=>retryCycleObjective(cycle(),null as never)).toThrow("learning_cycle_retry_denied"));
 it("rejects invalid block identifiers without throwing TypeError", () => { const a=startLearningCycle(cycle(),"owner-1","e1",now).cycle; expect(()=>blockCycleObjective(a,"owner-1",null as never,"e2",a.version,now)).toThrow("learning_cycle_objective_not_blockable"); });
 it("does not pre-complete a mastered objective while its prerequisite is incomplete", () => {
   const c=createLearningCycle({id:"cycle-2",ownerId:"owner-1",curriculumId:"math",nodes,mastery:[{objectiveId:"next",status:"mastered",score:95,confidence:0.95,evidenceCount:4,lastObservedAt:now.toISOString()}],now});
   expect(c.objectives[0].status).toBe("ready"); expect(c.objectives[1].status).toBe("locked"); expect(validateLearningCycle(c).valid).toBe(true);
 });
 it("unlocks a previously mastered dependent objective only after its prerequisite is completed", () => {
   const c=createLearningCycle({id:"cycle-2",ownerId:"owner-1",curriculumId:"math",nodes,mastery:[{objectiveId:"next",status:"mastered",score:95,confidence:0.95,evidenceCount:4,lastObservedAt:now.toISOString()}],now});
   const a=startLearningCycle(c,"owner-1","e1",now).cycle;
   const b=beginCycleObjective(a,"owner-1","basics","e2",a.version,now).cycle;
   const d=completeCycleObjective(b,{ownerId:"owner-1",objectiveId:"basics",evidence,eventId:"e3",expectedVersion:b.version,now}).cycle;
   expect(d.objectives[1].status).toBe("ready");
 });
 it("records the evidence count behind a mastery-based pre-completion", () => {
   const c=createLearningCycle({id:"cycle-2",ownerId:"owner-1",curriculumId:"math",nodes:[nodes[0]],mastery:[{objectiveId:"basics",status:"mastered",score:95,confidence:0.95,evidenceCount:4,lastObservedAt:now.toISOString()}],now});
   expect(c.objectives[0].masteryEvidenceCount).toBe(4); expect(validateLearningCycle(c).valid).toBe(true);
 });
 it("rejects a ready objective whose prerequisites are not completed", () => {
   const c=cycle(); c.objectives[1].status="ready"; expect(validateLearningCycle(c).valid).toBe(false);
 });
 it("rejects a locked objective whose prerequisites are already completed", () => {
   const c=cycle(); c.objectives[0].status="completed"; c.objectives[0].masteryEvidenceCount=1; c.objectives[0].completedAt=now.toISOString();
   expect(validateLearningCycle(c).valid).toBe(false);
 });
 it("rejects more than one in-progress objective", () => {
   const c=startLearningCycle(cycle(),"owner-1","e1",now).cycle;
   c.objectives[0].status="in_progress"; c.objectives[0].attempts=1;
   c.objectives[1].status="in_progress"; c.objectives[1].attempts=1;
   expect(validateLearningCycle(c).valid).toBe(false);
 });
 it("rejects objective audit events without an objective identifier", () => {
   const e={id:"e1",cycleId:"cycle-1",ownerId:"owner-1",type:"objective_started" as const,occurredAt:now.toISOString()};
   expect(validateCycleEvent(e,"owner-1")).toBe(false);
 });
 it("rejects lifecycle audit events carrying an objective identifier", () => {
   const e={id:"e1",cycleId:"cycle-1",ownerId:"owner-1",type:"paused" as const,objectiveId:"basics",occurredAt:now.toISOString()};
   expect(validateCycleEvent(e,"owner-1")).toBe(false);
 });
 it("rejects cycle timestamps outside the aggregate update window", () => {
   const c=cycle(); c.startedAt="2026-12-07T00:00:00.000Z"; c.status="active";
   expect(validateLearningCycle(c).valid).toBe(false);
 });
 it("rejects the same evidence identifier being attached to two objectives", () => {
   const c=cycle(); c.objectives[0].status="completed"; c.objectives[0].masteryEvidenceCount=1; c.objectives[0].completedAt=now.toISOString(); c.objectives[0].evidenceIds=["shared"];
   c.objectives[1].status="completed"; c.objectives[1].evidenceIds=["shared"]; c.objectives[1].completedAt=now.toISOString();
   expect(validateLearningCycle(c).valid).toBe(false);
 });
 it("does not throw when malformed objective evidence arrays are validated", () => {
   const c=cycle(); (c.objectives[0] as unknown as {evidenceIds: unknown}).evidenceIds=null;
   expect(()=>validateLearningCycle(c)).not.toThrow(); expect(validateLearningCycle(c).valid).toBe(false);
 });
 it("does not throw when a completed objective has a malformed identifier", () => {
   const c=cycle(); (c.objectives[0] as unknown as {objectiveId: unknown}).objectiveId=null; c.objectives[0].status="completed"; c.objectives[0].masteryEvidenceCount=1; c.objectives[0].completedAt=now.toISOString();
   expect(()=>validateLearningCycle(c)).not.toThrow(); expect(validateLearningCycle(c).valid).toBe(false);
 });

 it("validates owner-scoped command envelopes", () => {
   const command={ownerId:"owner-1",cycleId:"cycle-1",eventId:"e2",expectedVersion:2,type:"objective_started" as const,occurredAt:now.toISOString(),objectiveId:"basics"};
   expect(validateCycleCommandEnvelope(command,"owner-1")).toBe(true); expect(validateCycleCommandEnvelope(command,"other")).toBe(false);
 });
 it("rejects command envelopes with missing objective identifiers", () => {
   const command={ownerId:"owner-1",cycleId:"cycle-1",eventId:"e2",expectedVersion:2,type:"objective_started" as const,occurredAt:now.toISOString()};
   expect(validateCycleCommandEnvelope(command,"owner-1")).toBe(false);
 });
 it("allows a command only when owner, aggregate and version match", () => {
   const a=startLearningCycle(cycle(),"owner-1","e1",now).cycle;
   expect(canApplyCycleCommand(a,{ownerId:"owner-1",cycleId:"cycle-1",eventId:"e2",expectedVersion:a.version,type:"paused",occurredAt:now.toISOString()},"owner-1").accepted).toBe(true);
 });
 it("rejects stale command versions without mutating the cycle", () => {
   const a=startLearningCycle(cycle(),"owner-1","e1",now).cycle;
   expect(canApplyCycleCommand(a,{ownerId:"owner-1",cycleId:"cycle-1",eventId:"e2",expectedVersion:1,type:"paused",occurredAt:now.toISOString()},"owner-1").reason).toBe("version_conflict");
   expect(a.version).toBe(2);
 });
 it("rejects commands for objectives outside the cycle", () => {
   const a=startLearningCycle(cycle(),"owner-1","e1",now).cycle;
   expect(canApplyCycleCommand(a,{ownerId:"owner-1",cycleId:"cycle-1",eventId:"e2",expectedVersion:a.version,type:"objective_started",objectiveId:"outside",occurredAt:now.toISOString()},"owner-1").reason).toBe("objective_not_in_cycle");
 });
 it("builds a stable owner-scoped event idempotency key", () => {
   expect(cycleEventIdempotencyKey("Owner-1","Cycle-1","Event-1")).toBe("cycle-event:owner-1:cycle-1:event-1");
 });
 it("rejects invalid event idempotency identities", () => expect(()=>cycleEventIdempotencyKey("owner-1","bad id","e1")).toThrow("learning_cycle_idempotency_identity_invalid"));
 it("validates chronological event batches", () => {
   const a=startLearningCycle(cycle(),"owner-1","e1",now);
   expect(validateCycleEventBatch([a.event],a.cycle).valid).toBe(true);
 });
 it("rejects duplicate IDs in an event batch", () => {
   const a=startLearningCycle(cycle(),"owner-1","e1",now);
   expect(validateCycleEventBatch([a.event,a.event],a.cycle).reasons).toContain("learning_cycle_event_batch_duplicate_id");
 });
 it("rejects event batches larger than the configured bound", () => {
   const a=startLearningCycle(cycle(),"owner-1","e1",now);
   expect(validateCycleEventBatch([a.event,a.event],a.cycle,1).valid).toBe(false);
 });
 it("builds an owner-scoped progress checkpoint", () => {
   const a=startLearningCycle(cycle(),"owner-1","e1",now).cycle;
   expect(buildCycleCheckpoint(a,"owner-1")).toMatchObject({cycleId:"cycle-1",version:2,status:"active",total:2,ready:1,nextObjectiveId:"basics"});
 });
 it("rejects checkpoint reads from another owner", () => expect(()=>buildCycleCheckpoint(cycle(),"other")).toThrow("learning_cycle_owner_mismatch"));
 it("does not throw for numeric malformed objective identifiers", () => {
   const c=cycle(); (c.objectives[0] as unknown as {objectiveId: unknown}).objectiveId=42;
   expect(()=>validateLearningCycle(c)).not.toThrow(); expect(validateLearningCycle(c).valid).toBe(false);
 });

 it("rejects a pause command while the cycle is still planned", () => {
   const c=cycle();
   expect(canApplyCycleCommand(c,{ownerId:"owner-1",cycleId:"cycle-1",eventId:"e1",expectedVersion:1,type:"paused",occurredAt:now.toISOString()},"owner-1").reason).toBe("command_transition_not_allowed");
 });
 it("rejects a start command for an already active cycle", () => {
   const c=startLearningCycle(cycle(),"owner-1","e1",now).cycle;
   expect(canApplyCycleCommand(c,{ownerId:"owner-1",cycleId:"cycle-1",eventId:"e2",expectedVersion:c.version,type:"started",occurredAt:now.toISOString()},"owner-1").reason).toBe("command_transition_not_allowed");
 });
 it("rejects an objective command while the cycle is paused", () => {
   const c=pauseLearningCycle(startLearningCycle(cycle(),"owner-1","e1",now).cycle,"owner-1","e2",now).cycle;
   expect(canApplyCycleCommand(c,{ownerId:"owner-1",cycleId:"cycle-1",eventId:"e3",expectedVersion:c.version,type:"objective_started",objectiveId:"basics",occurredAt:now.toISOString()},"owner-1").reason).toBe("command_transition_not_allowed");
 });

 it("accepts completion events that identify the final completed objective", () => {
   const e={id:"e1",cycleId:"cycle-1",ownerId:"owner-1",type:"completed" as const,objectiveId:"basics",occurredAt:now.toISOString()};
   expect(validateCycleEvent(e,"owner-1")).toBe(true);
 });

 it("clears the in-progress state when cancelling an active cycle", () => {
   const a=beginCycleObjective(startLearningCycle(cycle(),"owner-1","e1",now).cycle,"owner-1","basics","e2",2,now).cycle;
   const cancelled=cancelLearningCycle(a,"owner-1","e3",a.version,now).cycle;
   expect(cancelled.status).toBe("cancelled"); expect(cancelled.objectives[0].status).toBe("ready");
   expect(validateLearningCycle(cancelled).valid).toBe(true);
 });

});
