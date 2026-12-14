import type {
  LineageTree,
  LineageTreeNode,
  OpsStripSnapshot,
  RecallLineageGroup,
  RecallResult,
} from "../../lib/factoryApi";

export const NOW_MS = Date.parse("2026-12-14T08:00:00Z");

export const HEALTHY_SNAPSHOT: OpsStripSnapshot = {
  incidents: [],
  mitigationLedger: [],
  handoffs: [],
  vipSignons: [],
  customerHealth: {
    alerts: [],
    healthyCustomers: 6,
    totalCustomers: 6,
    dailySpendUsd: 412,
    dailySpendBudgetUsd: 900,
  },
  needsYou: [],
  activeSlots: {
    used: 2,
    cap: 4,
    incidentUsed: 0,
    incidentCap: 2,
    incidentBorrowed: 0,
    incidentOverflow: 0,
    items: [],
  },
  degradedSources: [],
  updatedAt: "2026-12-14T07:59:30Z",
};

/** One incident held by a hot patch whose permanent fix has not been started. */
export const INCIDENT_SNAPSHOT: OpsStripSnapshot = {
  ...HEALTHY_SNAPSHOT,
  incidents: [
    {
      id: "inc-1",
      title: "Runner pool drained",
      whatBroke: "Jobs queued for 9 minutes with no free host.",
      status: "contained",
      startedAt: "2026-12-14T06:00:00Z",
      wave1Summary: "Raised the pool floor to 12 hosts.",
      wave2ThreadId: null,
    },
  ],
  mitigationLedger: [
    {
      id: "led-1",
      incidentId: "inc-1",
      summary: "Raised the pool floor to 12 hosts.",
      status: "active",
      appliedAt: "2026-12-14T06:02:00Z",
      expiresAt: "2026-12-17T06:02:00Z",
      revertible: true,
      wave2ThreadId: null,
    },
  ],
  needsYou: [
    {
      id: "need-1",
      kind: "decision",
      title: "Ship the pool floor change to prod?",
      recommendation: "Ship it behind the existing flag.",
      consequenceOfDelay: "The hot patch expires in 72 hours.",
      options: [
        { id: "ship", label: "Ship", recommended: true, requireReason: true },
        { id: "hold", label: "Hold", recommended: false },
      ],
      evidence: [{ label: "Queue depth chart", url: "https://example.test/chart", threadId: null }],
      threadId: "thread-fix",
      deadlineAt: "2026-12-14T09:30:00Z",
    },
    {
      id: "need-2",
      kind: "review_budget",
      title: "Review budget paused after 3 rounds",
      recommendation: "Allow one more round.",
      consequenceOfDelay: "The branch stays unmerged.",
      options: [
        { id: "more", label: "One more round", recommended: true },
        { id: "stop", label: "Stop reviewing", recommended: false },
      ],
      evidence: [],
      threadId: null,
      deadlineAt: null,
    },
  ],
  handoffs: [
    {
      id: "hand-1",
      title: "Reply to the onboarding question",
      direction: "from_ben",
      status: "open",
      deadlineAt: "2026-12-14T07:00:00Z",
      unblocks: 2,
      threadId: null,
    },
  ],
  activeSlots: {
    used: 4,
    cap: 4,
    incidentUsed: 1,
    incidentCap: 2,
    incidentBorrowed: 0,
    incidentOverflow: 0,
    items: [
      {
        id: "fix",
        threadId: "thread-fix",
        title: "Pool floor fix",
        lane: "now",
        isIncident: true,
        owner: null,
        deadlineAt: null,
        unblocks: 0,
      },
      {
        id: "wait",
        threadId: "thread-wait",
        title: "Cache migration",
        lane: "waiting",
        isIncident: false,
        owner: "Ben",
        deadlineAt: "2026-12-14T10:00:00Z",
        unblocks: 3,
      },
    ],
  },
};

const node = (
  threadId: string,
  relationship: LineageTreeNode["relationship"],
  depth: number,
  extra: Partial<LineageTreeNode> = {},
): LineageTreeNode => ({
  threadId,
  title: threadId,
  relationship,
  depth,
  status: "idle",
  settled: false,
  latestCharter: null,
  activeArtifactCount: 0,
  openBlockers: 0,
  updatedAt: "2026-12-13T00:00:00Z",
  children: [],
  ...extra,
});

/** An open root with a nested blocking detour and a side quest, beside a settled family. */
export const LINEAGE: LineageTree = {
  totalThreads: 6,
  roots: [
    node("depdisk", "root", 0, {
      children: [
        node("depdisk-detour", "detour", 1, {
          openBlockers: 1,
          children: [node("depdisk-deep", "detour", 2)],
        }),
        node("depdisk-spinoff", "spinoff", 1, { settled: true }),
      ],
    }),
    node("old-root", "root", 0, {
      settled: true,
      children: [node("old-fork", "fork", 1, { settled: true })],
    }),
  ],
};

const hit = (threadId: string, turn: number | null, snippet: string) => ({
  threadId,
  threadTitle: threadId,
  entryId: `${threadId}-entry`,
  kind: "decision",
  snippet,
  date: "2026-12-10",
  messageId: null,
  turn,
});

const depdiskGroup: RecallLineageGroup = {
  rootThreadId: "depdisk",
  rootTitle: "depdisk",
  latestStatus: "active",
  authorityScore: 0.9,
  topHit: hit("depdisk-detour", 12, "Keep the dependency disk as an overlay snapshot."),
  matchingNodes: [
    {
      ...hit("depdisk-detour", 12, "Keep the dependency disk as an overlay snapshot."),
      relationship: "detour",
      settled: true,
    },
    {
      ...hit("depdisk", 3, "Start with a per-repo depdisk."),
      relationship: "root",
      settled: false,
    },
    {
      ...hit("depdisk-spinoff", null, "Rejected: shared depdisk across tenants."),
      relationship: "spinoff",
      settled: true,
    },
  ],
};

/** Two families; the server named the first one twice, as two pages of one search would. */
export const RECALL: RecallResult = {
  elapsedMs: 41,
  groups: [
    depdiskGroup,
    {
      rootThreadId: "billing",
      rootTitle: "billing",
      latestStatus: "settled",
      authorityScore: 0.4,
      topHit: hit("billing", 5, "Bill depdisk storage per GB-month."),
      matchingNodes: [],
    },
    {
      ...depdiskGroup,
      authorityScore: 0.5,
      matchingNodes: [
        depdiskGroup.matchingNodes[0]!,
        {
          ...hit("depdisk-fork", 7, "Fork: depdisk on NVMe."),
          relationship: "fork",
          settled: true,
        },
      ],
    },
  ],
};
