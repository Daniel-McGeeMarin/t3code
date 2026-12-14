import {
  CommandId,
  DEFAULT_MODEL,
  type EnvironmentId,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import type { Entry } from "./BoardProjection.ts";
import { digest } from "./BoardProjection.ts";
import { encodeJson } from "./ThreadLedger.ts";

const decodeModel = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const launch = yield* ThreadLaunchService.ThreadLaunchService;
  const home = sql<{ projectId: string; model: string | null }>`
    SELECT p.project_id projectId, coalesce(p.default_model_selection_json,
      (SELECT json_extract(t.payload_json,'$.modelSelection') FROM orchestration_v2_projection_threads t
        WHERE t.project_id=p.project_id AND t.deleted_at IS NULL ORDER BY t.updated_at DESC LIMIT 1)) model
    FROM projection_projects p WHERE p.deleted_at IS NULL AND p.archived_at IS NULL
    ORDER BY (p.workspace_root LIKE '%/graphide-ci-base') DESC, p.created_at, p.project_id LIMIT 1`;

  return Effect.fn("ThreadLinks.resolve")(function* (
    environmentId: EnvironmentId,
    rows: readonly Entry[],
    create: boolean,
  ) {
    const resolved = new Map<string, ThreadId>();
    if (rows.length === 0) return resolved;
    const saved = yield* sql<{
      ref: string;
      thread_id: string;
    }>`SELECT ref, thread_id FROM factory_launches
        WHERE ref IN (SELECT value FROM json_each(${encodeJson([...new Set(rows.map((row) => row.ref))])}))`;
    const existing = new Map(saved.map((link) => [link.ref, link.thread_id]));
    const candidates = new Map<string, string[]>();
    for (const row of rows) {
      const ids = candidates.get(row.ref) ?? [];
      for (const link of row.links ?? []) {
        if (link.environmentId && link.environmentId !== environmentId) continue;
        // Check-In keeps prior diagnoses. A pending question names the current discussion.
        if (row.source === "workflows") ids.unshift(link.threadId);
        else ids.push(link.threadId);
      }
      candidates.set(row.ref, ids);
    }
    const ids = [
      ...new Set([...candidates].flatMap(([ref, links]) => [...links, existing.get(ref) ?? ""])),
    ];
    const active = yield* sql<{ thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND archived_at IS NULL AND thread_id IN (SELECT value FROM json_each(${encodeJson(ids)}))`;
    const available = new Set(active.map((t) => t.thread_id));
    const inbox = yield* Effect.cached(home);
    const seen = new Set<string>();
    for (const row of rows) {
      if (seen.has(row.ref)) continue;
      seen.add(row.ref);
      const previous = existing.get(row.ref);
      const linked =
        candidates.get(row.ref)?.find((id) => available.has(id)) ??
        (previous && available.has(previous) ? previous : null);
      if (linked) {
        resolved.set(row.ref, ThreadId.make(linked));
        continue;
      }
      if (!create || row.source === "threads") continue;
      const [project] = yield* inbox;
      if (!project) continue;
      // A durable launch receipt recovers a crash between thread creation and linking.
      // No initial message: creating a place to decide must never start a provider run.
      const result = yield* launch
        .launch({
          commandId: CommandId.make("focus:" + digest(environmentId, row.ref, previous)),
          projectId: ProjectId.make(project.projectId),
          title: (row.incident?.title ?? row.title).slice(0, 180),
          titleRenamed: true,
          modelSelection: Option.getOrElse(decodeModel(project.model), () => ({
            instanceId: ProviderInstanceId.make("codex"),
            model: DEFAULT_MODEL,
          })),
          runtimeMode: "approval-required",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(Effect.option);
      if (Option.isNone(result)) continue;
      const id = result.value.threadId;
      yield* sql`INSERT INTO factory_launches(ref,thread_id) VALUES(${row.ref},${id})
        ON CONFLICT(ref) DO UPDATE SET thread_id=excluded.thread_id`;
      resolved.set(row.ref, id);
    }
    return resolved;
  });
});
