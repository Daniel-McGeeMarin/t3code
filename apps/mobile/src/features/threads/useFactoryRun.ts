import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createFactoryTasksAtom } from "@t3tools/client-runtime/state/focus";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { factoryRuns } from "./factoryRun";

/** Every Factory task this device knows, including those the board no longer lists. */
export const factoryTasksAtom = createFactoryTasksAtom(
  focusEnvironment,
  defaultGraphEnvironmentAtom,
);

/** Every Factory task by id and by chat, over the shared index that picks each one's newest copy. */
export const factoryRunsAtom = Atom.make((get) => {
  const servers = get(focusEnvironment.servers);
  const environmentId = get(defaultGraphEnvironmentAtom);
  const page = environmentId
    ? AsyncResult.getOrElse(get(focusEnvironment.graph({ environmentId })), () => null)
    : null;
  return factoryRuns(servers, page, get(factoryTasksAtom));
});

const none = Atom.make(null);

export function useFactoryRun(target: ScopedThreadRef | string | null) {
  return useAtomValue(target === null ? none : factoryRunsAtom, (index) => {
    if (!index || target === null) return null;
    return (
      (typeof target === "string"
        ? index.tasks.get(target)
        : index.threads.get(scopedThreadKey(target))) ?? null
    );
  });
}
