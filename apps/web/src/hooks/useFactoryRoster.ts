// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory roster labels stay in English.
import {
  addToRoster,
  boardRoster,
  factoryRosterServer,
  fillRoster,
  orderServersForSharedTasks,
  supportsFocus,
  pinToQueueTop,
  unpinFromQueue,
  reorderQueuePinned,
  taskRosterKey,
  readdToRoster,
  removeFromRoster,
  resizeRoster,
  resolveFactoryRoster,
  rosterWrite,
  selectFocus,
  type FocusLineupHistoryRow,
  type FocusRow,
} from "@t3tools/client-runtime/state/focus";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { MAX_FACTORY_ROSTER_SIZE, type FactoryRosterSettings } from "@t3tools/contracts/settings";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  FactoryGraphNode,
  FactoryTaskSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useMemo, useState } from "react";

import { environmentServerConfigsAtom, primaryServerSettingsAtom } from "../state/server";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { environmentSnapshotAtom } from "../state/shell";
import { threadFamilies } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../state/focus";
import { useQuietThreadShells } from "../state/entities";
import { toastManager } from "../components/ui/toast";
import { useUpdateEnvironmentSettings } from "./useSettings";

const factoryRosterServerAtom = Atom.make((get) => {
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

export interface FactoryTaskEntry {
  readonly environmentId: EnvironmentId;
  readonly task: FactoryTaskSnapshot | FactoryGraphNode;
}

// The primary link moves when a new turn starts. Keep older chats addressable by their own
// environment and thread, using the same cached graph and board the sidebar already reads.
export const factoryTasksAtom = Atom.make((get) => {
  const servers = get(focusEnvironment.servers);
  const preferred = get(defaultGraphEnvironmentAtom);
  const byId = new Map<string, FactoryTaskEntry>();
  const byThread = new Map<string, FactoryTaskEntry>();
  for (const { board, environmentId, status } of orderServersForSharedTasks(servers, preferred)) {
    if (status !== "live" && status !== "stale") continue;
    const snapshot = board?.board;
    if (!snapshot) continue;
    for (const bucket of [
      snapshot.emergencies,
      snapshot.needsYou,
      snapshot.running,
      snapshot.sleeping,
      snapshot.waitingRelease,
      snapshot.ready,
      snapshot.turnsWarnings,
    ]) {
      for (const task of bucket) {
        if (!byId.has(task.id)) byId.set(task.id, { environmentId, task });
      }
    }
  }
  if (preferred && supportsFocus(servers)) {
    const graph = AsyncResult.getOrElse(
      get(focusEnvironment.graph({ environmentId: preferred })),
      () => null,
    );
    if (graph) {
      for (const nodes of [graph.nodes, graph.completedNodes]) {
        for (const node of nodes) {
          if (node.domain === "personal") continue;
          const entry = byId.get(node.id);
          const task = node.factoryTask ?? node;
          if (
            !entry ||
            (typeof entry.task.revision === "number" &&
              typeof task.revision === "number" &&
              task.revision > entry.task.revision)
          ) {
            byId.set(node.id, { environmentId: preferred, task });
          } else if (!entry.task.turns?.length && task.turns?.length) {
            byId.set(node.id, { ...entry, task: { ...entry.task, turns: task.turns } });
          }
        }
      }
    }
  }
  for (const entry of byId.values()) {
    const remember = (ref: { environmentId: EnvironmentId | null; threadId: ThreadId | null }) => {
      if (!ref.threadId) return;
      const key = scopedThreadKey({
        environmentId: ref.environmentId ?? entry.environmentId,
        threadId: ref.threadId,
      });
      if (ref === entry.task.activeAgent || !byThread.has(key)) byThread.set(key, entry);
    };
    if (entry.task.activeAgent) remember(entry.task.activeAgent);
    for (const turn of entry.task.turns ?? []) remember(turn);
  }
  return { byId, byThread };
}).pipe(Atom.withLabel("web-factory-tasks"));

export const factoryRosterSettingsAtom = Atom.make((get): FactoryRosterSettings => {
  const { environmentId, board } = get(factoryRosterServerAtom);
  const config = environmentId ? get(environmentServerConfigsAtom).get(environmentId) : undefined;
  return boardRoster(
    config?.settings.factoryRoster ?? get(primaryServerSettingsAtom).factoryRoster,
    board,
  );
}).pipe(Atom.withLabel("web-factory-roster-settings"));

// A cold shell omits older settled chats. Fetch just the locked ones without opening history.
const lockedThreads = Atom.make((get) => {
  const locked = new Set(get(factoryRosterSettingsAtom).locked);
  if (!locked.size) return null;
  const mount = (environmentId: EnvironmentId, threadId: ThreadId) => {
    const shell = get(environmentSnapshotAtom(environmentId));
    if (shell && !shell.threads.some((thread) => thread.id === threadId))
      get(threadFamilies.mountAtom(environmentId, threadId, "focus"));
  };
  for (const { board, environmentId } of get(focusEnvironment.servers)) {
    if (!board || board.environmentId !== environmentId) continue;
    for (const link of board.taskLinks ?? []) {
      if (link.primary !== false && locked.has(taskRosterKey(link.nodeId)))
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
  const graphAction = useAtomCommand(focusEnvironment.graphAction);
  const quietGraphAction = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const { environmentId: rosterEnvId } = useAtomValue(factoryRosterServerAtom);
  const saved = useAtomValue(factoryRosterSettingsAtom);
  const servers = useAtomValue(focusEnvironment.servers);
  const update = useUpdateEnvironmentSettings(rosterEnvId);
  const [draft, setDraft] = useState<{
    readonly base: FactoryRosterSettings;
    readonly next: FactoryRosterSettings;
  } | null>(null);
  const settings = resolveFactoryRoster(draft?.base === saved ? draft.next : saved, servers);
  const write = (next: FactoryRosterSettings, onSaved?: () => void) => {
    if (!rosterEnvId) return;
    setDraft({ base: saved, next });
    const target = rosterWrite(rosterEnvId, settings, next);
    if (target.kind === "settings") {
      update(target.patch, { onFailed: () => setDraft(null), ...(onSaved ? { onSaved } : {}) });
      return;
    }
    void graphAction({ environmentId: rosterEnvId, input: target.input }).then((result) => {
      if (result._tag !== "Success") setDraft(null);
      else onSaved?.();
    });
  };
  const readdFailed = (description: string) =>
    toastManager.add({ type: "error", title: factoryRosterLabels.readdFailed, description });
  return {
    settings,
    add: (key: string) => write(addToRoster(settings, key)),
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
      const next = readdToRoster(settings, key);
      if (settings.locked.includes(key)) return true;
      if (next === settings) {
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
      setDraft({ base: saved, next });
      const target = rosterWrite(rosterEnvId, settings, next);
      if (target.kind === "settings") {
        return await new Promise<boolean>((resolve) => {
          update(target.patch, {
            onSaved: () => resolve(true),
            onFailed: () => {
              setDraft(null);
              readdFailed("Refresh Factory and try again.");
              resolve(false);
            },
          });
        });
      }
      const savedLineup = await quietGraphAction({
        environmentId: rosterEnvId,
        input: target.input,
      });
      if (savedLineup._tag === "Success") return true;
      setDraft(null);
      if (!isAtomCommandInterrupted(savedLineup)) {
        const failure = squashAtomCommandFailure(savedLineup);
        readdFailed(
          isFocusRequestError(failure) ? failure.message : "Refresh Factory and try again.",
        );
      }
      return false;
    },
    remove: (key: string, onSaved?: () => void) => write(removeFromRoster(settings, key), onSaved),
    pinToQueue: (key: string) => write(pinToQueueTop(settings, key)),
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
      if (settings.queuePinned?.includes(key)) write(unpinFromQueue(settings, key));
    },
    reorderQueuePinned: (keys: readonly string[]) => write(reorderQueuePinned(settings, keys)),
    resize: (delta: 1 | -1) => write(resizeRoster(settings, delta)),
    fill: (queue: readonly FocusRow[]) => write(fillRoster(settings, queue)),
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
    canFill: roster.emptySlots > 0 && queue.length > 0,
    fill: () => controls.fill(queue),
  };
}
