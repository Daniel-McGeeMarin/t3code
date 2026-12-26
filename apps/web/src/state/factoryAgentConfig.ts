import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Atom } from "effect/reactivity";

import { serverEnvironment } from "./server";

/**
 * The Factory's agent registry and provider health as the Factory holds them. Nothing is cached
 * between visits: the Factory is the only copy, and other operators and failing turns change it.
 */
export const factoryAgentConfigAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    serverEnvironment.factoryGetAgentConfig.run(get.registry, { environmentId, input: {} }),
  ).pipe(Atom.withLabel(`factory-agent-config:${environmentId}`)),
);
