import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  buildEmergencyThreadDisplayIndex,
  type EmergencyThreadDisplay,
} from "@t3tools/client-runtime/state/factory-board";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { focusEnvironment } from "../../state/focus";
import { factoryTasksAtom } from "./useFactoryManager";

/**
 * Every chat working an emergency, by `threadKey`. Resolved once per fleet snapshot, so a long
 * list costs each row a lookup instead of a board scan.
 */
export const emergencyThreadDisplaysAtom = Atom.make((get) =>
  buildEmergencyThreadDisplayIndex(get(focusEnvironment.servers), get(factoryTasksAtom)),
);

const none = Atom.make(null);

/** The live title and agent role of a chat working an emergency. Null for every other chat. */
export function useEmergencyThreadDisplay(
  ref: ScopedThreadRef | null,
): EmergencyThreadDisplay | null {
  return useAtomValue(
    ref ? emergencyThreadDisplaysAtom : none,
    (index) => (ref && index?.get(threadKey(ref))) || null,
  );
}

/** The live list title of a chat working an emergency. Null for every other chat. */
export function useEmergencyThreadTitle(ref: ScopedThreadRef | null): string | null {
  return useAtomValue(ref ? emergencyThreadDisplaysAtom : none, (index) => {
    const display = ref ? index?.get(threadKey(ref)) : undefined;
    return display?.title ? display.sidebarTitle : null;
  });
}
