import { describe, expect, it } from "vitest";
import {
  buildUntrustedSkillEnvelope,
  evaluateUpstreamActivation,
  getUpstreamProject,
  listUpstreamProjects,
} from "./upstream-integrations";

const allEvidence = {
  ownerApproved: true, licenseReviewed: true, securityReviewed: true,
  adapterImplemented: true, testsPassed: true, identityVerified: true,
  sandboxVerified: true, reviewDigestBound: true, skillPolicyWrapped: true,
};

describe("upstream integration registry", () => {
  it("registers exactly the five pinned upstream projects", () => {
    expect(listUpstreamProjects().map((project) => project.id)).toEqual([
      "orca", "t3code", "superpowers", "anthropic_skills", "plannotator",
    ]);
  });
  it("keeps every imported integration disabled by default", () => {
    expect(listUpstreamProjects().every((project) => project.defaultEnabled === false)).toBe(true);
  });
  it("returns defensive project copies", () => {
    const project = getUpstreamProject("orca");
    project.name = "mutated";
    expect(getUpstreamProject("orca").name).toBe("Orca");
  });
  it("fails closed when any required activation evidence is missing", () => {
    const result = evaluateUpstreamActivation("orca", { ...allEvidence, sandboxVerified: false });
    expect(result.ready).toBe(false);
    expect(result.blockers).toContain("upstream_gate_sandboxVerified");
  });
  it("uses project-specific activation gates", () => {
    expect(evaluateUpstreamActivation("plannotator", { ...allEvidence, reviewDigestBound: false }).ready).toBe(false);
    expect(evaluateUpstreamActivation("superpowers", { ...allEvidence, reviewDigestBound: false }).ready).toBe(true);
  });
  it("wraps imported skill text as untrusted and grants no tools", () => {
    const envelope = buildUntrustedSkillEnvelope({
      skillId: "tdd-workflow", sourceRepository: "https://github.com/obra/superpowers",
      sourceCommit: "22f0b463e7a5e579904dd6211a520321035526f7", license: "MIT",
      content: "Run tests before implementation.",
    });
    expect(envelope.trust).toBe("untrusted");
    expect(envelope.allowedTools).toEqual([]);
    expect(envelope.provenance.commit).toBe("22f0b463e7a5e579904dd6211a520321035526f7");
  });
  it("rejects unknown licenses and oversized skill content", () => {
    const base = {
      skillId: "tdd-workflow", sourceRepository: "https://github.com/obra/superpowers",
      sourceCommit: "22f0b463e7a5e579904dd6211a520321035526f7", content: "instructions",
    };
    expect(() => buildUntrustedSkillEnvelope({ ...base, license: "unknown" })).toThrow("upstream_skill_license_unverified");
    expect(() => buildUntrustedSkillEnvelope({ ...base, license: "MIT", content: "x".repeat(32_001) })).toThrow("upstream_skill_content_invalid");
  });
});
