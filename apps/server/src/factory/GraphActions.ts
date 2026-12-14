import {
  CommandId,
  DEFAULT_MODEL,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type FactoryGraphAction,
  type FactoryGraphActionResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { digest } from "./BoardProjection.ts";
import { receipt, taskLinks, todo, type Todo } from "./GraphSource.ts";
import { decode, type SourceIO } from "./SourceIO.ts";
import { compact, FactoryError, invalid, nowIso } from "./ThreadLedger.ts";

const decodeModel = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));
const reservation = decode(
  "Check-In reservation",
  Schema.Struct({
    ok: Schema.Literal(true),
    attempt_id: Schema.NonEmptyString,
    todo,
  }),
);
const conflict = () =>
  new FactoryError({
    status: 409,
    message: "Check-In did not confirm this change. Refresh the graph.",
  });
const revision = (expectedRevision?: number) =>
  expectedRevision === undefined ? {} : { expected_revision: expectedRevision };
const currentRevision = (t: Todo) =>
  revision(typeof t.revision === "number" ? t.revision : undefined);

function coordination(task: Todo, graph: readonly Todo[]) {
  const parent = task.parent_todo_id ?? graph.find((node) => node.id === task.id)?.parent_todo_id;
  const peers = [];
  for (const node of graph) {
    if (node.id === task.id) continue;
    const relation =
      node.id === parent
        ? "parent"
        : node.parent_todo_id === task.id
          ? "child"
          : parent && node.parent_todo_id === parent
            ? "sibling"
            : null;
    if (!relation) continue;
    const links = taskLinks(node);
    const link = links[0];
    if (!link) continue;
    peers.push(
      JSON.stringify({
        relation,
        title: compact(node.title, 160),
        status: node.status,
        t3_thread_id: link.thread_id,
        environment_id:
          link.environment_id ||
          links.find((other) => other.thread_id === link.thread_id && other.environment_id)
            ?.environment_id ||
          undefined,
      }),
    );
  }
  return peers.length
    ? [
        "Task Graph Coordination",
        "These are related tasks. Use t3_thread_read to check progress and t3_thread_send to coordinate where needed. Avoid duplicating work.",
        ...peers,
      ].join("\n")
    : "";
}

export const make = Effect.fn("GraphActions.make")(function* (
  io: SourceIO,
  snapshot: Effect.Effect<readonly Todo[]>,
) {
  const sql = yield* SqlClient.SqlClient;
  const launch = yield* ThreadLaunchService.ThreadLaunchService;
  const workflows = yield* Workflows.Workflows;
  const get = Effect.fn("GraphActions.get")(function* (id: string) {
    const r = yield* io.todo("GET", "/" + id).pipe(Effect.flatMap(receipt));
    if (r.todo.id !== id) return yield* conflict();
    return r.todo;
  });
  const patch = Effect.fn("GraphActions.patch")(function* (id: string, body: object) {
    const r = yield* io.todo("PATCH", "/" + id, body).pipe(Effect.flatMap(receipt));
    if (r.todo.id !== id) return yield* conflict();
    return r.todo;
  });

  const start = Effect.fn("GraphActions.start")(function* (
    input: Extract<FactoryGraphAction, { action: "start" }>,
  ) {
    const { nodeId, environmentId } = input;
    const current = yield* get(nodeId);
    const linked = taskLinks(current)[0];
    if (linked) {
      if (linked.environment_id && linked.environment_id !== environmentId)
        return yield* new FactoryError({
          status: 409,
          message: "Open the linked chat on its original server.",
        });
      return { nodeId, environmentId, threadId: ThreadId.make(linked.thread_id) };
    }
    const workspace = current.project?.trim() ?? "";
    const projects = yield* sql<{ id: string; model: string | null; matched: number }>`
      SELECT p.project_id id, coalesce(p.default_model_selection_json,
        (SELECT json_extract(t.payload_json,'$.modelSelection') FROM orchestration_v2_projection_threads t
         WHERE t.project_id=p.project_id AND t.deleted_at IS NULL ORDER BY t.updated_at DESC LIMIT 1)) model,
         (lower(p.title)=lower(${workspace}) OR p.workspace_root=${workspace} OR
           lower(substr(p.workspace_root,-length(${workspace})-1))=lower('/'||${workspace})) matched
      FROM projection_projects p
      WHERE p.deleted_at IS NULL AND p.archived_at IS NULL
        AND (${input.projectId ?? null} IS NULL OR p.project_id=${input.projectId ?? null})
      ORDER BY matched DESC,p.created_at,p.project_id LIMIT 2`;
    const project = projects[0];
    if (!project || (projects.length > 1 && (!project.matched || projects[1]?.matched)))
      return yield* invalid("Choose a workspace for this agent.");
    if (current.status === "done" || current.triage_state === "parked")
      return yield* new FactoryError({ status: 409, message: "This task is no longer active." });

    // Check-In elects one environment. The durable T3 command receipt then owns the
    // thread and its first message, even if the final Check-In patch is interrupted.
    const existing = current.execution;
    const pending =
      existing?.phase === "starting" &&
      existing.attempt_id &&
      existing.environment_id === environmentId;
    const reserved = pending
      ? { attempt_id: existing.attempt_id, todo: current }
      : yield* io
          .todo("POST", "/" + nodeId + "/start", {
            environment_id: environmentId,
            idempotency_key:
              "t3:" + digest(environmentId, nodeId, input.expectedRevision ?? current.revision),
            ...revision(
              input.expectedRevision ??
                (typeof current.revision === "number" ? current.revision : undefined),
            ),
          })
          .pipe(Effect.flatMap(reservation));
    const task = reserved.todo;
    const attempt = reserved.attempt_id;
    if (
      !attempt ||
      task.id !== nodeId ||
      task.execution?.attempt_id !== attempt ||
      task.execution.environment_id !== environmentId ||
      task.execution.phase !== "starting" ||
      task.status === "done"
    )
      return yield* conflict();
    const prompt = (
      input.starterPrompt === undefined ? task.starter_prompt : input.starterPrompt
    )?.trim();
    const context = task.context_packet?.trim() || task.description?.trim() || task.notes?.trim();
    const content = [
      prompt,
      context || (!prompt ? task.title : ""),
      task.acceptance?.trim(),
      coordination(task, yield* snapshot),
    ]
      .filter(Boolean)
      .join("\n\n");
    const ref = "start:" + digest(environmentId, nodeId, attempt);
    const [prior] = yield* sql<{
      threadId: string;
    }>`SELECT thread_id threadId FROM factory_launches WHERE ref=${ref}`;
    let threadId: ThreadId;
    if (prior) {
      threadId = ThreadId.make(prior.threadId);
    } else {
      const launched = yield* launch
        .launch({
          commandId: CommandId.make(ref),
          projectId: ProjectId.make(project.id),
          title: task.title,
          titleRenamed: true,
          modelSelection: Option.getOrElse(decodeModel(project.model), () => ({
            instanceId: ProviderInstanceId.make("codex"),
            model: DEFAULT_MODEL,
          })),
          runtimeMode: "approval-required",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          ...(prompt ? { initialMessage: { text: content, attachments: [] } } : {}),
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new FactoryError({
                status: 503,
                cause,
                message: "Could not start the agent. Retry Start to resume this task.",
              }),
          ),
        );
      threadId = launched.threadId;
      yield* sql`INSERT OR IGNORE INTO factory_launches(ref,thread_id) VALUES(${ref},${threadId})`;
    }
    const saved = yield* patch(nodeId, {
      ...currentRevision(task),
      starter_prompt: prompt || null,
      execution: {
        attempt_id: attempt,
        environment_id: environmentId,
        thread_id: threadId,
        phase: prompt ? "working" : "idle",
      },
      t3_thread_id: threadId,
      t3_environment_id: environmentId,
      t3_status: prompt ? "working" : "ready",
    });
    if (
      saved.execution?.thread_id !== threadId ||
      saved.execution.attempt_id !== attempt ||
      saved.execution.environment_id !== environmentId
    )
      return yield* conflict();
    return { environmentId, nodeId, threadId, ...(!prompt ? { draft: content + "\n\n" } : {}) };
  });

  const create = Effect.fn("GraphActions.create")(function* (
    input: Extract<FactoryGraphAction, { title: string }>,
  ) {
    const { environmentId, action } = input;
    if (!input.title.trim()) return yield* invalid("Enter a task title.");
    const body = {
      title: input.title.trim(),
      description: input.description?.trim(),
      kind: input.kind ?? "task",
      priority: input.priority ?? "p2",
      mode: input.mode ?? "probe",
      icon: input.icon,
      starter_prompt: input.starterPrompt,
      context_packet: input.contextPacket,
      acceptance: input.acceptance,
      ...(input.project ? { project: input.project } : {}),
      owner: "dan",
      created_by: "dan",
      triage_state: "placed",
      prep_mode: "none",
      sync_handoff: false,
      ...(input.requestId
        ? { source_key: "t3:create:" + digest(environmentId, input.requestId) }
        : {}),
    };
    const { todo: created } = yield* (
      action === "add_followup"
        ? io.todo("POST", "/" + input.nodeId + "/add-followup", {
            ...body,
            ...revision(input.expectedRevision),
            depends_on: [input.nodeId],
          })
        : io.createTodo({
            ...body,
            ...(input.action === "create"
              ? { depends_on: input.dependsOn, blocks: input.blocks }
              : { parent_todo_id: input.nodeId, blocks: [input.nodeId] }),
          })
    ).pipe(Effect.flatMap(receipt));
    if (action === "add_followup" && !created.depends_on?.includes(input.nodeId))
      return yield* conflict();
    if (
      action === "attach_child" &&
      (created.parent_todo_id !== input.nodeId || !created.blocks?.includes(input.nodeId))
    )
      return yield* conflict();
    return { environmentId, nodeId: created.id };
  });

  return Effect.fn("GraphActions.apply")(function* (
    input: FactoryGraphAction,
  ): Effect.fn.Return<
    FactoryGraphActionResult,
    FactoryError | import("effect/sql/SqlError").SqlError
  > {
    const { environmentId, action } = input;
    if (action === "triage") {
      const scheduledAt = yield* nowIso;
      const { runId } = yield* workflows
        .start(
          "plan-triage",
          { scheduledAt },
          {
            idempotencyKey:
              "manual-" + digest(environmentId, input.requestId ?? scheduledAt.slice(0, 16)),
          },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new FactoryError({
                status: 503,
                cause,
                message: "Plan Triage is unavailable on this server.",
              }),
          ),
        );
      return { environmentId, nodeId: null, runId };
    }
    if ("title" in input) return yield* create(input);
    const { nodeId } = input;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(nodeId)) return yield* invalid("Choose a task.");
    if (action === "start") return yield* start(input);
    const expected = revision(input.expectedRevision);
    const post = (verb: string, data: object = {}) =>
      io.todo("POST", "/" + nodeId + "/" + verb, { ...data, ...expected }).pipe(
        Effect.flatMap(receipt),
        Effect.map((r) => r.todo),
      );
    let result: Todo;
    switch (input.action) {
      case "promote":
        result = yield* post("activate", input.slot ? { active_slot: input.slot } : {});
        if (result.status !== "active" || (input.slot && result.active_slot !== input.slot))
          return yield* conflict();
        break;
      case "park":
      case "unpark": {
        const state = action === "park" ? "parked" : "placed";
        result = yield* patch(nodeId, { ...expected, triage_state: state });
        if (result.triage_state !== state) return yield* conflict();
        break;
      }
      case "done":
        result = yield* post("done");
        if (result.status !== "done") return yield* conflict();
        break;
      case "save_prompt": {
        const prompt = input.starterPrompt?.trim() || null;
        result = yield* patch(nodeId, { ...expected, starter_prompt: prompt });
        if (result.starter_prompt !== prompt) return yield* conflict();
        break;
      }
      case "accept_prereqs":
        result = yield* post("accept-prereqs");
        if (result.proposed_prereqs?.length !== 0) return yield* conflict();
        break;
      case "submit_report":
        result = yield* post("report", {
          tier: input.tier,
          summary: input.summary,
          body: input.body,
          verified_status: input.verifiedStatus,
          safe_to_close: input.safeToClose,
        });
        if (!result.report_ref) return yield* conflict();
        break;
      case "link":
      case "unlink": {
        const { targetNodeId, edgeKind } = input;
        if (
          !targetNodeId ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(targetNodeId) ||
          nodeId === targetNodeId ||
          !edgeKind
        )
          return yield* invalid("Choose another task and a dependency type.");
        const link = action === "link";
        const current = yield* get(nodeId);
        if (input.expectedRevision !== undefined && current.revision !== input.expectedRevision)
          return yield* conflict();
        if (edgeKind === "parent") {
          if ((!link || current.parent_todo_id) && current.parent_todo_id !== targetNodeId)
            return yield* conflict();
          // Structural parent edits belong to the child. The attach-child
          // command also reclassifies it as a task and adds a blocking edge.
          // Preserve the independent dependencies when detaching a parent.
          result = yield* patch(nodeId, {
            ...currentRevision(current),
            parent_todo_id: link ? targetNodeId : null,
            ...(!link ? { blocks: current.blocks ?? [] } : {}),
          });
          if (result.parent_todo_id !== (link ? targetNodeId : null)) return yield* conflict();
        } else {
          const target = yield* get(targetNodeId);
          if (target.status === "done") return yield* conflict();
          const values = new Set(current[edgeKind]);
          // Either endpoint can own a blocking edge. Avoid writing a second copy or
          // confirming an unlink that leaves another dependency behind.
          if (edgeKind === "blocks" && target.depends_on?.includes(nodeId)) {
            if (!link) {
              if (values.has(targetNodeId)) return yield* conflict();
              const changed = yield* patch(targetNodeId, {
                ...currentRevision(target),
                depends_on: target.depends_on.filter((id) => id !== nodeId),
              });
              if (changed.depends_on?.includes(nodeId) !== false) return yield* conflict();
            }
            result = current;
            break;
          }
          if (link) values.add(targetNodeId);
          else if (!values.delete(targetNodeId)) return yield* conflict();
          result = yield* patch(nodeId, { ...currentRevision(current), [edgeKind]: [...values] });
          if (result[edgeKind]?.includes(targetNodeId) !== link) return yield* conflict();
        }
        break;
      }
    }
    if (result.id !== nodeId) return yield* conflict();
    return { environmentId, nodeId };
  });
});
