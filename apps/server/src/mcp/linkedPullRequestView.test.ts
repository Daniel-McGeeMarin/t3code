import { expect, it } from "@effect/vitest";
import { linkedPullRequestForView } from "./linkedPullRequestView.ts";

it("falls back to the branch pull request when the explicit link is absent", () => {
  const pr = {
    projectId: "project-1" as never,
    repository: "org/repo",
    number: 1,
    url: "https://github.com/org/repo/pull/1",
  };
  expect(linkedPullRequestForView({ linkedPullRequest: null, branchPullRequest: pr })).toEqual(pr);
});

it("prefers an explicit link over compatibility fallbacks", () => {
  const explicit = {
    projectId: "project-1" as never,
    repository: "org/repo",
    number: 2,
    url: "https://github.com/org/repo/pull/2",
  };
  const branch = {
    projectId: "project-1" as never,
    repository: "org/repo",
    number: 1,
    url: "https://github.com/org/repo/pull/1",
  };
  expect(
    linkedPullRequestForView({ linkedPullRequest: explicit, branchPullRequest: branch }),
  ).toEqual(explicit);
});
