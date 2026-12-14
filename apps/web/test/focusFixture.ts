import type { FactoryOpsStrip, FocusItem } from "@t3tools/contracts";
import { ENVIRONMENT_ID as environmentId, threadWithHistory } from "./fakeEnvironment";

export const focusTime = "2026-12-14T10:23:15.000Z";
export const threads = [
  "Review the rollout",
  "Choose a release window",
  "Profile startup time",
  "Tighten mobile spacing",
  "Check the build queue",
  "Review search results",
  "Verify notifications",
  "Collect release notes",
].map((title, index) => ({ ...threadWithHistory("focus-" + index, 1), title }));
export const threadId = threads[0]!.id;
export const choice: FocusItem = {
  environmentId,
  threadId,
  kind: "decision",
  id: "decision-release",
  revision: "review-1",
  title: "Continue the rollout?",
  source: "workflows",
  recommendation: "Hold until both health checks pass.",
  consequenceOfDelay: "The next group stays on the previous version.",
  options: [
    { id: "hold", label: "Hold rollout", requireReason: false, recommended: true },
    { id: "resume", label: "Continue now", requireReason: true, recommended: false },
  ],
  deadlineAt: null,
  incidentId: "release",
};
const incident: FocusItem = {
  ...choice,
  source: "pager",
  kind: "incident",
  title: "Release health",
  id: "release",
  recommendation: "Two checks are still pending.",
  options: [],
};
export const ask: FocusItem = {
  ...choice,
  source: "threads",
  kind: "needs_human",
  threadId: threads[1]!.id,
  id: "window",
  incidentId: null,
  title: threads[1]!.title,
  options: [],
  recommendation: "Which window works for you?",
};
const fresh = { status: "fresh", asOf: "2026-12-14T10:23:00.000Z" } as const;
export const data = (): FactoryOpsStrip => ({
  environmentId,
  updatedAt: fresh.asOf,
  incidents: [],
  needsYou: [choice, incident, ask],
  sources: {
    pager: fresh,
    threads: fresh,
    checkin: fresh,
    outgoing: fresh,
    handoffs: fresh,
    workflows: fresh,
  },
  activeSlots: {
    used: 5,
    cap: 4,
    items: threads.slice(2).map((thread, i) => ({
      id: thread.id,
      title: thread.title,
      source: "checkin",
      environmentId,
      threadId: thread.id,
      lane: i === 5 ? "waiting" : "now",
      deadlineAt: i === 5 ? "2026-12-14T13:13:00.000Z" : null,
    })),
  },
});

export const historicalDecision = {
  id: "L1",
  threadId,
  threadTitle: threads[0]!.title,
  text: "Keep the previous release available",
  evidenceMessageId: null,
  createdAt: fresh.asOf,
};
const node = {
  threadId,
  title: threads[0]!.title,
  relationship: "root",
  depth: 0,
  status: "active",
  settled: false,
  latestCharter: null,
  activeArtifactCount: 0,
  openBlockers: 0,
  updatedAt: fresh.asOf,
};
export const relatedData = (path: string) => {
  if (path.endsWith("decisions"))
    return Response.json([
      historicalDecision,
      {
        ...historicalDecision,
        threadId: threads[2]!.id,
        threadTitle: threads[2]!.title,
        text: "Start with the previous release profile",
        createdAt: "2026-12-13T10:00:00.000Z",
      },
    ]);
  if (path.endsWith("capsule"))
    return Response.json({
      latestCharter: "Release safely",
      charterVersion: 1,
      bindingConstraints: [],
      advisoryItems: [
        {
          ...historicalDecision,
          kind: "decision",
          evidenceTurn: null,
          basis: "human_ratified",
          check: null,
          status: "active",
          supersedes: null,
          revisitIf: null,
        },
      ],
      artifacts: [],
      openLoops: [],
      humanSpineCount: 1,
    });
  if (path.endsWith("lineage"))
    return Response.json({
      roots: [
        {
          ...node,
          children: [
            {
              ...node,
              threadId: threads[1]!.id,
              title: threads[1]!.title,
              relationship: "spinoff",
              depth: 1,
              children: [],
            },
          ],
        },
      ],
      totalThreads: 2,
    });
  return null;
};
