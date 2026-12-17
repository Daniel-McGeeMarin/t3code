import { useAtomValue } from "@effect/atom-react";
import {
  addToRoster,
  boardRoster,
  lineupChange,
  fillRoster,
  pinToQueueTop,
  removeFromRoster,
  resizeRoster,
  resolveFactoryRoster,
  selectFocus,
  unpinFromQueue,
  type FocusRow,
} from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  DEFAULT_FACTORY_ROSTER_SETTINGS,
  type FactoryRosterSettings,
} from "@t3tools/contracts/settings";
import { Atom } from "effect/reactivity";
import { useMemo, useState } from "react";

import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { serverEnvironment } from "../../state/server";
import { steadyFocusThreadShellsAtom } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

const noSettings = Atom.make(null);

export function useFactoryRoster(fallback: EnvironmentId | null) {
  const environmentId = useAtomValue(defaultGraphEnvironmentAtom) ?? fallback;
  const servers = useAtomValue(focusEnvironment.servers);
  const local =
    useAtomValue(environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noSettings)
      ?.factoryRoster ?? DEFAULT_FACTORY_ROSTER_SETTINGS;
  const board = servers.find((s) => s.environmentId === environmentId)?.board;
  const saved = useMemo(() => boardRoster(local, board), [local, board]);
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "factory lineup update",
    reportFailure: true,
  });
  const graphAction = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const [draft, setDraft] = useState<{
    readonly base: FactoryRosterSettings;
    readonly next: FactoryRosterSettings;
  } | null>(null);
  const settings = resolveFactoryRoster(draft?.base === saved ? draft.next : saved, servers);
  const write = (next: FactoryRosterSettings, onSaved?: () => void) => {
    if (!environmentId) return;
    setDraft({ base: saved, next });
    if (board?.factoryBoard || board?.factoryHealth) {
      if (
        settings.locked.length !== next.locked.length ||
        settings.locked.some((key, i) => key !== next.locked[i])
      ) {
        void graphAction({
          environmentId,
          input: lineupChange(environmentId, settings, next),
        }).then((result) => {
          if (result._tag !== "Success") setDraft(null);
          else onSaved?.();
        });
        return;
      }
      next = { ...next, locked: [] };
    }
    void update({ environmentId, input: { patch: { factoryRoster: next } } }).then((result) => {
      if (result._tag !== "Success") setDraft(null);
      else onSaved?.();
    });
  };
  return {
    settings,
    add: (key: string) => write(addToRoster(settings, key)),
    /** `onSaved` runs once the server confirms the change, such as settling an unlocked chat. */
    remove: (key: string, onSaved?: () => void) => write(removeFromRoster(settings, key), onSaved),
    pinToQueue: (key: string) => write(pinToQueueTop(settings, key)),
    /** A Check-In promotion also pins a task. Pass it to clear that pin at its source. */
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
    resize: (delta: 1 | -1) => write(resizeRoster(settings, delta)),
    fill: (queue: readonly FocusRow[]) => write(fillRoster(settings, queue)),
  };
}

/** The lineup across every Factory chat and task, for surfaces outside the thread list. */
export function useFactoryLineup(environmentId: EnvironmentId | null) {
  const controls = useFactoryRoster(environmentId);
  const servers = useAtomValue(focusEnvironment.servers);
  const threads = useAtomValue(steadyFocusThreadShellsAtom);
  // Only snooze wake-ups read the clock, and the thread list owns those.
  const [now] = useState(() => new Date().toISOString());
  const view = selectFocus({ servers, threads, roster: controls.settings, now });
  const { roster } = view;
  const rows = [...view.shelves.now.rows, ...view.shelves.blocked.rows, ...view.extraBlocked];
  // One entry per filled slot, in slot order. A member outside this client's reach has no row.
  const members = [...roster.keys].map((key) => ({
    key,
    row: rows.find((row) => row.rosterKey === key),
  }));
  const queue = view.shelves.waiting.rows;
  return {
    ...controls,
    roster,
    members,
    canFill: roster.emptySlots > 0 && queue.length > 0,
    fill: () => controls.fill(queue),
  };
}
export type FactoryLineupControls = ReturnType<typeof useFactoryLineup>;
