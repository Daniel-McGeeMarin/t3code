import {
  resolveEnvironmentMachineKind,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import type { CriticalPriorityEntry } from "@t3tools/contracts/settings";
import { Atom } from "effect/reactivity";

export type ThreadListProvider = Pick<
  ServerProvider,
  "instanceId" | "driver" | "enabled" | "displayName" | "accentColor" | "iconUrl"
>;

const capabilityKeys = ["threadAutoSettleOptOut"] as const;

function selectEnvironment(config: ServerConfig, isConnected: boolean) {
  return {
    isConnected,
    providers: config.providers.map(
      ({ instanceId, driver, enabled, displayName, accentColor, iconUrl }) => ({
        instanceId,
        driver,
        enabled,
        displayName,
        accentColor,
        iconUrl,
      }),
    ),
    machineKind: resolveEnvironmentMachineKind(config),
    capabilities: config.environment.capabilities,
    snoozePresets: config.settings.snoozePresets,
    highPriorityThreads: config.settings.highPriorityThreads ?? {},
    backgroundAgentThreads: config.settings.backgroundAgentThreads ?? {},
    criticalPriorityThreads: config.settings.criticalPriorityThreads ?? {},
  };
}

type ListEnvironment = ReturnType<typeof selectEnvironment>;

function sameProviders(
  left: ReadonlyArray<ThreadListProvider>,
  right: ReadonlyArray<ThreadListProvider>,
) {
  return (
    left.length === right.length &&
    left.every((provider, index) => {
      const other = right[index]!;
      return (
        provider.instanceId === other.instanceId &&
        provider.driver === other.driver &&
        provider.enabled === other.enabled &&
        provider.displayName === other.displayName &&
        provider.accentColor === other.accentColor &&
        provider.iconUrl === other.iconUrl
      );
    })
  );
}

function collectEnvironments(environments: ReadonlyMap<EnvironmentId, ListEnvironment>) {
  const providersByEnvironmentId = new Map<EnvironmentId, ReadonlyArray<ThreadListProvider>>();
  const machineByEnvironmentId = new Map<EnvironmentId, EnvironmentMachineKind>();
  // Every protocol-2 server supports these thread actions; they only wait for its config.
  const loadedEnvironmentIds = new Set<EnvironmentId>();
  const autoSettleOptOutEnvironmentIds = new Set<EnvironmentId>();
  const reorderableEnvironmentIds = new Set<EnvironmentId>();
  const snoozePresetsByEnvironmentId = new Map<EnvironmentId, ListEnvironment["snoozePresets"]>();
  const highPriorityThreadKeys = new Set<string>();
  const backgroundAgentOrderByKey = new Map<string, number>();
  const criticalPriorityByKey = new Map<string, CriticalPriorityEntry>();
  for (const [
    id,
    {
      providers,
      machineKind,
      capabilities,
      isConnected,
      snoozePresets,
      highPriorityThreads,
      backgroundAgentThreads,
      criticalPriorityThreads,
    },
  ] of environments) {
    providersByEnvironmentId.set(id, providers);
    snoozePresetsByEnvironmentId.set(id, snoozePresets);
    machineByEnvironmentId.set(id, machineKind);
    loadedEnvironmentIds.add(id);
    if (capabilities.threadAutoSettleOptOut === true) autoSettleOptOutEnvironmentIds.add(id);
    if (isConnected) reorderableEnvironmentIds.add(id);
    for (const [threadId, isHigh] of Object.entries(highPriorityThreads)) {
      if (isHigh === true) {
        highPriorityThreadKeys.add(`${id}:${threadId}`);
      }
    }
    for (const [threadId, order] of Object.entries(backgroundAgentThreads)) {
      if (typeof order === "number") {
        backgroundAgentOrderByKey.set(`${id}:${threadId}`, order);
      }
    }
    for (const [threadId, entry] of Object.entries(criticalPriorityThreads)) {
      if (entry && typeof entry.triggeredAt === "string") {
        criticalPriorityByKey.set(`${id}:${threadId}`, entry);
      }
    }
  }
  return {
    providersByEnvironmentId,
    machineByEnvironmentId,
    settlementEnvironmentIds: loadedEnvironmentIds,
    snoozeEnvironmentIds: loadedEnvironmentIds,
    pinningEnvironmentIds: loadedEnvironmentIds,
    autoSettleOptOutEnvironmentIds,
    pinReorderEnvironmentIds: reorderableEnvironmentIds,
    activeReorderEnvironmentIds: reorderableEnvironmentIds,
    titleRegenerationEnvironmentIds: loadedEnvironmentIds,
    snoozePresetsByEnvironmentId,
    highPriorityThreadKeys,
    backgroundAgentOrderByKey,
    criticalPriorityByKey,
  };
}

export function createThreadListEnvironmentsAtom(
  configsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>,
  connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>,
) {
  let previous = new Map<EnvironmentId, ListEnvironment>();
  let result = collectEnvironments(previous);
  return Atom.make((get) => {
    const configs = get(configsAtom);
    const connectedEnvironmentIds = new Set(get(connectedEnvironmentIdsAtom));
    const next = new Map<EnvironmentId, ListEnvironment>();
    let changed = configs.size !== previous.size;
    for (const [id, config] of configs) {
      const selected = selectEnvironment(config, connectedEnvironmentIds.has(id));
      const prior = previous.get(id);
      if (prior && sameProviders(prior.providers, selected.providers)) {
        selected.providers = prior.providers;
      }
      if (prior && JSON.stringify(prior.snoozePresets) === JSON.stringify(selected.snoozePresets)) {
        selected.snoozePresets = prior.snoozePresets;
      }
      if (
        prior &&
        JSON.stringify(prior.highPriorityThreads) === JSON.stringify(selected.highPriorityThreads)
      ) {
        selected.highPriorityThreads = prior.highPriorityThreads;
      }
      if (
        prior &&
        JSON.stringify(prior.backgroundAgentThreads) ===
          JSON.stringify(selected.backgroundAgentThreads)
      ) {
        selected.backgroundAgentThreads = prior.backgroundAgentThreads;
      }
      if (
        prior &&
        JSON.stringify(prior.criticalPriorityThreads) ===
          JSON.stringify(selected.criticalPriorityThreads)
      ) {
        selected.criticalPriorityThreads = prior.criticalPriorityThreads;
      }
      const unchanged =
        prior &&
        prior.providers === selected.providers &&
        prior.machineKind === selected.machineKind &&
        prior.isConnected === selected.isConnected &&
        prior.snoozePresets === selected.snoozePresets &&
        prior.highPriorityThreads === selected.highPriorityThreads &&
        prior.backgroundAgentThreads === selected.backgroundAgentThreads &&
        prior.criticalPriorityThreads === selected.criticalPriorityThreads &&
        capabilityKeys.every(
          (key) => (prior.capabilities[key] === true) === (selected.capabilities[key] === true),
        );
      next.set(id, unchanged ? prior : selected);
      if (!unchanged) changed = true;
    }
    if (changed) {
      previous = next;
      result = collectEnvironments(next);
    }
    return result;
  }).pipe(Atom.withLabel("thread-list-environments"));
}
