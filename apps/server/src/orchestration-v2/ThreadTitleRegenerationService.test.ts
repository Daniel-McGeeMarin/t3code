import { assert, describe, it, vi } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { TextGenerationError } from "@t3tools/contracts/git";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { EMERGENCY_THREAD_TITLE_INSTRUCTIONS } from "../factory/EmergencyTitleSync.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as Refinement from "./ThreadTitleRefinementReactor.ts";
import * as ThreadTitleRegeneration from "./ThreadTitleRegenerationService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import {
  makeMessage,
  makeProviderThread,
  makeRun,
  messageUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { placeholderThreadTitle } from "./placeholderThreadTitle.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";

const projectId = ProjectId.make("project:title-regeneration");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;

const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in title regeneration tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

function makeHarness(
  options: {
    readonly generateTitle?: TextGeneration.TextGeneration["Service"]["generateThreadTitle"];
  } = {},
) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const generateThreadTitle = vi.fn(
    options.generateTitle ?? (() => Effect.succeed({ title: "Generated title" })),
  );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-title-regeneration" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      textGeneration: { generateThreadTitle },
    },
  );
  const createdAt = "2026-06-20T00:00:00.000Z";
  const layerProject = Layer.effectDiscard(
    Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
      projects.apply({
        sequence: 0,
        eventId: EventId.make(`created:${projectId}`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: createdAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "Project",
          workspaceRoot: "/repo",
          defaultModelSelection: modelSelection,
          scripts: [],
          createdAt,
          updatedAt: createdAt,
        },
      }),
    ).pipe(Effect.orDie),
  ).pipe(Layer.provide(ProjectStore.layer.pipe(Layer.provide(layerDatabase))));
  return {
    layer: Layer.mergeAll(
      layerOrchestrator,
      layerProject,
      EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
      layerDatabase,
    ),
    generateThreadTitle,
  };
}

function createThread(input: {
  readonly command: string;
  readonly thread: string;
  readonly worktreePath?: string;
  readonly isFactory?: boolean;
}) {
  return Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const threadId = ThreadId.make(input.thread);
    yield* threads.dispatch({
      type: "thread.create",
      commandId: CommandId.make(input.command),
      threadId,
      projectId,
      title: "Seed title",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: input.worktreePath ?? null,
      ...(input.isFactory ? { isFactory: true } : {}),
      createdBy: "user",
      creationSource: "web",
    });
    return threadId;
  });
}

function dispatchUserMessage(input: {
  readonly command: string;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
}) {
  return Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(input.command),
      threadId: input.threadId,
      messageId: MessageId.make(`${input.command}:message`),
      text: input.text,
      attachments: input.attachments ?? [],
      modelSelection,
      dispatchMode: { type: "defer_start" },
      createdBy: "user",
      creationSource: "web",
    });
  });
}

/** Launches a leased Factory thread the way the pull runner does, with its title pending. */
function launchFactoryThread(key: string, role: string) {
  return Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const sql = yield* SqlClient.SqlClient;
    const threadId = yield* createThread({
      command: `${key}:create`,
      thread: key,
      isFactory: true,
    });
    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
      VALUES(${threadId},'lab',${key},${key},1,1,'auto','work/test','active',${JSON.stringify({
        lease_id: key,
        fencing_token: 1,
        disallowed_tools: [],
        turn: { id: "turn", task_id: key, role },
        task: { id: key },
      })})`;
    const requestId = CommandId.make(`${key}:message`);
    const messageId = MessageId.make(`${key}:message:message`);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: requestId,
      threadId,
      messageId,
      text: "[Factory Turn 1] Snapshot uploads are failing for Acme",
      titleSeed: "Seed title",
      attachments: [],
      modelSelection,
      dispatchMode: { type: "defer_start" },
      createdBy: "user",
      creationSource: "server",
    });
    const thread = threads.getThreadProjection(threadId).pipe(Effect.map(({ thread }) => thread));
    const completeFirstRun = Effect.gen(function* () {
      const run = (yield* threads.getThreadProjection(threadId)).runs[0]!;
      const at = yield* DateTime.now;
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          {
            id: EventId.make(`${key}:done`),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: at,
            payload: { ...run, status: "completed", completedAt: at },
          },
          messageUpdatedEvent(
            `${key}:finding`,
            makeMessage(threadId, MessageId.make(`${key}:finding`), at, {
              runId: run.id,
              role: "assistant",
              text: "The upload cap drops snapshots over 2 MiB.",
              createdBy: "agent",
              creationSource: "server",
            }),
          ),
        ],
      });
    });
    return {
      threadId,
      requestId,
      kind: { type: "initial", messageId } as const,
      thread,
      completeFirstRun,
    };
  });
}

/** Records a settled source run with one exchange, as a provider turn would. */
function recordRun(input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly user: string;
  readonly assistant: string;
  readonly status?: "completed" | "rolled_back";
}) {
  return Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const providerThreadId = ProviderThreadId.make(`${input.threadId}:provider`);
    const message = (role: "user" | "assistant", text: string) =>
      messageUpdatedEvent(
        `${input.runId}:${role}`,
        makeMessage(input.threadId, MessageId.make(`${input.runId}:${role}`), now, {
          runId: input.runId,
          role,
          text,
          createdBy: "user",
          creationSource: "web",
        }),
      );
    yield* eventSink.write({
      events: [
        runEvent(
          `${input.runId}:created`,
          "run.created",
          makeRun(input.threadId, input.runId, now, {
            ordinal: input.ordinal,
            modelSelection,
            providerThreadId,
            userMessageId: MessageId.make(`${input.runId}:user`),
            status: input.status ?? "completed",
            completedAt: now,
          }),
        ),
        providerThreadUpdatedEvent(
          `${input.runId}:provider-thread`,
          makeProviderThread(input.threadId, providerThreadId, now, {
            driver: adapter.driver,
            nativeThreadRef: { driver: adapter.driver, nativeId: "native", strength: "strong" },
            lastRunOrdinal: input.ordinal,
          }),
        ),
        message("user", input.user),
        message("assistant", input.assistant),
      ],
    });
  });
}

function armRegeneration(input: { readonly command: string; readonly threadId: ThreadId }) {
  return Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const requestId = CommandId.make(input.command);
    yield* threads.dispatch({
      type: "thread.metadata.update",
      commandId: requestId,
      threadId: input.threadId,
      regenerateTitle: true,
    });
    return requestId;
  });
}

/** Forks a source thread at its middle run, between a rolled-back run and later work. */
function forkSeededSource(prefix: string, sideChat = false, rollbackPriorRun = true) {
  return Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const sourceThreadId = yield* createThread({
      command: `${prefix}:create`,
      thread: `${prefix}:source`,
    });
    yield* recordRun({
      threadId: sourceThreadId,
      runId: RunId.make(`${prefix}:run:0`),
      ordinal: 1,
      user: "Rolled back attempt",
      assistant: "Discarded.",
      status: rollbackPriorRun ? "rolled_back" : "completed",
    });
    yield* TestClock.adjust(1);
    const forkRunId = RunId.make(`${prefix}:run:1`);
    yield* recordRun({
      threadId: sourceThreadId,
      runId: forkRunId,
      ordinal: 2,
      user: "Move session storage from Redis to Postgres",
      assistant: "Sessions now persist in the Postgres sessions table.",
    });
    yield* recordRun({
      threadId: sourceThreadId,
      runId: RunId.make(`${prefix}:run:2`),
      ordinal: 3,
      user: "Later work the fork never saw",
      assistant: "Done.",
    });
    const forkThreadId = ThreadId.make(`${prefix}:target`);
    yield* threads.dispatch({
      type: "thread.fork",
      commandId: CommandId.make(`${prefix}:fork`),
      sourceThreadId,
      targetThreadId: forkThreadId,
      sourcePoint: { type: "run", runId: forkRunId },
      sideChat,
      createdBy: "user",
      creationSource: "web",
    });
    return { sourceThreadId, forkRunId, forkThreadId };
  });
}

describe("ThreadTitleRegenerationService", () => {
  it.effect(
    "recovers pending landmark titles from SQLite on startup and respects manual renames",
    () =>
      Effect.gen(function* () {
        const service = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        for (const key of ["auto", "manual"]) {
          const threadId = yield* createThread({ command: key + ":create", thread: key });
          const runId = RunId.make(key + ":run");
          yield* recordRun({
            threadId,
            runId,
            ordinal: 1,
            user: "Help with the project",
            assistant: "Implemented database sharding.",
          });
          const requestId = yield* armRegeneration({ command: key + ":initial", threadId });
          yield* service.execute({
            threadId,
            requestId,
            kind: { type: "initial", messageId: MessageId.make(runId + ":user") },
          });
          assert.isTrue((yield* threads.getThreadProjection(threadId)).thread.needsRefinement);
          if (key === "manual")
            yield* threads.dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make("rename"),
              threadId,
              title: "My title",
            });
          const reactor = yield* Refinement.make;
          yield* reactor.refine(undefined);
          yield* reactor.refine(threadId);
          const { thread } = yield* threads.getThreadProjection(threadId);
          assert.isFalse(thread.needsRefinement);
          if (key === "manual") {
            assert.equal(thread.title, "My title");
            assert.isNull(thread.titleRegeneration);
          } else
            assert.equal(
              thread.titleRegeneration?.requestId,
              Refinement.titleRefinementCommandId(threadId),
            );
        }
      }).pipe(
        Effect.provide(
          makeHarness({
            generateTitle: () => Effect.succeed({ title: "Project help", needsRefinement: true }),
          }).layer,
        ),
      ),
  );

  it.effect("does not substitute a later completed run for an unsuccessful first run", () =>
    Effect.gen(function* () {
      const { sourceThreadId: threadId } = yield* forkSeededSource("rolled-back");
      const requestId = yield* armRegeneration({ command: "original", threadId });
      const threads = yield* ThreadManagement.ThreadManagementService;
      yield* threads.dispatch({
        type: "thread.title.regeneration.complete",
        commandId: CommandId.make("complete"),
        requestId,
        threadId,
        needsRefinement: true,
      });
      yield* (yield* Refinement.make).refine(threadId);
      assert.isNull((yield* threads.getThreadProjection(threadId)).thread.titleRegeneration);
    }).pipe(Effect.provide(makeHarness().layer)),
  );

  it.effect("refines a scheduled seed only when its first run completes", () =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const threadId = ThreadId.make("scheduled");
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make("schedule"),
        threadId,
        projectId,
        title: "Scheduled responder",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "system",
        creationSource: "server",
        initialMessage: {
          messageId: MessageId.make("scheduled:message"),
          text: "Handle storage alerts",
          attachments: [],
          scheduledTaskId: ScheduledTaskId.make("task"),
          workspaceStrategy: { type: "root" },
        },
      });
      const reactor = yield* Refinement.make;
      yield* reactor.refine(threadId);
      const started = yield* threads.getThreadProjection(threadId);
      assert.isTrue(started.thread.needsRefinement);
      assert.isNotOk(started.thread.titleRegeneration);
      const run = started.runs[0]!;
      const at = yield* DateTime.now;
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          {
            id: EventId.make("done"),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: at,
            payload: { ...run, status: "completed", completedAt: at },
          },
        ],
      });
      yield* reactor.refine(threadId);
      const requestId = Refinement.titleRefinementCommandId(threadId);
      assert.equal(
        (yield* threads.getThreadProjection(threadId)).thread.titleRegeneration?.requestId,
        requestId,
      );
      yield* (yield* ThreadTitleRegeneration.ThreadTitleRegenerationService).execute({
        threadId,
        requestId,
        kind: { type: "regenerate" },
      });
      yield* reactor.refine(undefined);
      const completed = (yield* threads.getThreadProjection(threadId)).thread;
      assert.equal(completed.title, "Generated title");
      assert.isFalse(completed.needsRefinement);
      assert.isNull(completed.titleRegeneration);
    }).pipe(Effect.provide(makeHarness().layer)),
  );

  it.effect.each([
    {
      name: "a generated symptom",
      initial: Effect.succeed({ title: "[SEV1] Acme: Snapshot uploads failing (snapshot_drop)" }),
      expected: "Acme: Snapshot uploads failing",
    },
    {
      name: "a failed first title",
      initial: Effect.fail(
        new TextGenerationError({ operation: "generateThreadTitle", detail: "quota exceeded" }),
      ),
      expected: "Seed title",
    },
  ])("refines an emergency title to its root cause after $name", ({ initial, expected }) =>
    Effect.gen(function* () {
      const rootCause = "Acme: Vitest snapshots dropped at 2 MiB cap";
      const harness = makeHarness({
        generateTitle: (input) =>
          input.previousTitle === undefined ? initial : Effect.succeed({ title: rootCause }),
      });
      yield* Effect.gen(function* () {
        const service = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const reactor = yield* Refinement.make;
        const launched = yield* launchFactoryThread("emergency", "emergency");
        const { threadId, requestId, kind } = launched;

        yield* service.execute({ threadId, requestId, kind });
        assert.deepInclude(yield* launched.thread, { title: expected, needsRefinement: true });
        assert.equal(
          harness.generateThreadTitle.mock.calls[0]?.[0]?.instructions,
          EMERGENCY_THREAD_TITLE_INSTRUCTIONS,
        );
        yield* reactor.refine(threadId);
        assert.isNull((yield* launched.thread).titleRegeneration);

        yield* launched.completeFirstRun;
        yield* reactor.refine(threadId);
        yield* service.execute({
          threadId,
          requestId: Refinement.titleRefinementCommandId(threadId),
          kind: { type: "regenerate" },
        });
        assert.include(
          harness.generateThreadTitle.mock.calls.at(-1)?.[0]?.message,
          "ASSISTANT:\nThe upload cap drops snapshots over 2 MiB.",
        );
        assert.deepInclude(yield* launched.thread, {
          title: rootCause,
          needsRefinement: false,
          titleRenamed: false,
        });
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect(
    "enqueues replay-safe Factory title sync only on successful AI titles and non-Factory renames, and guards reuse atomically",
    () =>
      Effect.gen(function* () {
        const harness = makeHarness({
          generateTitle: (input) =>
            input.previousTitle === undefined
              ? Effect.fail(
                  new TextGenerationError({
                    operation: "generateThreadTitle",
                    detail: "quota exceeded",
                  }),
                )
              : Effect.succeed({ title: "Acme: Vitest snapshots dropped at 2 MiB cap" }),
        });
        yield* Effect.gen(function* () {
          const threads = yield* ThreadManagement.ThreadManagementService;
          const outbox = yield* EffectOutbox.EffectOutboxV2;
          const service = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
          const reactor = yield* Refinement.make;
          const launched = yield* launchFactoryThread("outbox-emergency", "emergency");
          const { threadId, requestId, kind } = launched;

          // Failed first title must NOT enqueue a Factory sync effect.
          yield* service.execute({ threadId, requestId, kind });
          assert.deepEqual(
            (yield* outbox.listByCommandId(CommandId.make(`${requestId}:title-complete`))).filter(
              (effect) => effect.request.type === "factory-emergency-title.sync",
            ),
            [],
          );

          // Atomic reuse guard ignores stale reuse updates while refinement is pending.
          yield* threads.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("factory:turn:stale:1:title"),
            threadId,
            title: "Stale task title",
          });
          assert.equal((yield* launched.thread).title, "Seed title");

          // Turn-1 refinement enqueues replay-safe AI sync effect.
          yield* launched.completeFirstRun;
          yield* reactor.refine(threadId);
          const refineId = Refinement.titleRefinementCommandId(threadId);
          yield* service.execute({ threadId, requestId: refineId, kind: { type: "regenerate" } });
          assert.deepEqual(
            (yield* outbox.listByCommandId(CommandId.make(`${refineId}:title-complete`)))
              .filter((effect) => effect.request.type === "factory-emergency-title.sync")
              .map((effect) => effect.request),
            [
              {
                type: "factory-emergency-title.sync",
                title: "Acme: Vitest snapshots dropped at 2 MiB cap",
                previousTitle: "Seed title",
                source: "ai",
              },
            ],
          );

          // Factory-originated title updates never echo back to Factory.
          const factoryOriginCmd = CommandId.make("factory:title:job:9:outbox-emergency");
          yield* threads.dispatch({
            type: "thread.metadata.update",
            commandId: factoryOriginCmd,
            threadId,
            title: "Factory edited title",
          });
          assert.deepEqual(
            (yield* outbox.listByCommandId(factoryOriginCmd)).filter(
              (effect) => effect.request.type === "factory-emergency-title.sync",
            ),
            [],
          );

          // Manual human rename enqueues a durable manual sync effect.
          const manualCmd = CommandId.make("user:rename:outbox-emergency");
          yield* threads.dispatch({
            type: "thread.metadata.update",
            commandId: manualCmd,
            threadId,
            title: "Human chosen title",
          });
          assert.deepEqual(
            (yield* outbox.listByCommandId(manualCmd))
              .filter((effect) => effect.request.type === "factory-emergency-title.sync")
              .map((effect) => effect.request),
            [
              {
                type: "factory-emergency-title.sync",
                title: "Human chosen title",
                previousTitle: "Factory edited title",
                source: "manual",
              },
            ],
          );
          assert.include(
            EffectOutbox.REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS,
            "factory-emergency-title.sync",
          );
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect("keeps a manual emergency rename made during and after the first title", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const harness = makeHarness({
        generateTitle: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as({ title: "Acme: Snapshot uploads failing" }),
          ),
      });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const service = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const reactor = yield* Refinement.make;
        const rename = (threadId: ThreadId) =>
          threads.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make(`${threadId}:rename`),
            threadId,
            title: "My incident",
          });

        const inFlight = yield* launchFactoryThread("in-flight", "emergency");
        const fiber = yield* Effect.forkChild(service.execute(inFlight));
        yield* Deferred.await(started);
        yield* rename(inFlight.threadId);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(fiber);

        const titled = yield* launchFactoryThread("titled", "emergency");
        yield* service.execute(titled);
        assert.isTrue((yield* titled.thread).needsRefinement);
        yield* rename(titled.threadId);

        for (const launched of [inFlight, titled]) {
          yield* launched.completeFirstRun;
          yield* reactor.refine(launched.threadId);
          const thread = yield* launched.thread;
          assert.deepInclude(thread, { title: "My incident", titleRenamed: true });
          assert.isNull(thread.titleRegeneration);
        }
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("keeps landmark titles for Factory threads that are not emergencies", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () => Effect.succeed({ title: "Acme snapshot uploads keep failing" }),
      });
      yield* Effect.gen(function* () {
        const service = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const launched = yield* launchFactoryThread("ordinary", "execute");
        yield* service.execute(launched);
        assert.deepInclude(yield* launched.thread, {
          title: "Acme snapshot uploads",
          needsRefinement: false,
        });
        assert.equal(harness.generateThreadTitle.mock.calls[0]?.[0]?.instructions, "");
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("keeps a title set before the first message unless it is a placeholder", () =>
    Effect.gen(function* () {
      const seed = "work on this and pr to dev";
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        // An MCP launch names the thread, or leaves a placeholder, and sends no message.
        for (const [key, title, titleRenamed, compactFirst, expectedTitle, generates] of [
          [
            "preset",
            "[API] #4821 - retry webhook deliveries after a timeout",
            false,
            false,
            undefined,
            false,
          ],
          ["placeholder", placeholderThreadTitle("Parent", 0), false, false, seed, true],
          ["named like a placeholder", "Release thread 2", true, false, undefined, false],
          ["named, then compacted", "Release notes", true, true, undefined, false],
          ["draft titled by its /compact", "/compact", false, true, seed, true],
          ["launch named /compact", "/compact", true, true, undefined, false],
        ] as const) {
          const threadId = ThreadId.make(`thread:title:${key}`);
          yield* threads.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`command:title:${key}:create`),
            threadId,
            projectId,
            title,
            ...(titleRenamed ? { titleRenamed } : {}),
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "agent",
            creationSource: "mcp",
          });
          if (compactFirst) {
            yield* threads.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`command:title:${key}:compact`),
              threadId,
              messageId: MessageId.make(`command:title:${key}:compact:message`),
              text: "/compact",
              titleSeed: "/compact",
              attachments: [],
              modelSelection,
              dispatchMode: { type: "defer_start" },
              createdBy: "user",
              creationSource: "web",
            });
          }
          const requestId = CommandId.make(`command:title:${key}:message`);
          yield* threads.dispatch({
            type: "message.dispatch",
            commandId: requestId,
            threadId,
            messageId: MessageId.make(`command:title:${key}:message:message`),
            text: seed,
            titleSeed: seed,
            attachments: [],
            modelSelection,
            dispatchMode: { type: "defer_start" },
            createdBy: "user",
            creationSource: "web",
          });

          const settled = yield* threads.getThreadProjection(threadId);
          assert.equal(settled.thread.title, expectedTitle ?? title, key);
          assert.equal(
            (yield* outbox.listByCommandId(requestId)).some(
              (effect) => effect.request.type === "thread-title.generate",
            ),
            generates,
            key,
          );
        }
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("arms and clears the regeneration marker through metadata commands", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const threadId = yield* createThread({
          command: "command:title:arm:create",
          thread: "thread:title:arm",
        });

        const firstRequest = yield* armRegeneration({ command: "command:title:arm:1", threadId });
        const armed = yield* threads.getThreadProjection(threadId);
        assert.equal(armed.thread.titleRegeneration?.requestId, firstRequest);
        assert.deepEqual(
          (yield* outbox.listByCommandId(firstRequest)).map((effect) => effect.request),
          [{ type: "thread-title.generate", kind: { type: "regenerate" } }],
        );

        yield* threads.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("command:title:arm:abandon"),
          threadId,
          regenerateTitle: false,
        });
        const abandoned = yield* threads.getThreadProjection(threadId);
        assert.isNotOk(abandoned.thread.titleRegeneration);

        yield* armRegeneration({ command: "command:title:arm:2", threadId });
        yield* threads.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("command:title:arm:rename"),
          threadId,
          title: "Manual title",
        });
        const renamed = yield* threads.getThreadProjection(threadId);
        assert.equal(renamed.thread.title, "Manual title");
        assert.isNotOk(renamed.thread.titleRegeneration);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("lands the regenerated title from the conversation digest", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () => Effect.succeed({ title: "Fresh title" }),
      });
      const fs = yield* FileSystem.FileSystem;
      const existingWorktree = yield* fs.makeTempDirectoryScoped({ prefix: "title-worktree-" });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const cases = [
          { name: "removed", worktreePath: "/repo-worktrees/removed-by-cleanup", cwd: "/repo" },
          { name: "existing", worktreePath: existingWorktree, cwd: existingWorktree },
        ];
        for (const [index, testCase] of cases.entries()) {
          const threadId = yield* createThread({
            command: `command:title:landing:${testCase.name}:create`,
            thread: `thread:title:landing:${testCase.name}`,
            worktreePath: testCase.worktreePath,
          });
          yield* dispatchUserMessage({
            command: `command:title:landing:${testCase.name}:message`,
            threadId,
            text: "Investigate the flaky login test",
          });
          const requestId = yield* armRegeneration({
            command: `command:title:landing:${testCase.name}:1`,
            threadId,
          });

          yield* titleRegeneration.execute({ threadId, requestId, kind: { type: "regenerate" } });

          const call = harness.generateThreadTitle.mock.calls[index]?.[0];
          assert.equal(call?.previousTitle, "Seed title");
          assert.equal(call?.cwd, testCase.cwd);
          assert.include(call?.message, "USER:\nInvestigate the flaky login test");
          const projection = yield* threads.getThreadProjection(threadId);
          assert.equal(projection.thread.title, index === 0 ? "Fresh title" : "Fresh title 2");
          assert.isNotOk(projection.thread.titleRegeneration);
          assert.deepInclude(projection.thread.lastTitleRegeneration, {
            requestId,
            status: "renamed",
          });
        }
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps a user's fork rename on its first new message", () =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const { forkThreadId: threadId } = yield* forkSeededSource("manual-fork");
      yield* threads.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("name-fork"),
        threadId,
        title: "Storage notes",
      });
      yield* dispatchUserMessage({ command: "fork-message", threadId, text: "Try SQLite instead" });
      const { thread } = yield* threads.getThreadProjection(threadId);
      assert.equal(thread.title, "Storage notes");
      assert.isNull(thread.titleRegeneration);
    }).pipe(Effect.provide(makeHarness().layer)),
  );

  it.effect.each([
    { name: "its first message", followUp: true },
    { name: "an explicit regeneration", followUp: false },
  ])("titles a fork with $name from the source history up to the fork point", ({ followUp }) =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const { forkThreadId } = yield* forkSeededSource("thread:title:fork");
        const requestId = CommandId.make("command:title:fork:request");
        const messageId = MessageId.make("command:title:fork:request:message");
        if (followUp) {
          yield* threads.dispatch({
            type: "message.dispatch",
            commandId: requestId,
            threadId: forkThreadId,
            messageId,
            text: "Try SQLite instead",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "defer_start" },
            createdBy: "user",
            creationSource: "web",
          });
        } else {
          yield* armRegeneration({ command: requestId, threadId: forkThreadId });
        }

        yield* titleRegeneration.execute({
          threadId: forkThreadId,
          requestId,
          kind: followUp ? { type: "initial", messageId } : { type: "regenerate" },
        });

        const call = harness.generateThreadTitle.mock.calls[0]?.[0];
        assert.equal(call?.message, followUp ? "Try SQLite instead" : "");
        assert.equal(call?.forkSource?.title, "Seed title");
        assert.deepEqual(call?.existingSiblingTitles, ["Seed title"]);
        assert.include(call?.forkSource?.history, "Move session storage from Redis to Postgres");
        assert.include(call?.forkSource?.history, "Sessions now persist in the Postgres");
        assert.notInclude(call?.forkSource?.history, "Later work the fork never saw");
        assert.notInclude(call?.forkSource?.history, "Rolled back attempt");
        const fork = yield* threads.getThreadRecords(forkThreadId, []);
        assert.equal(fork.thread.title, "Generated title");
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("clears the marker and keeps the title when generation fails", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () =>
          Effect.fail(
            new TextGenerationError({
              operation: "generateThreadTitle",
              detail:
                "Codex CLI command failed: OpenAI Codex\nuser\nConversation text\nmodel unavailable\n",
            }),
          ),
      });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const threadId = yield* createThread({
          command: "command:title:failure:create",
          thread: "thread:title:failure",
        });
        yield* dispatchUserMessage({
          command: "command:title:failure:message",
          threadId,
          text: "Some conversation",
        });
        const requestId = yield* armRegeneration({ command: "command:title:failure:1", threadId });

        yield* titleRegeneration.execute({ threadId, requestId, kind: { type: "regenerate" } });

        assert.equal(harness.generateThreadTitle.mock.calls.length, 1);
        const projection = yield* threads.getThreadProjection(threadId);
        assert.equal(projection.thread.title, "Seed title");
        assert.isNotOk(projection.thread.titleRegeneration);
        assert.deepInclude(projection.thread.lastTitleRegeneration, {
          requestId,
          status: "failed",
          message: "model unavailable",
        });
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("keeps the title when the title model declines", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () => Effect.succeed({ title: "Title withheld", declined: true }),
      });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const threadId = yield* createThread({
          command: "command:title:declined:create",
          thread: "thread:title:declined",
        });
        yield* dispatchUserMessage({
          command: "command:title:declined:message",
          threadId,
          text: "Some conversation",
        });
        const requestId = yield* armRegeneration({ command: "command:title:declined:1", threadId });

        yield* titleRegeneration.execute({ threadId, requestId, kind: { type: "regenerate" } });

        const { thread } = yield* threads.getThreadProjection(threadId);
        assert.deepEqual(
          { title: thread.title, status: thread.lastTitleRegeneration?.status },
          { title: "Seed title", status: "failed" },
        );
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("retries an initial title after a transient failure", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () =>
          Effect.fail(
            new TextGenerationError({
              operation: "generateThreadTitle",
              detail: "Codex CLI request timed out.",
            }),
          ),
      });
      yield* Effect.gen(function* () {
        const service = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const threadId = yield* createThread({
          command: "command:title:timeout:create",
          thread: "thread:title:timeout",
        });
        yield* dispatchUserMessage({
          command: "command:title:timeout:message",
          threadId,
          text: "Fix the flaky login test",
        });
        const requestId = yield* armRegeneration({ command: "command:title:timeout", threadId });
        const messageId = MessageId.make("command:title:timeout:message:message");

        const fiber = yield* Effect.forkChild(
          service.execute({ threadId, requestId, kind: { type: "initial", messageId } }),
        );
        yield* TestClock.adjust("1 minute");
        yield* Fiber.join(fiber);

        assert.equal(harness.generateThreadTitle.mock.calls.length, 3);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("clears the initial title marker within a minute when the provider hangs", () =>
    Effect.gen(function* () {
      // Text generation runners give up on their own only after 180 seconds.
      const harness = makeHarness({
        generateTitle: () =>
          Effect.sleep("180 seconds").pipe(
            Effect.andThen(
              Effect.fail(
                new TextGenerationError({
                  operation: "generateThreadTitle",
                  detail: "Codex CLI request timed out.",
                }),
              ),
            ),
          ),
      });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const service = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const threadId = yield* createThread({
          command: "command:title:hang:create",
          thread: "thread:title:hang",
        });
        yield* dispatchUserMessage({
          command: "command:title:hang:message",
          threadId,
          text: "Fix the flaky login test",
        });
        const requestId = yield* armRegeneration({ command: "command:title:hang", threadId });
        const messageId = MessageId.make("command:title:hang:message:message");

        const fiber = yield* Effect.forkChild(
          service.execute({ threadId, requestId, kind: { type: "initial", messageId } }),
        );
        yield* TestClock.adjust("1 minute");
        const projection = yield* threads.getThreadProjection(threadId);
        yield* Fiber.interrupt(fiber);

        assert.isNotOk(projection.thread.titleRegeneration);
      }).pipe(Effect.provide(harness.layer));
    }),
  );
});
