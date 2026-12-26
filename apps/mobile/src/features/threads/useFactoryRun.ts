import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AsyncResult, Atom } from "effect/reactivity";

import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { factoryRuns } from "./factoryRun";

const runs = Atom.make((get) => {
  const servers = get(focusEnvironment.servers);
  const environmentId = get(defaultGraphEnvironmentAtom);
  const page = environmentId
    ? AsyncResult.getOrElse(get(focusEnvironment.graph({ environmentId })), () => null)
    : null;
  return factoryRuns(servers, page);
});

const none = Atom.make(null);

export function useFactoryRun(target: ScopedThreadRef | string | null) {
  return useAtomValue(target === null ? none : runs, (index) => {
    if (!index || target === null) return null;
    return (
      (typeof target === "string"
        ? index.tasks.get(target)
        : index.threads.get(scopedThreadKey(target))) ?? null
    );
  });
}
