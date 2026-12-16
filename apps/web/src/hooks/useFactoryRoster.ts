import {
  addToRoster,
  fillEmptyRosterSlots,
  pinToQueueTop,
  unpinFromQueue,
  reorderQueuePinned,
  taskRosterKey,
  removeFromRoster,
  resizeRoster,
  selectFocus,
  type FocusRoster,
} from "@t3tools/client-runtime/state/focus";
import type { FactoryRosterSettings } from "@t3tools/contracts/settings";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useMemo, useState } from "react";

import { primaryServerSettingsAtom } from "../state/server";
import { environmentSnapshotAtom } from "../state/shell";
import { threadFamilies } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { focusEnvironment } from "../state/focus";
import { useQuietThreadShells } from "../state/entities";
import { usePrimarySettings, useUpdatePrimarySettings } from "./useSettings";

// A cold shell omits older settled chats. Fetch just the locked ones without opening history.
const lockedThreads = Atom.make((get) => {
  const locked = new Set(get(primaryServerSettingsAtom).factoryRoster.locked);
  if (!locked.size) return null;
  for (const { board, environmentId } of get(focusEnvironment.servers)) {
    if (!board || board.environmentId !== environmentId) continue;
    const links = board.taskLinks?.filter((link) => locked.has(taskRosterKey(link.nodeId)));
    if (!links?.length) continue;
    for (const link of links) {
      const targetEnv = link.environmentId ?? environmentId;
      const shell = get(environmentSnapshotAtom(targetEnv));
      if (!shell) continue;
      if (!shell.threads.some((thread) => thread.id === link.threadId))
        get(threadFamilies.mountAtom(targetEnv, link.threadId, "focus"));
    }
  }
  return null;
}).pipe(Atom.setIdleTTL(0));

// These fork-specific labels share one English source across the sidebar, graph and chat.
export const factoryRosterLabels = {
  done: "Task done",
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
  const saved = usePrimarySettings((settings) => settings.factoryRoster);
  const update = useUpdatePrimarySettings();
  const [draft, setDraft] = useState<{
    readonly base: FactoryRosterSettings;
    readonly next: FactoryRosterSettings;
  } | null>(null);
  const settings = draft?.base === saved ? draft.next : saved;
  const write = (next: FactoryRosterSettings, onSaved?: () => void) => {
    setDraft({ base: saved, next });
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
    /** Shrinking a full lineup benches its trailing members, so pass the live one. */
    resize: (delta: 1 | -1, roster: FocusRoster | null) =>
      write(resizeRoster(settings, delta, roster ? [...roster.keys] : [])),
    fill: () => write(fillEmptyRosterSlots(settings)),
  };
}
export type FactoryRosterControls = ReturnType<typeof useFactoryRosterSettings>;

/** The lineup as dealt across every Factory chat and task, for surfaces outside the sidebar. */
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
  return { ...controls, roster, members };
}
