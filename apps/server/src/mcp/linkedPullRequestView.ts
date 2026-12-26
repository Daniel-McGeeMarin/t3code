import type { ThreadLinkedPullRequest } from "@t3tools/contracts/threadPullRequest";

/** Read-side compatibility for threads written before the explicit link was promoted. */
export function linkedPullRequestForView(input: {
  readonly linkedPullRequest?: ThreadLinkedPullRequest | null | undefined;
  readonly branchPullRequest?: ThreadLinkedPullRequest | null | undefined;
  readonly pullRequests?: readonly unknown[] | null | undefined;
}): ThreadLinkedPullRequest | null {
  if (input.linkedPullRequest) return input.linkedPullRequest;
  if (input.branchPullRequest) return input.branchPullRequest;
  const current = input.pullRequests?.find(
    (value): value is ThreadLinkedPullRequest =>
      typeof value === "object" &&
      value !== null &&
      "projectId" in value &&
      "repository" in value &&
      "number" in value &&
      "url" in value,
  );
  return current ?? null;
}
