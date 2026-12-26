import type { FactoryOpsStrip } from "@t3tools/contracts/factory";
import { MAX_FACTORY_ROSTER_SIZE, type FactoryRosterSettings } from "@t3tools/contracts/settings";

export function taskRosterKey(nodeId: string) {
  return `node:${nodeId}`;
}

export function threadLockKey(environmentId: string, threadId: string) {
  return `thread:${environmentId}:${threadId}`;
}

// Only a primary chat inherits its task's slot. Prefer the chat's own server when boards overlap.
export function rosterAliases(
  boards: readonly Pick<FactoryOpsStrip, "environmentId" | "taskLinks">[],
) {
  const aliases = new Map<string, string>();
  for (const board of boards) {
    for (const link of board.taskLinks ?? []) {
      const environmentId = link.environmentId ?? board.environmentId;
      const key = threadLockKey(environmentId, link.threadId);
      if (aliases.has(key) && environmentId !== board.environmentId) continue;
      aliases.set(key, link.primary === false ? key : taskRosterKey(link.nodeId));
    }
  }
  return aliases;
}

/** Resolve before counting, editing or dealing slots. The earliest lock wins. */
export function resolveRosterLocks(
  roster: FactoryRosterSettings,
  aliases: ReadonlyMap<string, string>,
): FactoryRosterSettings {
  const locked = new Set(roster.locked.map((key) => aliases.get(key) ?? key));
  return locked.size === roster.locked.length && roster.locked.every((key) => locked.has(key))
    ? roster
    : { ...roster, locked: [...locked] };
}

const ROSTER_KEY_LIMIT = 200;
const without = (keys: readonly string[], key: string) => keys.filter((k) => k !== key);
const withKey = (keys: readonly string[], key: string) =>
  [...without(keys, key), key].slice(-ROSTER_KEY_LIMIT);

export function pinToQueueTop(settings: FactoryRosterSettings, key: string): FactoryRosterSettings {
  return {
    ...settings,
    queuePinned: [key, ...without(settings.queuePinned ?? [], key)].slice(0, ROSTER_KEY_LIMIT),
  };
}

export function unpinFromQueue(
  settings: FactoryRosterSettings,
  key: string,
): FactoryRosterSettings {
  return { ...settings, queuePinned: without(settings.queuePinned ?? [], key) };
}

/** Preserve pins outside the current scope when reordering the visible queue. */
export function reorderQueuePinned(
  settings: FactoryRosterSettings,
  orderedKeys: readonly string[],
): FactoryRosterSettings {
  const pins = new Set(orderedKeys);
  for (const key of settings.queuePinned ?? []) pins.add(key);
  return { ...settings, queuePinned: [...pins].slice(0, ROSTER_KEY_LIMIT) };
}

export function removeFromRoster(
  roster: FactoryRosterSettings,
  key: string,
): FactoryRosterSettings {
  if (!roster.locked.includes(key)) return roster;
  return {
    ...roster,
    locked: without(roster.locked, key),
    benched: withKey(roster.benched, key),
    emptySlots: Math.min(roster.size, roster.emptySlots + 1),
  };
}

export function addToRoster(roster: FactoryRosterSettings, key: string): FactoryRosterSettings {
  if (roster.locked.includes(key) || roster.locked.length >= roster.size) return roster;
  return {
    ...roster,
    locked: [...roster.locked, key],
    benched: without(roster.benched, key),
    queuePinned: without(roster.queuePinned ?? [], key),
    emptySlots: Math.max(0, roster.emptySlots - 1),
  };
}

export function readdToRoster(roster: FactoryRosterSettings, key: string): FactoryRosterSettings {
  if (roster.locked.includes(key)) return roster;
  if (roster.locked.length >= roster.size && roster.size >= MAX_FACTORY_ROSTER_SIZE) return roster;
  const size =
    roster.locked.length >= roster.size
      ? Math.min(MAX_FACTORY_ROSTER_SIZE, roster.size + 1)
      : roster.size;
  return {
    ...roster,
    size,
    locked: [...roster.locked, key],
    benched: without(roster.benched, key),
    queuePinned: without(roster.queuePinned ?? [], key),
    emptySlots: Math.max(0, size - roster.locked.length - 1),
  };
}

export function setRosterSize(roster: FactoryRosterSettings, size: number): FactoryRosterSettings {
  if (size === roster.size) return roster;
  return {
    ...roster,
    size,
    locked: roster.locked.slice(0, size),
    benched: roster.locked.slice(size).reduce(withKey, roster.benched),
    emptySlots: Math.max(0, roster.emptySlots - Math.max(0, roster.size - size)),
  };
}
