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
  const counters = new Map<string, { cpu: number; io: number | null }>();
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
      // Kernel character counters include network reads/writes. A connection
      // can stay established for hours without transferring a single byte.
      const io = yield* fs.readFileString(base + "/io").pipe(Effect.orElseSucceed(() => ""));
      const chars = [...io.matchAll(/^(?:rchar|wchar):\s*(\d+)/gm)];
      counters.set(`${pid}:${fields[19]}`, {
        cpu: Number(fields[11]) + Number(fields[12]),
        io: chars.length === 2 ? Number(chars[0]![1]) + Number(chars[1]![1]) : null,
      });
    }
    for (const tid of yield* fs.readDirectory(base + "/task")) {
      const children = yield* fs.readFileString(base + "/task/" + tid + "/children");
      for (const id of children.trim().split(/\s+/)) if (id) queue.push(Number(id));
    }
  }
  return counters;
});

export const processActivity = Effect.fn("processActivity")(
  function* (fs: FileSystem.FileSystem, pid: number | undefined, threadId: string) {
    if (!pid) return "unknown" as const;
    const first = yield* sample(fs, pid, threadId);
    if (!first.size) return "quiet" as const;
    yield* Effect.sleep("350 millis");
    const second = yield* sample(fs, pid, threadId);
    let incomplete = false;
    for (const [id, after] of second) {
      const before = first.get(id);
      if (
        !before ||
        after.cpu > before.cpu ||
        (after.io !== null && before.io !== null && after.io > before.io)
      )
        return "busy" as const;
      if (after.io === null || before.io === null || !Number.isFinite(after.cpu + before.cpu))
        incomplete = true;
    }
    return incomplete ? ("unknown" as const) : ("quiet" as const);
  },
  (effect) =>
    effect.pipe(
      Effect.timeout("4 seconds"),
      Effect.orElseSucceed(() => "unknown" as const),
      // Kernel CPU counters advance on real time, independently of the scheduler's clock.
      Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
    ),
);
