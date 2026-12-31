import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryTurn } from "@t3tools/contracts/factory";
import { describe, expect, it } from "vite-plus/test";

import { buildTaskAgentGraph } from "./factoryAgentGraph.ts";

const environmentId = EnvironmentId.make("machine");
const other = EnvironmentId.make("other");

function turn(turnSeq: number, role: FactoryTurn["role"], patch: Partial<FactoryTurn> = {}) {
  return {
    id: `turn-${turnSeq}`,
    taskId: "task-101",
    turnSeq,
    role,
    brief: null,
    threadId: ThreadId.make(`chat-${turnSeq}`),
    environmentId: null,
    threadBookmarkMsgId: null,
    reuseThread: false,
    state: "ended",
    ending: "handoff",
    triggeredBy: null,
    startedAt: null,
    endedAt: null,
    ...patch,
  } satisfies FactoryTurn;
}
const task = { id: "task-101", title: "Retry failed webhooks" };
const edges = (graph: ReturnType<typeof buildTaskAgentGraph>) =>
  graph.edges.map(({ from, to, kind, live }) => [from, to, kind, live]);

describe("buildTaskAgentGraph", () => {
  it("chains the turns, hangs sub-agents off the live one and says what waits on either side", () => {
    const graph = buildTaskAgentGraph({
      task: {
        ...task,
        state: "running",
        turns: [
          turn(3, "review", { state: "queued", ending: null, threadId: null }),
          turn(2, "repair", { state: "active", ending: null, environmentId: other }),
          turn(1, "plan"),
        ],
      },
      environmentId,
      upstream: [{ id: "task-90", title: "Add the table", live: true }],
      downstream: [{ id: "task-120", title: "Show attempts", live: false }],
      subagents: [
        { threadId: ThreadId.make("sub"), title: "Write tests", status: "running", model: null },
      ],
    });
    expect(edges(graph)).toEqual([
      ["upstream:task-90", "turn:turn-1", "waits_on", true],
      ["turn:turn-1", "turn:turn-2", "next", true],
      ["turn:turn-2", "turn:turn-3", "next", false],
      ["turn:turn-2", "agent:sub", "delegated", true],
      ["turn:turn-2", "downstream:task-120", "unlocks", false],
    ]);
    expect(graph.current).toMatchObject({ title: "Fixing", role: "Turn 2", stateLabel: "Live" });
    // A turn with no machine of its own runs on the task's; a sub-agent runs beside its turn.
    expect(graph.earlier[0]?.thread).toEqual({ environmentId, threadId: "chat-1" });
    expect(graph.agents[0]?.thread).toEqual({ environmentId: other, threadId: "sub" });
    expect(graph.queued[0]).toMatchObject({ stateLabel: "Up next", thread: null });
  });

  it("marks the turn that stopped on a person, and the release that stopped on its own", () => {
    const turns = [turn(1, "execute", { ending: "needs_human" })];
    const stopped = (pauseKind: "mess_report" | "plan_approval") =>
      buildTaskAgentGraph({
        task: { ...task, state: "waiting_human", pauseKind, turns },
        environmentId,
      }).current;
    expect(stopped("mess_report")).toMatchObject({ state: "critical", stateLabel: "Needs you" });
    expect(stopped("plan_approval")).toMatchObject({ state: "attention" });

    const paused = buildTaskAgentGraph({
      task: {
        ...task,
        state: "waiting_release",
        turns,
        delivery: { phase: "release_paused", prNumber: 12, prUrl: "https://example.org/pull/12" },
      },
      environmentId,
    });
    expect(paused.delivery).toMatchObject({
      role: "PR #12",
      state: "attention",
      url: "https://example.org/pull/12",
    });
    expect(paused.current.state).toBe("done");
  });

  it("keeps a node to open when the board names only the agent, or no turn at all", () => {
    const agent = {
      turnId: "turn-7",
      turnSeq: 7,
      role: "review" as const,
      threadId: ThreadId.make("chat-7"),
      environmentId: null,
    };
    const running = buildTaskAgentGraph({
      task: { ...task, state: "running", activeAgent: agent },
      environmentId,
    });
    expect(running.current).toMatchObject({ title: "Reviewing", thread: { threadId: "chat-7" } });
    const idle = buildTaskAgentGraph({ task: { ...task, state: "ready" }, environmentId });
    expect(idle.current).toMatchObject({ kind: "task", thread: null, stateLabel: "No turns yet" });
    expect(idle.edges).toEqual([]);
  });

  it("hides review turns when includeReviews is false while exposing reviewTurnCount and isReview badges", () => {
    const turns = [
      turn(1, "execute", { ending: "ship" }),
      turn(2, "review", { ending: "repair" }),
      turn(3, "repair", { ending: "ship" }),
      turn(4, "review", { state: "active", ending: null }),
    ];
    const hidden = buildTaskAgentGraph({
      task: { ...task, state: "running", turns },
      environmentId,
      includeReviews: false,
    });
    expect(hidden.reviewTurnCount).toBe(2);
    expect(hidden.earlier.map((n) => n.role)).toEqual(["Turn 1"]);
    expect(hidden.current).toMatchObject({ role: "Turn 3", title: "Fix" });
    expect(hidden.current.isReview).toBeUndefined();

    const shown = buildTaskAgentGraph({
      task: { ...task, state: "running", turns },
      environmentId,
      includeReviews: true,
    });
    expect(shown.reviewTurnCount).toBe(2);
    expect(shown.earlier.map((n) => n.role)).toEqual(["Turn 1", "Turn 2", "Turn 3"]);
    expect(shown.earlier[1]?.isReview).toBe(true);
    expect(shown.current).toMatchObject({ role: "Turn 4", isReview: true });
  });

  it("keeps sub-agents attached to their work turn and host when an expanded review runs elsewhere", () => {
    const turns = [
      turn(1, "execute", { ending: "ship", environmentId }),
      turn(2, "review", { state: "active", ending: null, environmentId: other }),
    ];
    const shown = buildTaskAgentGraph({
      task: { ...task, state: "running", turns },
      environmentId,
      includeReviews: true,
      subagents: [
        { threadId: ThreadId.make("sub-a"), title: "Worker A", status: "running", model: null },
      ],
    });
    expect(shown.current).toMatchObject({ role: "Turn 2", isReview: true });
    expect(shown.agents[0]?.thread).toEqual({ environmentId, threadId: ThreadId.make("sub-a") });
    expect(edges(shown)).toContainEqual(["turn:turn-1", "agent:sub-a", "delegated", true]);
  });

  it("attaches work chat lineage (new, continued, revived) to graph turn nodes", () => {
    const turns = [
      turn(1, "execute", { threadId: ThreadId.make("chat-1"), ending: "ship" }),
      turn(2, "review", { threadId: ThreadId.make("chat-rev"), ending: "repair" }),
      turn(3, "repair", { threadId: ThreadId.make("chat-2"), ending: "ship" }),
      turn(4, "rollout", { threadId: ThreadId.make("chat-1"), state: "active", ending: null }),
    ];
    const graph = buildTaskAgentGraph({
      task: { ...task, state: "running", turns },
      environmentId,
      includeReviews: true,
    });
    expect(graph.earlier[0]?.chat).toMatchObject({ chatNumber: 1, transition: "initial" });
    expect(graph.earlier[1]?.chat).toBeUndefined();
    expect(graph.earlier[2]?.chat).toMatchObject({
      chatNumber: 2,
      transition: "new",
      groupLabel: "Chat 2 · New chat",
    });
    expect(graph.current.chat).toMatchObject({
      chatNumber: 1,
      transition: "revived",
      groupLabel: "Chat 1 · Revived",
    });
  });
});
