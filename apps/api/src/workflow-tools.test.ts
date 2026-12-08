import { describe, expect, it } from "vitest";
import { availableWorkflowTools, workflowToolPolicy } from "./workflow-tools.js";

describe("workflow tool policy", () => {
  it("defaults reviewers to safe read-only tools", () => {
    expect(availableWorkflowTools({}, "reviewer").map(tool => tool.name)).toEqual(["memory.search"]);
  });

  it("does not expose moderate-risk tools to reviewers even if a manifest asks for them", () => {
    const config = {
      manifest: { id: "reviewer", displayName: "Reviewer", description: "Read-only reviewer", version: "1", capabilities: ["review"], allowedTools: ["memory.search", "memory.save", "workflow.handoff"], availability: "enabled", maxConcurrentTasks: 1 },
      toolPolicy: { allowedTools: ["memory.search", "memory.save", "workflow.handoff"], deniedTools: [], approvalRequiredTools: ["memory.save", "workflow.handoff"], maxRisk: "moderate" },
    };
    expect(availableWorkflowTools(config, "reviewer").map(tool => tool.name)).toEqual(["memory.search"]);
    expect(workflowToolPolicy(config, "reviewer").allowedTools).toContain("memory.save");
  });

  it("returns no tools for malformed or non-allowlisted policies", () => {
    expect(availableWorkflowTools({ toolPolicy: { allowedTools: ["unknown.tool"], maxRisk: "safe" } }, "researcher")).toEqual([]);
  });
});
