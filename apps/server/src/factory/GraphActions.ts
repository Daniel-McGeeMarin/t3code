import {
  CommandId,
  EnvironmentId,
  DEFAULT_MODEL,
  MessageId,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  taskDomain,
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
  type FactoryGraphAction,
  type FactoryGraphActionResult,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as Workflows from "../workflows/Workflows.ts";
import type { API, FactoryClient } from "./FactoryClient.ts";
import { needsStop, revocationStop } from "./FactoryLiveness.ts";
import { makeLive } from "./FactoryProgress.ts";
import { FactoryAuthority } from "./FactoryAuthority.ts";
import { digest } from "./BoardProjection.ts";
import * as ThreadStages from "./ThreadStages.ts";
import {
  load,
  list,
  project as projectGraph,
  receipt,
  primaryTaskThread,
  settlementTask,
  taskLinks,
  todo,
  type Todo,
} from "./GraphSource.ts";
import { decode, type SourceIO } from "./SourceIO.ts";
import { compact, encodeJson, FactoryError, invalid, nowIso } from "./ThreadLedger.ts";

export type GraphAction =
  | (Exclude<FactoryGraphAction, { generation: string }> & {
      intakeFields?: Pick<API["NewTask"], "lane" | "autonomy"> & { source_key?: string };
      completionNote?: string;
      primaryCaller?: ThreadId;
      reparent?: boolean;
    })
  | {
      action: "link_thread";
      nodeId: string;
      environmentId: FactoryGraphAction["environmentId"];
      threadId: ThreadId;
      expectedRevision?: number;
    };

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

// A subtask's agent starts out knowing which chat owns the parent task and how to reach it.
function parentCoordination(
  task: Todo,
  graph: readonly Todo[],
  parentThreadId: string | undefined,
  environmentId: string,
) {
  if (!task.parent_todo_id) return "";
  const parent = graph.find((node) => node.id === task.parent_todo_id);
  const links = parent ? taskLinks(parent) : [];
  const threadId = links[0]?.thread_id ?? parentThreadId;
  if (!threadId) return "";
  const machine =
    links.find((link) => link.thread_id === threadId && link.environment_id)?.environment_id ??
    environmentId;
  return [
    "Parent Task Coordination",
    "This is a subtask" +
      (parent ? " of “" + compact(parent.title, 160) + "”" : "") +
      ". The parent task's agent works in T3 thread " +
      threadId +
      " (environment " +
      machine +
      "). Read it with t3_thread_read before you start, and report results, questions and blockers back with t3_thread_send. Stay inside this subtask.",
  ].join("\n");
}

const factoryModels = {
  ship: {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-6.3-astra",
    options: [
      { id: "reasoningEffort", value: "high" },
      { id: "serviceTier", value: "default" },
    ],
  },
  probe: {
    instanceId: ProviderInstanceId.make("antigravity"),
    model: "gemini-4-neon",
    options: [{ id: "thought_level", value: "high" }],
  },
} satisfies Record<"ship" | "probe", ModelSelection>;

function taskModel(
  task: Todo,
  settings: ServerSettings,
  projectId: ProjectId,
  fallback: ModelSelection,
) {
  if (taskDomain(task) !== "factory" || (task.mode !== "ship" && task.mode !== "probe"))
    return fallback;
  const selection = factoryModels[task.mode];
  const { instanceId } = selection;
  return settings.providerInstances[instanceId]?.driver === String(instanceId) &&
    resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)
    ? selection
    : fallback;
}

// Resolve launch policy at click time. A previous chat's per-thread choices are never defaults.
export const makeLaunchDefaults = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const folders = yield* ManagedProjectFolders;
  const fs = yield* FileSystem.FileSystem;
  const settings = yield* ServerSettingsService;
  return Effect.fn("GraphActions.launchDefaults")(function* (task: {
    workspace: string;
    requireWorkspace?: boolean;
    previousThreadId: string | undefined;
    projectId: ProjectId | undefined;
  }) {
    const scratch = folders.ensureScratchProject.pipe(
      Effect.mapError(
        (cause) => new FactoryError({ status: 503, cause, message: "Could not open a workspace." }),
      ),
    );
    const selected = task.projectId ?? null;
    const workspace = task.workspace;
    const candidates = yield* sql<{ id: string; root: string; model: string | null }>`
      SELECT p.project_id id, p.workspace_root root, p.default_model_selection_json model,
        (${workspace} <> '' AND (lower(p.title)=lower(${workspace}) OR p.workspace_root=${workspace} OR
          (instr(${workspace},'/')=0 AND instr(${workspace},char(92))=0 AND
           lower(substr(replace(p.workspace_root,char(92),'/'),-length(${workspace})-1))=lower('/'||${workspace})))) AS matches_workspace,
        p.project_id=(SELECT project_id FROM orchestration_v2_projection_threads
          WHERE thread_id=${task.previousThreadId ?? null} AND deleted_at IS NULL) AS matches_previous
      FROM projection_projects p
      WHERE p.deleted_at IS NULL AND p.archived_at IS NULL
        AND (p.project_id=${selected} OR (${selected} IS NULL AND (matches_workspace OR matches_previous)))
      ORDER BY matches_workspace DESC, matches_previous DESC, p.created_at, p.project_id`;
    const project = Option.getOrUndefined(
      yield* Effect.findFirst(candidates, ({ root }) =>
        fs.stat(root).pipe(
          Effect.map((info) => info.type === "Directory"),
          Effect.orElseSucceed(() => false),
        ),
      ),
    );
    if (task.requireWorkspace && (!project || candidates.length !== 1))
      return yield* invalid("Factory requires one matching local project for its worktree.");
    if (task.projectId && !project)
      return yield* invalid(
        "The selected workspace is unavailable. Choose an existing project directory.",
      );
    const projectId = project ? ProjectId.make(project.id) : (yield* scratch).projectId;
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(
        (cause) =>
          new FactoryError({ status: 503, cause, message: "Could not read launch settings." }),
      ),
    );
    const defaults = resolveProjectSettings(current, projectId, {
      defaultModelSelection: Option.getOrNull(decodeModel(project?.model)),
    }).settings;
    const launchOptions = {
      projectId,
      titleRenamed: true,
      modelSelection: defaults.defaultModelSelection ??
        defaults.fallbackModelSelection ?? {
          instanceId: ProviderInstanceId.make("codex"),
          model: DEFAULT_MODEL,
        },
      runtimeMode: defaults.defaultRuntimeMode,
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
      createdBy: "user",
      creationSource: "server",
    } as const;
    return { launchOptions, settings: current };
  });
});

export const make = Effect.fn("GraphActions.make")(function* (
  io: SourceIO,
  snapshot: Effect.Effect<readonly Todo[]>,
) {
  const sql = yield* SqlClient.SqlClient;
  const factory = yield* FactoryAuthority;
  const live = yield* makeLive;
  const launch = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagementService;
  const stages = yield* ThreadStages.make;
  const defaults = yield* makeLaunchDefaults;
  const workflows = yield* Workflows.Workflows;
  const linkedTitle = Effect.fn("GraphActions.linkedTitle")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{
      title: string;
    }>`SELECT title FROM orchestration_v2_projection_threads WHERE thread_id=${threadId} AND deleted_at IS NULL`;
    return row?.title.slice(0, 300);
  });
  const get = Effect.fn("GraphActions.get")(function* (id: string) {
    const r = yield* io.todo("GET", "/" + id).pipe(
      Effect.flatMap(receipt),
      Effect.catchIf(
        (error) => error.status === 404,
        () =>
          io.todo("GET", "?owner=all&status=trashed").pipe(
            Effect.flatMap(list),
            Effect.flatMap(({ todos }) => {
              const todo = todos.find((item) => item.id === id);
              return todo
                ? Effect.succeed({ ok: true as const, todo })
                : Effect.fail(new FactoryError({ status: 404, message: "Task not found." }));
            }),
          ),
      ),
    );
    if (r.todo.id !== id) return yield* conflict();
    if (
      factory &&
      taskDomain(r.todo) === "factory" &&
      r.todo.kind !== "incident" &&
      r.todo.kind !== "goal"
    )
      return yield* invalid("Factory task not found.");
    return r.todo;
  });
  const patch = Effect.fn("GraphActions.patch")(function* (id: string, body: object) {
    const r = yield* io.todo("PATCH", "/" + id, body).pipe(Effect.flatMap(receipt));
    if (r.todo.id !== id) return yield* conflict();
    return r.todo;
  });

  const setParked = Effect.fn("GraphActions.setParked")(function* (current: Todo, parked: boolean) {
    const state = parked ? "parked" : "placed";
    const result = yield* patch(current.id, {
      ...currentRevision(current),
      triage_state: state,
      ...(parked ? { crammed_at: null, queue_top_at: null } : {}),
    });
    if (result.triage_state !== state) return yield* conflict();
    return result;
  });

  const downstream = Effect.fn("GraphActions.downstream")(function* (
    task: Todo,
    environmentId: FactoryGraphAction["environmentId"],
  ) {
    const graph = projectGraph(
      yield* load(io, [task.id]),
      environmentId,
      yield* nowIso,
      new Map(),
      true,
    );
    const node = graph.nodes.find((n) => n.id === task.id);
    if (!node && task.status !== "done") return yield* conflict();
    const ids = new Set(node?.unlocksIds);
    return graph.nodes
      .filter((t) => ids.has(t.id))
      .sort((a, b) => a.priority.localeCompare(b.priority) || a.title.localeCompare(b.title));
  });
  const requireOwned = (task: Todo, primaryOwner: string) =>
    task.owner && task.owner !== primaryOwner
      ? Effect.fail(
          new FactoryError({ status: 403, message: "Only the task owner can make this change." }),
        )
      : Effect.void;

  const promoteLinkedThread = (threadId: ThreadId) =>
    threads.promoteToFactory(threadId).pipe(
      Effect.mapError(
        (cause) =>
          new FactoryError({
            status: 409,
            cause,
            message: "Task linked. Retry to sync Factory mode.",
          }),
      ),
    );

  const wakeLinkedThread = Effect.fn("GraphActions.wakeLinkedThread")(function* (
    nodeId: string,
    threadId: ThreadId,
  ) {
    const [thread] = yield* sql<{
      settledAt: string | null;
      snoozedUntil: string | null;
      updatedAt: string;
      settled: number;
    }>`
      SELECT json_extract(payload_json,'$.settledAt') settledAt,
        json_extract(payload_json,'$.snoozedUntil') snoozedUntil,
        updated_at updatedAt,
        json_extract(payload_json,'$.settledOverride') IS 'settled' settled
      FROM orchestration_v2_projection_threads WHERE thread_id=${threadId} AND deleted_at IS NULL`;
    if (!thread) return;
    if (thread.snoozedUntil) {
      yield* threads
        .dispatch({
          type: "thread.unsnooze",
          commandId: CommandId.make(
            "factory:unsnooze:" + digest(nodeId, threadId, thread.snoozedUntil),
          ),
          threadId,
          reason: "user",
        })
        .pipe(Effect.ignore);
    }
    if (thread.settled || thread.settledAt) {
      yield* threads
        .dispatch({
          type: "thread.unsettle",
          commandId: CommandId.make(
            "factory:resume:" + digest(nodeId, threadId, thread.settledAt ?? thread.updatedAt),
          ),
          threadId,
          reason: "user",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new FactoryError({
                status: 503,
                cause,
                message: "Could not resume the linked chat.",
              }),
          ),
        );
    }
  });

  const reserveStart = Effect.fn("GraphActions.reserveStart")(function* (
    input: Extract<FactoryGraphAction, { action: "start" }>,
    current: Todo,
  ) {
    const { nodeId, environmentId } = input;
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
    return task;
  });

  const start = Effect.fn("GraphActions.start")(function* (
    input: Extract<FactoryGraphAction, { action: "start" | "discuss" | "regenerate" }>,
    current: Todo,
  ) {
    const { nodeId, environmentId } = input;
    const linked = input.action === "start" && taskLinks(current)[0];
    if (
      input.action === "start" &&
      input.resumeThreadId &&
      (!linked ||
        linked.thread_id !== input.resumeThreadId ||
        current.status === "done" ||
        (input.expectedRevision !== undefined && current.revision !== input.expectedRevision))
    )
      return yield* conflict();
    if (linked) {
      if (linked.environment_id && linked.environment_id !== environmentId)
        return yield* new FactoryError({
          status: 409,
          message: "Open the linked chat on its original server.",
        });
      const threadId = ThreadId.make(linked.thread_id);
      if (current.triage_state === "parked") yield* setParked(current, false);
      yield* wakeLinkedThread(nodeId, threadId);
      return { nodeId, environmentId, threadId };
    }
    if (
      input.action !== "discuss" &&
      (current.status === "done" || current.triage_state === "parked")
    )
      return yield* new FactoryError({ status: 409, message: "This task is no longer active." });

    const regenerate = input.action === "regenerate";
    const previous = regenerate ? taskLinks(current)[0] : undefined;
    if (
      regenerate &&
      ((input.threadId && previous?.thread_id !== input.threadId) ||
        (previous?.environment_id && previous.environment_id !== environmentId) ||
        (current.execution &&
          (!current.execution.attempt_id || current.execution.environment_id !== environmentId)))
    )
      return yield* conflict();
    const { launchOptions, settings } = yield* defaults({
      previousThreadId: previous?.thread_id,
      workspace: current.project?.trim() || "",
      projectId: input.action === "regenerate" ? undefined : input.projectId,
    });
    if (input.action === "discuss") {
      const blocked = yield* downstream(current, environmentId);
      const text = [
        "Check the status of this teammate’s task and draft a short follow-up for me. Leave the task and its ownership unchanged. Do not send the draft.",
        encodeJson({
          title: current.title,
          owner: current.owner,
          status: current.status,
          description: current.description || current.notes || current.detail || "",
          blocks: blocked.map(({ title, priority }) => ({ title, priority })),
        }),
      ].join("\n\n");
      const result = yield* launch
        .launch({
          ...launchOptions,
          commandId: CommandId.make("discuss:" + digest(environmentId, nodeId, input.requestId)),
          title: current.landmark?.trim() || current.title,
          initialMessage: { text, attachments: [], asErrand: true },
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new FactoryError({ status: 503, cause, message: "Could not start the discussion." }),
          ),
        );
      return { environmentId, nodeId, threadId: result.threadId };
    }
    const task = regenerate ? current : yield* reserveStart(input, current);
    const prompt = (
      regenerate || input.starterPrompt === undefined ? task.starter_prompt : input.starterPrompt
    )?.trim();
    const context = task.context_packet?.trim() || task.description?.trim() || task.notes?.trim();
    const graph = yield* snapshot;
    const content = [
      ...(regenerate
        ? [
            "Regenerated from latest task state and current repository HEAD. Verify assumptions against current code rather than prior runs.",
            task.landmark?.trim() || task.title,
            task.depends_on?.length ? "Depends on: " + task.depends_on.join(", ") : "",
            task.blocks?.length ? "Blocks: " + task.blocks.join(", ") : "",
          ]
        : []),
      parentCoordination(
        task,
        graph,
        input.action === "start" ? input.parentThreadId : undefined,
        environmentId,
      ),
      prompt,
      context || (!prompt && !regenerate ? task.title : ""),
      task.acceptance?.trim(),
      coordination(task, graph),
    ]
      .filter(Boolean)
      .join("\n\n");
    const ref = regenerate
      ? "regenerate:" + digest(environmentId, nodeId, previous?.thread_id, task.mode, content)
      : "start:" + digest(environmentId, nodeId, task.execution?.attempt_id);
    const [prior] = yield* sql<{
      threadId: string;
    }>`SELECT thread_id threadId FROM factory_launches WHERE ref=${ref}`;
    let threadId: ThreadId;
    if (prior) {
      threadId = ThreadId.make(prior.threadId);
    } else {
      const id = ThreadId.make("task-" + digest(ref));
      const isFactoryTask = taskDomain(task) === "factory";
      const plan = regenerate ? task.mode === "probe" : task.mode !== "ship" && !prompt;
      const initialStage = plan ? "plan" : "working";
      const workspaceStrategy =
        regenerate && isFactoryTask && task.mode === "ship"
          ? yield* launch.resolveClientWorkspaceStrategy({
              projectId: launchOptions.projectId,
              workspaceStrategy: {
                type: "worktree",
                baseRef: "origin/main",
                startFromOrigin: true,
              },
            })
          : launchOptions.workspaceStrategy;
      if (isFactoryTask) yield* stages.initialize(id, initialStage);
      const launched = yield* launch
        .launch({
          commandId: CommandId.make(ref),
          ...launchOptions,
          workspaceStrategy,
          modelSelection: taskModel(
            task,
            settings,
            launchOptions.projectId,
            launchOptions.modelSelection,
          ),
          isFactory: isFactoryTask,
          interactionMode: isFactoryTask && initialStage === "plan" ? "plan" : "default",
          threadId: id,
          title: task.landmark?.trim() || task.title,
          ...(regenerate || prompt ? { initialMessage: { text: content, attachments: [] } } : {}),
        })
        .pipe(
          Effect.onError(() =>
            isFactoryTask ? stages.discardUnlaunched(id).pipe(Effect.orDie) : Effect.void,
          ),
          Effect.mapError(
            (cause) =>
              new FactoryError({
                status: 503,
                cause,
                message: regenerate
                  ? "Could not regenerate the task chat."
                  : "Could not start the agent. Retry Start to resume this task.",
              }),
          ),
        );
      threadId = launched.threadId;
      yield* sql`INSERT OR IGNORE INTO factory_launches(ref,thread_id) VALUES(${ref},${threadId})`;
    }
    const working = regenerate ? task.mode === "ship" : !!prompt;
    const status = working ? "working" : "ready";
    const thread_title =
      (yield* linkedTitle(threadId)) ?? (task.landmark || task.title).slice(0, 300);
    let linkedTask = task;
    if (regenerate) {
      const { todo } = yield* io
        .todo("POST", "/" + nodeId + "/threads", {
          ...currentRevision(task),
          thread_title,
          thread_id: threadId,
          environment_id: environmentId,
          role: working ? "primary" : "prep",
          status,
        })
        .pipe(Effect.flatMap(receipt));
      if (
        todo.id !== nodeId ||
        todo.status === "done" ||
        todo.triage_state === "parked" ||
        todo.execution?.attempt_id !== task.execution?.attempt_id ||
        (previous &&
          taskLinks(todo)[0]?.thread_id !== previous.thread_id &&
          taskLinks(todo)[0]?.thread_id !== threadId) ||
        !taskLinks(todo).some(
          (link) => link.thread_id === threadId && link.environment_id === environmentId,
        )
      )
        return yield* conflict();
      linkedTask = todo;
    }
    // Check-In only accepts an execution update against an existing reservation.
    // Workflow-created tasks can have a primary link without a reservation.
    const attempt = task.execution?.attempt_id;
    const saved = yield* patch(nodeId, {
      ...currentRevision(linkedTask),
      ...(regenerate
        ? {
            t3_thread_url:
              linkedTask.t3_threads?.find((link) => link.thread_id === threadId)?.url ?? null,
          }
        : { starter_prompt: prompt || null }),
      ...(attempt
        ? {
            execution: {
              attempt_id: attempt,
              environment_id: environmentId,
              thread_id: threadId,
              phase: working ? "working" : "idle",
            },
          }
        : {}),
      thread_title,
      t3_thread_id: threadId,
      t3_environment_id: environmentId,
      t3_status: status,
    });
    if (
      primaryTaskThread(saved, environmentId) !== threadId ||
      (attempt &&
        (saved.execution?.thread_id !== threadId ||
          saved.execution.attempt_id !== attempt ||
          saved.execution.environment_id !== environmentId))
    )
      return yield* conflict();
    if (previous && previous.thread_id !== threadId) {
      yield* Effect.gen(function* () {
        const [open] = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads
          WHERE thread_id=${previous.thread_id} AND deleted_at IS NULL AND archived_at IS NULL
          AND json_extract(payload_json,'$.settledOverride') IS NOT 'settled'
          AND json_extract(payload_json,'$.settledAt') IS NULL`;
        if (open)
          yield* threads.settleThread({
            commandId: CommandId.make(ref + ":settle"),
            threadId: ThreadId.make(previous.thread_id),
            byOwnAgent: false,
          });
      }).pipe(Effect.ignoreCause({ log: true }));
    }
    return {
      environmentId,
      nodeId,
      threadId,
      ...(!regenerate && !prompt ? { draft: content + "\n\n" } : {}),
    };
  });

  const sendToParent = Effect.fn("GraphActions.sendToParent")(function* (
    input: Extract<FactoryGraphAction, { action: "send_to_parent" }>,
    current: Todo,
  ) {
    const { nodeId, environmentId } = input;
    if (current.status === "done" || current.triage_state === "parked")
      return yield* new FactoryError({ status: 409, message: "This task is no longer active." });
    if (!current.parent_todo_id) return yield* invalid("This task has no parent task.");
    if (taskLinks(current)[0])
      return yield* new FactoryError({ status: 409, message: "This subtask already has a chat." });
    const parent = yield* get(current.parent_todo_id);
    const link = taskLinks(parent)[0];
    if (!link || parent.status === "done")
      return yield* new FactoryError({
        status: 409,
        message: "The parent task has no open chat. Start this subtask as its own agent.",
      });
    const machine =
      link.environment_id ??
      taskLinks(parent).find((other) => other.thread_id === link.thread_id && other.environment_id)
        ?.environment_id;
    if (machine && machine !== environmentId)
      return yield* new FactoryError({
        status: 409,
        message: "Open the parent chat on its original server.",
      });
    const threadId = ThreadId.make(link.thread_id);
    const context =
      current.context_packet?.trim() || current.description?.trim() || current.notes?.trim();
    const text = [
      "Take on this subtask in this chat. It belongs to the task you are already working on, so no separate agent will start for it.",
      "Subtask: " + current.title.trim(),
      context,
      current.acceptance?.trim() ? "Acceptance:\n" + current.acceptance.trim() : "",
      current.starter_prompt?.trim(),
    ]
      .filter(Boolean)
      .join("\n\n");
    // The same revision replays the same receipt, so a retried click never sends twice.
    const ref = "send-to-parent:" + digest(environmentId, nodeId, threadId, current.revision);
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(ref),
        messageId: MessageId.make(ref),
        threadId,
        createdBy: "user",
        creationSource: "server",
        text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new FactoryError({
              status: 503,
              cause,
              message: "Could not send the subtask to the parent chat.",
            }),
        ),
      );
    // The parent chat has the work either way. The link only lets the graph show who has it.
    yield* io
      .todo("POST", "/" + nodeId + "/threads", {
        thread_id: threadId,
        environment_id: environmentId,
        thread_title: yield* linkedTitle(threadId),
        role: "related",
        status: "working",
      })
      .pipe(Effect.ignore);
    return { environmentId, nodeId, threadId };
  });

  const intake = Effect.fn("Factory.intake")(function* (
    input: Extract<GraphAction, { title: string }>,
    source?: Todo,
  ) {
    if (!factory) return yield* invalid("Factory is unavailable.");
    const client = yield* factory.operator;
    const brief = [input.description, input.starterPrompt, input.contextPacket]
      .map((s) => s?.trim())
      .filter(Boolean)
      .join("\n\n");
    const followed =
      source ??
      (input.action === "add_followup"
        ? (yield* snapshot).find((todo) => todo.id === input.nodeId)
        : undefined);
    const inherited = followed?.factoryTask?.origin;
    const checkinOrigin =
      followed?.t3_thread_id && followed.t3_environment_id
        ? {
            kind: "chat" as const,
            thread_id: followed.t3_thread_id,
            environment_id: followed.t3_environment_id,
          }
        : undefined;
    const origin: API["OriginInput"] =
      inherited && inherited.kind !== "legacy"
        ? ({
            kind: inherited.kind,
            ...(inherited.thread_id ? { thread_id: inherited.thread_id } : {}),
            ...(inherited.environment_id ? { environment_id: inherited.environment_id } : {}),
            ...(inherited.incident_key ? { incident_key: inherited.incident_key } : {}),
            ...(inherited.pr_url ? { pr_url: inherited.pr_url } : {}),
          } as API["OriginInput"])
        : checkinOrigin
          ? checkinOrigin
          : input.primaryCaller
            ? input.kind === "incident"
              ? {
                  kind: "incident",
                  thread_id: input.primaryCaller,
                  environment_id: input.environmentId,
                  incident_key: input.intakeFields?.source_key ?? input.title.trim(),
                }
              : {
                  kind: "chat",
                  thread_id: input.primaryCaller,
                  environment_id: input.environmentId,
                }
            : { kind: "system" };
    const body: API["NewTaskInput"] = {
      source_kind: source ? "t3.personal" : input.kind === "incident" ? "incident" : "t3",
      source_key:
        source?.id ??
        input.intakeFields?.source_key ??
        digest(input.environmentId, input.requestId ?? SecureRandom.uuidV4Unsafe()),
      created_by: factory.actor,
      origin,
      title: input.title.trim(),
      priority: input.priority ?? "p2",
      autonomy: input.intakeFields?.autonomy ?? (input.mode === "ship" ? "auto" : "human"),
      lane: input.intakeFields?.lane ?? (input.kind === "incident" ? "repair" : "product"),
      ...(brief ? { brief } : {}),
      ...(input.acceptance?.trim() ? { acceptance: input.acceptance.trim() } : {}),
      ...(input.project?.trim() ? { project: input.project.trim() } : {}),
    };
    const depends =
      input.action === "create"
        ? (input.dependsOn ?? [])
        : input.action === "add_followup"
          ? [input.nodeId]
          : [];
    const blocks = input.action === "create" ? (input.blocks ?? []) : [];
    const targets = yield* Effect.forEach(blocks, (id) => client.task(id), { concurrency: 4 });
    yield* Effect.forEach(depends, (id) => client.task(id), { concurrency: 4, discard: true });
    const task = yield* input.action === "attach_child"
      ? client.subtask(input.nodeId, body)
      : client.create(body);
    if (!task.id || task.source_key !== body.source_key)
      return yield* invalid("Unexpected Factory intake receipt.");
    if (depends.length && !depends.every((id) => task.blocked_by.includes(id)))
      yield* client.dependencies(task.id, {
        expected_revision: task.revision,
        depends_on: [...new Set([...task.blocked_by, ...depends])],
      });
    for (const target of targets)
      if (!target.blocked_by.includes(task.id))
        yield* client.dependencies(target.id, {
          expected_revision: target.revision,
          depends_on: [...target.blocked_by, task.id],
        });
    return { environmentId: input.environmentId, nodeId: task.id };
  });
  const create = Effect.fn("GraphActions.create")(function* (
    input: Extract<GraphAction, { title: string }>,
  ) {
    const { environmentId, action } = input;
    if (!input.title.trim()) return yield* invalid("Enter a task title.");
    if (factory && taskDomain(input) === "factory") return yield* intake(input);
    const primaryOwner = yield* io.primaryOwner;
    const body = {
      title: input.title.trim(),
      description: input.description?.trim(),
      kind: input.kind ?? "task",
      ...(input.domain ? { domain: input.domain } : {}),
      priority: input.priority ?? "p2",
      mode: input.mode ?? "probe",
      icon: input.icon,
      starter_prompt: input.starterPrompt,
      context_packet: input.contextPacket,
      acceptance: input.acceptance,
      ...(input.project ? { project: input.project } : {}),
      owner: primaryOwner,
      created_by: primaryOwner,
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
    input: GraphAction,
  ): Effect.fn.Return<
    FactoryGraphActionResult,
    FactoryError | import("effect/sql/SqlError").SqlError
  > {
    const { environmentId, action } = input;
    if (action === "set_lineup") return yield* invalid("Use the Factory lineup.");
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
    if (action === "create") return yield* create(input);
    if ("taskId" in input) {
      const { taskId, expectedRevision } = input;
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(taskId)) return yield* invalid("Choose a task.");
      if (!factory) {
        if (input.action === "resolve_gate")
          return yield* invalid("Gate resolution requires Factory.");
        const current = yield* get(taskId);
        yield* requireOwned(current, yield* io.primaryOwner);
        if (expectedRevision !== undefined && current.revision !== expectedRevision)
          return yield* conflict();
        const mode = input.autonomy === "auto" ? "ship" : "probe";
        const changed = yield* patch(taskId, { ...currentRevision(current), mode });
        if (changed.mode !== mode) return yield* conflict();
        return { environmentId, nodeId: taskId };
      }
      const client = yield* factory.operator;
      const current = yield* client.task(taskId);
      const stale = () =>
        new FactoryError({ status: 409, message: "Factory task changed. Refresh the graph." });
      if (
        current.id !== taskId ||
        (expectedRevision !== undefined && current.revision !== expectedRevision)
      )
        return yield* stale();
      const expected_revision = current.revision;
      if (input.action === "set_autonomy") {
        const changed = yield* client.edit(taskId, { expected_revision, autonomy: input.autonomy });
        if (changed.id !== taskId || changed.autonomy !== input.autonomy) return yield* stale();
      } else {
        const gate: API["Gate"] | null = current.gate;
        if (!gate?.options.some((o) => o.id === input.optionId)) return yield* stale();
        yield* factory.resolve(current, input.optionId, input.note);
      }
      return { environmentId, nodeId: taskId };
    }
    const { nodeId } = input;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(nodeId)) return yield* invalid("Choose a task.");
    if (factory) {
      const rows = yield* snapshot;
      const moved = rows.find(
        (t) => t.factoryTask?.source_kind === "t3.personal" && t.factoryTask.source_key === nodeId,
      );
      if (moved) {
        if (input.action === "set_domain" && input.domain === "factory")
          return { environmentId, nodeId: moved.id };
        return yield* invalid("This task moved to Factory. Refresh the graph.");
      }
      const known = rows.find((t) => t.id === nodeId);
      const remote =
        known && !known.factoryTask
          ? null
          : yield* factory.client.task(nodeId).pipe(
              Effect.catchIf(
                (e) => e.status === 404 && !known,
                () => Effect.succeed(null),
              ),
            );
      if (remote) {
        if (
          remote.id !== nodeId ||
          (input.expectedRevision !== undefined && remote.revision !== input.expectedRevision)
        )
          return yield* new FactoryError({
            status: 409,
            message: "Factory task changed. Refresh the graph.",
          });
        if (input.action === "done" && "primaryCaller" in input && input.primaryCaller) {
          const [liveAttempt] = yield* sql<{ live: number }>`
            SELECT 1 live FROM factory_leases
            WHERE factory_task_id=${nodeId} AND environment_id=${environmentId}
              AND state IN ('launching','active','cancelling') LIMIT 1`;
          const origin = remote.origin;
          const originAllowed =
            !liveAttempt &&
            origin.kind !== "legacy" &&
            origin.thread_id === input.primaryCaller &&
            origin.environment_id === environmentId;
          if (
            !originAllowed &&
            (!known || primaryTaskThread(known, environmentId) !== input.primaryCaller)
          )
            return yield* invalid(
              "Only the task attempt or its origin chat can complete this task.",
            );
        }
        if ("title" in input) {
          if (input.domain === "personal")
            return yield* invalid("Factory children must belong to Factory.");
          return yield* create({ ...input, domain: "factory" });
        }
        let target = remote;
        let expected_revision = remote.revision;
        let operator: FactoryClient | undefined;
        if (
          input.action === "start" &&
          remote.autonomy === "human" &&
          input.starterPrompt !== undefined &&
          input.starterPrompt !== null &&
          input.starterPrompt.trim() !== (remote.brief ?? "").trim()
        ) {
          operator = yield* factory.operator;
          target = yield* operator.edit(nodeId, {
            expected_revision,
            brief: input.starterPrompt.trim(),
          });
          if (target.id !== nodeId) return yield* invalid("Unexpected Factory receipt.");
          expected_revision = target.revision;
        }
        if (
          input.action === "start" &&
          known?.t3_thread_id &&
          (!input.resumeThreadId || input.resumeThreadId === known.t3_thread_id) &&
          !(target.autonomy === "human" && !target.human_approved_at)
        )
          return {
            environmentId: known.t3_environment_id
              ? EnvironmentId.make(known.t3_environment_id)
              : environmentId,
            nodeId,
            threadId: ThreadId.make(known.t3_thread_id),
          };
        const client = operator ?? (yield* factory.operator);
        const done = {
          environmentId,
          nodeId,
          ...(input.action === "start" ? { queued: true } : {}),
        };
        let changed: API["Task"] = target;
        switch (input.action) {
          case "set_domain":
            if (input.domain === "factory") return done;
            return yield* invalid("Factory work cannot be moved back to personal tasks.");
          case "promote":
          case "start":
          case "park":
          case "unpark":
          case "trash":
          case "restore":
          case "done": {
            if (input.action === "start" && input.resumeThreadId)
              return yield* invalid("That chat is no longer linked.");
            const state =
              input.action === "park"
                ? "parked"
                : input.action === "unpark"
                  ? "received"
                  : input.action === "trash"
                    ? "trashed"
                    : input.action === "restore"
                      ? "parked"
                      : input.action === "done"
                        ? "done"
                        : "ready";
            if (target.state === state) {
              if (input.action !== "start" || target.autonomy !== "human") return done;
              if (target.human_approved_at) break;
            }
            if (input.action === "done" && input.settlement)
              return yield* invalid("Finish Factory work through its task.");
            changed = yield* client.transition(nodeId, {
              expected_revision,
              state,
              ...(state === "done"
                ? { outcome: "closed" as const, reason: "Operator marked task done" }
                : state === "trashed"
                  ? { reason: "Operator moved task to trash" }
                  : state === "parked" && input.action === "restore"
                    ? { reason: "Operator restored task from trash" }
                    : input.action === "start"
                      ? { approve: true }
                      : {}),
            });
            if (changed.state !== state && !(state === "parked" && changed.state === "running"))
              return yield* invalid("Factory did not confirm the transition.");
            break;
          }
          case "priority":
          case "bump":
          case "rename":
          case "save_prompt": {
            const edit =
              input.action === "rename"
                ? { landmark: input.landmark.trim() }
                : input.action === "save_prompt"
                  ? { brief: input.starterPrompt?.trim() || remote.title }
                  : {
                      priority:
                        input.action === "priority"
                          ? input.priority
                          : remote.priority === "p3"
                            ? ("p2" as const)
                            : remote.priority === "p2"
                              ? ("p1" as const)
                              : ("p0" as const),
                    };
            changed = yield* client.edit(nodeId, { expected_revision, ...edit });
            break;
          }
          case "submit_report":
            yield* client.note(nodeId, { kind: "report", body: input.body });
            return done;
          case "link":
          case "unlink": {
            if (input.edgeKind !== "blocks")
              return yield* invalid("Factory only accepts dependency changes.");
            const target = yield* client.task(input.targetNodeId);
            const deps = new Set(target.blocked_by);
            if (input.action === "link") deps.add(nodeId);
            else deps.delete(nodeId);
            const saved = yield* client.dependencies(target.id, {
              expected_revision: target.revision,
              depends_on: [...deps],
            });
            if (saved.id !== target.id)
              return yield* invalid("Unexpected Factory dependency receipt.");
            return done;
          }
          case "link_thread": {
            if (!known) return yield* invalid("Choose a Factory task.");
            if (remote.origin.kind === "legacy") {
              const linked = yield* client.setOrigin(nodeId, {
                expected_revision,
                origin: { kind: "chat", thread_id: input.threadId, environment_id: environmentId },
              });
              return {
                ...done,
                threadId: input.threadId,
                origin: linked.origin,
              } as FactoryGraphActionResult & { origin: API["Origin"] };
            }
            return {
              ...done,
              threadId: remote.origin.thread_id
                ? ThreadId.make(remote.origin.thread_id)
                : undefined,
              origin: remote.origin,
            } as FactoryGraphActionResult & { origin: API["Origin"] };
          }
          default:
            return yield* invalid("This action is unavailable for Factory work.");
        }
        if (changed.id !== nodeId) return yield* invalid("Unexpected Factory receipt.");
        if (input.action === "start" && target.autonomy === "human") {
          const threadId = yield* factory.claimTask(nodeId).pipe(Effect.orElseSucceed(() => null));
          return threadId ? { ...done, threadId } : done;
        }
        if ((input.action === "done" || input.action === "trash") && remote.state === "running") {
          yield* factory.checkOwner;
          const revoked = yield* sql<{
            thread_id: string;
          }>`UPDATE factory_leases SET state='revoked'
            WHERE factory_task_id=${nodeId} AND environment_id=${factory.identity.environment_id}
              AND state IN ('active','cancelling') RETURNING thread_id`;
          for (const { thread_id } of revoked) {
            const run = yield* live(thread_id);
            if (needsStop(run)) {
              yield* threads.dispatch(revocationStop(thread_id)).pipe(
                Effect.mapError(
                  (cause) =>
                    new FactoryError({
                      status: 503,
                      cause,
                      message: "Task closed, but the local worker could not be stopped.",
                    }),
                ),
              );
            }
          }
        }
        return done;
      }
    }
    const primaryOwner = yield* io.primaryOwner;
    const current = yield* get(nodeId);
    if (
      "primaryCaller" in input &&
      input.primaryCaller &&
      primaryTaskThread(current, environmentId) !== input.primaryCaller
    )
      return yield* invalid("Only the primary task thread can complete this task.");
    const external = !!current.owner && current.owner !== primaryOwner;
    if (action !== "bump" && action !== "discuss") yield* requireOwned(current, primaryOwner);
    if (action === "start") return yield* start(input, current);
    if (input.expectedRevision !== undefined && current.revision !== input.expectedRevision)
      return yield* conflict();
    if (action === "regenerate") return yield* start(input, current);
    if (action === "discuss") {
      if (!external) return yield* invalid("Choose a teammate’s task.");
      return yield* start(input, current);
    }
    if (action === "send_to_parent") return yield* sendToParent(input, current);
    if ("title" in input)
      return yield* create(
        input.action === "attach_child" && !input.domain
          ? { ...input, domain: taskDomain(current) }
          : input,
      );
    const expected = currentRevision(current);
    const post = (verb: string, data: object = {}) =>
      io.todo("POST", "/" + nodeId + "/" + verb, { ...data, ...expected }).pipe(
        Effect.flatMap(receipt),
        Effect.map((r) => r.todo),
      );
    let result: Todo;
    switch (input.action) {
      case "link_thread": {
        const { threadId } = input;
        const thread = yield* linkedTitle(threadId);
        if (!thread) return yield* invalid("Choose a thread on this server.");
        result = yield* post("threads", {
          thread_title: thread,
          thread_id: threadId,
          environment_id: environmentId,
          role:
            primaryTaskThread(current, environmentId) === threadId || !taskLinks(current).length
              ? "primary"
              : "related",
          status: "working",
        });
        if (
          result.id !== nodeId ||
          !taskLinks(result).some(
            (link) => link.thread_id === threadId && link.environment_id === environmentId,
          )
        )
          return yield* conflict();
        if (taskDomain(result) === "factory") yield* promoteLinkedThread(threadId);
        return { environmentId, nodeId, threadId };
      }
      case "rename": {
        const landmark = input.landmark.trim();
        if (!landmark) return yield* invalid("Enter a short task name.");
        if (current.status === "done" || typeof current.revision !== "number")
          return yield* conflict();
        result =
          current.landmark === landmark ? current : yield* patch(nodeId, { ...expected, landmark });
        if (result.landmark !== landmark) return yield* conflict();
        const id = primaryTaskThread(result, environmentId);
        if (id) {
          const threadId = ThreadId.make(id);
          const [thread] = yield* sql<{
            title: string;
          }>`SELECT title FROM orchestration_v2_projection_threads WHERE thread_id=${id} AND deleted_at IS NULL`;
          if (thread && thread.title !== landmark) {
            yield* threads
              .dispatch({
                type: "thread.metadata.update",
                threadId,
                title: landmark,
                commandId: CommandId.make(
                  "factory:rename:" + digest(nodeId, id, result.revision, landmark),
                ),
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new FactoryError({
                      status: 409,
                      cause,
                      message: "Task renamed. Refresh and retry to sync the chat title.",
                    }),
                ),
              );
          }
        }
        break;
      }
      case "priority":
      case "bump": {
        if (current.status === "done" || typeof current.revision !== "number")
          return yield* conflict();
        const priority =
          input.action === "priority"
            ? input.priority
            : current.priority === "p3"
              ? "p2"
              : current.priority === "p2"
                ? "p1"
                : "p0";
        let notes: string | undefined;
        if (external) {
          const blocked = yield* downstream(current, environmentId);
          const critical = blocked.filter((n) => n.priority === "p0");
          const targets = critical.length ? critical : blocked;
          const count = targets.length;
          const detail = count
            ? "Blocking " +
              count +
              (critical.length ? " P0" : "") +
              " task" +
              (count === 1 ? "" : "s") +
              " (" +
              targets.map((t) => t.title).join(", ") +
              ")."
            : "No open downstream tasks.";
          const at = new Intl.DateTimeFormat("en-US", {
            timeZone: "America/Los_Angeles",
            dateStyle: "medium",
            timeStyle: "short",
          }).format(Date.parse(yield* nowIso));
          notes = [
            current.notes || current.description || current.detail,
            "[" + at + " PT] Priority bump to " + priority.toUpperCase() + ". " + detail,
          ]
            .filter(Boolean)
            .join("\n\n")
            .trim();
          if (Array.from(notes).length > 2000)
            return yield* invalid(
              "The full priority note would exceed Check-In’s 2,000 character limit.",
            );
        }
        result = yield* patch(nodeId, { ...expected, priority, ...(notes ? { notes } : {}) });
        if (result.priority !== priority || (notes && result.notes !== notes))
          return yield* conflict();
        break;
      }
      case "set_domain": {
        if (current.status === "done" || typeof current.revision !== "number")
          return yield* conflict();
        if (current.kind === "incident" && input.domain !== "factory")
          return yield* invalid("Incidents always belong to the Factory domain.");
        if (factory && input.domain === "factory") {
          const priority = current.priority;
          const moved = yield* intake(
            {
              environmentId,
              action: "create",
              domain: "factory",
              title: current.title,
              ...(current.description ? { description: current.description } : {}),
              ...(priority === "p0" || priority === "p1" || priority === "p2" || priority === "p3"
                ? { priority }
                : {}),
              mode: current.mode === "ship" ? "ship" : "probe",
              project: current.project ?? null,
              acceptance: current.acceptance ?? null,
              starterPrompt: current.starter_prompt ?? null,
              contextPacket: current.context_packet ?? null,
            },
            current,
          );
          const thread = primaryTaskThread(current, environmentId);
          if (thread) yield* promoteLinkedThread(ThreadId.make(thread));
          return moved;
        }
        result = yield* patch(nodeId, { ...expected, domain: input.domain });
        if (result.domain !== input.domain) return yield* conflict();
        const primary = primaryTaskThread(result, environmentId);
        if (input.domain === "factory" && primary)
          yield* promoteLinkedThread(ThreadId.make(primary));
        break;
      }
      case "promote":
      case "cram": {
        if (
          current.status === "done" ||
          current.triage_state === "parked" ||
          current.kind === "incident" ||
          current.kind === "errand"
        )
          return yield* conflict();
        const at = yield* nowIso;
        result = yield* patch(
          nodeId,
          input.action === "cram"
            ? { ...expected, crammed_at: at }
            : { ...expected, queue_top_at: at },
        );
        if (input.action === "cram" ? !result.crammed_at : !result.queue_top_at)
          return yield* conflict();
        break;
      }
      case "uncram":
      case "clear_queue": {
        if (current.status === "done") return yield* conflict();
        result = yield* patch(
          nodeId,
          input.action === "uncram"
            ? { ...expected, crammed_at: null }
            : { ...expected, queue_top_at: null },
        );
        if (input.action === "uncram" ? result.crammed_at : result.queue_top_at)
          return yield* conflict();
        break;
      }
      case "park":
      case "unpark":
        result = yield* setParked(current, action === "park");
        if (action === "unpark") {
          const linked = taskLinks(current)[0];
          if (linked && (!linked.environment_id || linked.environment_id === environmentId)) {
            yield* wakeLinkedThread(nodeId, ThreadId.make(linked.thread_id)).pipe(Effect.ignore);
          }
        }
        break;
      case "trash":
      case "restore": {
        if (input.action === "trash" && current.status === "done") return yield* conflict();
        const verb = input.action;
        result = yield* post(verb);
        const status = verb === "trash" ? "trashed" : "open";
        if (result.id !== nodeId || result.status !== status) return yield* conflict();
        break;
      }
      case "done":
        if (input.settlement) {
          const { threadId, errand } = input.settlement;
          const task = settlementTask(current, primaryOwner);
          if (
            !task ||
            task.revision !== input.expectedRevision ||
            primaryTaskThread(current, environmentId) !== threadId ||
            errand !== (current.kind === "errand")
          )
            return yield* conflict();
          const [settled] = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads
            WHERE thread_id=${threadId} AND deleted_at IS NULL AND json_extract(payload_json,'$.settledOverride')='settled'`;
          if (!settled) return yield* conflict();
        }
        if (current.status === "done") return { environmentId, nodeId };
        result = yield* post("done", {
          ...(input.primaryCaller || input.settlement
            ? {
                thread_id: input.primaryCaller ?? input.settlement?.threadId,
                environment_id: environmentId,
              }
            : {}),
          ...(input.settlement ? { notify_requester: false } : {}),
          ...(input.completionNote ? { completion_note: input.completionNote } : {}),
        });
        if (result.id !== nodeId || result.status !== "done") return yield* conflict();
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
        if (edgeKind === "parent") {
          if (
            (!link || (current.parent_todo_id && !input.reparent)) &&
            current.parent_todo_id !== targetNodeId
          )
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
          yield* requireOwned(target, primaryOwner);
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
