import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryGraphAction,
  FactoryGraphActionResult,
  FactoryLineupReceipt,
  FactoryOpsStrip,
} from "@t3tools/contracts/factory";
import type { FactoryRosterSettings } from "@t3tools/contracts/settings";
import { taskRosterKey } from "@t3tools/shared/factoryRoster";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { rosterWrite } from "./focus.ts";
import type { AtomCommandResult } from "./runtime.ts";

export interface FactoryLineupOverlay {
  readonly epoch: number;
  readonly lineup: readonly string[];
  readonly queuePinned: readonly string[];
  readonly lineupSize: number;
  readonly benched: readonly string[];
  readonly emptySlots: number;
}

interface FactoryLineupPollToken {
  readonly epoch: number;
  readonly pending: boolean;
}

export interface FactoryFencedBoard {
  readonly board: FactoryOpsStrip;
  /** The lineup epoch at which this board was accepted as strictly fresh, or null if fenced. */
  readonly acceptedEpoch: number | null;
}

export type FactoryLineupActionInput = Extract<FactoryGraphAction, { action: "set_lineup" }>;

type FactoryLineupResult = AtomCommandResult<FactoryGraphActionResult | void, unknown>;

interface FactoryLineupEditOptions {
  readonly environmentId: EnvironmentId;
  /** Reads the server-confirmed roster (without any unconfirmed optimistic overlay). */
  readonly readBase: () => FactoryRosterSettings;
  readonly transform: (current: FactoryRosterSettings) => FactoryRosterSettings;
  readonly writeLineup: (
    input: FactoryLineupActionInput,
  ) => Promise<AtomCommandResult<FactoryGraphActionResult, unknown>>;
  readonly writeSettings: (patch: {
    readonly factoryRoster: FactoryRosterSettings;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly onBoardRefresh?: () => void;
}

interface FactoryLineupExclusiveOptions<A, E> {
  readonly environmentId: EnvironmentId;
  readonly run: () => Promise<AtomCommandResult<A, E>>;
  readonly readBase?: () => FactoryRosterSettings;
  readonly onBoardRefresh?: () => void;
}

type LineupResolve = (result: FactoryLineupResult) => void;

type LaneEntry =
  | {
      readonly kind: "edit";
      readonly readBase: () => FactoryRosterSettings;
      readonly transform: (current: FactoryRosterSettings) => FactoryRosterSettings;
      readonly resolve: LineupResolve;
      readonly writeLineup: FactoryLineupEditOptions["writeLineup"];
      readonly writeSettings: FactoryLineupEditOptions["writeSettings"];
      readonly onBoardRefresh?: (() => void) | undefined;
    }
  | {
      readonly kind: "exclusive";
      readonly run: () => Promise<AtomCommandResult<unknown, unknown>>;
      readonly resolve: (result: AtomCommandResult<unknown, unknown>) => void;
      readonly readBase?: (() => FactoryRosterSettings) | undefined;
      readonly onBoardRefresh?: (() => void) | undefined;
    };

interface LineupLane {
  epoch: number;
  inFlight: boolean;
  overlay: FactoryLineupOverlay | null;
  /** Strictly server-confirmed lineup receipt (never an unconfirmed optimistic draft). */
  confirmedReceipt: FactoryLineupOverlay | null;
  confirmed: FactoryRosterSettings | null;
  activeTarget: FactoryRosterSettings | null;
  activeWaiters: LineupResolve[];
  queue: LaneEntry[];
  onBoardRefresh: (() => void) | null;
}

const rosterTaskId = (key: string) => (key.startsWith("node:") ? key.slice("node:".length) : key);

const sameStrings = (a: readonly string[] = [], b: readonly string[] = []) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

function sameRosterSettings(a: FactoryRosterSettings, b: FactoryRosterSettings): boolean {
  return (
    a.size === b.size &&
    a.emptySlots === b.emptySlots &&
    sameStrings(a.locked, b.locked) &&
    sameStrings(a.queuePinned, b.queuePinned) &&
    sameStrings(a.benched, b.benched)
  );
}

function lineupOverlayFromRoster(roster: FactoryRosterSettings, epoch = 0): FactoryLineupOverlay {
  return {
    epoch,
    lineup: roster.locked.map(rosterTaskId),
    queuePinned: (roster.queuePinned ?? []).map(rosterTaskId),
    lineupSize: roster.size,
    benched: [...roster.benched],
    emptySlots: roster.emptySlots,
  };
}

export function applyLineupOverlayToBoard(
  board: FactoryOpsStrip,
  overlay: FactoryLineupOverlay | null,
): FactoryOpsStrip {
  if (!overlay) return board;
  const prev = board.factoryBoard;
  if (!prev) return board;
  if (
    sameStrings(prev.lineup, overlay.lineup) &&
    sameStrings(prev.queuePinned, overlay.queuePinned) &&
    prev.lineupSize === overlay.lineupSize
  ) {
    return board;
  }
  return {
    ...board,
    factoryBoard: {
      ...prev,
      lineup: [...overlay.lineup],
      queuePinned: [...overlay.queuePinned],
      lineupSize: overlay.lineupSize,
    },
  };
}

export function applyLineupOverlayToRoster(
  roster: FactoryRosterSettings,
  overlay: FactoryLineupOverlay | null,
): FactoryRosterSettings {
  if (!overlay) return roster;
  const locked = overlay.lineup.map(taskRosterKey);
  const queuePinned = overlay.queuePinned.map(taskRosterKey);
  const size = Math.max(overlay.lineupSize, locked.length);
  if (
    roster.size === size &&
    roster.emptySlots === overlay.emptySlots &&
    sameStrings(roster.locked, locked) &&
    sameStrings(roster.queuePinned, queuePinned) &&
    sameStrings(roster.benched, overlay.benched)
  ) {
    return roster;
  }
  return {
    ...roster,
    size,
    locked,
    queuePinned,
    benched: [...overlay.benched],
    emptySlots: overlay.emptySlots,
  };
}

function rosterFromReceipt(
  target: FactoryRosterSettings,
  receipt?: FactoryLineupReceipt,
): FactoryRosterSettings {
  if (!receipt) return target;
  const locked = receipt.lineup.map(taskRosterKey);
  const queuePinned = receipt.queuePinned.map(taskRosterKey);
  const size = Math.max(receipt.lineupSize, locked.length);
  return {
    ...target,
    size,
    locked,
    queuePinned,
    emptySlots: Math.min(size, Math.max(0, target.emptySlots)),
  };
}

function preserveServerLineup(
  board: FactoryOpsStrip,
  previous: FactoryOpsStrip | null | undefined,
  confirmedReceipt: FactoryLineupOverlay | null,
): FactoryOpsStrip {
  if (confirmedReceipt) return applyLineupOverlayToBoard(board, confirmedReceipt);
  const prevBoard = previous?.factoryBoard;
  const nextBoard = board.factoryBoard;
  if (!prevBoard || !nextBoard) return board;
  if (
    sameStrings(nextBoard.lineup, prevBoard.lineup) &&
    sameStrings(nextBoard.queuePinned, prevBoard.queuePinned) &&
    nextBoard.lineupSize === prevBoard.lineupSize
  ) {
    return board;
  }
  return {
    ...board,
    factoryBoard: {
      ...nextBoard,
      lineup: [...prevBoard.lineup],
      ...(prevBoard.queuePinned !== undefined ? { queuePinned: [...prevBoard.queuePinned] } : {}),
      ...(prevBoard.lineupSize !== undefined ? { lineupSize: prevBoard.lineupSize } : {}),
    },
  };
}

function extractReceipt(value: unknown): FactoryLineupReceipt | undefined {
  if (!value || typeof value !== "object" || !("lineup" in value)) return undefined;
  const candidate = (value as { readonly lineup?: unknown }).lineup;
  if (
    candidate &&
    typeof candidate === "object" &&
    "lineup" in candidate &&
    "queuePinned" in candidate &&
    "lineupSize" in candidate
  ) {
    return candidate as FactoryLineupReceipt;
  }
  return undefined;
}

export function createFactoryLineupController() {
  const lanesByRegistry = new WeakMap<AtomRegistry.AtomRegistry, Map<EnvironmentId, LineupLane>>();
  const overlayFamily = Atom.family((_id: EnvironmentId) =>
    Atom.make<FactoryLineupOverlay | null>(null).pipe(Atom.setIdleTTL(60_000)),
  );

  const registryLanes = (registry: AtomRegistry.AtomRegistry) => {
    let lanes = lanesByRegistry.get(registry);
    if (!lanes) {
      lanes = new Map();
      lanesByRegistry.set(registry, lanes);
    }
    return lanes;
  };

  const getLane = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) => {
    const lanes = registryLanes(registry);
    let lane = lanes.get(environmentId);
    if (!lane) {
      lane = {
        epoch: 0,
        inFlight: false,
        overlay: null,
        confirmedReceipt: null,
        confirmed: null,
        activeTarget: null,
        activeWaiters: [],
        queue: [],
        onBoardRefresh: null,
      };
      lanes.set(environmentId, lane);
    }
    return lane;
  };

  const isActiveLane = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    lane: LineupLane,
  ) => lanesByRegistry.get(registry)?.get(environmentId) === lane;

  const publishOverlay = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    lane: LineupLane,
    overlay: FactoryLineupOverlay | null,
  ) => {
    lane.overlay = overlay;
    if (isActiveLane(registry, environmentId, lane)) {
      registry.set(overlayFamily(environmentId), overlay);
    }
  };

  // Server-confirmed base: never reads unconfirmed optimistic `lane.overlay`.
  const confirmedBase = (lane: LineupLane, readBase: () => FactoryRosterSettings) =>
    applyLineupOverlayToRoster(readBase(), lane.confirmedReceipt);

  const replayQueuedEdits = (
    base: FactoryRosterSettings,
    queue: readonly LaneEntry[],
  ): FactoryRosterSettings => {
    let current = base;
    for (const entry of queue) {
      if (entry.kind === "edit") current = entry.transform(current);
    }
    return current;
  };

  const resolveAllPending = (lane: LineupLane, result: FactoryLineupResult) => {
    const active = lane.activeWaiters;
    const queued = lane.queue;
    lane.activeWaiters = [];
    lane.queue = [];
    for (const resolve of active) resolve(result);
    for (const entry of queued) entry.resolve(result);
  };

  const rollbackLane = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    lane: LineupLane,
    failure: FactoryLineupResult,
  ) => {
    lane.confirmed = null;
    lane.activeTarget = null;
    lane.inFlight = false;
    lane.epoch += 1;
    // Preserve any prior confirmed receipt so partial success isn't undone by a later failure.
    const fallbackOverlay = lane.confirmedReceipt
      ? { ...lane.confirmedReceipt, epoch: lane.epoch }
      : null;
    lane.confirmedReceipt = fallbackOverlay;
    publishOverlay(registry, environmentId, lane, fallbackOverlay);
    if (isActiveLane(registry, environmentId, lane)) lane.onBoardRefresh?.();
    resolveAllPending(lane, failure);
  };

  const drain = async (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    lane: LineupLane,
  ) => {
    try {
      while (isActiveLane(registry, environmentId, lane) && lane.queue.length > 0) {
        const head = lane.queue[0]!;
        if (head.kind === "exclusive") {
          lane.queue.shift();
          lane.activeWaiters = [head.resolve as LineupResolve];
          lane.epoch += 1;
          if (head.onBoardRefresh) lane.onBoardRefresh = head.onBoardRefresh;
          const result = await head.run();
          if (!isActiveLane(registry, environmentId, lane)) {
            resolveAllPending(lane, result as FactoryLineupResult);
            return;
          }
          const active = lane.activeWaiters;
          lane.activeWaiters = [];
          if (result._tag === "Success") {
            const receipt = extractReceipt(result.value);
            if (receipt) {
              const base =
                lane.confirmed ??
                (head.readBase
                  ? confirmedBase(lane, head.readBase)
                  : {
                      size: Math.max(receipt.lineupSize, receipt.lineup.length),
                      locked: receipt.lineup.map(taskRosterKey),
                      queuePinned: receipt.queuePinned.map(taskRosterKey),
                      benched: [],
                      emptySlots: 0,
                    });
              const reconciled = rosterFromReceipt(base, receipt);
              lane.confirmed = reconciled;
              lane.confirmedReceipt = lineupOverlayFromRoster(reconciled, lane.epoch);
            }
          }
          for (const resolve of active) resolve(result as FactoryLineupResult);
          if (lane.queue.length === 0) {
            lane.inFlight = false;
            const settled = lane.confirmed
              ? lineupOverlayFromRoster(lane.confirmed, lane.epoch)
              : lane.confirmedReceipt;
            lane.confirmed = null;
            publishOverlay(registry, environmentId, lane, settled);
            lane.onBoardRefresh?.();
            return;
          }
          if (lane.confirmed) {
            const nextOptimistic = replayQueuedEdits(lane.confirmed, lane.queue);
            publishOverlay(
              registry,
              environmentId,
              lane,
              lineupOverlayFromRoster(nextOptimistic, lane.epoch),
            );
          }
          continue;
        }

        // Coalesce contiguous queued edit entries and register their waiters before running
        // any user-supplied readBase/transform so a thrown error never strands callers.
        const batch: Array<Extract<LaneEntry, { kind: "edit" }>> = [];
        while (lane.queue.length > 0 && lane.queue[0]!.kind === "edit") {
          batch.push(lane.queue.shift() as Extract<LaneEntry, { kind: "edit" }>);
        }
        lane.activeWaiters = batch.map((entry) => entry.resolve);
        const lastEntry = batch.at(-1)!;
        const base = lane.confirmed ?? confirmedBase(lane, batch[0]!.readBase);
        lane.confirmed = base;
        let target = base;
        for (const entry of batch) target = entry.transform(target);

        lane.activeTarget = target;
        const optimistic = replayQueuedEdits(target, lane.queue);
        publishOverlay(
          registry,
          environmentId,
          lane,
          lineupOverlayFromRoster(optimistic, lane.epoch),
        );

        if (sameRosterSettings(base, target)) {
          const ok = AsyncResult.success<FactoryGraphActionResult | void, unknown>(undefined);
          const active = lane.activeWaiters;
          lane.activeWaiters = [];
          lane.activeTarget = null;
          for (const resolve of active) resolve(ok);
          if (lane.queue.length === 0) {
            lane.inFlight = false;
            lane.confirmed = null;
            const settled = lineupOverlayFromRoster(base, lane.epoch);
            lane.confirmedReceipt = settled;
            publishOverlay(registry, environmentId, lane, settled);
            lane.onBoardRefresh?.();
            return;
          }
          continue;
        }

        const write = rosterWrite(environmentId, base, target);
        const result: FactoryLineupResult =
          write.kind === "lineup"
            ? await lastEntry.writeLineup(write.input)
            : await lastEntry
                .writeSettings(write.patch)
                .then((res) =>
                  res._tag === "Success"
                    ? AsyncResult.success<FactoryGraphActionResult | void, unknown>(undefined)
                    : AsyncResult.failure<FactoryGraphActionResult | void, unknown>(res.cause),
                );

        if (!isActiveLane(registry, environmentId, lane)) {
          resolveAllPending(lane, result);
          return;
        }

        if (result._tag !== "Success") {
          rollbackLane(registry, environmentId, lane, result);
          return;
        }

        const receipt = extractReceipt(result.value);
        const nextConfirmed = rosterFromReceipt(target, receipt);
        lane.confirmed = nextConfirmed;
        lane.confirmedReceipt = lineupOverlayFromRoster(nextConfirmed, lane.epoch);
        lane.activeTarget = null;
        const active = lane.activeWaiters;
        lane.activeWaiters = [];
        for (const resolve of active) resolve(result);

        if (lane.queue.length === 0) {
          lane.inFlight = false;
          lane.confirmed = null;
          const settled = lineupOverlayFromRoster(nextConfirmed, lane.epoch);
          publishOverlay(registry, environmentId, lane, settled);
          lane.onBoardRefresh?.();
          return;
        }

        // Replay remaining queued transforms on top of the server's authoritative receipt.
        const nextOptimistic = replayQueuedEdits(nextConfirmed, lane.queue);
        publishOverlay(
          registry,
          environmentId,
          lane,
          lineupOverlayFromRoster(nextOptimistic, lane.epoch),
        );
      }
      if (isActiveLane(registry, environmentId, lane)) {
        lane.inFlight = false;
        lane.confirmed = null;
        lane.activeTarget = null;
      }
    } catch (defect) {
      const failure = AsyncResult.failure<FactoryGraphActionResult | void, unknown>(
        Cause.die(defect),
      );
      rollbackLane(registry, environmentId, lane, failure);
    }
  };

  return {
    overlayAtom: (environmentId: EnvironmentId): Atom.Atom<FactoryLineupOverlay | null> =>
      overlayFamily(environmentId),
    markBoardAccepted: (
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      acceptedEpoch: number | null,
    ) => {
      if (acceptedEpoch === null) return;
      const lane = lanesByRegistry.get(registry)?.get(environmentId);
      if (!lane || lane.inFlight || !lane.overlay || acceptedEpoch < lane.overlay.epoch) return;
      const expectedEpoch = lane.epoch;
      queueMicrotask(() => {
        if (!isActiveLane(registry, environmentId, lane)) return;
        if (lane.inFlight || lane.epoch !== expectedEpoch) return;
        lane.confirmedReceipt = null;
        publishOverlay(registry, environmentId, lane, null);
      });
    },
    beginBoardPoll: (
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
    ): FactoryLineupPollToken => {
      const lane = getLane(registry, environmentId);
      return { epoch: lane.epoch, pending: lane.inFlight };
    },
    finishBoardPoll: (
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      token: FactoryLineupPollToken,
      board: FactoryOpsStrip,
      previous?: FactoryFencedBoard | null,
    ): FactoryFencedBoard => {
      const lane = getLane(registry, environmentId);
      const canAccept = !token.pending && !lane.inFlight && token.epoch === lane.epoch;
      if (canAccept) {
        lane.confirmedReceipt = null;
        // Direct callers (without `previous`) clear synchronously; query callers pass `previous`
        // and let `acceptedEpoch` supersede the overlay atomically on publication.
        if (previous === undefined && lane.overlay !== null) {
          publishOverlay(registry, environmentId, lane, null);
        }
        return { board, acceptedEpoch: token.epoch };
      }
      // Keep the query cache strictly server-confirmed so rollback never exposes rejected edits.
      return {
        board: preserveServerLineup(board, previous?.board, lane.confirmedReceipt),
        acceptedEpoch: previous?.acceptedEpoch ?? null,
      };
    },
    isInFlight: (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId): boolean =>
      lanesByRegistry.get(registry)?.get(environmentId)?.inFlight === true,
    edit: (
      registry: AtomRegistry.AtomRegistry,
      options: FactoryLineupEditOptions,
    ): Promise<FactoryLineupResult> => {
      const lane = getLane(registry, options.environmentId);
      const serverBase = confirmedBase(lane, options.readBase);
      const current = lane.inFlight
        ? replayQueuedEdits(lane.activeTarget ?? lane.confirmed ?? serverBase, lane.queue)
        : serverBase;
      const next = options.transform(current);

      // Only short-circuit a no-op when no mutation is in flight; otherwise join the pending
      // confirmation so callbacks (e.g. Unlock & settle) never run before server confirmation.
      if (!lane.inFlight && sameRosterSettings(current, next)) {
        return Promise.resolve(
          AsyncResult.success<FactoryGraphActionResult | void, unknown>(undefined),
        );
      }

      if (!sameRosterSettings(current, next)) {
        lane.epoch += 1;
        publishOverlay(
          registry,
          options.environmentId,
          lane,
          lineupOverlayFromRoster(next, lane.epoch),
        );
      }
      if (options.onBoardRefresh) lane.onBoardRefresh = options.onBoardRefresh;

      const deferred = Promise.withResolvers<FactoryLineupResult>();
      lane.queue.push({
        kind: "edit",
        readBase: options.readBase,
        transform: options.transform,
        resolve: deferred.resolve,
        writeLineup: options.writeLineup,
        writeSettings: options.writeSettings,
        onBoardRefresh: options.onBoardRefresh,
      });

      if (!lane.inFlight) {
        lane.confirmed = serverBase;
        lane.inFlight = true;
        void drain(registry, options.environmentId, lane);
      }
      return deferred.promise;
    },
    runExclusive: <A, E>(
      registry: AtomRegistry.AtomRegistry,
      options: FactoryLineupExclusiveOptions<A, E>,
    ): Promise<AtomCommandResult<A, E>> => {
      const lane = getLane(registry, options.environmentId);
      const deferred = Promise.withResolvers<AtomCommandResult<A, E>>();
      lane.queue.push({
        kind: "exclusive",
        run: options.run as () => Promise<AtomCommandResult<unknown, unknown>>,
        resolve: deferred.resolve as (result: AtomCommandResult<unknown, unknown>) => void,
        readBase: options.readBase,
        onBoardRefresh: options.onBoardRefresh,
      });
      if (!lane.inFlight) {
        if (options.readBase) {
          lane.confirmed = confirmedBase(lane, options.readBase);
        }
        lane.inFlight = true;
        void drain(registry, options.environmentId, lane);
      }
      return deferred.promise;
    },
    reset: (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) => {
      const lanes = lanesByRegistry.get(registry);
      const previous = lanes?.get(environmentId);
      lanes?.delete(environmentId);
      if (previous) {
        const interrupted = AsyncResult.failure<FactoryGraphActionResult | void, unknown>(
          Cause.interrupt(),
        );
        resolveAllPending(previous, interrupted);
      }
      registry.set(overlayFamily(environmentId), null);
    },
  };
}
