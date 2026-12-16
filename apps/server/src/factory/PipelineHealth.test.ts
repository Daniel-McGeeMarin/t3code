import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as PipelineHealth from "./PipelineHealth.ts";

const path = "/data/pipeline-health.json";
const item = (key: string, severity: string, extra: object = {}) => ({
  key,
  title: "Post-merge review lagging",
  severity,
  summary: "47 landed commits have no review verdict.",
  detail: "Production promotion waits on a verdict.",
  action_url: "https://example.com/commit/abc",
  ...extra,
});
const report = (updated_at: string, items: readonly object[]) =>
  JSON.stringify({ updated_at, ok: items.length === 0, degraded_count: items.length, items });

const missing = FileSystem.makeNoop({});
const setup = Effect.gen(function* () {
  const file = { text: null as string | null, reads: [] as string[] };
  const health = yield* PipelineHealth.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        Path.layer,
        FileSystem.layerNoop({
          readFileString: (target) => {
            file.reads.push(target);
            return file.text === null ? missing.readFileString(target) : Effect.succeed(file.text);
          },
        }),
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3_PIPELINE_HEALTH_PATH: path } })),
      ),
    ),
  );
  return { file, health };
});

it.effect("reads a missing or malformed file as healthy, from the configured path", () =>
  Effect.gen(function* () {
    const { file, health } = yield* setup;
    const healthy = { ok: true, stale: false, degradedCount: 0, updatedAt: null, items: [] };
    expect(yield* health.read("2026-12-16T14:20:00Z")).toEqual(healthy);
    expect(file.reads).toEqual([path]);
    for (const text of ["{", "[]", report("not a time", [item("review", "critical")])]) {
      file.text = text;
      expect(yield* health.read("2026-12-16T14:20:00Z")).toEqual(healthy);
    }
  }),
);

it.effect("reports degraded items, keeps only web links and marks a silent checker stale", () =>
  Effect.gen(function* () {
    const { file, health } = yield* setup;
    file.text = report("2026-12-16T14:00:00Z", [
      item("review", "critical"),
      item("queue", "unknown", { action_url: "javascript:alert(1)", detail: undefined }),
    ]);
    const fresh = yield* health.read("2026-12-16T14:30:00Z");
    expect(fresh).toMatchObject({ ok: false, stale: false, degradedCount: 2 });
    expect(fresh.items.map((i) => [i.key, i.severity, i.actionUrl, i.detail])).toEqual([
      ["review", "critical", "https://example.com/commit/abc", item("review", "x").detail],
      ["queue", "warn", null, ""],
    ]);
    // Thirty minutes is still current. A second more and the checker has stopped.
    expect((yield* health.read("2026-12-16T14:30:01Z")).stale).toBe(true);
    // A healthy report that stopped arriving is stale too, with nothing to list.
    file.text = report("2026-12-16T14:00:00Z", []);
    expect(yield* health.read("2026-12-16T15:00:00Z")).toMatchObject({
      ok: true,
      stale: true,
      items: [],
    });
  }),
);

it.effect("dates a problem from its first report until it clears or worsens", () =>
  Effect.gen(function* () {
    const { file, health } = yield* setup;
    const since = (now: string) =>
      health
        .read(now)
        .pipe(Effect.map((h) => Object.fromEntries(h.items.map((i) => [i.key, i.since]))));
    file.text = report("2026-12-16T14:00:00Z", [item("review", "warn")]);
    expect(yield* since("2026-12-16T14:00:30Z")).toEqual({ review: "2026-12-16T14:00:00Z" });
    // The checker rewrites the file every run. The same problem keeps its first time.
    file.text = report("2026-12-16T14:02:00Z", [item("review", "warn"), item("queue", "warn")]);
    expect(yield* since("2026-12-16T14:02:30Z")).toEqual({
      review: "2026-12-16T14:00:00Z",
      queue: "2026-12-16T14:02:00Z",
    });
    // Worse is a new problem to look at.
    file.text = report("2026-12-16T14:04:00Z", [item("review", "critical"), item("queue", "warn")]);
    expect(yield* since("2026-12-16T14:04:30Z")).toEqual({
      review: "2026-12-16T14:04:00Z",
      queue: "2026-12-16T14:02:00Z",
    });
    // Cleared and back again is a new problem as well.
    file.text = report("2026-12-16T14:06:00Z", [item("review", "critical")]);
    yield* since("2026-12-16T14:06:30Z");
    file.text = report("2026-12-16T14:08:00Z", [item("review", "critical"), item("queue", "warn")]);
    expect(yield* since("2026-12-16T14:08:30Z")).toEqual({
      review: "2026-12-16T14:04:00Z",
      queue: "2026-12-16T14:08:00Z",
    });
  }),
);
