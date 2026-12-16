import type { EnvironmentId, PipelineHealth } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { FocusServer } from "./state/focus.ts";

/**
 * The ids of the problems this device hid, by server. A hide replaces one
 * server's ids whole and leaves every other server's as they were.
 */
export const PipelineHealthDismissals = Schema.Record(Schema.String, Schema.Array(Schema.String));
export type PipelineHealthDismissals = typeof PipelineHealthDismissals.Type;

export interface PipelineNotice {
  readonly environmentId: EnvironmentId;
  readonly health: PipelineHealth;
  /** One id per problem shown. Hiding the notice stores exactly these. */
  readonly ids: ReadonlyArray<string>;
}

/**
 * A problem is the same one for as long as it lasts at one severity: the
 * checker rewrites its report every run, so the report's own time cannot say.
 */
function noticeIds(environmentId: EnvironmentId, health: PipelineHealth) {
  const ids = health.items.map((item) =>
    JSON.stringify([environmentId, item.key, item.severity, item.since]),
  );
  if (health.stale) ids.push(JSON.stringify([environmentId, null, health.updatedAt]));
  return ids.length ? ids : [JSON.stringify([environmentId])];
}

/**
 * The first server with a pipeline warning this device has not hidden. A hide
 * covers what was on screen, so a new problem, a worse one, a problem that
 * came back or a checker that went silent shows the warning again.
 */
export function selectPipelineNotice(
  servers: ReadonlyArray<FocusServer>,
  dismissed: PipelineHealthDismissals,
): PipelineNotice | null {
  for (const { board, environmentId, status } of servers) {
    const health = board?.pipelineHealth;
    if (!health || status === "unauthorized" || board.environmentId !== environmentId) continue;
    if (health.ok && !health.stale) continue;
    const hidden = new Set(Object.hasOwn(dismissed, environmentId) ? dismissed[environmentId] : []);
    const ids = noticeIds(environmentId, health);
    if (ids.some((id) => !hidden.has(id))) return { environmentId, health, ids };
  }
  return null;
}

/** Hides what the notice shows, for its server only. */
export function dismissPipelineNotice(
  dismissed: PipelineHealthDismissals,
  notice: PipelineNotice,
): PipelineHealthDismissals {
  return { ...dismissed, [notice.environmentId]: notice.ids };
}
