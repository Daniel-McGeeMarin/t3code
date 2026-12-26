import { encodeJson } from "./ThreadLedger.ts";
import { FactoryAuthority } from "./FactoryAuthority.ts";
import * as NodeOS from "node:os";
import type { PipelineHealth, PipelineHealthItem } from "@t3tools/contracts/factory";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

// The checker reports every few minutes. Half an hour of silence means it stopped.
const STALE_AFTER_MS = 30 * 60_000;
const MAX_ITEMS = 12;
const UNREADABLE_KEY = "pipeline_health_malformed";

const healthy: PipelineHealth = {
  ok: true,
  stale: false,
  degradedCount: 0,
  updatedAt: null,
  items: [],
};

const text = Schema.optional(Schema.String);
const decodeJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));
const ReportItem = Schema.Struct({
  key: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  severity: text,
  summary: text,
  detail: text,
  action_url: text,
});
type ReportItem = typeof ReportItem.Type;
const decodeItem = Schema.decodeUnknownOption(ReportItem);

/** When each current problem was first reported, kept on disk so a restart does not forget. */
const FirstSeen = Schema.Record(
  Schema.String,
  Schema.Struct({ severity: Schema.Literals(["warn", "critical"]), since: Schema.String }),
);
type FirstSeen = ReadonlyMap<string, (typeof FirstSeen.Type)[string]>;
const decodeFirstSeen = Schema.decodeOption(Schema.fromJsonString(FirstSeen));
const encodeFirstSeen = (seen: FirstSeen) =>
  JSON.stringify(Object.fromEntries([...seen].toSorted(([a], [b]) => (a < b ? -1 : 1))));

interface Reading {
  readonly updatedAt: string | null;
  readonly ok: boolean;
  readonly count: number;
  /** Null when the list of findings itself could not be read. */
  readonly found: ReadonlyArray<ReportItem> | null;
  /** One plain sentence for each part of the file that could not be read. */
  readonly problems: ReadonlyArray<string>;
}

const unread = (problem: string): Reading => ({
  updatedAt: null,
  ok: false,
  count: 0,
  found: null,
  problems: [problem],
});

/** Takes every part of the report that can be read and names each part that cannot. */
function interpret(source: string): Reading {
  const json = decodeJson(source);
  if (Option.isNone(json)) return unread("The file is not valid JSON.");
  const report = json.value;
  if (typeof report !== "object" || report === null || Array.isArray(report))
    return unread("The file does not hold a report.");
  const { updated_at, ok, degraded_count, items } = report as Record<string, unknown>;
  const problems: string[] = [];
  const updatedAt =
    typeof updated_at === "string" && Number.isFinite(Date.parse(updated_at)) ? updated_at : null;
  if (updatedAt === null) problems.push("The report has no valid time.");
  if (typeof ok !== "boolean")
    problems.push("The report does not say whether the pipeline is healthy.");
  const listed: ReadonlyArray<unknown> | null = Array.isArray(items) ? items : null;
  if (listed === null) problems.push("The report has no list of findings.");
  const found = (listed ?? []).flatMap((entry) => Option.toArray(decodeItem(entry)));
  const dropped = (listed ?? []).length - found.length;
  if (dropped > 0) problems.push(`${dropped} of its findings could not be read.`);
  return {
    updatedAt,
    ok: ok === true,
    count:
      typeof degraded_count === "number" && Number.isFinite(degraded_count)
        ? Math.trunc(degraded_count)
        : 0,
    found: listed === null ? null : found,
    problems,
  };
}

const clip = (value: string | undefined, limit: number) =>
  Array.from((value ?? "").trim())
    .slice(0, limit)
    .join("");

// The link is opened by a click in the client, so only a web address passes.
const webUrl = (value: string | undefined) =>
  value && URL.canParse(value) && /^https?:$/.test(new URL(value).protocol) ? value : null;

const configuredPath = Config.String("T3_PIPELINE_HEALTH_PATH").pipe(Config.option);

export const make = Effect.gen(function* () {
  const client = (yield* FactoryAuthority)?.client;
  const fileSystem = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const path = Option.getOrElse(
    Option.filter(yield* configuredPath, (value) => value.trim() !== ""),
    () => paths.join(NodeOS.homedir(), ".t3", "userdata", "pipeline-health.json"),
  );
  const seenPath = paths.join(paths.dirname(path), "pipeline-health-seen.json");
  const lock = yield* Semaphore.make(1);
  let cached: {
    readonly source: string | null;
    readonly error: string | null;
    readonly report: Omit<PipelineHealth, "stale">;
  } | null = null;
  let seen: { readonly byKey: FirstSeen; readonly saved: string } | null = null;

  const recall = Effect.gen(function* () {
    if (seen) return seen.byKey;
    const stored = yield* fileSystem.readFileString(seenPath).pipe(Effect.option);
    const decoded = Option.flatMap(stored, decodeFirstSeen);
    const byKey: FirstSeen = new Map(Object.entries(Option.getOrElse(decoded, () => ({}))));
    // A file this server cannot use is replaced by the next save.
    const usable = Option.isNone(stored) || Option.isSome(decoded);
    if (!usable) yield* Effect.logWarning("Pipeline first-seen file is not valid", { seenPath });
    seen = { byKey, saved: usable ? encodeFirstSeen(byKey) : "" };
    return byKey;
  });

  /** One small write when the set of problems changes. Failing to save never fails a read. */
  const remember = Effect.fn("PipelineHealth.remember")(function* (byKey: FirstSeen) {
    yield* recall;
    const saved = encodeFirstSeen(byKey);
    const changed = saved !== seen?.saved;
    seen = { byKey, saved };
    if (!changed) return;
    yield* writeFileStringAtomically({ filePath: seenPath, contents: `${saved}\n` }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, paths),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not save when pipeline problems were first seen", {
          seenPath,
          cause,
        }),
      ),
    );
  });

  const report = Effect.fn("PipelineHealth.report")(function* (
    reading: Reading,
    now: string,
    origin: string,
  ) {
    const before = yield* recall;
    const unreadable: ReadonlyArray<ReportItem> =
      reading.problems.length === 0
        ? []
        : [
            {
              key: UNREADABLE_KEY,
              title: "Pipeline health report unreadable",
              severity: "warn",
              summary:
                "The pipeline checker's report could not be read in full, so problems may be missing from this list.",
              detail: [...reading.problems, origin].join("\n"),
            },
          ];
    if (unreadable.length > 0)
      yield* Effect.logWarning("Pipeline health report could not be read in full", {
        origin,
        problems: reading.problems,
      });
    // A problem keeps the time it was first reported for as long as it lasts,
    // so a client can hide it once and see it again only when it returns or worsens.
    const first = reading.updatedAt ?? now;
    const keys = new Set<string>();
    const items = [...unreadable, ...(reading.found ?? [])]
      .filter((item) => !keys.has(item.key) && keys.add(item.key))
      .map((item): PipelineHealthItem => {
        const severity = item.severity === "critical" ? "critical" : "warn";
        const known = before.get(item.key);
        return {
          key: item.key,
          title: clip(item.title, 120),
          severity,
          summary: clip(item.summary, 400),
          detail: clip(item.detail, 2000),
          actionUrl: webUrl(item.action_url),
          since: known?.severity === severity ? known.since : first,
        };
      });
    // A list that could not be read says nothing about which problems cleared.
    const next = new Map(reading.found === null ? before : []);
    for (const { key, severity, since } of items) next.set(key, { severity, since });
    yield* remember(next);
    return {
      // Anything listed is a problem, whatever the report says about itself.
      ok: reading.ok && items.length === 0,
      degradedCount: Math.max(items.length, reading.count),
      updatedAt: reading.updatedAt,
      items: items.slice(0, MAX_ITEMS),
    };
  });

  const local = Effect.gen(function* () {
    const attempt = yield* Effect.result(fileSystem.readFileString(path));
    if (Result.isFailure(attempt) && attempt.failure.reason._tag === "NotFound") return null;
    return {
      origin: `File: ${path}`,
      source: Result.isSuccess(attempt) ? attempt.success : null,
      error: Result.isSuccess(attempt)
        ? null
        : `The file could not be opened: ${attempt.failure.message}`,
    };
  });
  const load = client
    ? yield* Effect.cachedWithTTL(
        Effect.gen(function* () {
          const result = yield* Effect.result(client.pipelineHealth());
          const origin = "Factory pipeline health";
          if (Result.isFailure(result)) {
            if (result.failure.status === 404) return yield* local;
            return {
              origin,
              source: null,
              error: `Factory request failed (HTTP ${result.failure.status}).`,
            };
          }
          const { report, updated_at } = result.success;
          if (report === null && updated_at === null) return null;
          if (!report || typeof report !== "object" || Array.isArray(report))
            return { origin, source: null, error: "Factory returned an invalid report." };
          return { origin, source: encodeJson({ updated_at, ...report }), error: null };
        }),
        "5 seconds",
      )
    : local;

  const read = Effect.fn("PipelineHealth.read")(function* (now: string) {
    const reading = yield* load;
    if (!reading) {
      cached = null;
      yield* remember(new Map());
      return healthy;
    }
    const { source, error, origin } = reading;
    if (!cached || cached.source !== source || cached.error !== error) {
      const parsed = source === null ? unread(error ?? "Report unavailable.") : interpret(source);
      cached = { source, error, report: yield* report(parsed, now, origin) };
    }
    const { updatedAt } = cached.report;
    const age = updatedAt === null ? 0 : Date.parse(now) - Date.parse(updatedAt);
    return { ...cached.report, stale: age > STALE_AFTER_MS };
  });

  return { read: (now: string) => lock.withPermits(1)(read(now)) };
});
