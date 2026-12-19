import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { ChildProcessSpawner } from "effect/process";
import * as FileSystem from "effect/FileSystem";
import * as ProcessRunner from "../processRunner.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Pruner from "./FactoryWorktreePruner.ts";

const processOutput = (stdout = "") => ({
  code: ChildProcessSpawner.ExitCode(0),
  stdout,
  stderr: "",
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "factory-worktrees-" });
  const calls: string[][] = [];
  const dirty = new Set<string>();
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) => {
      calls.push([...input.args]);
      if (input.args[0] === "status")
        return Effect.succeed(processOutput(dirty.has(input.cwd!) ? " M file\n" : ""));
      if (input.args[0] === "rev-parse") return Effect.succeed(processOutput(".git\n"));
      return Effect.gen(function* () {
        yield* fs
          .remove(input.args.at(-1)!, { recursive: true })
          .pipe(Effect.orElseSucceed(() => undefined));
        return processOutput();
      });
    },
  });
  const add = (threadId: string, path: string, state: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path, { recursive: true });
      const payload = {
        worktreePath: path,
        ...(state === "active" ? {} : { settledAt: "2026-01-01" }),
      };
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
        VALUES(${threadId},'project',${threadId},'codex','default','default','2026-01-01','2026-01-01',${JSON.stringify(payload)})`;
      yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
        VALUES(${threadId},'env','task',${threadId},1,1,'auto','branch',${state},'{}')`;
    });
  return { sql, fs, root, calls, dirty, runner, add };
});

const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer)));

it.effect("prunes a clean terminal worktree", () =>
  provide(
    Effect.gen(function* () {
      const fixture = yield* setup;
      const path = `${fixture.root}/clean`;
      yield* fixture.add("clean-thread", path, "shipped");
      const pruner = yield* Pruner.make(fixture.root).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, fixture.runner),
      );
      yield* pruner.sweep();
      expect(yield* fixture.fs.exists(path)).toBe(false);
      expect(fixture.calls).toContainEqual(["-C", path, "worktree", "remove", path]);
    }),
  ),
);

it.effect("preserves dirty and referenced worktrees", () =>
  provide(
    Effect.gen(function* () {
      const fixture = yield* setup;
      const dirtyPath = `${fixture.root}/dirty`;
      const heldPath = `${fixture.root}/held`;
      fixture.dirty.add(dirtyPath);
      yield* fixture.add("dirty-thread", dirtyPath, "stopped");
      yield* fixture.add("held-terminal", heldPath, "shipped");
      yield* fixture.add("held-active", heldPath, "active");
      const pruner = yield* Pruner.make(fixture.root).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, fixture.runner),
      );
      yield* pruner.sweep();
      expect(yield* fixture.fs.exists(dirtyPath)).toBe(true);
      expect(yield* fixture.fs.exists(heldPath)).toBe(true);
      expect(fixture.calls.filter((args) => args[0] === "-C")).toHaveLength(0);
    }),
  ),
);
