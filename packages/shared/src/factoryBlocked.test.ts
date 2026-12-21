import { describe, expect, it } from "vite-plus/test";
import { isUnexpectedlyBlockedTask } from "./factoryBlocked.ts";

const plan = {
  state: "waiting_human",
  autonomy: "human",
  autoStart: true,
  starterTurn: "plan",
  turns: [{ role: "plan", turnSeq: 2 }],
};

describe("Factory Blocked inbox", () => {
  it("reserves the inbox for unexpected human waits outside the lineup", () => {
    const automatic = { ...plan, autonomy: "auto" };
    expect(isUnexpectedlyBlockedTask(automatic)).toBe(true);
    expect(isUnexpectedlyBlockedTask(plan)).toBe(false);
    expect(isUnexpectedlyBlockedTask({ ...plan, autonomy: "unclassified" })).toBe(false);
    expect(isUnexpectedlyBlockedTask({ ...automatic, inLineup: true })).toBe(false);
    for (const state of [
      "unstarted",
      "ready",
      "running",
      "sleeping",
      "waiting_release",
      "done",
      "parked",
      "trashed",
    ]) {
      expect(isUnexpectedlyBlockedTask({ ...automatic, state, blocksDownstream: true })).toBe(
        false,
      );
    }
  });

  it("counts open dependents even for a human plan", () => {
    expect(isUnexpectedlyBlockedTask({ ...plan, blockingDownstreamCount: 0 })).toBe(false);
    expect(isUnexpectedlyBlockedTask({ ...plan, blockingDownstreamCount: 1 })).toBe(true);
    expect(isUnexpectedlyBlockedTask({ ...plan, blocksDownstream: true })).toBe(true);
  });

  it.each(["execute", "repair", "rollout", "review", "emergency"])(
    "remembers %s work even after replanning",
    (role) => {
      expect(
        isUnexpectedlyBlockedTask({ ...plan, turns: [...plan.turns, { role, turnSeq: 1 }] }),
      ).toBe(true);
      expect(isUnexpectedlyBlockedTask({ ...plan, activeAgent: { role, turnSeq: 3 } })).toBe(true);
    },
  );

  it("uses stage and phase only when turn evidence is missing", () => {
    for (const fallback of [
      { stage: "review" },
      { stage: "shipping" },
      { phase: "ready_for_review" },
      { phase: "proving" },
    ]) {
      expect(isUnexpectedlyBlockedTask({ ...plan, ...fallback, turns: [] })).toBe(true);
      expect(isUnexpectedlyBlockedTask({ ...plan, ...fallback })).toBe(false);
    }
    expect(isUnexpectedlyBlockedTask({ ...plan, turns: [], stage: "plan", phase: "working" })).toBe(
      false,
    );
    expect(
      isUnexpectedlyBlockedTask({ ...plan, activeAgent: { role: "execute", turnSeq: 1 } }),
    ).toBe(false);
  });

  it("recognizes emergencies and delivery attempts without an execution turn", () => {
    for (const evidence of [
      { isEmergency: true },
      { prUrl: "https://example.com/pr/3" },
      { prNumber: 3 },
      { deliveryIntentId: "attempt" },
      { mergedSha: "abc" },
      ...[
        "intent",
        "pr_verified",
        "enqueue_pending",
        "enqueued",
        "merged",
        "evicted",
        "superseded",
      ].map((deliveryStage) => ({ deliveryStage })),
    ]) {
      expect(isUnexpectedlyBlockedTask({ ...plan, ...evidence })).toBe(true);
      expect(isUnexpectedlyBlockedTask({ ...plan, ...evidence, inLineup: true })).toBe(false);
    }
    expect(
      isUnexpectedlyBlockedTask({
        ...plan,
        prUrl: " ",
        prNumber: 0,
        deliveryStage: null,
        deliveryIntentId: "",
        mergedSha: " ",
      }),
    ).toBe(false);
  });
});
