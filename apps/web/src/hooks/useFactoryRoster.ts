// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory roster labels stay in English.
import {
  addToRoster,
  boardRoster,
  factoryRosterServer,
  fillRoster,
  createFactoryTasksAtom,
  pinToQueueTop,
  unpinFromQueue,
  reorderQueuePinned,
  taskRosterKey,
  readdToRoster,
  removeFromRoster,
  resizeRoster,
  resolveFactoryRoster,
  selectFocus,
  type FocusLineupHistoryRow,
  type FocusRow,
} from "@t3tools/client-runtime/state/focus";
import {
  applyLineupOverlayToRoster,
  isFocusRequestError,
} from "@t3tools/client-runtime/state/factory";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { MAX_FACTORY_ROSTER_SIZE, type FactoryRosterSettings } from "@t3tools/contracts/settings";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { RegistryContext, useAtomMount, useAtomValue } from "@effect/atom-react";
import { useContext, useMemo, useState } from "react";

import { environmentServerConfigsAtom, primaryServerSettingsAtom } from "../state/server";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { environmentSnapshotAtom } from "../state/shell";
import { threadFamilies } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../state/focus";
import { useQuietThreadShells } from "../state/entities";
import { toastManager } from "../components/ui/toast";
import { useUpdateEnvironmentSettings } from "./useSettings";

export const factoryRosterServerAtom = Atom.make((get) => {
  const graphEnv = get(defaultGraphEnvironmentAtom);
  const preferred =
    graphEnv && get(environmentServerConfigsAtom).has(graphEnv)
      ? graphEnv
      : get(primaryEnvironmentIdAtom);
  return (
    factoryRosterServer(get(focusEnvironment.servers), preferred) ?? {
      environmentId: preferred,
      board: null,
    }
  );
}).pipe(Atom.withLabel("web-factory-roster-server"));

export type { FactoryTaskEntry } from "@t3tools/client-runtime/state/focus";
export const factoryTasksAtom = createFactoryTasksAtom(
  focusEnvironment,
  defaultGraphEnvironmentAtom,
);

const factoryRosterServerRosterAtom = Atom.make((get): FactoryRosterSettings => {
  const { environmentId, board } = get(factoryRosterServerAtom);
  const config = environmentId ? get(environmentServerConfigsAtom).get(environmentId) : undefined;
  return boardRoster(
    config?.settings.factoryRoster ?? get(primaryServerSettingsAtom).factoryRoster,
    board,
  );
}).pipe(Atom.withLabel("web-factory-roster-server-settings"));

export const factoryRosterSettingsAtom = Atom.make((get): FactoryRosterSettings => {
  const { environmentId } = get(factoryRosterServerAtom);
  const saved = get(factoryRosterServerRosterAtom);
  const overlay = environmentId ? get(focusEnvironment.lineup.overlayAtom(environmentId)) : null;
  return applyLineupOverlayToRoster(saved, overlay);
}).pipe(Atom.withLabel("web-factory-roster-settings"));

// A cold shell omits older settled chats. Fetch locked and queue-pinned ones without opening history.
const lockedThreads = Atom.make((get) => {
  const roster = get(factoryRosterSettingsAtom);
  const pinnedOrLocked = new Set([...roster.locked, ...(roster.queuePinned ?? [])]);
  if (!pinnedOrLocked.size) return null;
  const mount = (environmentId: EnvironmentId, threadId: ThreadId) => {
    const shell = get(environmentSnapshotAtom(environmentId));
    if (shell && !shell.threads.some((thread) => thread.id === threadId))
      get(threadFamilies.mountAtom(environmentId, threadId, "focus"));
  };
  for (const { board, environmentId } of get(focusEnvironment.servers)) {
    if (!board || board.environmentId !== environmentId) continue;
    for (const link of board.taskLinks ?? []) {
      if (link.primary !== false && pinnedOrLocked.has(taskRosterKey(link.nodeId)))
        mount(link.environmentId ?? environmentId, link.threadId);
    }
  }
  return null;
}).pipe(Atom.setIdleTTL(0));

// These fork-specific labels share one English source across the sidebar, graph and chat.
export const factoryRosterLabels = {
  done: "Task done",
  markDone: "Done",
  markDoneTooltip: "Mark done and remove from lineup",
  unlockDoneTooltip: "Remove finished task from lineup",
  lineupHistory: "Lineup history",
  lineupHistoryEmpty:
    "Tasks that leave your lineup appear here so you can reopen or re-add them anytime.",
  searchLineupHistory: "Search lineup history",
  readd: "Re-add to lineup",
  readdFailed: "Couldn\u2019t re-add the task",
  updateFailed: "Couldn\u2019t update the lineup",
  lineupFull: `The lineup is full at ${MAX_FACTORY_ROSTER_SIZE} tasks. Remove one, then re-add this task.`,
  factoryLogs: "Factory logs",
  searchFactoryLogs: "Search factory logs",
  noTasksMatch: "No Factory tasks match.",
  openInFactory: "Open in Factory",
  queuedTitle: "Task approved and queued",
  queuedDescription: "Its chat will open as soon as a worker slot frees up.",
  finished: "Task is finished",
  unlock: "Unlock from roster",
  unlockAndSettle: "Unlock & settle",
};

export const queuePinLabel = (pinned: boolean) =>
  pinned ? "Unpin from queue" : "Pin to top of queue";

/** The synced Factory lineup. An edit shows at once and falls back if the server rejects it. */
export function useFactoryRosterSettings() {
  useAtomMount(lockedThreads);
  const registry = useContext(RegistryContext);
  const graphAction = useAtomCommand(focusEnvironment.graphAction);
  const quietGraphAction = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const { environmentId: rosterEnvId } = useAtomValue(factoryRosterServerAtom);
  const saved = useAtomValue(factoryRosterSettingsAtom);
  const servers = useAtomValue(focusEnvironment.servers);
  const update = useUpdateEnvironmentSettings(rosterEnvId);
  const settings = resolveFactoryRoster(saved, servers);
  const readConfirmedSettings = () => {
    const { environmentId } = registry.get(factoryRosterServerAtom);
    const serversLive = registry.get(focusEnvironment.servers);
    const rawResult = environmentId ? registry.get(focusEnvironment.board(environmentId)) : null;
    const rawBoard = rawResult ? Option.getOrNull(AsyncResult.value(rawResult)) : null;
    const config = environmentId
      ? registry.get(environmentServerConfigsAtom).get(environmentId)
      : undefined;
    const local =
      config?.settings.factoryRoster ?? registry.get(primaryServerSettingsAtom).factoryRoster;
    return resolveFactoryRoster(boardRoster(local, rawBoard), serversLive);
  };
  const readLiveSettings = () =>
    resolveFactoryRoster(
      registry.get(factoryRosterSettingsAtom),
      registry.get(focusEnvironment.servers),
    );
  const writeSettings = (patch: { readonly factoryRoster: FactoryRosterSettings }) =>
    new Promise<AtomCommandResult<unknown, unknown>>((resolve) => {
      update(patch, {
        onSaved: () => resolve(AsyncResult.success(undefined)),
        onFailed: () => resolve(AsyncResult.failure(Cause.fail(new Error("Setting not saved")))),
      });
    });
  const edit = (
    transform: (current: FactoryRosterSettings) => FactoryRosterSettings,
    options?: { readonly quiet?: boolean; readonly onSaved?: () => void },
  ) => {
    if (!rosterEnvId) return Promise.resolve(AsyncResult.success(undefined));
    const runGraphAction = options?.quiet ? quietGraphAction : graphAction;
    return focusEnvironment.lineup
      .edit(registry, {
        environmentId: rosterEnvId,
        readBase: readConfirmedSettings,
        transform,
        writeLineup: (input) => runGraphAction({ environmentId: rosterEnvId, input }),
        writeSettings,
        onBoardRefresh: () => focusEnvironment.refreshBoardAndGraph(registry, rosterEnvId),
      })
      .then((result) => {
        if (result._tag === "Success") {
          options?.onSaved?.();
        } else if (!options?.quiet && !isAtomCommandInterrupted(result)) {
          const failure = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: factoryRosterLabels.updateFailed,
            description: isFocusRequestError(failure)
              ? failure.message
              : "Refresh Factory and try again.",
          });
        }
        return result;
      });
  };
  const readdFailed = (description: string) =>
    toastManager.add({ type: "error", title: factoryRosterLabels.readdFailed, description });
  return {
    settings,
    add: (key: string) => {
      void edit((current) => addToRoster(current, key));
    },
    /**
     * Puts a task that left the lineup back in it, growing the lineup by one seat when it is
     * full. A parked or trashed task is brought back to the board first.
     */
    readd: async (
      nodeId: string,
      options?: {
        state?: FocusLineupHistoryRow["state"];
        environmentId?: EnvironmentId;
        revision?: number | string | null;
      },
    ): Promise<boolean> => {
      const key = taskRosterKey(nodeId);
      const initial = readLiveSettings();
      const inFlight = rosterEnvId
        ? focusEnvironment.lineup.isInFlight(registry, rosterEnvId)
        : false;
      if (!inFlight && initial.locked.includes(key)) return true;
      if (!initial.locked.includes(key) && readdToRoster(initial, key) === initial) {
        readdFailed(factoryRosterLabels.lineupFull);
        return false;
      }
      const environmentId = options?.environmentId ?? rosterEnvId;
      if (!environmentId || !rosterEnvId) return false;
      const expectedRevision =
        typeof options?.revision === "number" ? { expectedRevision: options.revision } : {};
      // Trashed returns to Parked, and Parked returns to the board. The second step follows
      // the first one's new revision, so it sends none.
      const revive =
        options?.state === "trashed"
          ? ([{ action: "restore", ...expectedRevision }, { action: "unpark" }] as const)
          : options?.state === "parked"
            ? ([{ action: "unpark", ...expectedRevision }] as const)
            : [];
      for (const step of revive) {
        const result = await quietGraphAction({
          environmentId,
          input: { environmentId, nodeId, ...step },
        });
        if (result._tag === "Success") continue;
        if (!isAtomCommandInterrupted(result)) {
          const failure = squashAtomCommandFailure(result);
          readdFailed(
            isFocusRequestError(failure) ? failure.message : "Refresh Factory and try again.",
          );
        }
        return false;
      }
      const liveAfterRevive = readLiveSettings();
      if (
        !focusEnvironment.lineup.isInFlight(registry, rosterEnvId) &&
        liveAfterRevive.locked.includes(key)
      ) {
        return true;
      }
      if (
        !liveAfterRevive.locked.includes(key) &&
        readdToRoster(liveAfterRevive, key) === liveAfterRevive
      ) {
        readdFailed(factoryRosterLabels.lineupFull);
        return false;
      }
      const savedLineup = await edit((current) => readdToRoster(current, key), { quiet: true });
      if (savedLineup._tag === "Success") return true;
      if (!isAtomCommandInterrupted(savedLineup)) {
        const failure = squashAtomCommandFailure(savedLineup);
        readdFailed(
          isFocusRequestError(failure) ? failure.message : "Refresh Factory and try again.",
        );
      }
      return false;
    },
    remove: (key: string, onSaved?: () => void) => {
      void edit((current) => removeFromRoster(current, key), onSaved ? { onSaved } : undefined);
    },
    pinToQueue: (key: string) => {
      void edit((current) => pinToQueueTop(current, key));
    },
    unpinFromQueue: async (
      key: string,
      promotion?: { environmentId: EnvironmentId; expectedRevision?: number },
    ) => {
      if (promotion) {
        const result = await graphAction({
          environmentId: promotion.environmentId,
          input: { ...promotion, action: "clear_queue", nodeId: key.slice("node:".length) },
        });
        if (result._tag !== "Success") return;
      }
      void edit((current) =>
        current.queuePinned?.includes(key) ? unpinFromQueue(current, key) : current,
      );
    },
    reorderQueuePinned: (keys: readonly string[]) => {
      void edit((current) => reorderQueuePinned(current, keys));
    },
    resize: (delta: 1 | -1) => {
      void edit((current) => resizeRoster(current, delta));
    },
    fill: (queue: readonly FocusRow[]) => {
      void edit((current) => fillRoster(current, queue));
    },
  };
}

/** The lineup across every Factory chat and task, for surfaces outside the sidebar. */
export function useFactoryLineup() {
  const controls = useFactoryRosterSettings();
  const servers = useAtomValue(focusEnvironment.servers);
  const threads = useQuietThreadShells(false);
  // Only snooze wake-ups read the clock, and the sidebar owns those.
  const [now] = useState(() => new Date().toISOString());
  // oxlint-disable-next-line t3code/no-manual-memo -- keep the cross-environment selection stable when only the inspector rerenders
  const view = useMemo(
    () => selectFocus({ servers, threads, roster: controls.settings, now }),
    [servers, threads, controls.settings, now],
  );
  const { roster } = view;
  // oxlint-disable-next-line t3code/no-manual-memo -- preserve lineup card identities across unrelated graph updates
  const members = useMemo(() => {
    const rows = view.shelves.now.rows;
    // One entry per filled slot, in slot order. A member out of the current scope has no row.
    return [...roster.keys].map((key) => ({
      key,
      row: rows.find((row) => row.rosterKey === key),
    }));
  }, [roster, view]);
  const queue = view.shelves.waiting.rows;
  return {
    ...controls,
    roster,
    members,
    history: view.lineupHistory,
    /** What would take the next free slot, pinned rows first. */
    queue,
    canFill: roster.emptySlots > 0 && queue.length > 0,
    fill: () => controls.fill(queue),
  };
}
