import { incidentVerdict, isIncidentClosed } from "@t3tools/contracts/factory";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryOpsStrip,
  FocusFreshness,
  FocusIncident,
  FocusItem,
  FocusSlot,
  FocusSource,
} from "@t3tools/contracts/factory";
import { sha256Hex } from "@t3tools/shared/sha256";
import * as Schema from "effect/Schema";
import type { FactoryNode, Snapshot } from "./FactoryProjection.ts";

const encodeParts = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.Unknown)));
export const digest = (...parts: readonly unknown[]) => sha256Hex(encodeParts(parts));

export type Target =
  | { type: "workflow"; runId: string; name: string }
  | { type: "clear"; triggeredAt: string }
  | { type: "undo"; ledgerId: string; token: string; incidentKey: string; evidenceRev: number };

export interface Candidate {
  readonly id: string;
  readonly title: string;
  readonly ref?: string;
  readonly links?: ReadonlyArray<{ threadId: string; environmentId?: string | null | undefined }>;
  readonly deadlineAt?: string | null;
  readonly raisedAt?: string;
  readonly lane?: FocusSlot["lane"];
  readonly activeSlot?: number;
  readonly priority?: string;
  readonly nodeId?: string;
  readonly kind?: FocusItem["kind"];
  readonly recommendation?: string;
  readonly consequenceOfDelay?: string;
  readonly options?: FocusItem["options"];
  readonly target?: Target;
  readonly version?: string;
  readonly incidentKey?: string;
  readonly requiresIncident?: boolean;
  readonly staleEvidence?: boolean;
  readonly generation?: string;
  readonly evidenceRev?: number;
}

export interface Feed {
  readonly rows: ReadonlyArray<Candidate>;
  readonly incidents?: ReadonlyArray<FocusIncident>;
  readonly dismissals?: ReadonlyMap<
    string,
    import("effect/Effect").Effect<void, import("./ThreadLedger.ts").FactoryError>
  >;
  readonly silences?: ReadonlyMap<
    string,
    import("effect/Effect").Effect<void, import("./ThreadLedger.ts").FactoryError>
  >;
  readonly generationBySource?: ReadonlyMap<string, string>;
  readonly incidentRunKeys?: ReadonlyMap<string, string>;
  readonly incidentThreadIds?: ReadonlyMap<string, readonly string[]>;
  readonly intakeCount?: number;
  readonly capacity?: { used: number; cap: number; incidentBorrowed?: number };
  readonly asOf?: string | null;
  readonly status?: FocusFreshness;
  readonly detectors?: { readonly total: number; readonly degraded: readonly string[] };
}
export type Feeds = Record<FocusSource, Feed>;
export type Entry = Candidate & {
  source: FocusSource;
  ref: string;
  incident?: FocusIncident | undefined;
  actionableIncident?: boolean;
};
const sources = ["pager", "checkin", "handoffs", "outgoing", "workflows", "threads"] as const;

const isLiveIncident = (item: FocusIncident) => !isIncidentClosed(item);

/** Only an incident still being fought or watched accepts a guarded response. */
function acceptsResponse(incident: FocusIncident) {
  return (
    incident.evidenceRev !== null &&
    (incident.state === "OPEN" ||
      incident.state === "ESCALATED" ||
      incident.phase === "active_fire" ||
      incident.phase === "on_guard")
  );
}

export function entries(feeds: Feeds, environmentId: EnvironmentId): Entry[] {
  const incidents = (feeds.pager.incidents ?? []).filter(isLiveIncident);
  const byKey = new Map(incidents.map((i) => [i.id, i]));
  const byGeneration = new Map(incidents.map((i) => [i.generation, i]));
  const checkInGeneration = (key: string) => feeds.pager.generationBySource?.get(key) ?? key;
  // A workflow can publish a typed question on the same diagnosis thread
  // Check-In links to the pager. Only an unambiguous local link is evidence.
  const incidentTasks = new Map<string, Candidate>();
  const diagnosis = new Map<string, FocusIncident | null>();
  for (const row of feeds.checkin.rows) {
    const incident = row.generation && byGeneration.get(checkInGeneration(row.generation));
    if (!incident) continue;
    incidentTasks.set(incident.generation, row);
    for (const link of row.links ?? []) {
      if (link.environmentId && link.environmentId !== environmentId) continue;
      const current = diagnosis.get(link.threadId);
      diagnosis.set(link.threadId, current === undefined || current === incident ? incident : null);
    }
  }
  const owners = new Map<string, Set<string>>();
  const rows = sources.flatMap((source) =>
    feeds[source].rows.flatMap((row): Entry[] => {
      const discussion = row.requiresIncident && row.links?.length === 1 ? row.links[0] : null;
      const incident = row.generation
        ? byGeneration.get(
            source === "checkin" ? checkInGeneration(row.generation) : row.generation,
          )
        : row.incidentKey
          ? byKey.get(row.incidentKey)
          : discussion && (!discussion.environmentId || discussion.environmentId === environmentId)
            ? (diagnosis.get(discussion.threadId) ?? undefined)
            : undefined;
      // Pager owns incident lifecycle. A Check-In projection joins its thread, never raises a second alarm.
      if (source === "checkin" && row.generation && !incident && feeds.pager.status === "fresh")
        return [];
      const ref = incident ? "incident:" + incident.generation : (row.ref ?? row.id);
      // Shared inboxes may be readable by several servers. An explicit
      // machine link belongs to that machine, even if a local id collides.
      if (source === "checkin" || source === "outgoing" || source === "handoffs") {
        for (const link of row.links ?? []) {
          if (!link.environmentId) continue;
          const machines = owners.get(ref) ?? new Set<string>();
          machines.add(link.environmentId);
          owners.set(ref, machines);
        }
      }
      const task = incident && incidentTasks.get(incident.generation);
      const guarded = row.incidentKey !== undefined || row.requiresIncident === true;
      const staleEvidence =
        row.staleEvidence === true ||
        (guarded &&
          (!incident ||
            (!row.incidentKey && feeds.checkin.status !== "fresh") ||
            (row.incidentKey !== undefined && incident.id !== row.incidentKey) ||
            (row.generation !== undefined && row.generation !== incident.generation) ||
            (row.evidenceRev !== undefined && row.evidenceRev !== incident.evidenceRev) ||
            !acceptsResponse(incident)));
      if (
        incident &&
        guarded &&
        !staleEvidence &&
        row.target &&
        row.options?.length &&
        (incident.priority ?? task?.priority ?? row.priority)?.toLowerCase() === "p0" &&
        feeds.pager.status === "fresh" &&
        feeds[source].status === "fresh" &&
        (incident.priority || !task || feeds.checkin.status === "fresh")
      ) {
        return [{ ...row, source, ref, incident, actionableIncident: true, kind: "incident" }];
      }
      if (source === "pager" || (guarded && !staleEvidence)) return [];
      return [{ ...row, source, ref, incident, staleEvidence }];
    }),
  );
  return rows.filter(
    ({ source, ref }) =>
      source === "workflows" ||
      source === "threads" ||
      !owners.has(ref) ||
      owners.get(ref)?.has(environmentId),
  );
}

export function projectBoard(
  environmentId: EnvironmentId,
  feeds: Feeds,
  rows: readonly Entry[],
  links: ReadonlyMap<string, ThreadId>,
  updatedAt: string,
) {
  const needsYou: FocusItem[] = [];
  const items: FocusSlot[] = [];
  const nodeByGeneration = new Map<string, string>();
  const decisions = new Set<string>();
  const targets = new Map<string, Target>();
  const status = (source: FocusSource) => {
    const { detectors } = feeds[source];
    return {
      status: feeds[source].status ?? "fresh",
      asOf: feeds[source].asOf === undefined ? updatedAt : feeds[source].asOf,
      ...(detectors
        ? { detectors: { total: detectors.total, degraded: [...detectors.degraded] } }
        : {}),
    };
  };
  const health = {
    pager: status("pager"),
    checkin: status("checkin"),
    handoffs: status("handoffs"),
    outgoing: status("outgoing"),
    workflows: status("workflows"),
    threads: status("threads"),
  };
  for (const row of rows) {
    if (row.incident && row.nodeId) nodeByGeneration.set(row.incident.generation, row.nodeId);
    if (row.actionableIncident && row.incident && row.target?.type === "workflow")
      decisions.add(row.incident.generation);
    if (!row.lane && !row.kind) continue;
    const threadId = links.get(row.ref);
    if (!threadId) continue;
    const base = {
      environmentId,
      threadId,
      id: row.id,
      title: row.title,
      source: row.source,
      deadlineAt: row.deadlineAt ?? null,
    };
    if (row.lane)
      items.push({
        ...base,
        lane: row.lane,
        ...(row.activeSlot ? { activeSlot: row.activeSlot } : {}),
      });
    if (!row.kind || (row.source === "checkin" && row.incident)) continue;
    const incident = row.incident;
    const staleEvidence = row.staleEvidence === true;
    const optionList = staleEvidence ? [] : (row.options ?? []);
    const revision = digest(
      base,
      row.version,
      row.recommendation,
      row.consequenceOfDelay,
      optionList,
      incident?.generation,
      incident?.evidenceRev,
      incident?.state,
    );
    if (row.target && !staleEvidence) targets.set(row.id, row.target);
    needsYou.push({
      ...base,
      revision,
      kind: row.kind,
      options: optionList,
      incidentId: incident?.id ?? null,
      ...(staleEvidence ? { staleEvidence: true } : {}),
      ...(row.raisedAt ? { raisedAt: row.raisedAt } : {}),
      recommendation: row.recommendation ?? "",
      consequenceOfDelay: row.consequenceOfDelay ?? "",
    });
  }
  const history = (feeds.pager.incidents ?? []).filter(
    (i) =>
      !isLiveIncident(i) &&
      i.closedAt &&
      Date.parse(updatedAt) - Date.parse(i.closedAt) <= 86_400_000,
  );
  const localThread = (incident: FocusIncident) =>
    incident.environmentId && incident.environmentId !== environmentId
      ? undefined
      : (incident.threadId ?? links.get("incident:" + incident.generation));
  const board: FactoryOpsStrip = {
    environmentId,
    updatedAt,
    sources: health,
    needsYou,
    customerWatchHistory: history.map((incident) => {
      const threadId = localThread(incident);
      return {
        ...incident,
        verdict: incidentVerdict(incident),
        ...(threadId ? { environmentId, threadId } : {}),
      };
    }),
    incidents: (feeds.pager.incidents ?? []).filter(isLiveIncident).map((incident) => {
      const threadId = localThread(incident);
      const nodeId = nodeByGeneration.get(incident.generation);
      const needsDecision =
        decisions.has(incident.generation) ||
        (!!threadId &&
          needsYou.some(
            (item) =>
              item.threadId === threadId && item.kind === "needs_human" && !item.staleEvidence,
          ));
      return {
        ...incident,
        ...(threadId ? { environmentId, threadId } : {}),
        ...(nodeId ? { nodeId } : {}),
        needsDecision,
        verdict: incidentVerdict({ ...incident, needsDecision }),
      };
    }),
    intakeCount: (feeds.checkin.intakeCount ?? 0) + (feeds.handoffs.intakeCount ?? 0),
    activeSlots: {
      ...(feeds.checkin.capacity ?? { used: null, cap: null }),
      items,
    },
  };
  return { board, targets };
}
export type Projection = ReturnType<typeof projectBoard>;

// Keep the existing thread-based surface usable while gates and lineup seats can be threadless.
export function withFactory(
  board: FactoryOpsStrip,
  factory: Snapshot,
  handoffs: number,
): FactoryOpsStrip {
  const remote = factory.board;
  const activeSlots = {
    ...factory.slots,
    items: [...board.activeSlots.items],
  };
  const needsYou = [...board.needsYou];
  const local = (node: FactoryNode) =>
    node.threadId && node.environmentId === board.environmentId
      ? {
          environmentId: board.environmentId,
          threadId: ThreadId.make(node.threadId),
          source: "checkin" as const,
          id: "factory:" + node.id,
          title: node.title,
          deadlineAt: null,
        }
      : null;
  for (const task of remote?.running ?? []) {
    const node = factory.nodes.get(task.id);
    if (!node) continue;
    const item = local(node);
    if (item) activeSlots.items.push({ ...item, lane: "now" });
  }
  for (const task of remote?.needsYou ?? []) {
    const node = factory.nodes.get(task.id);
    const item = node && local(node);
    if (!item || !node || !task.human_question) continue;
    needsYou.push({
      ...item,
      revision: String(node.task.revision),
      kind: "needs_human",
      recommendation: task.human_question,
      consequenceOfDelay: "",
      raisedAt: node.updatedAt || board.updatedAt,
      options: (task.human_options ?? []).map((id) => ({
        id,
        label: id,
        recommended: id === task.human_recommended,
        requireReason: false,
      })),
      incidentId: null,
    });
  }
  return {
    ...board,
    activeSlots,
    needsYou,
    intakeCount:
      [...factory.nodes.values()].filter((n) => n.task.state === "unstarted").length + handoffs,
    factoryHealth: factory.health,
    ...(factory.incidentFeed ? { incidentFeed: factory.incidentFeed } : {}),
    ...(factory.view
      ? {
          board: factory.view,
          providers: factory.view.providers,
          founderOverrides: factory.view.founderOverrides,
        }
      : {}),
    lineupHistory: factory.lineupHistory,
    ...(remote
      ? {
          factoryBoard: {
            needsYou: remote.needsYou.map((n) => n.id),
            running: (remote.running ?? []).map((n) => n.id),
            lineup: remote.lineup.task_ids,
            queuePinned: remote.lineup.queue_pinned ?? remote.queue_pinned ?? [],
            ...(remote.lineup.lineup_size !== undefined || remote.lineup_size !== undefined
              ? { lineupSize: remote.lineup.lineup_size ?? remote.lineup_size }
              : {}),
          },
        }
      : {}),
  };
}
