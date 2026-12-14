import { it, expect } from "@effect/vitest";
import * as FileSystem from "effect/FileSystem";
import * as Effect from "effect/Effect";
import { processActivity } from "./processActivity.ts";

const tree = (mode: "cpu" | "network" | "idle" | "sleep" | "missing", owner = "parent") => {
  let ticks = 0;
  return FileSystem.makeNoop({
    readDirectory: (path) => Effect.succeed(path.endsWith("/fd") ? ["4"] : ["1"]),
    readLink: () => Effect.succeed("socket:[4711]"),
    readFileString: (path) => {
      if (path.endsWith("children"))
        return Effect.succeed(path.startsWith("/proc/10/") ? "11" : "");
      if (path.endsWith("environ")) return Effect.succeed("T3CODE_THREAD_ID=" + owner + "\0");
      if (path.endsWith("/io") && mode === "missing") return Effect.succeed("");
      if (path.endsWith("/io"))
        return Effect.succeed("rchar: 100\nwchar: " + (mode === "network" ? ticks++ : 0) + "\n");
      if (path.endsWith("/stat")) {
        const fields = Array<string>(24).fill("0");
        fields[11] = String(mode === "cpu" ? ticks++ : 0);
        return Effect.succeed("1 (remote job) " + fields.join(" "));
      }
      return Effect.succeed(
        "0: src dst " + (mode === "network" || mode === "idle" ? "01" : "0A") + " 0 0 0 0 0 4711",
      );
    },
  });
};
it.live("requires actual CPU or I/O deltas and ignores idle TCP sessions and siblings", () =>
  Effect.gen(function* () {
    expect(yield* processActivity(tree("cpu"), 10, "parent")).toBe("busy");
    expect(yield* processActivity(tree("network"), 10, "parent")).toBe("busy");
    expect(yield* processActivity(tree("sleep"), 10, "parent")).toBe("quiet");
    expect(yield* processActivity(tree("idle"), 10, "parent")).toBe("quiet");
    expect(yield* processActivity(tree("missing"), 10, "parent")).toBe("unknown");
    expect(yield* processActivity(tree("network", "sibling"), 10, "parent")).toBe("quiet");
    expect(yield* processActivity(tree("network"), undefined, "parent")).toBe("unknown");
  }),
);
