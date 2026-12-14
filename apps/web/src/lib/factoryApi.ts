import { readDesktopPrimaryBearerToken } from "../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary/target";

export type IncidentStatus = "uncontained" | "contained" | "resolved";
export type LedgerStatus = "active" | "reverted" | "expired" | "superseded";

export interface IncidentSummary {
  readonly id: string;
  readonly title: string;
  readonly whatBroke: string;
  readonly status: IncidentStatus;
  readonly startedAt: string;
  /** What the automatic first response changed, when it changed anything. */
  readonly wave1Summary: string | null;
  /** The thread working on the permanent fix, once one exists. */
  readonly wave2ThreadId: string | null;
}

export interface LedgerRow {
  readonly id: string;
  readonly incidentId: string | null;
  readonly summary: string;
  readonly status: LedgerStatus;
  readonly appliedAt: string;
  readonly expiresAt: string | null;
  readonly revertible: boolean;
  readonly wave2ThreadId: string | null;
}

export interface HandoffItem {
  readonly id: string;
  readonly title: string;
  readonly direction: "from_ben" | "waiting_on_ben";
  readonly status: "open" | "acked" | "delegated" | "done";
  readonly deadlineAt: string | null;
  readonly unblocks: number;
  readonly threadId: string | null;
}

export interface VipItem {
  readonly id: string;
  readonly customer: string;
  readonly stage: string;
  readonly detail: string | null;
  readonly needsAttention: boolean;
  readonly at: string;
}

export interface CustomerHealthAlert {
  readonly id: string;
  readonly customer: string;
  readonly summary: string;
  readonly severity: "warning" | "critical";
  readonly at: string;
}

export interface CustomerHealthSummary {
  readonly alerts: ReadonlyArray<CustomerHealthAlert>;
  readonly healthyCustomers: number;
  readonly totalCustomers: number;
  readonly dailySpendUsd: number | null;
  readonly dailySpendBudgetUsd: number | null;
}

export interface NeedsYouOption {
  readonly id: string;
  readonly label: string;
  readonly recommended: boolean;
  readonly requireReason?: boolean;
}

export interface NeedsYouEvidence {
  readonly label: string;
  readonly url: string | null;
  readonly threadId: string | null;
}

export interface NeedsYouItem {
  readonly id: string;
  readonly kind: "decision" | "review_budget";
  readonly title: string;
  readonly recommendation: string;
  readonly consequenceOfDelay: string;
  readonly options: ReadonlyArray<NeedsYouOption>;
  readonly evidence: ReadonlyArray<NeedsYouEvidence>;
  readonly threadId: string | null;
  readonly deadlineAt: string | null;
}

export interface ActiveSlotItem {
  readonly id: string;
  readonly threadId: string | null;
  readonly title: string;
  readonly lane: "now" | "waiting" | "next";
  readonly isIncident: boolean;
  /** Who a waiting slot is blocked on. */
  readonly owner: string | null;
  readonly deadlineAt: string | null;
  readonly unblocks: number;
}

export interface ActiveSlots {
  readonly used: number;
  readonly cap: number;
  readonly incidentUsed: number;
  readonly incidentCap: number;
  readonly incidentBorrowed: number;
  readonly incidentOverflow: number;
  readonly items: ReadonlyArray<ActiveSlotItem>;
}

export interface OpsStripSnapshot {
  readonly incidents: ReadonlyArray<IncidentSummary>;
  readonly mitigationLedger: ReadonlyArray<LedgerRow>;
  readonly handoffs: ReadonlyArray<HandoffItem>;
  readonly vipSignons: ReadonlyArray<VipItem>;
  readonly customerHealth: CustomerHealthSummary;
  readonly needsYou: ReadonlyArray<NeedsYouItem>;
  readonly activeSlots: ActiveSlots;
  readonly degradedSources: ReadonlyArray<string>;
  readonly updatedAt: string;
}

export type OpsAction =
  | { readonly action: "ledger_revert"; readonly payload: { readonly ledgerId: string } }
  | {
      readonly action: "open_wave2_neon_thread";
      readonly payload: { readonly incidentId: string | null; readonly ledgerId: string | null };
    }
  | { readonly action: "handoff_ack"; readonly payload: { readonly handoffId: string } }
  | { readonly action: "handoff_delegate"; readonly payload: { readonly handoffId: string } }
  | {
      readonly action: "review_budget_decide";
      readonly payload: { readonly id: string; readonly optionId: string };
    }
  | {
      readonly action: "workflow_answer";
      readonly payload: {
        readonly id: string;
        readonly optionId: string;
        readonly reason?: string;
      };
    };

export interface OpsActionResult {
  /** The thread an action opened, such as the permanent-fix thread. */
  readonly threadId: string | null;
}

export type LineageRelationship = "root" | "detour" | "spinoff" | "fork" | "subagent";

export interface LineageTreeNode {
  readonly threadId: string;
  readonly title: string;
  readonly relationship: LineageRelationship;
  readonly depth: number;
  readonly status: string;
  readonly settled: boolean;
  readonly latestCharter: string | null;
  readonly activeArtifactCount: number;
  readonly openBlockers: number;
  readonly updatedAt: string;
  readonly children: ReadonlyArray<LineageTreeNode>;
}

export interface LineageTree {
  readonly roots: ReadonlyArray<LineageTreeNode>;
  readonly totalThreads: number;
}

export interface RecallHit {
  readonly threadId: string;
  readonly threadTitle: string;
  readonly entryId: string | null;
  readonly kind: string;
  readonly snippet: string;
  readonly date: string;
  readonly messageId: string | null;
  readonly turn: number | null;
}

export interface LineageMatchNode extends RecallHit {
  readonly relationship: LineageRelationship;
  readonly settled: boolean;
}

export interface RecallLineageGroup {
  readonly rootThreadId: string;
  readonly rootTitle: string;
  readonly latestStatus: string;
  readonly authorityScore: number;
  readonly topHit: RecallHit;
  readonly matchingNodes: ReadonlyArray<LineageMatchNode>;
}

export interface RecallResult {
  readonly groups: ReadonlyArray<RecallLineageGroup>;
  readonly elapsedMs: number;
}

export interface CapsuleItem {
  readonly id: string;
  readonly text: string;
}

export interface ThreadCapsule {
  readonly charterVersion: number;
  readonly latestCharter: string | null;
  readonly bindingConstraints: ReadonlyArray<CapsuleItem>;
  readonly advisoryItems: ReadonlyArray<CapsuleItem>;
  readonly artifacts: ReadonlyArray<CapsuleItem>;
  readonly openLoops: ReadonlyArray<CapsuleItem>;
  readonly humanSpineCount: number;
}

/**
 * `unavailable` means this server has no factory backend at all, so its surfaces stay hidden;
 * `failed` is a backend that exists and did not answer.
 */
export type FactoryResult<A> =
  | { readonly status: "ok"; readonly data: A }
  | { readonly status: "unavailable" }
  | { readonly status: "failed"; readonly message: string };

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;
const count = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const oneOf = <const T extends string>(value: unknown, allowed: ReadonlyArray<T>, fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

/** Rows without an id cannot be acted on or keyed, so they are dropped rather than guessed at. */
function rows<A>(value: unknown, read: (row: Json) => A | null): ReadonlyArray<A> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    const parsed = isRecord(row) ? read(row) : null;
    return parsed === null ? [] : [parsed];
  });
}

const readIncident = (row: Json): IncidentSummary | null =>
  typeof row.id !== "string"
    ? null
    : {
        id: row.id,
        title: text(row.title, row.id),
        whatBroke: text(row.whatBroke),
        status: oneOf(row.status, ["uncontained", "contained", "resolved"], "uncontained"),
        startedAt: text(row.startedAt),
        wave1Summary: textOrNull(row.wave1Summary),
        wave2ThreadId: textOrNull(row.wave2ThreadId),
      };

const readLedgerRow = (row: Json): LedgerRow | null =>
  typeof row.id !== "string"
    ? null
    : {
        id: row.id,
        incidentId: textOrNull(row.incidentId),
        summary: text(row.summary),
        status: oneOf(row.status, ["active", "reverted", "expired", "superseded"], "active"),
        appliedAt: text(row.appliedAt),
        expiresAt: textOrNull(row.expiresAt),
        revertible: row.revertible !== false,
        wave2ThreadId: textOrNull(row.wave2ThreadId),
      };

const readHandoff = (row: Json): HandoffItem | null =>
  typeof row.id !== "string"
    ? null
    : {
        id: row.id,
        title: text(row.title, row.id),
        direction: oneOf(row.direction, ["from_ben", "waiting_on_ben"], "from_ben"),
        status: oneOf(row.status, ["open", "acked", "delegated", "done"], "open"),
        deadlineAt: textOrNull(row.deadlineAt),
        unblocks: count(row.unblocks),
        threadId: textOrNull(row.threadId),
      };

const readVip = (row: Json): VipItem | null =>
  typeof row.id !== "string"
    ? null
    : {
        id: row.id,
        customer: text(row.customer),
        stage: text(row.stage),
        detail: textOrNull(row.detail),
        needsAttention: row.needsAttention === true,
        at: text(row.at),
      };

const readHealthAlert = (row: Json): CustomerHealthAlert | null =>
  typeof row.id !== "string"
    ? null
    : {
        id: row.id,
        customer: text(row.customer),
        summary: text(row.summary),
        severity: oneOf(row.severity, ["warning", "critical"], "warning"),
        at: text(row.at),
      };

function readCustomerHealth(value: unknown): CustomerHealthSummary {
  const row = isRecord(value) ? value : {};
  return {
    alerts: rows(row.alerts, readHealthAlert),
    healthyCustomers: count(row.healthyCustomers),
    totalCustomers: count(row.totalCustomers),
    dailySpendUsd: numberOrNull(row.dailySpendUsd),
    dailySpendBudgetUsd: numberOrNull(row.dailySpendBudgetUsd),
  };
}

const readNeedsYou = (row: Json): NeedsYouItem | null =>
  typeof row.id !== "string"
    ? null
    : {
        id: row.id,
        kind: oneOf(row.kind, ["decision", "review_budget"], "decision"),
        title: text(row.title, row.id),
        recommendation: text(row.recommendation),
        consequenceOfDelay: text(row.consequenceOfDelay),
        options: rows(row.options, (option) =>
          typeof option.id !== "string"
            ? null
            : {
                id: option.id,
                label: text(option.label, option.id),
                recommended: option.recommended === true,
                ...(option.requireReason === true ? { requireReason: true } : {}),
              },
        ),
        evidence: rows(row.evidence, (evidence) =>
          typeof evidence.label !== "string"
            ? null
            : {
                label: evidence.label,
                url: textOrNull(evidence.url),
                threadId: textOrNull(evidence.threadId),
              },
        ),
        threadId: textOrNull(row.threadId),
        deadlineAt: textOrNull(row.deadlineAt),
      };

const readSlotItem = (row: Json): ActiveSlotItem | null =>
  typeof row.id !== "string"
    ? null
    : {
        id: row.id,
        threadId: textOrNull(row.threadId),
        title: text(row.title, row.id),
        lane: oneOf(row.lane, ["now", "waiting", "next"], "now"),
        isIncident: row.isIncident === true,
        owner: textOrNull(row.owner),
        deadlineAt: textOrNull(row.deadlineAt),
        unblocks: count(row.unblocks),
      };

function readActiveSlots(value: unknown): ActiveSlots {
  const row = isRecord(value) ? value : {};
  return {
    used: count(row.used),
    cap: count(row.cap),
    incidentUsed: count(row.incidentUsed),
    incidentCap: count(row.incidentCap),
    incidentBorrowed: count(row.incidentBorrowed),
    incidentOverflow: count(row.incidentOverflow),
    items: rows(row.items, readSlotItem),
  };
}

export function readOpsStripSnapshot(value: unknown): OpsStripSnapshot {
  const row = isRecord(value) ? value : {};
  return {
    incidents: rows(row.incidents, readIncident),
    mitigationLedger: rows(row.mitigationLedger, readLedgerRow),
    handoffs: rows(row.handoffs, readHandoff),
    vipSignons: rows(row.vipSignons, readVip),
    customerHealth: readCustomerHealth(row.customerHealth),
    needsYou: rows(row.needsYou, readNeedsYou),
    activeSlots: readActiveSlots(row.activeSlots),
    degradedSources: Array.isArray(row.degradedSources)
      ? row.degradedSources.filter((source): source is string => typeof source === "string")
      : [],
    updatedAt: text(row.updatedAt),
  };
}

const RELATIONSHIPS = ["root", "detour", "spinoff", "fork", "subagent"] as const;

function readLineageNode(row: Json, depth: number): LineageTreeNode | null {
  if (typeof row.threadId !== "string") return null;
  return {
    threadId: row.threadId,
    title: text(row.title, row.threadId),
    relationship: oneOf(row.relationship, RELATIONSHIPS, depth === 0 ? "root" : "fork"),
    depth: count(row.depth, depth),
    status: text(row.status),
    settled: row.settled === true,
    latestCharter: textOrNull(row.latestCharter),
    activeArtifactCount: count(row.activeArtifactCount),
    openBlockers: count(row.openBlockers),
    updatedAt: text(row.updatedAt),
    children: rows(row.children, (child) => readLineageNode(child, depth + 1)),
  };
}

export function readLineageTree(value: unknown): LineageTree {
  const row = isRecord(value) ? value : {};
  const roots = rows(row.roots, (root) => readLineageNode(root, 0));
  return { roots, totalThreads: count(row.totalThreads, roots.length) };
}

function readRecallHit(row: Json): RecallHit | null {
  if (typeof row.threadId !== "string") return null;
  return {
    threadId: row.threadId,
    threadTitle: text(row.threadTitle, row.threadId),
    entryId: textOrNull(row.entryId),
    kind: text(row.kind, "decision"),
    snippet: text(row.snippet),
    date: text(row.date),
    messageId: textOrNull(row.messageId),
    turn: numberOrNull(row.turn),
  };
}

export function readRecallResult(value: unknown): RecallResult {
  const row = isRecord(value) ? value : {};
  return {
    elapsedMs: count(row.elapsedMs),
    groups: rows(row.groups, (group) => {
      const topHit = isRecord(group.topHit) ? readRecallHit(group.topHit) : null;
      if (typeof group.rootThreadId !== "string" || topHit === null) return null;
      return {
        rootThreadId: group.rootThreadId,
        rootTitle: text(group.rootTitle, group.rootThreadId),
        latestStatus: text(group.latestStatus),
        authorityScore: count(group.authorityScore),
        topHit,
        matchingNodes: rows(group.matchingNodes, (node) => {
          const hit = readRecallHit(node);
          return hit === null
            ? null
            : {
                ...hit,
                relationship: oneOf(node.relationship, RELATIONSHIPS, "fork"),
                settled: node.settled === true,
              };
        }),
      };
    }),
  };
}

/** The backend may send a capsule row as bare text or as an object with its own id. */
function readCapsuleItems(value: unknown): ReadonlyArray<CapsuleItem> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row, index): ReadonlyArray<CapsuleItem> => {
    if (typeof row === "string") return row.length > 0 ? [{ id: String(index), text: row }] : [];
    if (!isRecord(row)) return [];
    const body = text(row.text) || text(row.title) || text(row.summary);
    return body.length > 0 ? [{ id: text(row.id, String(index)), text: body }] : [];
  });
}

export function readThreadCapsule(value: unknown): ThreadCapsule {
  const row = isRecord(value) ? value : {};
  return {
    charterVersion: count(row.charterVersion),
    latestCharter: textOrNull(row.latestCharter),
    bindingConstraints: readCapsuleItems(row.bindingConstraints),
    advisoryItems: readCapsuleItems(row.advisoryItems),
    artifacts: readCapsuleItems(row.artifacts),
    openLoops: readCapsuleItems(row.openLoops),
    humanSpineCount: count(row.humanSpineCount),
  };
}

const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 45_000;

/** How requests reach the server; the app's primary environment unless a caller says otherwise. */
export interface FactoryTransport {
  readonly resolveUrl: (pathname: string, search?: Record<string, string>) => string;
  readonly readBearerToken: () => Promise<string | null>;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** The page's origin: cookies are sent only to it. */
  readonly origin: () => string;
}

const primaryTransport: FactoryTransport = {
  resolveUrl: resolvePrimaryEnvironmentHttpUrl,
  readBearerToken: readDesktopPrimaryBearerToken,
  fetch: (url, init) => fetch(url, init),
  origin: () => window.location.origin,
};

interface RequestOptions {
  readonly method?: "GET" | "POST";
  readonly body?: unknown;
  readonly search?: Record<string, string>;
  readonly signal?: AbortSignal | undefined;
}

async function request<A>(
  transport: FactoryTransport,
  path: string,
  read: (body: unknown) => A,
  options: RequestOptions = {},
): Promise<FactoryResult<A>> {
  const method = options.method ?? "GET";
  try {
    const url = transport.resolveUrl(`/api/factory${path}`, options.search);
    const bearer = await transport.readBearerToken();
    const timeout = AbortSignal.timeout(method === "GET" ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS);
    const response = await transport.fetch(url, {
      method,
      cache: "no-store",
      credentials: !bearer && new URL(url).origin === transport.origin() ? "include" : "omit",
      redirect: "error",
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      headers: {
        Accept: "application/json",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    // A server without the factory backend answers its SPA shell or a 404 for these routes.
    const isJson = response.headers.get("content-type")?.includes("application/json") === true;
    if (response.status === 404 || response.status === 501 || (response.ok && !isJson)) {
      return { status: "unavailable" };
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = isRecord(body) ? (textOrNull(body.error) ?? textOrNull(body.message)) : null;
      return { status: "failed", message: detail ?? `${response.status} ${response.statusText}` };
    }
    return { status: "ok", data: read(body) };
  } catch (cause) {
    return { status: "failed", message: cause instanceof Error ? cause.message : String(cause) };
  }
}

export function createFactoryApi(transport: FactoryTransport = primaryTransport) {
  return {
    opsStrip: (signal?: AbortSignal) =>
      request(transport, "/ops-strip", readOpsStripSnapshot, { signal }),
    opsAction: (action: OpsAction) =>
      request(
        transport,
        "/ops-action",
        (body): OpsActionResult => ({
          threadId: isRecord(body) ? textOrNull(body.threadId) : null,
        }),
        { method: "POST", body: action },
      ),
    lineage: (signal?: AbortSignal) => request(transport, "/lineage", readLineageTree, { signal }),
    recall: (query: string, signal?: AbortSignal) =>
      request(transport, "/recall", readRecallResult, { search: { q: query }, signal }),
    capsule: (threadId: string, signal?: AbortSignal) =>
      request(transport, `/thread/${encodeURIComponent(threadId)}/capsule`, readThreadCapsule, {
        signal,
      }),
  };
}

export type FactoryApi = ReturnType<typeof createFactoryApi>;

export const factoryApi = createFactoryApi();
