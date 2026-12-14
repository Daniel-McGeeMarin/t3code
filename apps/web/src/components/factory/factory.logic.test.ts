import { describe, expect, it } from "vite-plus/test";

import {
  HEALTHY_SNAPSHOT,
  INCIDENT_SNAPSHOT,
  LINEAGE,
  NOW_MS,
  RECALL,
} from "./factory.test-fixtures";
import {
  buildCapsuleSeedPrompt,
  collapseRecallGroups,
  deriveStripPills,
  flattenLineage,
  flattenRecall,
  formatCountdown,
  groupIncidentsWithLedger,
  lineagePathTo,
  needsYouAction,
  recallActionForKey,
  reduceNeedsYouKey,
} from "./factory.logic";

describe("deriveStripPills", () => {
  it("stays quiet when nothing is wrong", () => {
    const pills = deriveStripPills(HEALTHY_SNAPSHOT, NOW_MS);
    expect(pills.incidents).toEqual({ tone: "clear", count: 0 });
    expect([pills.needsYou.tone, pills.ben.tone, pills.health.tone, pills.slots.tone]).toEqual([
      "quiet",
      "quiet",
      "quiet",
      "quiet",
    ]);
  });

  it.each([
    ["uncontained", "error"],
    // Contained by a hot patch whose permanent fix is still owed.
    ["contained", "warning"],
    ["resolved", "clear"],
  ] as const)("colors a %s incident %s", (status, tone) => {
    const snapshot = {
      ...INCIDENT_SNAPSHOT,
      incidents: [{ ...INCIDENT_SNAPSHOT.incidents[0]!, status }],
    };
    expect(deriveStripPills(snapshot, NOW_MS).incidents.tone).toBe(tone);
  });

  it("drops to attention once the hot patch is no longer what holds the incident", () => {
    const snapshot = {
      ...INCIDENT_SNAPSHOT,
      mitigationLedger: [
        { ...INCIDENT_SNAPSHOT.mitigationLedger[0]!, status: "superseded" as const },
      ],
    };
    expect(deriveStripPills(snapshot, NOW_MS).incidents.tone).toBe("attention");
  });

  it("flags an overdue handoff, a full slot budget and a critical customer alert", () => {
    const pills = deriveStripPills(
      {
        ...INCIDENT_SNAPSHOT,
        customerHealth: {
          ...INCIDENT_SNAPSHOT.customerHealth,
          alerts: [{ id: "a", customer: "Acme", summary: "E2E red", severity: "critical", at: "" }],
        },
      },
      NOW_MS,
    );
    expect(pills.ben).toEqual({ tone: "warning", count: 1 });
    expect(pills.slots).toEqual({ tone: "warning", used: 4, cap: 4 });
    expect(pills.health).toEqual({ tone: "error", count: 1 });
    expect(pills.needsYou).toEqual({ tone: "attention", count: 2 });
  });
});

describe("formatCountdown", () => {
  it("counts down to the 72h expiry and reports a passed deadline as overdue", () => {
    expect(formatCountdown("2026-12-17T06:02:00Z", NOW_MS)).toEqual({
      label: "2d 22h left",
      overdue: false,
    });
    expect(formatCountdown("2026-12-14T07:00:00Z", NOW_MS)).toEqual({
      label: "1h 0m overdue",
      overdue: true,
    });
    expect(formatCountdown(null, NOW_MS)).toBeNull();
    expect(formatCountdown("not a date", NOW_MS)).toBeNull();
  });
});

describe("groupIncidentsWithLedger", () => {
  it("attaches each mitigation to its incident and keeps orphans visible", () => {
    const grouped = groupIncidentsWithLedger({
      ...INCIDENT_SNAPSHOT,
      mitigationLedger: [
        ...INCIDENT_SNAPSHOT.mitigationLedger,
        { ...INCIDENT_SNAPSHOT.mitigationLedger[0]!, id: "led-orphan", incidentId: "gone" },
      ],
    });
    expect(grouped.incidents[0]!.ledger.map((row) => row.id)).toEqual(["led-1"]);
    expect(grouped.unattachedLedger.map((row) => row.id)).toEqual(["led-orphan"]);
  });
});

describe("reduceNeedsYouKey", () => {
  const items = INCIDENT_SNAPSHOT.needsYou;
  const start = { index: 0, armedOptionId: null };

  it("commits only after a digit armed an option", () => {
    expect(reduceNeedsYouKey(start, "Enter", items).commit).toBeUndefined();
    const armed = reduceNeedsYouKey(start, "2", items);
    expect(armed.state.armedOptionId).toBe("hold");
    const committed = reduceNeedsYouKey(armed.state, "Enter", items);
    expect(committed.commit?.option.id).toBe("hold");
    expect(committed.state.armedOptionId).toBeNull();
  });

  it("moves with J and K, clamps at the ends and disarms on the way", () => {
    const armed = reduceNeedsYouKey(start, "1", items).state;
    const down = reduceNeedsYouKey(armed, "j", items).state;
    expect(down).toEqual({ index: 1, armedOptionId: null });
    expect(reduceNeedsYouKey(down, "j", items).state.index).toBe(1);
    expect(reduceNeedsYouKey(down, "k", items).state.index).toBe(0);
    expect(reduceNeedsYouKey(start, "9", items).handled).toBe(false);
  });

  it("routes a review-budget pause and a decision to their own actions", () => {
    expect(needsYouAction(items[0]!, items[0]!.options[0]!)).toEqual({
      action: "workflow_answer",
      payload: { id: "need-1", optionId: "ship" },
    });
    expect(needsYouAction(items[1]!, items[1]!.options[1]!).action).toBe("review_budget_decide");
  });
});

describe("flattenLineage", () => {
  const ids = (overrides: ReadonlyMap<string, boolean>, current: string | null) =>
    flattenLineage(LINEAGE.roots, overrides, current).map((row) => row.node.threadId);

  it("opens families still in play and keeps settled ones to one line", () => {
    expect(ids(new Map(), null)).toEqual([
      "depdisk",
      "depdisk-detour",
      "depdisk-deep",
      "depdisk-spinoff",
      "old-root",
    ]);
  });

  it("opens a settled family when the current thread is inside it", () => {
    const rows = flattenLineage(LINEAGE.roots, new Map(), "old-fork");
    expect(rows.map((row) => row.node.threadId)).toContain("old-fork");
    expect(rows.find((row) => row.isCurrent)?.node.threadId).toBe("old-fork");
    expect(rows.find((row) => row.node.threadId === "old-root")?.onCurrentPath).toBe(true);
    expect(lineagePathTo(LINEAGE.roots, "depdisk-deep")).toEqual([
      "depdisk",
      "depdisk-detour",
      "depdisk-deep",
    ]);
  });

  it("lets an explicit toggle win over the default in both directions", () => {
    expect(ids(new Map([["depdisk", false]]), "depdisk-deep")).toEqual(["depdisk", "old-root"]);
    expect(ids(new Map([["old-root", true]]), null)).toContain("old-fork");
  });
});

describe("recall", () => {
  it("collapses every hit from one lineage into one card", () => {
    const groups = collapseRecallGroups(RECALL.groups);
    expect(groups.map((group) => group.rootThreadId)).toEqual(["depdisk", "billing"]);
    expect(groups[0]!.authorityScore).toBe(0.9);
    expect(groups[0]!.matchingNodes.map((node) => node.threadId)).toEqual([
      "depdisk-detour",
      "depdisk",
      "depdisk-spinoff",
      "depdisk-fork",
    ]);
  });

  it("lists a family's branches only while it is expanded", () => {
    const groups = collapseRecallGroups(RECALL.groups);
    expect(flattenRecall(groups, new Set()).map((row) => row.kind)).toEqual(["group", "group"]);
    const expanded = flattenRecall(groups, new Set(["depdisk"]));
    expect(expanded.map((row) => row.kind)).toEqual([
      "group",
      "branch",
      "branch",
      "branch",
      "branch",
      "group",
    ]);
    // A family with no other matching thread has nothing to expand.
    expect(flattenRecall(groups, new Set(["billing"])).at(-1)?.kind).toBe("group");
  });

  it("maps Enter, Shift+Enter and Alt+Enter to peek, continue and insert", () => {
    const key = (mods: Partial<Record<"shiftKey" | "altKey" | "metaKey" | "ctrlKey", boolean>>) =>
      recallActionForKey({
        key: "Enter",
        shiftKey: false,
        altKey: false,
        metaKey: false,
        ctrlKey: false,
        ...mods,
      });
    expect(key({})).toBe("peek");
    expect(key({ shiftKey: true })).toBe("continue");
    expect(key({ altKey: true })).toBe("insert");
    expect(key({ metaKey: true })).toBeNull();
    expect(
      recallActionForKey({
        key: "a",
        shiftKey: false,
        altKey: false,
        metaKey: false,
        ctrlKey: false,
      }),
    ).toBeNull();
  });

  it("seeds a continued thread with the decision and only what the capsule verified", () => {
    const [group] = collapseRecallGroups(RECALL.groups);
    const prompt = buildCapsuleSeedPrompt({
      hit: group!.topHit,
      rootTitle: group!.rootTitle,
      threadLink: "https://app.test/threads/env/depdisk-detour",
      capsule: {
        charterVersion: 3,
        latestCharter: "Make dependency restore O(1).",
        bindingConstraints: [{ id: "1", text: "Never share a depdisk across tenants." }],
        advisoryItems: [{ id: "2", text: "Prefer NVMe." }],
        artifacts: [],
        openLoops: [],
        humanSpineCount: 4,
      },
    });
    expect(prompt).toContain("[depdisk-detour#L12](https://app.test/threads/env/depdisk-detour)");
    expect(prompt).toContain("(lineage: depdisk)");
    expect(prompt).toContain("> Keep the dependency disk as an overlay snapshot.");
    expect(prompt).toContain("Charter v3:\nMake dependency restore O(1).");
    expect(prompt).toContain("- Never share a depdisk across tenants.");
    expect(prompt).not.toContain("Prefer NVMe.");
    expect(prompt).not.toContain("Open loops");
  });
});
