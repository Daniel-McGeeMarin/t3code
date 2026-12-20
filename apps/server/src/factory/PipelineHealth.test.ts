import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { HttpServerResponse } from "effect/http";
import * as Sqlite from "../persistence/Sqlite.ts";
import { FactoryClient } from "./FactoryClient.ts";
import * as Authority from "./FactoryAuthority.ts";
import { serveFactory } from "./factory.testkit.ts";
import * as PipelineHealth from "./PipelineHealth.ts";

const item = (key: string, severity: string, extra: object = {}) => ({
  key,
  title: "Post-merge review lagging",
  severity,
  summary: "47 landed commits have no review verdict.",
  detail: "Production promotion waits on a verdict.",
  action_url: "https://example.com/commit/abc",
  ...extra,
});
const report = (updated_at: string, items: readonly unknown[], extra: object = {}) =>
  JSON.stringify({
    updated_at,
    ok: items.length === 0,
    degraded_count: items.length,
    items,
    ...extra,
  });
const healthy = { ok: true, stale: false, degradedCount: 0, updatedAt: null, items: [] };

const setup = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const directory = yield* fileSystem.makeTempDirectoryScoped();
  const path = `${directory}/pipeline-health.json`;
  const seenPath = `${directory}/pipeline-health-seen.json`;
  // A server start. Nothing but the files in the directory survives one.
  const start = PipelineHealth.make.pipe(
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3_PIPELINE_HEALTH_PATH: path } })),
    ),
  );
  const sinceOf = (health: Effect.Success<typeof start>, now: string) =>
    health
      .read(now)
      .pipe(Effect.map((h) => Object.fromEntries(h.items.map((i) => [i.key, i.since]))));
  return {
    fileSystem,
    path,
    seenPath,
    start,
    sinceOf,
    health: yield* start,
    write: (text: string) => fileSystem.writeFileString(path, text),
    seen: fileSystem.readFileString(seenPath).pipe(Effect.map((text) => JSON.parse(text))),
  };
});

it.layer(NodeServices.layer)("pipeline health", (it) => {
  it.effect("prefers the shared report and falls back to disk only for a missing endpoint", () =>
    Effect.gen(function* () {
      const { start, write } = yield* setup;
      const now = "2026-12-16T14:20:00Z";
      yield* write(report(now, [item("local", "warn")]));
      const calls: string[] = [];
      let status = 200;
      const url = yield* serveFactory((req) => {
        calls.push([req.method, req.url, req.headers.authorization].join(" "));
        return HttpServerResponse.jsonUnsafe(
          { report: { ok: false, items: [item("remote", "critical")] }, updated_at: now },
          { status },
        );
      });
      const authority = yield* Authority.make(new FactoryClient(url, "worker"), "test");
      const read = Effect.flatMap(
        start.pipe(Effect.provideService(Authority.FactoryAuthority, authority)),
        (health) => health.read(now),
      );
      expect(yield* read).toMatchObject({ updatedAt: now, items: [{ key: "remote" }] });
      expect(calls).toEqual(["GET /v1/ops/pipeline-health Bearer worker"]);
      status = 404;
      expect((yield* read).items[0]?.key).toBe("local");
      status = 503;
      expect((yield* read).items[0]?.key).toBe("pipeline_health_malformed");
    }).pipe(Effect.provide(Sqlite.layerMemory)),
  );

  it.effect("reads a missing file as healthy and writes nothing", () =>
    Effect.gen(function* () {
      const { fileSystem, health, seenPath } = yield* setup;
      expect(yield* health.read("2026-12-16T14:20:00Z")).toEqual(healthy);
      expect(yield* fileSystem.exists(seenPath)).toBe(false);
    }),
  );

  it.effect("turns a report it cannot read in full into a finding beside the ones it can", () =>
    Effect.gen(function* () {
      const { fileSystem, health, path, write } = yield* setup;
      const now = "2026-12-16T14:20:00Z";
      const review = item("review", "critical");
      const cases = [
        { text: "{", says: "not valid JSON", keys: [] },
        { text: "[]", says: "does not hold a report", keys: [] },
        { text: report("not a time", [review]), says: "no valid time", keys: ["review"] },
        {
          text: report("2026-12-16T14:19:00Z", [review], { ok: "no" }),
          says: "does not say whether the pipeline is healthy",
          keys: ["review"],
        },
        {
          text: JSON.stringify({ updated_at: "2026-12-16T14:19:00Z", ok: true }),
          says: "no list of findings",
          keys: [],
        },
        {
          text: report("2026-12-16T14:19:00Z", [{ key: "" }, review, 7, item("queue", "warn")]),
          says: "2 of its findings could not be read",
          keys: ["review", "queue"],
        },
      ];
      for (const { text, says, keys } of cases) {
        yield* write(text);
        const read = yield* health.read(now);
        expect(read).toMatchObject({ ok: false, stale: false });
        expect(read.degradedCount).toBeGreaterThanOrEqual(keys.length + 1);
        expect(read.items.map((i) => i.key)).toEqual(["pipeline_health_malformed", ...keys]);
        expect(read.items[0]).toMatchObject({
          title: "Pipeline health report unreadable",
          severity: "warn",
          actionUrl: null,
        });
        expect(read.items[0]!.detail).toContain(says);
        expect(read.items[0]!.detail).toContain(path);
      }
      // A file that is there but cannot be opened is not a missing file.
      yield* fileSystem.remove(path);
      yield* fileSystem.makeDirectory(path);
      const unopened = yield* health.read(now);
      expect(unopened).toMatchObject({ ok: false, degradedCount: 1, updatedAt: null });
      expect(unopened.items[0]).toMatchObject({ key: "pipeline_health_malformed", since: now });
      expect(unopened.items[0]!.detail).toContain("could not be opened");
      yield* fileSystem.remove(path, { recursive: true });
      expect(yield* health.read(now)).toEqual(healthy);
    }),
  );

  it.effect("counts a listed problem as a problem even when the report calls itself healthy", () =>
    Effect.gen(function* () {
      const { health, write } = yield* setup;
      yield* write(report("2026-12-16T14:00:00Z", [item("review", "warn")], { ok: true }));
      expect(yield* health.read("2026-12-16T14:01:00Z")).toMatchObject({
        ok: false,
        degradedCount: 1,
      });
    }),
  );

  it.effect("reports degraded items, keeps only web links and marks a silent checker stale", () =>
    Effect.gen(function* () {
      const { health, write } = yield* setup;
      yield* write(
        report("2026-12-16T14:00:00Z", [
          item("review", "critical"),
          item("queue", "unknown", { action_url: "javascript:alert(1)", detail: undefined }),
        ]),
      );
      const fresh = yield* health.read("2026-12-16T14:30:00Z");
      expect(fresh).toMatchObject({ ok: false, stale: false, degradedCount: 2 });
      expect(fresh.items.map((i) => [i.key, i.severity, i.actionUrl, i.detail])).toEqual([
        ["review", "critical", "https://example.com/commit/abc", item("review", "x").detail],
        ["queue", "warn", null, ""],
      ]);
      // Thirty minutes is still current. A second more and the checker has stopped.
      expect((yield* health.read("2026-12-16T14:30:01Z")).stale).toBe(true);
      // A healthy report that stopped arriving is stale too, with nothing to list.
      yield* write(report("2026-12-16T14:00:00Z", []));
      expect(yield* health.read("2026-12-16T15:00:00Z")).toMatchObject({
        ok: true,
        stale: true,
        items: [],
      });
    }),
  );

  it.effect("dates a problem from its first report until it clears or worsens", () =>
    Effect.gen(function* () {
      const { health, sinceOf, write } = yield* setup;
      yield* write(report("2026-12-16T14:00:00Z", [item("review", "warn")]));
      expect(yield* sinceOf(health, "2026-12-16T14:00:30Z")).toEqual({
        review: "2026-12-16T14:00:00Z",
      });
      // The checker rewrites the file every run. The same problem keeps its first time.
      yield* write(report("2026-12-16T14:02:00Z", [item("review", "warn"), item("queue", "warn")]));
      expect(yield* sinceOf(health, "2026-12-16T14:02:30Z")).toEqual({
        review: "2026-12-16T14:00:00Z",
        queue: "2026-12-16T14:02:00Z",
      });
      // Worse is a new problem to look at.
      yield* write(
        report("2026-12-16T14:04:00Z", [item("review", "critical"), item("queue", "warn")]),
      );
      expect(yield* sinceOf(health, "2026-12-16T14:04:30Z")).toEqual({
        review: "2026-12-16T14:04:00Z",
        queue: "2026-12-16T14:02:00Z",
      });
      // Cleared and back again is a new problem as well.
      yield* write(report("2026-12-16T14:06:00Z", [item("review", "critical")]));
      yield* sinceOf(health, "2026-12-16T14:06:30Z");
      yield* write(
        report("2026-12-16T14:08:00Z", [item("review", "critical"), item("queue", "warn")]),
      );
      expect(yield* sinceOf(health, "2026-12-16T14:08:30Z")).toEqual({
        review: "2026-12-16T14:04:00Z",
        queue: "2026-12-16T14:08:00Z",
      });
    }),
  );

  it.effect("keeps a problem's first time across a server restart", () =>
    Effect.gen(function* () {
      const { fileSystem, health, path, seen, seenPath, sinceOf, start, write } = yield* setup;
      yield* write(report("2026-12-16T14:00:00Z", [item("review", "warn"), item("queue", "warn")]));
      yield* sinceOf(health, "2026-12-16T14:00:30Z");
      expect(yield* seen).toEqual({
        queue: { severity: "warn", since: "2026-12-16T14:00:00Z" },
        review: { severity: "warn", since: "2026-12-16T14:00:00Z" },
      });
      // The checker ran again while the server was down. One problem got worse.
      yield* write(
        report("2026-12-16T14:10:00Z", [item("review", "warn"), item("queue", "critical")]),
      );
      const restarted = yield* start;
      expect(yield* sinceOf(restarted, "2026-12-16T14:10:30Z")).toEqual({
        review: "2026-12-16T14:00:00Z",
        queue: "2026-12-16T14:10:00Z",
      });
      // A problem that cleared is forgotten on disk too, so its return after a restart is new.
      yield* write(report("2026-12-16T14:12:00Z", [item("queue", "critical")]));
      yield* sinceOf(restarted, "2026-12-16T14:12:30Z");
      expect(Object.keys(yield* seen)).toEqual(["queue"]);
      yield* write(
        report("2026-12-16T14:14:00Z", [item("review", "warn"), item("queue", "critical")]),
      );
      expect(yield* sinceOf(yield* start, "2026-12-16T14:14:30Z")).toEqual({
        review: "2026-12-16T14:14:00Z",
        queue: "2026-12-16T14:10:00Z",
      });
      // No report at all clears everything.
      yield* fileSystem.remove(path);
      yield* sinceOf(yield* start, "2026-12-16T14:16:00Z");
      expect(yield* seen).toEqual({});
      // A saved file this server cannot use costs the times once and is replaced.
      yield* fileSystem.writeFileString(seenPath, "{");
      yield* write(report("2026-12-16T14:18:00Z", [item("review", "warn")]));
      expect(yield* sinceOf(yield* start, "2026-12-16T14:18:30Z")).toEqual({
        review: "2026-12-16T14:18:00Z",
      });
      expect(yield* seen).toEqual({ review: { severity: "warn", since: "2026-12-16T14:18:00Z" } });
    }),
  );

  it.effect("keeps every first time while the report is unreadable", () =>
    Effect.gen(function* () {
      const { health, sinceOf, start, write } = yield* setup;
      yield* write(report("2026-12-16T14:00:00Z", [item("review", "warn")]));
      yield* sinceOf(health, "2026-12-16T14:00:30Z");
      // The broken report is one problem for as long as it stays broken, restarts included.
      yield* write("{");
      expect(yield* sinceOf(health, "2026-12-16T14:02:30Z")).toEqual({
        pipeline_health_malformed: "2026-12-16T14:02:30Z",
      });
      yield* write("{{");
      expect(yield* sinceOf(yield* start, "2026-12-16T14:04:30Z")).toEqual({
        pipeline_health_malformed: "2026-12-16T14:02:30Z",
      });
      // Nothing was known to have cleared, so the problem from before keeps its time.
      yield* write(report("2026-12-16T14:06:00Z", [item("review", "warn")]));
      expect(yield* sinceOf(yield* start, "2026-12-16T14:06:30Z")).toEqual({
        review: "2026-12-16T14:00:00Z",
      });
    }),
  );

  it.effect("still reports when the first times cannot be saved", () =>
    Effect.gen(function* () {
      const { fileSystem, health, seenPath, sinceOf, write } = yield* setup;
      // A directory where the file belongs makes every save fail.
      yield* fileSystem.makeDirectory(`${seenPath}/blocked`, { recursive: true });
      yield* write(report("2026-12-16T14:00:00Z", [item("review", "warn")]));
      expect(yield* sinceOf(health, "2026-12-16T14:00:30Z")).toEqual({
        review: "2026-12-16T14:00:00Z",
      });
      yield* write(report("2026-12-16T14:02:00Z", [item("review", "warn")]));
      expect(yield* sinceOf(health, "2026-12-16T14:02:30Z")).toEqual({
        review: "2026-12-16T14:00:00Z",
      });
    }),
  );
});
