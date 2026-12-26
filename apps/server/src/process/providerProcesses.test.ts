// oxlint-disable effecttsgo/node-builtin-import -- real processes stand in for servers and CLIs.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import * as PosixProcessTree from "@t3tools/provider-acp/server/posixProcessTree";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProcessLauncher from "./ProcessLauncher.ts";
import * as ProviderProcesses from "./providerProcesses.ts";

// Real child processes stand in for servers and CLIs; only PIDs captured at spawn are signalled.
const ownedProcess = Effect.fn("test.ownedProcess")(function* (options?: {
  readonly leader?: boolean;
  readonly spawnTool?: boolean;
}) {
  const ready = yield* Deferred.make<number | null>();
  const exited = yield* Deferred.make<void>();
  const child = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const child = NodeChildProcess.spawn(
        process.execPath,
        [
          "-e",
          options?.spawnTool
            ? `const tool = require("node:child_process").spawn(
                 process.execPath, ["-e", "setInterval(() => {}, 60000)"],
                 { detached: true, stdio: "ignore" }
               );
               process.send(tool.pid);`
            : "process.stdin.resume(); process.send(null);",
        ],
        { detached: options?.leader ?? false, stdio: ["pipe", "ignore", "ignore", "ipc"] },
      );
      child.once("message", (toolPid: number | null) =>
        Deferred.doneUnsafe(ready, Effect.succeed(toolPid)),
      );
      child.once("error", (error) => Deferred.doneUnsafe(ready, Effect.die(error)));
      child.once("exit", () => Deferred.doneUnsafe(exited, Effect.void));
      return child;
    }),
    (child) =>
      Effect.sync(() => child.kill("SIGKILL")).pipe(Effect.andThen(Deferred.await(exited))),
  );
  const toolPid = yield* Deferred.await(ready);
  const pid = child.pid;
  assert(pid !== undefined);
  const controller = PosixProcessTree.makePosixProcessTreeController("linux");
  const identity = controller.identity(pid);
  assert(identity !== undefined);
  const tool = toolPid === null ? undefined : controller.identity(toolPid);
  if (options?.spawnTool) {
    assert(tool !== undefined && tool.ppid === pid && tool.pgid !== identity.pgid);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (running(tool)) controller.signalProcess(tool.pid, "SIGKILL");
      }),
    );
  }
  function running(expected: NonNullable<ReturnType<typeof controller.identity>>) {
    const observed = controller.identity(expected.pid);
    return (
      observed?.startTime === expected.startTime && !PosixProcessTree.posixProcessIsZombie(observed)
    );
  }
  const boot = NodeFS.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  return {
    pid,
    startTime: `${boot}:${identity.startTime}`,
    pgid: identity.pgid,
    running: () => running(identity),
    toolRunning: () => tool !== undefined && running(tool),
    stop: Effect.sync(() => child.kill("SIGKILL")).pipe(Effect.andThen(Deferred.await(exited))),
  };
});

describe.runIf(HostProcess.Platform.defaultValue() === "linux")("ProviderProcesses", () => {
  it.live("reaps verified provider trees of dead servers and signals only their own groups", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const directory = NodePath.join(config.stateDir, "provider-processes");
      NodeFS.mkdirSync(directory, { recursive: true });
      type Identity = { readonly pid: number; readonly startTime: string; readonly pgid: number };
      const record = (
        owner: Pick<Identity, "pid" | "startTime">,
        processes: ReadonlyArray<Identity>,
      ) => {
        const instanceId = NodeCrypto.randomUUID();
        const recordPath = NodePath.join(directory, `${instanceId}.json`);
        NodeFS.writeFileSync(
          recordPath,
          JSON.stringify({
            version: 1,
            instanceId,
            hostname: NodeOS.hostname(),
            stateDir: config.stateDir,
            owner: { pid: owner.pid, startTime: owner.startTime },
            processes: processes.map(({ pid, startTime, pgid }) => ({ pid, startTime, pgid })),
          }),
        );
        return recordPath;
      };
      const pid1 = PosixProcessTree.makePosixProcessTreeController("linux").identity(1);
      assert(pid1 !== undefined);
      const boot = NodeFS.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      const deadPid1 = { pid: 1, pgid: pid1.pgid, startTime: `${boot}:never` };
      const livePid1Path = record({ pid: 1, startTime: `${boot}:${pid1.startTime}` }, []);
      const deadPid1Path = record(deadPid1, []);
      const rejectedPid1Path = record(deadPid1, [deadPid1]);
      const pid1Only = yield* Effect.scoped(Layer.build(ProviderProcesses.layer));
      expect({
        hasOtherLiveOwner: Context.get(pid1Only, ProviderProcesses.ProviderProcesses)
          .hasOtherLiveOwner,
        livePid1Exists: NodeFS.existsSync(livePid1Path),
        deadPid1Exists: NodeFS.existsSync(deadPid1Path),
        rejectedPid1Exists: NodeFS.existsSync(rejectedPid1Path),
      }).toEqual({
        hasOtherLiveOwner: true,
        livePid1Exists: true,
        deadPid1Exists: false,
        rejectedPid1Exists: true,
      });
      const reused = (identity: Identity) => ({
        ...identity,
        startTime: identity.startTime.replace(/:\d+$/, ":1"),
      });
      const deadOwner = yield* ownedProcess();
      const liveOwner = yield* ownedProcess();
      const reusedOwner = yield* ownedProcess();
      const liveProvider = yield* ownedProcess();
      const reusedProvider = yield* ownedProcess({ leader: true, spawnTool: true });
      const orphan = yield* ownedProcess({ spawnTool: true });
      const orphanOfReusedOwner = yield* ownedProcess({ leader: true, spawnTool: true });
      const unrecorded = yield* ownedProcess();
      record(liveOwner, [liveProvider]);
      record(deadOwner, [reused(reusedProvider)]);
      record(deadOwner, [orphan]);
      record(reused(reusedOwner), [orphanOfReusedOwner]);
      yield* deadOwner.stop;

      const controller = PosixProcessTree.makePosixProcessTreeController("linux");
      assert.equal(orphan.pgid, controller.identity(process.pid)?.pgid);
      assert.notEqual(orphan.pid, orphan.pgid);
      assert.equal(orphanOfReusedOwner.pid, orphanOfReusedOwner.pgid);
      const groups: number[] = [];
      const kill = process.kill;
      // Never forward an unexpected group signal to the test runner's process group.
      using _signals = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
        if (pid < 0) {
          groups.push(-pid);
          if (pid !== -orphanOfReusedOwner.pid) throw new Error("Unexpected process group");
        }
        return kill(pid, signal);
      });
      const context = yield* Layer.build(ProviderProcesses.layer);
      expect(groups).toEqual([orphanOfReusedOwner.pid]);
      expect(Context.get(context, ProviderProcesses.ProviderProcesses).hasOtherLiveOwner).toBe(
        true,
      );

      expect({
        orphan: orphan.running(),
        orphanTool: orphan.toolRunning(),
        leaderTool: orphanOfReusedOwner.toolRunning(),
        reusedTool: reusedProvider.toolRunning(),
        orphanOfReusedOwner: orphanOfReusedOwner.running(),
        liveProvider: liveProvider.running(),
        reusedProvider: reusedProvider.running(),
        reusedOwner: reusedOwner.running(),
        unrecorded: unrecorded.running(),
      }).toEqual({
        orphan: false,
        orphanTool: false,
        leaderTool: false,
        reusedTool: true,
        orphanOfReusedOwner: false,
        liveProvider: true,
        reusedProvider: true,
        reusedOwner: true,
        unrecorded: true,
      });
    }).pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-restart-ownership-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
  );

  it.live("registers providers spawned through the server's ProcessLauncher", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const directory = NodePath.join(config.stateDir, "provider-processes");
      const recordedPids = () =>
        NodeFS.readdirSync(directory)
          .filter((file) => file.endsWith(".json"))
          .flatMap(
            (file) =>
              (
                JSON.parse(NodeFS.readFileSync(NodePath.join(directory, file), "utf8")) as {
                  readonly processes: ReadonlyArray<{ readonly pid: number }>;
                }
              ).processes,
          )
          .map((entry) => entry.pid);

      const context = yield* Layer.build(ProviderProcesses.layer);
      const register = Context.get(context, ProviderProcesses.ProviderProcesses).register;
      assert(register !== undefined);

      const hosted = yield* spawner.spawn(
        ChildProcess.make(process.execPath, ["-e", "process.stdin.resume()"], {
          stdin: { stream: "pipe", endOnDone: false },
        }),
      );
      const launcherPid = yield* (yield* ProcessLauncher.ProcessLauncher).currentPid;
      expect(
        PosixProcessTree.makePosixProcessTreeController("linux").identity(hosted.pid)?.ppid,
      ).toBe(launcherPid);

      const forget = register(hosted.pid);
      expect(recordedPids()).toContain(hosted.pid);
      forget();
      expect(recordedPids()).not.toContain(hosted.pid);
      expect(() => register(process.pid)).toThrow("Cannot identify spawned provider");
    }).pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-register-launcher-" }).pipe(
          Layer.provideMerge(ProcessLauncher.layerServer),
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
  );
});
