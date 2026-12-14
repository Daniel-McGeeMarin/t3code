import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import type {
  HandoffItem,
  IncidentSummary,
  LedgerRow,
  LineageTreeNode,
  NeedsYouItem,
  NeedsYouOption,
  OpsAction,
  OpsStripSnapshot,
  RecallHit,
  RecallLineageGroup,
  LineageMatchNode,
  ThreadCapsule,
} from "../../lib/factoryApi";

/** `clear` is a confirmed zero; `quiet` has nothing to say; the rest are signals. */
export type PillTone = "quiet" | "clear" | "attention" | "warning" | "error";

export type OpsTab = "incidents" | "needsYou" | "handoffs" | "health";

export interface StripPills {
  readonly incidents: { readonly tone: PillTone; readonly count: number };
  readonly needsYou: { readonly tone: PillTone; readonly count: number };
  readonly ben: { readonly tone: PillTone; readonly count: number };
  readonly health: { readonly tone: PillTone; readonly count: number };
  readonly slots: { readonly tone: PillTone; readonly used: number; readonly cap: number };
  readonly degradedSources: ReadonlyArray<string>;
}

const isOpenHandoff = (handoff: HandoffItem) =>
  handoff.status === "open" || handoff.status === "acked";

const isPast = (iso: string | null, nowMs: number) => {
  const at = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isFinite(at) && at <= nowMs;
};

/** A hot patch still standing in for a permanent fix that has not landed. */
export function incidentAwaitsPermanentFix(
  incident: IncidentSummary,
  ledger: ReadonlyArray<LedgerRow>,
): boolean {
  return (
    incident.status === "contained" &&
    ledger.some((row) => row.incidentId === incident.id && row.status === "active")
  );
}

export function deriveStripPills(snapshot: OpsStripSnapshot, nowMs: number): StripPills {
  const live = snapshot.incidents.filter((incident) => incident.status !== "resolved");
  const uncontained = live.some((incident) => incident.status === "uncontained");
  const awaitingFix = live.some((incident) =>
    incidentAwaitsPermanentFix(incident, snapshot.mitigationLedger),
  );
  const openHandoffs = snapshot.handoffs.filter(isOpenHandoff);
  const { alerts } = snapshot.customerHealth;
  const vipWaiting = snapshot.vipSignons.filter((vip) => vip.needsAttention).length;
  const { used, cap } = snapshot.activeSlots;
  return {
    incidents: {
      count: live.length,
      tone: uncontained
        ? "error"
        : awaitingFix
          ? "warning"
          : live.length > 0
            ? "attention"
            : "clear",
    },
    needsYou: {
      count: snapshot.needsYou.length,
      tone: snapshot.needsYou.some((item) => isPast(item.deadlineAt, nowMs))
        ? "warning"
        : snapshot.needsYou.length > 0
          ? "attention"
          : "quiet",
    },
    ben: {
      count: openHandoffs.length,
      tone: openHandoffs.some((handoff) => isPast(handoff.deadlineAt, nowMs))
        ? "warning"
        : openHandoffs.length > 0
          ? "attention"
          : "quiet",
    },
    health: {
      count: alerts.length + vipWaiting,
      tone: alerts.some((alert) => alert.severity === "critical")
        ? "error"
        : alerts.length > 0
          ? "warning"
          : vipWaiting > 0
            ? "attention"
            : "quiet",
    },
    slots: { used, cap, tone: cap > 0 && used >= cap ? "warning" : "quiet" },
    degradedSources: snapshot.degradedSources,
  };
}

/** "3h 12m left", or how long ago a deadline passed. Null when there is no usable deadline. */
export function formatCountdown(
  targetIso: string | null,
  nowMs: number,
  resolve: MessageResolver = m,
): { readonly label: string; readonly overdue: boolean } | null {
  const target = targetIso === null ? Number.NaN : Date.parse(targetIso);
  if (!Number.isFinite(target)) return null;
  const remaining = target - nowMs;
  return remaining > 0
    ? {
        overdue: false,
        label: resolve(msg`${{ duration: formatDuration(remaining, resolve) }} left`),
      }
    : {
        overdue: true,
        label: resolve(msg`${{ duration: formatDuration(-remaining, resolve) }} overdue`),
      };
}

export interface IncidentWithLedger {
  readonly incident: IncidentSummary;
  readonly ledger: ReadonlyArray<LedgerRow>;
}

/** Live incidents first, worst first; each carries the mitigations applied for it. */
export function groupIncidentsWithLedger(snapshot: OpsStripSnapshot): {
  readonly incidents: ReadonlyArray<IncidentWithLedger>;
  readonly unattachedLedger: ReadonlyArray<LedgerRow>;
} {
  const rank = { uncontained: 0, contained: 1, resolved: 2 } as const;
  const known = new Set(snapshot.incidents.map((incident) => incident.id));
  return {
    incidents: snapshot.incidents
      .map((incident) => ({
        incident,
        ledger: snapshot.mitigationLedger.filter((row) => row.incidentId === incident.id),
      }))
      .toSorted(
        (left, right) =>
          rank[left.incident.status] - rank[right.incident.status] ||
          right.incident.startedAt.localeCompare(left.incident.startedAt),
      ),
    unattachedLedger: snapshot.mitigationLedger.filter(
      (row) => row.incidentId === null || !known.has(row.incidentId),
    ),
  };
}

export function needsYouAction(
  item: NeedsYouItem,
  option: NeedsYouOption,
  reason?: string,
): OpsAction {
  const payload = { id: item.id, optionId: option.id };
  if (item.kind === "review_budget") return { action: "review_budget_decide", payload };
  return {
    action: "workflow_answer",
    payload: reason?.trim() ? { ...payload, reason: reason.trim() } : payload,
  };
}

export interface NeedsYouKeyState {
  readonly index: number;
  /** The option a digit picked on the focused card, waiting for Enter. */
  readonly armedOptionId: string | null;
}

/**
 * J/K move between cards, 1-9 arm an option on the focused card and Enter commits it. Enter
 * alone commits nothing: a decision is never sent by a stray keypress.
 */
export function reduceNeedsYouKey(
  state: NeedsYouKeyState,
  key: string,
  items: ReadonlyArray<NeedsYouItem>,
): {
  readonly state: NeedsYouKeyState;
  readonly commit?: { readonly item: NeedsYouItem; readonly option: NeedsYouOption };
  readonly handled: boolean;
} {
  const index = Math.min(Math.max(state.index, 0), Math.max(items.length - 1, 0));
  const item = items[index];
  if (item === undefined) return { state, handled: false };
  const lower = key.toLowerCase();
  if (lower === "j" || lower === "k") {
    const next = Math.min(Math.max(index + (lower === "j" ? 1 : -1), 0), items.length - 1);
    return { state: { index: next, armedOptionId: null }, handled: true };
  }
  if (/^[1-9]$/.test(key)) {
    const option = item.options[Number(key) - 1];
    return option === undefined
      ? { state, handled: false }
      : { state: { index, armedOptionId: option.id }, handled: true };
  }
  if (key === "Enter") {
    const option = item.options.find((candidate) => candidate.id === state.armedOptionId);
    return option === undefined
      ? { state, handled: false }
      : { state: { index, armedOptionId: null }, commit: { item, option }, handled: true };
  }
  if (key === "Escape" && state.armedOptionId !== null) {
    return { state: { index, armedOptionId: null }, handled: true };
  }
  return { state, handled: false };
}

/** Thread ids from a root down to `threadId`, inclusive. Empty when the thread is not in the tree. */
export function lineagePathTo(
  roots: ReadonlyArray<LineageTreeNode>,
  threadId: string | null,
): ReadonlyArray<string> {
  if (threadId === null) return [];
  const walk = (node: LineageTreeNode): ReadonlyArray<string> | null => {
    if (node.threadId === threadId) return [node.threadId];
    for (const child of node.children) {
      const path = walk(child);
      if (path !== null) return [node.threadId, ...path];
    }
    return null;
  };
  for (const root of roots) {
    const path = walk(root);
    if (path !== null) return path;
  }
  return [];
}

export interface LineageRow {
  readonly node: LineageTreeNode;
  readonly depth: number;
  readonly expandable: boolean;
  readonly expanded: boolean;
  readonly isCurrent: boolean;
  /** An ancestor of the current thread, so the way back up stays visible. */
  readonly onCurrentPath: boolean;
}

/**
 * The visible rows of the tree. A family opens by default when it is still in play or holds the
 * current thread; a settled family stays one line until asked. `overrides` are explicit toggles.
 */
export function flattenLineage(
  roots: ReadonlyArray<LineageTreeNode>,
  overrides: ReadonlyMap<string, boolean>,
  currentThreadId: string | null,
): ReadonlyArray<LineageRow> {
  const path = new Set(lineagePathTo(roots, currentThreadId));
  const out: LineageRow[] = [];
  const visit = (node: LineageTreeNode, depth: number) => {
    const expandable = node.children.length > 0;
    const onCurrentPath = path.has(node.threadId) && node.threadId !== currentThreadId;
    const expanded =
      expandable &&
      (overrides.get(node.threadId) ?? (path.has(node.threadId) || depth > 0 || !node.settled));
    out.push({
      node,
      depth,
      expandable,
      expanded,
      isCurrent: node.threadId === currentThreadId,
      onCurrentPath,
    });
    if (expanded) for (const child of node.children) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  return out;
}

export function countLineage(roots: ReadonlyArray<LineageTreeNode>): {
  readonly open: number;
  readonly settled: number;
} {
  let open = 0;
  let settled = 0;
  const visit = (node: LineageTreeNode) => {
    if (node.settled) settled += 1;
    else open += 1;
    node.children.forEach(visit);
  };
  roots.forEach(visit);
  return { open, settled };
}

const hitKey = (hit: RecallHit) => `${hit.threadId}:${hit.entryId ?? hit.messageId ?? ""}`;

/**
 * One card per family. The server already groups by root; merging again here keeps that true
 * when two pages or sources name the same root, and the most authoritative hit leads.
 */
export function collapseRecallGroups(
  groups: ReadonlyArray<RecallLineageGroup>,
): ReadonlyArray<RecallLineageGroup> {
  const byRoot = new Map<string, RecallLineageGroup>();
  for (const group of groups) {
    const existing = byRoot.get(group.rootThreadId);
    if (existing === undefined) {
      byRoot.set(group.rootThreadId, group);
      continue;
    }
    const lead = group.authorityScore > existing.authorityScore ? group : existing;
    const nodes = new Map<string, LineageMatchNode>();
    for (const node of [...existing.matchingNodes, ...group.matchingNodes]) {
      if (!nodes.has(hitKey(node))) nodes.set(hitKey(node), node);
    }
    byRoot.set(group.rootThreadId, { ...lead, matchingNodes: [...nodes.values()] });
  }
  return [...byRoot.values()].toSorted((left, right) => right.authorityScore - left.authorityScore);
}

export type RecallRow =
  | {
      readonly kind: "group";
      readonly id: string;
      readonly group: RecallLineageGroup;
      readonly hit: RecallHit;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "branch";
      readonly id: string;
      readonly group: RecallLineageGroup;
      readonly hit: LineageMatchNode;
    };

/** Keyboard order: each family's card, then its branches while it is expanded. */
export function flattenRecall(
  groups: ReadonlyArray<RecallLineageGroup>,
  expandedRootIds: ReadonlySet<string>,
): ReadonlyArray<RecallRow> {
  return groups.flatMap((group): ReadonlyArray<RecallRow> => {
    const expanded = expandedRootIds.has(group.rootThreadId) && group.matchingNodes.length > 0;
    return [
      { kind: "group", id: `group:${group.rootThreadId}`, group, hit: group.topHit, expanded },
      ...(expanded
        ? group.matchingNodes.map((hit, index): RecallRow => ({
            kind: "branch",
            id: `branch:${group.rootThreadId}:${index}:${hitKey(hit)}`,
            group,
            hit,
          }))
        : []),
    ];
  });
}

export type RecallAction = "peek" | "continue" | "insert";

export function recallActionForKey(event: {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}): RecallAction | null {
  if (event.key !== "Enter" || event.metaKey || event.ctrlKey) return null;
  if (event.altKey) return event.shiftKey ? null : "insert";
  return event.shiftKey ? "continue" : "peek";
}

/** How a decision turn is named in a composer: the thread, then the turn it was made in. */
export function recallPointerLabel(hit: Pick<RecallHit, "threadTitle" | "turn">): string {
  return hit.turn === null ? hit.threadTitle : `${hit.threadTitle}#L${hit.turn}`;
}

const bullets = (items: ReadonlyArray<{ readonly text: string }>) =>
  items.map((item) => `- ${item.text}`).join("\n");

/**
 * The opening prompt of a thread continued from a recalled decision. It is sent to an agent, so
 * it stays English, and it only states what the capsule verified.
 */
export function buildCapsuleSeedPrompt(input: {
  readonly hit: RecallHit;
  readonly rootTitle: string;
  readonly capsule: ThreadCapsule | null;
  readonly threadLink: string;
}): string {
  const { hit, capsule } = input;
  const sections = [
    `Continue from a prior decision in [${recallPointerLabel(hit)}](${input.threadLink})` +
      (input.rootTitle === hit.threadTitle ? "." : ` (lineage: ${input.rootTitle}).`),
    hit.snippet.trim().length > 0
      ? `Decision (${hit.date || "undated"}):\n> ${hit.snippet.trim()}`
      : "",
  ];
  if (capsule !== null) {
    if (capsule.latestCharter !== null) {
      sections.push(`Charter v${capsule.charterVersion}:\n${capsule.latestCharter}`);
    }
    if (capsule.bindingConstraints.length > 0) {
      sections.push(
        `Binding constraints (do not violate):\n${bullets(capsule.bindingConstraints)}`,
      );
    }
    if (capsule.openLoops.length > 0) {
      sections.push(`Open loops:\n${bullets(capsule.openLoops)}`);
    }
  }
  return `${sections.filter((section) => section.length > 0).join("\n\n")}\n\n`;
}
