import {
  addToRoster,
  fillEmptyRosterSlots,
  removeFromRoster,
  resizeRoster,
  selectFocus,
  type FocusRoster,
} from "@t3tools/client-runtime/state/focus";
import type { FactoryRosterSettings } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";

import { focusEnvironment } from "../state/focus";
import { useQuietThreadShells } from "../state/entities";
import { usePrimarySettings, useUpdatePrimarySettings } from "./useSettings";

/** The synced Factory lineup. An edit shows at once and falls back if the server rejects it. */
export function useFactoryRosterSettings() {
  const saved = usePrimarySettings((settings) => settings.factoryRoster);
  const update = useUpdatePrimarySettings();
  const [draft, setDraft] = useState<{
    readonly base: FactoryRosterSettings;
    readonly next: FactoryRosterSettings;
  } | null>(null);
  const settings = draft?.base === saved ? draft.next : saved;
  const write = (next: FactoryRosterSettings) => {
    setDraft({ base: saved, next });
    update({ factoryRoster: next }, { onFailed: () => setDraft(null) });
  };
  return {
    settings,
    add: (key: string) => write(addToRoster(settings, key)),
    remove: (key: string) => write(removeFromRoster(settings, key)),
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
  const view = selectFocus({ servers, threads, roster: controls.settings, now });
  const { roster } = view;
  const rows = [...view.shelves.now.rows, ...view.shelves.blocked.rows, ...view.extraBlocked];
  // One entry per filled slot, in slot order. A member out of the current scope has no row.
  const members = [...roster.keys].map((key) => ({
    key,
    row: rows.find((row) => row.rosterKey === key),
  }));
  return { ...controls, roster, members };
}
