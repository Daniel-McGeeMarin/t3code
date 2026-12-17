// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory roster labels stay in English.
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  addToRoster,
  boardRoster,
  lineupChange,
  fillRoster,
  pinToQueueTop,
  unpinFromQueue,
  reorderQueuePinned,
  taskRosterKey,
  removeFromRoster,
  resizeRoster,
  resolveFactoryRoster,
  selectFocus,
  type FocusRow,
} from "@t3tools/client-runtime/state/focus";
import type { FactoryRosterSettings } from "@t3tools/contracts/settings";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useMemo, useState } from "react";

import { environmentServerConfigsAtom, primaryServerSettingsAtom } from "../state/server";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { environmentSnapshotAtom } from "../state/shell";
import { threadFamilies } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../state/focus";
import { useQuietThreadShells } from "../state/entities";
import { useUpdateEnvironmentSettings } from "./useSettings";

/** Authoritative environment that owns the shared Factory Lineup (the active Check-In host, else primary). */
export const factoryRosterEnvironmentAtom = Atom.make((get): EnvironmentId | null => {
  const graphEnv = get(defaultGraphEnvironmentAtom);
  if (graphEnv && get(environmentServerConfigsAtom).has(graphEnv)) return graphEnv;
  return get(primaryEnvironmentIdAtom);
}).pipe(Atom.withLabel("web-factory-roster-environment"));

/** Shared Factory Lineup settings read from the authoritative Factory server so Desktop, Mobile, and agents stay in sync. */
export const factoryRosterSettingsAtom = Atom.make((get): FactoryRosterSettings => {
  const envId = get(factoryRosterEnvironmentAtom);
  const config = envId ? get(environmentServerConfigsAtom).get(envId) : undefined;
  const board = get(focusEnvironment.servers).find(
    (server) => server.environmentId === envId,
  )?.board;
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
  for (const key of locked) {
    if (!key.startsWith("thread:")) continue;
    const ref = parseScopedThreadKey(key.slice("thread:".length));
    if (ref) mount(ref.environmentId, ref.threadId);
  }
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
  recent: "Recently done",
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
  const rosterEnvId = useAtomValue(factoryRosterEnvironmentAtom);
  const saved = useAtomValue(factoryRosterSettingsAtom);
  const servers = useAtomValue(focusEnvironment.servers);
  const update = useUpdateEnvironmentSettings(rosterEnvId);
  const [draft, setDraft] = useState<{
    readonly base: FactoryRosterSettings;
    readonly next: FactoryRosterSettings;
  } | null>(null);
  const settings = resolveFactoryRoster(draft?.base === saved ? draft.next : saved, servers);
  const write = (next: FactoryRosterSettings, onSaved?: () => void) => {
    setDraft({ base: saved, next });
    const board = servers.find((s) => s.environmentId === rosterEnvId)?.board;
    if (rosterEnvId && (board?.factoryBoard || board?.factoryHealth)) {
      if (
        settings.locked !== next.locked &&
        (settings.locked.length !== next.locked.length ||
          settings.locked.some((key, i) => key !== next.locked[i]))
      ) {
        void graphAction({
          environmentId: rosterEnvId,
          input: lineupChange(rosterEnvId, settings, next),
        }).then((result) => {
          if (result._tag !== "Success") setDraft(null);
          else onSaved?.();
        });
        return;
      }
      next = { ...next, locked: [] };
    }
    update(
      { factoryRoster: next },
      { onFailed: () => setDraft(null), ...(onSaved ? { onSaved } : {}) },
    );
  };
  return {
    settings,
    add: (key: string) => write(addToRoster(settings, key)),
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
export type FactoryRosterControls = ReturnType<typeof useFactoryRosterSettings>;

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
    const rows = [...view.shelves.now.rows, ...view.shelves.blocked.rows, ...view.extraBlocked];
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
