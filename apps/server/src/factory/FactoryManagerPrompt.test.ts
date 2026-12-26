// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect -- Tests use a temporary prompt file and environment override.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import { environmentId, thread, time } from "./factory.testkit.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  DEFAULT_FACTORY_MANAGER_INSTRUCTIONS,
  factoryManagerInstructions,
} from "./FactoryManagerPrompt.ts";

const managerThread = ThreadId.make("thread-manager");
const managerLayer = ServerSettingsService.layerTest({
  factoryManagerThread: { environmentId, threadId: managerThread },
});
const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettingsService;
  yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES('project','Project','/sample','[]',${time},${time})`;
  yield* thread(managerThread, false);
  return {
    sql,
    readPrompt: (id: ThreadId, env: string = environmentId) =>
      factoryManagerInstructions(sql, settings, env, id),
  };
});

it.effect("injects only into the slotted live chat on this server, never a leased turn", () =>
  Effect.gen(function* () {
    const { sql, readPrompt } = yield* setup;
    const injected = yield* readPrompt(managerThread);
    expect(injected).toContain("<t3_factory_manager>");
    expect(injected).toContain(DEFAULT_FACTORY_MANAGER_INSTRUCTIONS);
    expect(yield* readPrompt(ThreadId.make("other-thread"))).toBe("");
    expect(yield* readPrompt(managerThread, "elsewhere")).toBe("");
    yield* sql`UPDATE orchestration_v2_projection_threads SET is_factory=1 WHERE thread_id=${managerThread}`;
    expect(yield* readPrompt(managerThread)).toBe("");
    yield* sql`UPDATE orchestration_v2_projection_threads SET is_factory=0 WHERE thread_id=${managerThread}`;
    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
      VALUES (${managerThread},${environmentId},'task','lease',1,1,'auto','branch','active','{}')`;
    expect(yield* readPrompt(managerThread)).toBe("");
  }).pipe(Effect.provide(Layer.merge(managerLayer, Sqlite.layerMemory))),
);

it.effect("uses a trimmed prompt file and falls back when it cannot be read", () =>
  Effect.gen(function* () {
    const { readPrompt } = yield* setup;
    const file = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "factory-manager-")),
      "prompt.txt",
    );
    const previous = process.env.FACTORY_MANAGER_PROMPT_FILE;
    try {
      NodeFS.writeFileSync(file, "  Custom manager instructions  \n");
      process.env.FACTORY_MANAGER_PROMPT_FILE = file;
      expect(yield* readPrompt(managerThread)).toContain("\nCustom manager instructions\n");
      NodeFS.writeFileSync(file, "  \n");
      expect(yield* readPrompt(managerThread)).toContain(DEFAULT_FACTORY_MANAGER_INSTRUCTIONS);
      process.env.FACTORY_MANAGER_PROMPT_FILE = NodePath.dirname(file);
      expect(yield* readPrompt(managerThread)).toContain(DEFAULT_FACTORY_MANAGER_INSTRUCTIONS);
      process.env.FACTORY_MANAGER_PROMPT_FILE = NodePath.join(file, "missing");
      expect(yield* readPrompt(managerThread)).toContain(DEFAULT_FACTORY_MANAGER_INSTRUCTIONS);
    } finally {
      if (previous === undefined) delete process.env.FACTORY_MANAGER_PROMPT_FILE;
      else process.env.FACTORY_MANAGER_PROMPT_FILE = previous;
      NodeFS.rmSync(NodePath.dirname(file), { recursive: true, force: true });
    }
  }).pipe(Effect.provide(Layer.merge(managerLayer, Sqlite.layerMemory))),
);
