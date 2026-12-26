import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Context from "effect/Context";
import * as NetAddress from "effect/net/NetAddress";
import { HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as DateTime from "effect/DateTime";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import {
  ProjectId,
  EnvironmentId,
  ThreadId,
  EventId,
  MessageId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts/orchestrationV2";
import * as Ref from "effect/Ref";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../../testkit/CapturingCodexAdapter.ts";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as Layer from "effect/Layer";
import { layerWithRegistry } from "../../testkit/ProviderReplayHarness.ts";
import { layerFromAdapters } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  ThreadLaunchBaseRefRequiredError,
  ThreadLaunchService,
} from "../orchestration-v2/ThreadLaunchService.ts";

export const threadManagementLayer = layerWithRegistry(
  { name: "factory-reviews" },
  Layer.unwrap(
    Effect.map(Ref.make<readonly CapturedTurn[]>([]), (turns) =>
      layerFromAdapters([
        makeCapturingCodexAdapter(turns, {
          response: "Done",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
        }),
      ]),
    ),
  ),
  { runEffectWorker: false },
);

export const threadLaunchLayer = (
  launch: ThreadLaunchService["Service"]["launch"],
  checkWorktreeBase: ThreadLaunchService["Service"]["checkWorktreeBase"] = () => Effect.void,
) =>
  Layer.merge(
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      ensureScratchProject: Effect.succeed({ projectId: ProjectId.make("scratch") }),
    }),
    Layer.succeed(ThreadLaunchService, {
      launch,
      checkWorktreeBase,
      isNonGitProject: () => Effect.succeed(false),
      childWorktreeRepositories: () => Effect.undefined,
      resolveClientWorkspaceStrategy: ({ workspaceStrategy }) => {
        if (workspaceStrategy.type !== "worktree") return Effect.succeed(workspaceStrategy);
        const { baseRef, ...strategy } = workspaceStrategy;
        return baseRef === undefined
          ? Effect.fail(new ThreadLaunchBaseRefRequiredError())
          : Effect.succeed({ ...strategy, baseRef });
      },
      retryPreparation: () => Effect.die("No preparation expected"),
      prepareRun: () => Effect.void,
    }),
  );

export const environmentId = EnvironmentId.make("lab");
export const time = "2026-01-01T00:00:00.000Z";
export const deadline = "2099-01-01T00:00:00.000Z";
export const thread = (id: string, isFactory = true) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,is_factory,created_at,updated_at,payload_json)
    VALUES(${id},'project',${id},'codex','default','default',${isFactory ? 1 : 0},${time},${time},'{"worktreePath":"/sample"}')`;
    return { threadId: ThreadId.make(id) };
  });
export const successfulProcess = {
  code: ChildProcessSpawner.ExitCode(0),
  stdout: "{}",
  stderr: "",
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
};

const projectionLayer = ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest));
export const projectEvent = (event: OrchestrationV2DomainEvent) =>
  ProjectionStore.ProjectionStoreV2.use((store) => store.apply(event)).pipe(
    Effect.provide(projectionLayer),
  );

export const projectMessage = (
  threadId: ThreadId,
  id: string,
  text: string,
  fields: Partial<OrchestrationV2ConversationMessage> = {},
) => {
  const now = DateTime.makeUnsafe(time);
  return projectEvent({
    id: EventId.make(id),
    threadId,
    occurredAt: now,
    type: "message.updated",
    payload: {
      id: MessageId.make(id),
      threadId,
      text,
      role: "user",
      createdBy: "user",
      creationSource: "web",
      runId: null,
      nodeId: null,
      attachments: [],
      streaming: false,
      createdAt: now,
      updatedAt: now,
      ...fields,
    },
  });
};

export const serveFactory = Effect.fn("FactoryTest.serve")(function* (
  respond: (
    request: HttpServerRequest.HttpServerRequest,
    text: string,
  ) => HttpServerResponse.HttpServerResponse,
) {
  const server = Context.get(yield* Layer.build(NodeHttpServer.layerTest), HttpServer.HttpServer);
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      return respond(request, yield* request.text);
    }),
  );
  if (!NetAddress.isInetAddress(server.address)) return yield* Effect.die("No HTTP listener");
  return "http://127.0.0.1:" + server.address.port;
});
