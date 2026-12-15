import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectId, EnvironmentId, ThreadId, ProviderInstanceId } from "@t3tools/contracts";
import * as Ref from "effect/Ref";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../orchestration-v2/testkit/CapturingCodexAdapter.ts";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as Layer from "effect/Layer";
import { layerWithRegistry } from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { layerFromAdapters } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";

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

export const threadLaunchLayer = (launch: ThreadLaunchService["Service"]["launch"]) =>
  Layer.merge(
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      ensureScratchProject: Effect.succeed({ projectId: ProjectId.make("project") }),
    }),
    Layer.succeed(ThreadLaunchService, {
      launch,
      checkWorktreeBase: () => Effect.void,
      isNonGitProject: () => Effect.succeed(false),
      childWorktreeRepositories: () => Effect.undefined,
      resolveClientWorkspaceStrategy: (input) => Effect.succeed(input.workspaceStrategy),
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
