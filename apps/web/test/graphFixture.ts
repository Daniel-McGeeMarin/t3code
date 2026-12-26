import type {
  FactoryGraphNode,
  FactoryGraphResponse,
  FactoryOpsStrip,
  FocusIncident,
  FactoryGraphAction,
} from "@t3tools/contracts/factory";
import { ENVIRONMENT_ID as environmentId } from "./fakeEnvironment";
import { data, choice, focusTime, threads } from "./focusFixture";

export function graphTask(
  id: string,
  title: string,
  props: Partial<FactoryGraphNode> = {},
): FactoryGraphNode {
  return {
    id,
    title,
    kind: "task",
    domain: "factory",
    mode: "ship",
    icon: null,
    priority: "p0",
    effectivePriority: "p0",
    status: "ready",
    triageState: "placed",
    activeSlot: null,
    unlocksIds: [],
    unlocksCount: 0,
    blockedBy: [],
    parentId: null,
    project: "render",
    description: "",
    acceptance: null,
    starterPrompt: null,
    contextPacket: null,
    reportSummary: null,
    reportRef: null,
    proposedPrereqs: [],
    execution: null,
    threadId: null,
    environmentId: null,
    threadStatus: null,
    doneAt: null,
    deadlineAt: null,
    updatedAt: focusTime,
    revision: 3,
    ...props,
  };
}
function incident(id: string, state: string, title: string, thread: number): FocusIncident {
  return {
    id,
    generation: id,
    title,
    customerName: id === "queue" ? "Northwind" : "Acme",
    state,
    threadId: threads[thread]!.id,
    environmentId,
    whatBroke: title,
    startedAt: focusTime,
    closedAt: null,
    mitigations: [],
    evidenceRev: 1,
  };
}
function reviewBoard(): FactoryOpsStrip {
  const board = data();
  return {
    ...board,
    needsYou: [{ ...choice, incidentId: null }],
    incidents: [
      incident("sync", "ESCALATED", "Sync conflict", 3),
      incident("queue", "OWNED", "Queue delay", 4),
      {
        ...incident("upload", "FIX_OPEN", "Acme · Artifact uploads", 5),
        hotpatch: {
          active: true,
          summary: "Rerouted uploads",
          confidence: "Verified",
          expiresAt: "2026-12-14T14:23:00.000Z",
          wave2TodoId: "rollout",
        },
        impact: "**Two uploads** delayed. Retries succeeded.",
      },
    ],
    taskLinks: [{ nodeId: "rollout", mode: "ship", phase: "working", threadId: threads[0]!.id }],
    activeSlots: {
      cap: 4,
      used: 2,
      items: [
        {
          id: "window",
          environmentId,
          threadId: threads[1]!.id,
          source: "checkin",
          title: threads[1]!.title,
          lane: "now",
          activeSlot: 1,
          deadlineAt: null,
        },
        {
          id: "profile",
          environmentId,
          threadId: threads[2]!.id,
          source: "checkin",
          title: threads[2]!.title,
          lane: "now",
          activeSlot: 2,
          deadlineAt: null,
        },
        board.activeSlots.items.at(-1)!,
      ],
    },
    reviews: [
      {
        threadId: threads[6]!.id,
        runId: threads[6]!.runs[0]!.id,
        goal: "Send one alert per incident.",
        whatChanged: "### Notifications\n\n- Grouped **duplicate alerts**.\n- Checked `delivery`.",
        verifiedStatus: "All 12 replay cases passed.",
        sharpestRisk: "Offline devices may show an earlier status.",
        safeToClose: true,
      },
    ],
  };
}

const proposal = {
  id: "preflight",
  title: "Check rollback capacity",
  kind: "task",
  priority: "p0",
  icon: null,
  description: "Reserve a worker for rollback.",
  starterPrompt: null,
} as const;
function taskData(): FactoryGraphResponse {
  const board = reviewBoard();
  const previous = {
    status: "done",
    reportRef: "release-checks",
    reportSummary: "Validated the rollout sequence.",
    doneAt: "2026-12-13T16:10:00Z",
  } as const;
  return {
    environmentId,
    updatedAt: focusTime,
    sources: board.sources,
    intakeCount: 2,
    activeSlots: { used: 2, cap: 4 },
    leverageRanking: ["cache", "rollout"],
    completedNodes: [
      graphTask("trace", "Trace collection", {
        ...previous,
        mode: "probe",
        unlocksCount: 2,
        unlocksIds: ["cache", "latency"],
      }),
      graphTask("baseline", "Baseline verified", {
        ...previous,
        kind: "goal",
        doneAt: "2026-12-13T22:49:00Z",
        unlocksCount: 1,
        unlocksIds: ["rollout"],
      }),
      graphTask("storage", "Upload recovery", {
        ...previous,
        kind: "incident",
        doneAt: "2026-12-14T05:36:00Z",
      }),
    ],
    nodes: [
      graphTask("cache", "Shared build cache", {
        kind: "lever",
        description: "Reuse build outputs across clean workspaces.",
        acceptance: "Rebuild twice and compare the output digests.",
        starterPrompt: "Measure cold and warm builds against the same revision.",
        threadId: threads[2]!.id,
        environmentId,
        threadStatus: "running",
        unlocksCount: 4,
        unlocksIds: ["latency", "mobile", "inspect", "perf"],
        activeSlot: 2,
      }),
      graphTask("rollout", "Release controls", {
        landmark: "Release gates",
        kind: "lever",
        description:
          "### Release plan\n\n1. Check both regions with `preflight`.\n2. Confirm rollback capacity.",
        acceptance: "- Prove rollback on a fresh worker.",
        mode: "probe",
        starterPrompt: "Check both regions and record rollback timings.",
        contextPacket: "Start from the verified baseline. Do not change live traffic.",
        reportRef: "gates",
        reportSummary: "Validated both gates.",
        proposedPrereqs: [proposal],
        threadId: threads[0]!.id,
        environmentId,
        threadStatus: "completed",
        unlocksCount: 2,
        unlocksIds: ["launch", "mobile"],
      }),
      graphTask("notes", "Changelog review", {
        description: "Check release notes against the changes that shipped.",
        starterPrompt: "Summarize the latest changes in plain language.",
      }),
      graphTask("latency", "Faster feedback", {
        kind: "goal",
        description: "Reduce the time from a push to a full test result.",
        blockedBy: ["cache"],
        unlocksCount: 1,
        unlocksIds: ["inspect"],
      }),
      graphTask("mobile", "Mobile readiness", {
        kind: "goal",
        description: "Run a clean install and smoke test on both platforms.",
        blockedBy: ["cache", "rollout"],
      }),
      graphTask("launch", "Staged rollout", {
        kind: "goal",
        description: "Open the next cohort once the safety checks pass.",
        blockedBy: ["rollout"],
      }),
      graphTask("inspect", "Queue analysis", {
        priority: "p1",
        effectivePriority: "p1",
        mode: "probe",
        description: "Find the longest wait on the critical path.",
        starterPrompt: "Compare queue time with total run time.",
        threadId: threads[1]!.id,
        environmentId,
        threadStatus: "proving",
        activeSlot: 1,
        unlocksIds: ["perf"],
        unlocksCount: 1,
      }),
      graphTask("coverage", "Recovery drills", {
        priority: "p1",
        effectivePriority: "p1",
        description: "Rehearse a failover with the on-call team.",
        mode: "probe",
        contextPacket: "Walk through a planned failover.",
      }),
      graphTask("perf", "Capacity forecast", {
        priority: "p2",
        effectivePriority: "p2",
        mode: "probe",
        description: "Model demand for the next two release cycles.",
        blockedBy: ["inspect"],
      }),
      graphTask("docs", "Operator guide", {
        priority: "p2",
        effectivePriority: "p2",
        description: "Document the steps for a safe cutover.",
      }),
      graphTask("archive", "Archive migration", {
        priority: "p2",
        effectivePriority: "p2",
        description: "Move older artifacts into cold storage.",
        triageState: "parked",
      }),
      graphTask("intake1", "Review retention policy", { triageState: "intake" }),
      graphTask("intake2", "Investigate rendering cost", { triageState: "intake" }),
    ],
    edges: [
      ["trace", "cache"],
      ["baseline", "rollout"],
      ["cache", "latency"],
      ["cache", "mobile"],
      ["rollout", "mobile"],
      ["rollout", "launch"],
      ["latency", "inspect"],
      ["inspect", "perf"],
    ].map(([from, to]) => ({ from: from!, to: to!, kind: "blocks" })),
  };
}

export function graphApi() {
  const state = { board: reviewBoard(), graph: taskData(), actions: [] as FactoryGraphAction[] };
  return {
    state,
    focusApi: async (request: Request) => {
      const url = new URL(request.url);
      const path = url.pathname;
      if (path.endsWith("/graph/action")) {
        const action = (await request.json()) as FactoryGraphAction;
        state.actions.push(action);
        if ("generation" in action)
          return Response.json({
            environmentId,
            nodeId: null,
            ...(action.action === "incident_chat" ? { threadId: threads[2]!.id } : {}),
          });
        if (action.action === "triage")
          return Response.json({ environmentId, nodeId: null, runId: "triage-1" });
        if ("taskId" in action) {
          // The Factory answers both by task id: who runs it, and the question it stopped on.
          const change: Partial<FactoryGraphNode> =
            action.action === "set_autonomy"
              ? { autonomy: action.autonomy, mode: action.autonomy === "auto" ? "ship" : "probe" }
              : { state: "running", humanQuestion: null, humanOptions: [], escalated: false };
          state.graph = {
            ...state.graph,
            nodes: state.graph.nodes.map((n) =>
              n.id === action.taskId ? { ...n, ...change, revision: Number(n.revision) + 1 } : n,
            ),
          };
          return Response.json({ environmentId, nodeId: action.taskId });
        }
        if ("title" in action) {
          const created = graphTask("new", action.title, {
            description: action.description ?? "",
            ...(action.domain ? { domain: action.domain } : {}),
          });
          state.graph = { ...state.graph, nodes: [created, ...state.graph.nodes] };
          return Response.json({ environmentId, nodeId: "new" });
        }
        if (action.action === "discuss")
          return Response.json({ environmentId, nodeId: action.nodeId, threadId: threads[2]!.id });
        if (action.action === "priority")
          state.graph = {
            ...state.graph,
            nodes: state.graph.nodes.map((n) =>
              n.id === action.nodeId
                ? {
                    ...n,
                    priority: action.priority,
                    effectivePriority: action.priority,
                    revision: Number(n.revision) + 1,
                  }
                : n,
            ),
          };
        if (action.action === "set_lineup") {
          const prev = state.board.factoryBoard;
          state.board = {
            ...state.board,
            factoryBoard: {
              needsYou: prev?.needsYou ?? [],
              running: prev?.running ?? [],
              lineup: action.after,
              ...(action.queuePinnedAfter !== undefined
                ? { queuePinned: action.queuePinnedAfter }
                : prev?.queuePinned !== undefined
                  ? { queuePinned: prev.queuePinned }
                  : {}),
              ...(action.size !== undefined
                ? { lineupSize: action.size }
                : prev?.lineupSize !== undefined
                  ? { lineupSize: prev.lineupSize }
                  : {}),
            },
          };
          return Response.json({ environmentId, nodeId: null });
        }
        if (action.action === "send_to_parent")
          return Response.json({ environmentId, nodeId: action.nodeId, threadId: threads[0]!.id });
        if (action.action === "start")
          return Response.json({
            environmentId,
            nodeId: action.nodeId,
            threadId: threads[2]!.id,
            ...(action.starterPrompt ? {} : { draft: "Walk through a planned failover." }),
          });
        if (action.action === "accept_prereqs")
          state.graph = {
            ...state.graph,
            nodes: [
              graphTask(proposal.id, proposal.title),
              ...state.graph.nodes.map((n) =>
                n.id === action.nodeId ? { ...n, proposedPrereqs: [] } : n,
              ),
            ],
            edges: [...state.graph.edges, { kind: "blocks", from: proposal.id, to: action.nodeId }],
          };
        return Response.json({
          environmentId,
          nodeId: "nodeId" in action ? action.nodeId : "taskId" in action ? action.taskId : null,
        });
      }
      if (path.endsWith("/graph/report"))
        return Response.json({
          environmentId,
          nodeId: url.searchParams.get("nodeId"),
          tier: "5m",
          source: "checkin",
          summary:
            "Both regions passed the **release gates**. Rollback capacity still needs proof.",
          body: "### Gate checks\n\n- Both `health` checks passed.\n- Rollback took **38 seconds** on the test worker.\n\n| Region | Status |\n| --- | --- |\n| East | Passed |\n| West | Passed |\n\n[Review the checklist](https://example.org/checklist)",
          verifiedStatus: "2 of 2 regions passed",
          safeToClose: false,
        });
      return Response.json(path.endsWith("/graph") ? state.graph : state.board);
    },
  };
}
