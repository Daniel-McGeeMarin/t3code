import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PipelineHealth } from "@t3tools/contracts/factory";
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
  readonly kind: "stale" | "unreadable" | "degraded" | "factory_unreachable";
  readonly health?: PipelineHealth;
  readonly detail?: string | undefined;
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
  return ids.length ? ids : [JSON.stringify([environmentId, "degraded", health.degradedCount])];
}

export function pipelineChecksDown(health: PipelineHealth) {
  return health.stale || health.items.some((item) => item.key === "pipeline_health_malformed");
}

export function selectPipelineNotice(
  servers: ReadonlyArray<FocusServer>,
  dismissed: PipelineHealthDismissals,
): PipelineNotice | null {
  for (const { board, environmentId, status } of servers) {
    if (!board || status === "unauthorized" || board.environmentId !== environmentId) continue;
    const hidden = new Set(Object.hasOwn(dismissed, environmentId) ? dismissed[environmentId] : []);
    const factory = board.factoryHealth;
    const ids: string[] = [];
    if (factory?.connected === false) {
      const detail = factory.items.find((item) => item.key === "factory_unavailable")?.summary;
      const id = JSON.stringify([environmentId, "factory_unavailable", detail]);
      ids.push(id);
      if (!hidden.has(id)) return { environmentId, kind: "factory_unreachable", detail, ids };
    }
    const health = board.pipelineHealth;
    if (
      !health ||
      (!health.stale && health.ok && health.degradedCount <= 0 && !health.items.length)
    )
      continue;
    ids.push(...noticeIds(environmentId, health));
    if (ids.every((id) => hidden.has(id))) continue;
    const kind = pipelineChecksDown(health) ? (health.stale ? "stale" : "unreadable") : "degraded";
    const detail = health.items.map((item) => item.detail || item.summary || item.title).join("\n");
    return { environmentId, kind, health, detail, ids };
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
