import { describe, expect, it } from "vite-plus/test";
import {
  classifyAssistantReplyForFold,
  isMechanicalWaitReply,
  isSubstantiveAssistantReply,
  selectRetainedTurnFoldAssistantIds,
  type TurnFoldReplyEntry,
} from "./turnFoldReplies.ts";

describe("turnFoldReplies semantic protection (Exp 011 & Exp 012)", () => {
  it("retains a [5m] walkthrough even when a later timer runs non-housekeeping tools and emits a 345-char update (Run 20 replay)", () => {
    const walkthrough =
      "**[5m]** Live Progress (Option A + Release Captain Handoff)\n\n" +
      "### 1. How You Set Up This Chat (Dec 6 -> Dec 11)\n" +
      "Here is the full architectural summary of all active workstreams, baselines, and handoffs across the repo.";
    const longCiNote =
      "ci-full passed 100% green on commit 173f22f5f1c8 (run 24918273641); Dev shadow worker task-9021 is still running on host-eu-2 and waiting on the final warm-cache verification step before Release Captain review.";

    const entries: ReadonlyArray<TurnFoldReplyEntry> = [
      { kind: "work", toolName: "run_command" },
      { kind: "assistant", id: "walkthrough-5m", text: walkthrough },
      { kind: "work", toolName: "command_execution" },
      { kind: "work", toolName: "manage_task" },
      { kind: "assistant", id: "terminal-ci-note", text: longCiNote },
    ];

    const retained = selectRetainedTurnFoldAssistantIds(entries);
    expect(retained.has("walkthrough-5m")).toBe(true);
    expect(isSubstantiveAssistantReply(walkthrough)).toBe(true);
    expect(isMechanicalWaitReply(longCiNote)).toBe(true);
  });

  it("retains structured milestone reports while classifying mechanical wait notes cleanly", () => {
    const milestone =
      "### Baseline 1x Suite Passed\n\n- 360/360 jobs green on cold runners\n- p50 improved from 4m 12s to 1m 48s\n- Zero OOM kills observed across 4 hosts";
    const waitNote = "All tests in fix worktree passed 100% green; waiting on Astra R2 review.";
    const ack = "Copy that, standing by for the next signal.";

    expect(classifyAssistantReplyForFold(milestone)).toBe("substantive");
    expect(classifyAssistantReplyForFold(waitNote)).toBe("mechanical_wait");
    expect(classifyAssistantReplyForFold(ack)).toBe("mechanical_wait");
    expect(classifyAssistantReplyForFold(milestone, "commentary")).toBe("mechanical_wait");
  });

  it("retains >= 120-word untagged prose milestone reports across background wakeups", () => {
    const prose = Array.from({ length: 130 }, (_, i) => `finding${i}`).join(" ");
    const entries: ReadonlyArray<TurnFoldReplyEntry> = [
      { kind: "assistant", id: "prose-milestone", text: prose },
      { kind: "work", toolName: "command_execution" },
      { kind: "assistant", id: "wait-tail", text: "Waiting on background build task-42." },
    ];

    const retained = selectRetainedTurnFoldAssistantIds(entries);
    expect(retained.has("prose-milestone")).toBe(true);
    expect(retained.has("wait-tail")).toBe(false);
    expect(isSubstantiveAssistantReply("x".repeat(400000))).toBe(false);
  });
});
