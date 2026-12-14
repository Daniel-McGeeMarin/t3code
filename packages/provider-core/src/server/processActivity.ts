import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

// Ignore the provider's own persistent control connection and shells known to be
// owned by other threads in a shared app-server.
const sample = Effect.fn("processActivity.sample")(function* (
  fs: FileSystem.FileSystem,
  root: number,
  threadId: string,
) {
  const cpu = new Map<string, number>();
  const sockets = new Set<string>();
  const visited = new Set<number>();
  const queue = [root];
  for (const pid of queue) {
    if (!pid || visited.has(pid)) continue;
    visited.add(pid);
    const base = "/proc/" + pid;
    const stat = yield* fs.readFileString(base + "/stat");
    if (pid !== root) {
      const env = yield* fs.readFileString(base + "/environ");
      const owner = env.split("\0").find((v) => v.startsWith("T3CODE_THREAD_ID="));
      if (owner && owner !== "T3CODE_THREAD_ID=" + threadId) continue;
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      cpu.set(`${pid}:${fields[19]}`, Number(fields[11]) + Number(fields[12]));
      for (const fd of yield* fs.readDirectory(base + "/fd")) {
        // FDs can close while the directory is being read.
        const link = yield* fs.readLink(base + "/fd/" + fd).pipe(Effect.orElseSucceed(() => ""));
        const inode = /^socket:\[(\d+)\]$/.exec(link)?.[1];
        if (inode) sockets.add(inode);
      }
    }
    for (const tid of yield* fs.readDirectory(base + "/task")) {
      const children = yield* fs.readFileString(base + "/task/" + tid + "/children");
      for (const id of children.trim().split(/\s+/)) if (id) queue.push(Number(id));
    }
  }
  return { cpu, sockets };
});

export const processActivity = Effect.fn("processActivity")(
  function* (fs: FileSystem.FileSystem, pid: number | undefined, threadId: string) {
    if (!pid) return "unknown" as const;
    const first = yield* sample(fs, pid, threadId);
    if (!first.cpu.size) return "quiet" as const;
    yield* Effect.sleep("350 millis");
    const second = yield* sample(fs, pid, threadId);
    for (const [id, ticks] of second.cpu) {
      if (!first.cpu.has(id) || ticks > first.cpu.get(id)!) return "busy" as const;
    }
    if (second.sockets.size) {
      for (const protocol of ["tcp", "tcp6"]) {
        const table = yield* fs.readFileString(`/proc/${pid}/net/${protocol}`);
        for (const line of table.split("\n")) {
          const fields = line.trim().split(/\s+/);
          if (fields[3] === "01" && second.sockets.has(fields[9]!)) return "busy" as const;
        }
      }
    }
    return "quiet" as const;
  },
  (effect) =>
    effect.pipe(
      Effect.timeout("4 seconds"),
      Effect.orElseSucceed(() => "unknown" as const),
      // Kernel CPU counters advance on real time, independently of the scheduler's clock.
      Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
    ),
);
