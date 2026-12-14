import type {
  EnvironmentId,
  FactoryOpsStrip,
  FocusFreshness,
  FocusIncident,
  FocusItem,
  FocusSlot,
  FocusSource,
  ThreadId,
} from "@t3tools/contracts";
import { sha256Hex } from "@t3tools/shared/sha256";
import * as Schema from "effect/Schema";

const encodeParts = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.Unknown)));
export const digest = (...parts: readonly unknown[]) => sha256Hex(encodeParts(parts));

export type Target =
  | { type: "workflow"; runId: string; name: string }
  | { type: "review"; openedAt: string }
  | { type: "handoff"; handoffId: string }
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
  readonly generationBySource?: ReadonlyMap<string, string>;
  readonly capacity?: { used: number; cap: number };
  readonly asOf?: string | null;
  readonly status?: FocusFreshness;
}
export type Feeds = Record<FocusSource, Feed>;
export type Entry = Candidate & {
  source: FocusSource;
  ref: string;
  incident?: FocusIncident | undefined;
};
export const sources = [
  "pager",
  "checkin",
  "handoffs",
  "outgoing",
  "workflows",
  "threads",
] as const;

export function entries(feeds: Feeds, environmentId: EnvironmentId): Entry[] {
  const incidents = (feeds.pager.incidents ?? []).filter(
    (item) => item.closedAt === null && !["CLOSED", "CLEARED", "NOT_OURS"].includes(item.state),
  );
  const byKey = new Map(incidents.map((i) => [i.id, i]));
  const byGeneration = new Map(incidents.map((i) => [i.generation, i]));
  const checkInGeneration = (key: string) => feeds.pager.generationBySource?.get(key) ?? key;
  // A workflow can publish a typed question on the same diagnosis thread
  // Check-In links to the pager. Only an unambiguous local link is evidence.
  const diagnosis = new Map<string, FocusIncident | null>();
  for (const row of feeds.checkin.rows) {
    const incident = row.generation && byGeneration.get(checkInGeneration(row.generation));
    if (!incident) continue;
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
      return [{ ...row, source, ref, incident }];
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
  const targets = new Map<string, Target>();
  const status = (source: FocusSource) => ({
    status: feeds[source].status ?? "fresh",
    asOf: feeds[source].asOf === undefined ? updatedAt : feeds[source].asOf,
  });
  const health = {
    pager: status("pager"),
    checkin: status("checkin"),
    handoffs: status("handoffs"),
    outgoing: status("outgoing"),
    workflows: status("workflows"),
    threads: status("threads"),
  };
  for (const row of rows) {
    const threadId = links.get(row.ref);
    if (!threadId) {
      if (health[row.source].status === "fresh") health[row.source].status = "stale";
      continue;
    }
    const base = {
      environmentId,
      threadId,
      id: row.id,
      title: row.title,
      source: row.source,
      deadlineAt: row.deadlineAt ?? null,
    };
    if (row.lane) items.push({ ...base, lane: row.lane });
    if (!row.kind || (row.source === "checkin" && row.incident)) continue;
    const incident = row.incident;
    const staleEvidence =
      row.staleEvidence === true ||
      ((row.incidentKey !== undefined || row.requiresIncident === true) &&
        (!incident ||
          (!row.incidentKey && health.checkin.status !== "fresh") ||
          (row.incidentKey !== undefined && incident.id !== row.incidentKey) ||
          (row.generation !== undefined && row.generation !== incident.generation) ||
          (row.evidenceRev !== undefined && row.evidenceRev !== incident.evidenceRev)));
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
  const board: FactoryOpsStrip = {
    environmentId,
    updatedAt,
    sources: health,
    needsYou,
    incidents: feeds.pager.incidents ?? [],
    activeSlots: {
      used: feeds.checkin.capacity?.used ?? null,
      cap: feeds.checkin.capacity?.cap ?? null,
      items,
    },
  };
  return { board, targets };
}
export type Projection = ReturnType<typeof projectBoard>;
