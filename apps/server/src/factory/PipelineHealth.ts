import * as NodeOS from "node:os";
import type { PipelineHealth } from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

// The checker reports every few minutes. Half an hour of silence means it stopped.
const STALE_AFTER_MS = 30 * 60_000;
const MAX_ITEMS = 12;

const healthy: PipelineHealth = {
  ok: true,
  stale: false,
  degradedCount: 0,
  updatedAt: null,
  items: [],
};

const text = Schema.optional(Schema.String);
const decodeReport = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      updated_at: Schema.String,
      ok: Schema.Boolean,
      degraded_count: Schema.optional(Schema.Number),
      items: Schema.Array(
        Schema.Struct({
          key: Schema.NonEmptyString,
          title: Schema.NonEmptyString,
          severity: text,
          summary: text,
          detail: text,
          action_url: text,
        }),
      ),
    }),
  ),
);

const clip = (value: string | undefined, limit: number) =>
  Array.from((value ?? "").trim())
    .slice(0, limit)
    .join("");

// The link is opened by a click in the client, so only a web address passes.
const webUrl = (value: string | undefined) =>
  value && URL.canParse(value) && /^https?:$/.test(new URL(value).protocol) ? value : null;

const configuredPath = Config.String("T3_PIPELINE_HEALTH_PATH").pipe(Config.option);

/**
 * Reads the summary `gcb-pipeline-health` writes beside the T3 data. A missing
 * or unreadable file reads as healthy: this banner reports the checker's
 * findings and is not itself a detector.
 */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const path = Option.getOrElse(
    Option.filter(yield* configuredPath, (value) => value.trim() !== ""),
    () => paths.join(NodeOS.homedir(), ".t3", "userdata", "pipeline-health.json"),
  );
  let cached: { readonly source: string; readonly report: Omit<PipelineHealth, "stale"> } | null =
    null;

  const parse = Effect.fn("PipelineHealth.parse")(function* (source: string) {
    const decoded = decodeReport(source);
    if (Option.isNone(decoded) || !Number.isFinite(Date.parse(decoded.value.updated_at))) {
      yield* Effect.logWarning("Pipeline health file is not a valid report", { path });
      return healthy;
    }
    const report = decoded.value;
    // A problem keeps the time it was first reported for as long as it lasts,
    // so a client can hide it once and see it again only when it returns or worsens.
    const known = new Map(
      cached?.report.items.map((item) => [item.key + "\n" + item.severity, item.since]),
    );
    const keys = new Set<string>();
    const unique = report.items.filter((item) => !keys.has(item.key) && keys.add(item.key));
    const items = unique.slice(0, MAX_ITEMS).map((item) => {
      const severity = item.severity === "critical" ? ("critical" as const) : ("warn" as const);
      return {
        key: item.key,
        title: clip(item.title, 120),
        severity,
        summary: clip(item.summary, 400),
        detail: clip(item.detail, 2000),
        actionUrl: webUrl(item.action_url),
        since: known.get(item.key + "\n" + severity) ?? report.updated_at,
      };
    });
    return {
      ok: report.ok,
      degradedCount: Math.max(unique.length, Math.trunc(report.degraded_count ?? 0)),
      updatedAt: report.updated_at,
      items,
    };
  });

  /** One small local read per call, parsed again only when the file's text changes. */
  const read = Effect.fn("PipelineHealth.read")(function* (now: string) {
    const source = yield* fileSystem.readFileString(path).pipe(Effect.option);
    if (Option.isNone(source)) {
      cached = null;
      return healthy;
    }
    if (cached?.source !== source.value)
      cached = { source: source.value, report: yield* parse(source.value) };
    const { report } = cached;
    const age = report.updatedAt === null ? 0 : Date.parse(now) - Date.parse(report.updatedAt);
    return { ...report, stale: age > STALE_AFTER_MS };
  });

  return { read };
});
