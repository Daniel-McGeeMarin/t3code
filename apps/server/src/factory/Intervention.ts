import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ProcessRunner } from "../processRunner.ts";
import type { Intervention, FactoryClient } from "./FactoryClient.ts";
import { mergedSha } from "./FactoryProjection.ts";
import { makeLaunchDefaults } from "./GraphActions.ts";
import { encodeJson, FactoryError, invalid } from "./ThreadLedger.ts";

const decodeDecision = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.String,
      reason: Schema.optional(Schema.String),
      pr_url: Schema.optional(Schema.String),
      url: Schema.optional(Schema.String),
      state: Schema.optional(Schema.String),
      mergedAt: Schema.optional(Schema.NullOr(Schema.String)),
      culprit_sha: Schema.optional(Schema.String),
    }),
  ),
);

export const makeIntervention = Effect.gen(function* () {
  const command = (yield* HostProcess.Environment).FACTORY_EVICT_MAIN_CMD?.trim();
  const runner = yield* ProcessRunner;
  const workspace = yield* makeLaunchDefaults;
  return Effect.fn("Factory.intervene")(function* (
    client: FactoryClient,
    taskId: string,
    body: Intervention,
  ) {
    if (body.reuse_thread !== undefined && body.action !== "reopen_turn")
      return yield* invalid("Only reopen_turn can reuse a thread.");
    if (!command || body.action !== "evict_main") return yield* client.interveneTask(taskId, body);

    const task = yield* client.inspectTask(taskId);
    const latest = task.events?.findLast(
      (event) =>
        (event.kind === "ship" || event.kind === "release" || event.kind === "pr.merged") &&
        !!event.payload?.merged_sha,
    )?.payload;
    const sha = mergedSha(task) || latest?.merged_sha;
    const slug = task.repo || latest?.repo;
    if (task.id !== taskId || !sha || !/^[a-f0-9]{40}$/i.test(sha))
      return yield* invalid("Cannot revert from main without a confirmed merge commit.");
    if (!slug || !/^[\w.-]+\/[\w.-]+$/.test(slug))
      return yield* invalid("Cannot revert from main without an owner/repository.");
    const { workspaceRoot } = yield* workspace({
      workspace: slug.split("/")[1]!,
      requireWorkspace: true,
      previousThreadId: undefined,
      projectId: undefined,
    });
    const result = yield* runner
      .run({
        command,
        args: [],
        timeout: "90 seconds",
        maxOutputBytes: 64 * 1024,
        stdin: encodeJson({
          repo: workspaceRoot,
          repo_slug: slug,
          culprit_sha: sha,
          task_id: taskId,
          reason: body.reason,
        }),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new FactoryError({
              cause,
              status: 502,
              message:
                "The main revert command failed to run or timed out. Check the revert before retrying.",
            }),
        ),
      );
    const decision = Option.getOrUndefined(decodeDecision(result.stdout.trim()));
    const url = decision?.pr_url ?? decision?.url;
    if (
      result.code !== 0 ||
      result.timedOut ||
      !(
        decision?.status === "evicted" ||
        (decision?.status === "already_attempted" &&
          decision.state !== "CLOSED" &&
          (decision.pr_url ||
            decision.state === "OPEN" ||
            decision.state === "MERGED" ||
            decision.mergedAt))
      ) ||
      (decision.culprit_sha && decision.culprit_sha !== sha) ||
      !url ||
      !/^https?:\/\/\S+$/.test(url)
    )
      return yield* new FactoryError({
        status: 502,
        message:
          "Main revert failed: " +
          (decision?.reason || result.stderr.trim() || "No confirmed revert PR returned.").slice(
            0,
            500,
          ),
      });
    return yield* client
      .interveneTask(taskId, {
        ...body,
        brief: [body.brief || body.reason, "Revert PR: " + url].join("\n\n"),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new FactoryError({
              cause,
              status: cause.status,
              message:
                "Revert PR " +
                url +
                " exists. Factory did not confirm the follow-up turn: " +
                cause.message,
            }),
        ),
      );
  });
});
