export type UpstreamProjectId = "orca" | "t3code" | "superpowers" | "anthropic_skills" | "plannotator";
export type UpstreamProjectKind = "coding_runtime" | "skill_source" | "review_surface";
export type UpstreamLicenseStatus = "mit_verified" | "apache_per_skill_review" | "mit_or_apache_verified";

export type UpstreamProject = {
  id: UpstreamProjectId;
  name: string;
  repository: string;
  pinnedCommit: string;
  kind: UpstreamProjectKind;
  licenseStatus: UpstreamLicenseStatus;
  defaultEnabled: false;
  trust: "untrusted_external_code" | "untrusted_skill_instructions";
};

const PROJECTS: readonly UpstreamProject[] = [
  { id: "orca", name: "Orca", repository: "https://github.com/stablyai/orca", pinnedCommit: "d4d336803c30c0da8f88013e9d375f490366d5b0", kind: "coding_runtime", licenseStatus: "mit_verified", defaultEnabled: false, trust: "untrusted_external_code" },
  { id: "t3code", name: "T3 Code", repository: "https://github.com/pingdotgg/t3code", pinnedCommit: "a154aa719262b714f65e043f020516cfb3764ef1", kind: "coding_runtime", licenseStatus: "mit_verified", defaultEnabled: false, trust: "untrusted_external_code" },
  { id: "superpowers", name: "Superpowers", repository: "https://github.com/obra/superpowers", pinnedCommit: "22f0b463e7a5e579904dd6211a520321035526f7", kind: "skill_source", licenseStatus: "mit_verified", defaultEnabled: false, trust: "untrusted_skill_instructions" },
  { id: "anthropic_skills", name: "Anthropic Skills", repository: "https://github.com/anthropics/skills", pinnedCommit: "c82f95bc9d46711013adb11f692bcd915f559ce0", kind: "skill_source", licenseStatus: "apache_per_skill_review", defaultEnabled: false, trust: "untrusted_skill_instructions" },
  { id: "plannotator", name: "Plannotator", repository: "https://github.com/backnotprop/plannotator", pinnedCommit: "af36481d617da489f8a6fc898f68dfbc21e54777", kind: "review_surface", licenseStatus: "mit_or_apache_verified", defaultEnabled: false, trust: "untrusted_external_code" },
];

export function listUpstreamProjects(): UpstreamProject[] {
  return PROJECTS.map((project) => ({ ...project }));
}

export function getUpstreamProject(id: UpstreamProjectId): UpstreamProject {
  const project = PROJECTS.find((candidate) => candidate.id === id);
  if (!project) throw new Error("upstream_project_not_found");
  return { ...project };
}

export type UpstreamActivationEvidence = {
  ownerApproved: boolean;
  licenseReviewed: boolean;
  securityReviewed: boolean;
  adapterImplemented: boolean;
  testsPassed: boolean;
  identityVerified: boolean;
  sandboxVerified: boolean;
  reviewDigestBound: boolean;
  skillPolicyWrapped: boolean;
};

const REQUIRED_EVIDENCE: Record<UpstreamProjectId, readonly (keyof UpstreamActivationEvidence)[]> = {
  orca: ["ownerApproved", "licenseReviewed", "securityReviewed", "adapterImplemented", "testsPassed", "identityVerified", "sandboxVerified"],
  t3code: ["ownerApproved", "licenseReviewed", "securityReviewed", "adapterImplemented", "testsPassed", "identityVerified", "sandboxVerified"],
  superpowers: ["ownerApproved", "licenseReviewed", "securityReviewed", "adapterImplemented", "testsPassed", "skillPolicyWrapped"],
  anthropic_skills: ["ownerApproved", "licenseReviewed", "securityReviewed", "adapterImplemented", "testsPassed", "skillPolicyWrapped"],
  plannotator: ["ownerApproved", "licenseReviewed", "securityReviewed", "adapterImplemented", "testsPassed", "identityVerified", "reviewDigestBound"],
};

/** Fail-closed activation gate. Imported projects remain reference-only until every project-specific check is true. */
export function evaluateUpstreamActivation(
  id: UpstreamProjectId,
  evidence: UpstreamActivationEvidence,
): { ready: boolean; blockers: string[] } {
  const blockers = REQUIRED_EVIDENCE[id].filter((key) => evidence?.[key] !== true);
  return { ready: blockers.length === 0, blockers: blockers.map((key) => \`upstream_gate_\${key}\`) };
}

export type UntrustedSkillInput = {
  skillId: string;
  sourceRepository: string;
  sourceCommit: string;
  license: string;
  content: string;
};

/** Wraps imported skill text as untrusted reference material and never grants tools. */
export function buildUntrustedSkillEnvelope(input: UntrustedSkillInput): {
  skillId: string;
  provenance: { repository: string; commit: string; license: string };
  trust: "untrusted";
  allowedTools: [];
  content: string;
} {
  const safe = (value: unknown, max: number) =>
    typeof value === "string" && value.trim().length > 0 && value.length <= max
      && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
  if (!safe(input?.skillId, 100) || !/^[a-z0-9][a-z0-9_-]{1,63}$/i.test(input.skillId)) {
    throw new Error("upstream_skill_id_invalid");
  }
  let source: URL;
  try { source = new URL(input.sourceRepository); } catch { throw new Error("upstream_skill_repository_invalid"); }
  if (source.protocol !== "https:" || source.hostname !== "github.com" || source.username || source.password
    || source.port || source.search || source.hash || source.pathname.split("/").filter(Boolean).length !== 2) {
    throw new Error("upstream_skill_repository_invalid");
  }
  if (!safe(input?.sourceCommit, 40) || !/^[a-f0-9]{40}$/i.test(input.sourceCommit)) {
    throw new Error("upstream_skill_commit_invalid");
  }
  if (!safe(input?.license, 100) || /^(unknown|none|unlicensed)$/i.test(input.license)) {
    throw new Error("upstream_skill_license_unverified");
  }
  if (!safe(input?.content, 32_000)) throw new Error("upstream_skill_content_invalid");
  return {
    skillId: input.skillId,
    provenance: { repository: source.toString().replace(/\/$/, ""), commit: input.sourceCommit, license: input.license },
    trust: "untrusted",
    allowedTools: [],
    content: input.content,
  };
}
