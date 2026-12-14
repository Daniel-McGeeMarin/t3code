import { describe, expect, it } from "vite-plus/test";

import { buildPrContentPrompt, buildThreadTitlePrompt } from "./textGenerationPrompts.ts";
import { normalizeCliError } from "./textGenerationUtils.ts";

describe("normalizeCliError", () => {
  it("does not expose CLI failure details in the public error message", () => {
    const result = normalizeCliError(
      "codex",
      "generateCommitMessage",
      new Error("request failed with access_token=secret-token"),
      "Failed to generate a commit message",
    );

    expect(result.detail).toBe("Failed to generate a commit message");
    expect(result.message).not.toContain("secret-token");
  });
});

describe("buildPrContentPrompt", () => {
  const change = {
    baseBranch: "main",
    headBranch: "feature/subtract",
    commitSummary: "Add subtract helper",
    diffSummary: "math.ts | 4 ++++",
    diffPatch: "+export function subtract(a: number, b: number) {",
  };
  const requiredHeadings =
    "body must be markdown and include headings '## Summary' and '## Testing'";

  it("lets custom instructions replace the default body format", () => {
    const { prompt } = buildPrContentPrompt({
      ...change,
      policy: {
        kind: "custom",
        inferRepositoryConventions: false,
        changeRequestInstructions:
          "Always leave the PR/MR description completely empty. Do not include headings, summaries, testing notes, or attribution.",
      },
    });
    expect(prompt).toContain("Always leave the PR/MR description completely empty.");
    expect(prompt).not.toContain(requiredHeadings);
  });
});

it("differentiates sibling landmarks on both title passes while preserving custom style", () => {
  const input = {
    message: "The cache misses are fixed. Investigate lint.",
    existingSiblingTitles: ["Acme cache", "guest v2 split"],
  };
  for (const previousTitle of [undefined, "Incident responder"]) {
    const { prompt } = buildThreadTitlePrompt({ ...input, previousTitle });
    expect(prompt).toContain("24 characters");
    expect(prompt).toContain(JSON.stringify(input.existingSiblingTitles));
    expect(prompt).toContain("distinct");
  }
  const { prompt } = buildThreadTitlePrompt({ ...input, instructions: "Use a sentence." });
  expect(prompt).toContain("Use a sentence.");
  expect(prompt).not.toContain("24 characters");
});
