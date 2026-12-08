import { describe, expect, it } from "vitest";
import { createMasterWorkflowBlueprint } from "./planner.js";
import { assessTask, masterBrainSystemPrompt } from "./task-profile.js";

describe("createMasterWorkflowBlueprint", () => {
  it("keeps simple conversational requests on the direct Master Brain path", () => {
    const result = createMasterWorkflowBlueprint("What is photosynthesis?");
    expect(result.profile.complexity).toBe("low");
    expect(result.specialistTypes).toEqual([]);
    expect(result.plan.tasks.map(task => task.id)).toEqual(["master_brain"]);
  });

  it("fans out a complex English engineering request and adds review", () => {
    const result = createMasterWorkflowBlueprint(
      "Build a complete website with an API, database, authentication, and tests from scratch.",
    );
    expect(result.profile.category).toBe("engineering");
    expect(result.profile.complexity).toBe("high");
    expect(result.specialistTypes.length).toBeGreaterThan(1);
    expect(result.plan.tasks.at(-1)?.id).toBe("reviewer");
    expect(result.plan.tasks.find(task => task.id === "master_brain")?.depends_on)
      .toEqual(result.specialistTypes.map((_, index) => `specialist_${index + 1}`));
  });

  it("recognizes Bengali multi-step work and preserves the same dependency graph guarantees", () => {
    const result = createMasterWorkflowBlueprint("আমার জন্য একটি সম্পূর্ণ ওয়েবসাইট ও ডাটাবেস তৈরি করো, তারপর পরীক্ষা করো।");
    expect(result.profile.category).toBe("engineering");
    expect(result.profile.complexity).toBe("high");
    expect(result.plan.review_required).toBe(true);
    expect(result.plan.tasks.filter(task => task.id.startsWith("specialist_")).every(task => task.depends_on.length === 0)).toBe(true);
  });

  it("does not classify tool identifiers as workflow-planning intent", () => {
    const profile = assessTask(
      'Call memory.save with a project note, then use workflow.handoff to delegate a security check.',
    );
    expect(profile.category).toBe("conversation");
    expect(profile.complexity).toBe("medium");
  });

  it("requires explicit tool use and truthful reporting in the Master Brain prompt", () => {
    const prompt = masterBrainSystemPrompt(assessTask("What is photosynthesis?"));
    expect(prompt).toContain("If the user explicitly requires a declared tool, you MUST invoke it before answering.");
    expect(prompt).toContain("Never claim a memory save, handoff, specialist result, or review happened unless the corresponding tool returned a successful result.");
  });

  it("rejects empty, non-string and oversized prompts", () => {
    expect(() => createMasterWorkflowBlueprint("  ")).toThrow("workflow_prompt_invalid");
    expect(() => createMasterWorkflowBlueprint(null as unknown as string)).toThrow("workflow_prompt_invalid");
    expect(() => createMasterWorkflowBlueprint("x".repeat(20_001))).toThrow("workflow_prompt_invalid");
  });
});
