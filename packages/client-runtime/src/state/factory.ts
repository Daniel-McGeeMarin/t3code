import {
  DecisionHits,
  FactoryCapsule,
  FactoryDigest,
  FactoryGraphResponse,
  FactoryGraphReport,
  FactorySearchTasksResult,
  type FactorySearchTasksInput,
  FactoryGetTaskResult,
  type FactoryGetTaskInput,
  type FactoryGraphAction,
  FactoryGraphActionResult,
  type FactoryOpsAction,
  FactoryOpsActionResult,
  FactoryOpsStrip,
  UnifiedIncidentFeed,
} from "@t3tools/contracts/factory";
import { EnvironmentAuthInvalidError } from "@t3tools/contracts/environmentHttp";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ServerConfig } from "@t3tools/contracts/server";
import { type OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { RemoteEnvironmentAuthFetchError } from "../rpc/http.ts";
import { executeConnectedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import {
  applyLineupOverlayToBoard,
  applyLineupOverlayToRoster,
  createFactoryLineupController,
  type FactoryFencedBoard,
  type FactoryLineupOverlay,
} from "./factoryLineup.ts";
import type { FocusServer } from "./focus.ts";
import { createEnvironmentCommand, createEnvironmentQueryAtomFamily } from "./runtime.ts";

export { applyLineupOverlayToRoster, createFactoryLineupController, type FactoryLineupOverlay };

export class FocusRequestError extends Schema.TaggedError<FocusRequestError>()(
  "FocusRequestError",
  {
    status: Schema.Number,
    message: Schema.String,
  },
) {}
export const isFocusRequestError = Schema.is(FocusRequestError);
const isAuthInvalid = Schema.is(EnvironmentAuthInvalidError);
const isRemoteAuthFetchError = Schema.is(RemoteEnvironmentAuthFetchError);
const unauthorized = new FocusRequestError({ status: 401, message: "Sign in" });
const unauthorizedResponse = Schema.is(Schema.Struct({ status: Schema.Literal(401) }));
const decodeProblem = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.String }));

// Use the same signed URL for proof and transport on each attempt. In particular,
// a relay can renew its credential *and* switch origins after a 401.
export const requestFocus = Effect.fnUntraced(function* <A, I>(
  path: string,
  schema: Schema.Codec<A, I>,
  action?: FactoryOpsAction | FactoryGraphAction,
) {
  const http = yield* HttpClient.HttpClient;
  const method = action ? "POST" : "GET";
  const response = yield* executeConnectedEnvironmentHttpRequest<
    "metadata",
    { status: number; json: boolean; body: unknown },
    HttpClientError.HttpClientError,
    never
  >({
    group: "metadata",
    method,
    url: (urls) => new URL("/api/factory/" + path, urls.descriptor()).toString(),
    timeoutMs: action ? 120_000 : 15_000,
    requestInit: { cache: "no-store", redirect: "error" },
    isUnauthorizedResponse: (r) => r.status === 401,
    request: ({ headers, url }) => {
      const request = HttpClientRequest.make(method)(url).pipe(
        HttpClientRequest.setHeaders({ accept: "application/json", ...headers }),
      );
      return http
        .execute(
          action
            ? HttpClientRequest.setBody(
                request,
                HttpBody.text(JSON.stringify(action), "application/json"),
              )
            : request,
        )
        .pipe(
          Effect.flatMap((r) => {
            const json = r.headers["content-type"]?.includes("application/json") === true;
            return (
              json ? r.json.pipe(Effect.orElseSucceed(() => null)) : Effect.succeed(null)
            ).pipe(Effect.map((body) => ({ status: r.status, body, json })));
          }),
        );
    },
  }).pipe(
    Effect.mapError((error) =>
      isAuthInvalid(error) || (isRemoteAuthFetchError(error) && unauthorizedResponse(error.cause))
        ? unauthorized
        : error,
    ),
  );
  if (response.status === 401) return yield* unauthorized;
  if (response.status < 200 || response.status >= 300 || !response.json) {
    const problem = Option.getOrNull(decodeProblem(response.body));
    return yield* new FocusRequestError({
      status: response.status === 200 && !response.json ? 404 : response.status,
      message: problem?.error ?? "This request is unavailable.",
    });
  }
  return yield* Schema.decodeUnknownEffect(schema)(response.body);
});

export function readFocusServer(
  environmentId: EnvironmentId,
  result: AsyncResult.AsyncResult<FactoryOpsStrip, unknown>,
  connected: boolean,
): FocusServer | null {
  const board = Option.getOrNull(AsyncResult.value(result));
  if (result._tag === "Failure") {
    const error = Option.getOrNull(Cause.findErrorOption(result.cause));
    if (isFocusRequestError(error) && (error.status === 404 || error.status === 501)) return null;
    if (isAuthInvalid(error) || (isFocusRequestError(error) && error.status === 401)) {
      return { environmentId, status: "unauthorized", board: null };
    }
  }
  if (
    board &&
    (board.environmentId !== environmentId ||
      board.needsYou.some((row) => row.environmentId !== environmentId) ||
      board.activeSlots.items.some((row) => row.environmentId !== environmentId))
  )
    return { environmentId, status: "offline", board: null };
  if (!connected || result._tag === "Failure")
    return { environmentId, status: board ? "stale" : "offline", board };
  return { environmentId, status: board ? "live" : "loading", board };
}

export function matchesGraphAction(input: FactoryGraphAction, result: FactoryGraphActionResult) {
  // The requesting replica can return an existing chat owned by a different environment.
  if (input.action === "incident_chat") return result.nodeId === null && !!result.threadId;
  if (input.action === "start" && result.threadId && !result.queued)
    return (
      result.nodeId === input.nodeId &&
      (!input.resumeThreadId || input.resumeThreadId === result.threadId)
    );
  if (result.environmentId !== input.environmentId) return false;
  if (input.action === "triage") return !!result.runId;
  if (input.action === "start" && result.queued) return result.nodeId === input.nodeId;
  if (
    input.action === "set_lineup" ||
    input.action === "resolve_override" ||
    input.action === "provider_action"
  )
    return result.nodeId === null;
  if (input.action === "set_domain" && input.domain === "factory") return !!result.nodeId;
  if ("generation" in input) return result.nodeId === null;
  if ("taskId" in input) return result.nodeId === input.taskId;
  if ("title" in input) return !!result.nodeId;
  return (
    result.nodeId === input.nodeId &&
    ((input.action !== "start" && input.action !== "discuss" && input.action !== "regenerate") ||
      !!result.threadId)
  );
}

// A run starts only after its lease has been bound. Refresh both views on that
// transition, without fetching on every streaming update or waiting for a poll.
export function latestFactoryChatStart(
  threads: readonly Pick<
    OrchestrationV2ShellSnapshot["threads"][number],
    "lineage" | "latestRunStartedAt"
  >[],
) {
  let latest = 0;
  for (const thread of threads) {
    if (thread.lineage.factoryEnrollmentMessageId && thread.latestRunStartedAt)
      latest = Math.max(latest, DateTime.toEpochMillis(thread.latestRunStartedAt));
  }
  return latest;
}

/** The chats of tasks a person locked into the lineup or pinned to the queue, on any server. */
export function rosterThreadRefs(servers: readonly FocusServer[]): ScopedThreadRef[] {
  const roster = new Set(
    servers.flatMap(({ board }) => [
      ...(board?.factoryBoard?.lineup ?? []),
      ...(board?.factoryBoard?.queuePinned ?? []),
    ]),
  );
  if (!roster.size) return [];
  return servers.flatMap(({ board, environmentId }) =>
    board?.environmentId !== environmentId
      ? []
      : (board.taskLinks ?? []).flatMap((link) =>
          link.primary !== false && roster.has(link.nodeId)
            ? [{ environmentId: link.environmentId ?? environmentId, threadId: link.threadId }]
            : [],
        ),
  );
}

export function createFocusEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | HttpClient.HttpClient | R, E>,
  configs: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>,
  connected: Atom.Atom<readonly EnvironmentId[]>,
  snapshot: (id: EnvironmentId) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
  mountFamily: (environmentId: EnvironmentId, threadId: ThreadId, scope: string) => Atom.Atom<null>,
) {
  const lineup = createFactoryLineupController();
  const chatStart = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => latestFactoryChatStart(get(snapshot(id))?.threads ?? [])),
  );
  const fetchBoard = Effect.fn("focus:threads")(function* (
    environmentId: EnvironmentId,
    previous: Option.Option<FactoryFencedBoard>,
  ) {
    const registry = yield* AtomRegistry.AtomRegistry;
    const pollToken = lineup.beginBoardPoll(registry, environmentId);
    const strip = yield* requestFocus("ops-strip", FactoryOpsStrip);
    return lineup.finishBoardPoll(
      registry,
      environmentId,
      pollToken,
      strip,
      Option.getOrNull(previous),
    );
  });
  const query = createEnvironmentQueryAtomFamily(runtime, {
    label: "focus:threads",
    refreshTrigger: ({ environmentId }) => chatStart(environmentId),
    refreshIntervalMs: 10_000,
    staleTimeMs: 5_000,
    execute: (
      environmentId: EnvironmentId,
      _emit: (value: FactoryFencedBoard) => Effect.Effect<void>,
      previous: Option.Option<FactoryFencedBoard>,
    ) => fetchBoard(environmentId, previous),
    onAnswer: ({ environmentId }, value: FactoryFencedBoard, registry) =>
      Effect.sync(() => lineup.markBoardAccepted(registry, environmentId, value.acceptedEpoch)),
  });
  const rawBoard = (environmentId: EnvironmentId) => query({ environmentId, input: environmentId });
  const board = Atom.family((environmentId: EnvironmentId) => {
    const source = rawBoard(environmentId);
    return Atom.readable(
      (get) => AsyncResult.map(get(source), (entry) => entry.board),
      (refresh) => refresh(source),
    );
  });
  const effectiveOverlay = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const overlay = get(lineup.overlayAtom(id));
      if (!overlay) return null;
      const acceptedEpoch =
        Option.getOrNull(AsyncResult.value(get(rawBoard(id))))?.acceptedEpoch ?? -1;
      return acceptedEpoch >= overlay.epoch ? null : overlay;
    }),
  );
  const overlaidBoard = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const result = get(board(id));
      const overlay = get(effectiveOverlay(id));
      if (!overlay) return result;
      const current = Option.getOrNull(AsyncResult.value(result));
      if (!current) return result;
      const next = applyLineupOverlayToBoard(current, overlay);
      if (next === current) return result;
      return AsyncResult.map(result, () => next);
    }),
  );
  const servers = Atom.make((get): readonly FocusServer[] => {
    const active = new Set(get(connected));
    const results: FocusServer[] = [];
    for (const [id, config] of get(configs)) {
      if (!config.environment.capabilities.focus) continue;
      const server = readFocusServer(id, get(overlaidBoard(id)), active.has(id));
      if (server) results.push(server);
    }
    const previous = Option.getOrNull(get.self<readonly FocusServer[]>());
    return previous &&
      previous.length === results.length &&
      previous.every(
        (s, i) =>
          s.environmentId === results[i]?.environmentId &&
          s.status === results[i]?.status &&
          s.board === results[i]?.board,
      )
      ? previous
      : results;
  }).pipe(Atom.withLabel("focus:servers"));
  // Cold shells omit older settled threads and idle children. Mount only
  // missing families, using the raw shell to avoid unmounting our own results.
  const mountRows = Atom.make((get) => {
    const neededByEnv = new Map<EnvironmentId, Set<ThreadId>>();
    const need = (env: EnvironmentId, id: ThreadId) => {
      let set = neededByEnv.get(env);
      if (!set) {
        set = new Set();
        neededByEnv.set(env, set);
      }
      set.add(id);
    };
    const current = get(servers);
    for (const ref of rosterThreadRefs(current)) need(ref.environmentId, ref.threadId);
    for (const server of current) {
      if (!server.board) continue;
      const { needsYou, activeSlots, reviews, incidents } = server.board;
      for (const item of [...needsYou, ...activeSlots.items, ...(reviews ?? [])])
        need(server.environmentId, item.threadId);
      for (const task of server.board.taskLinks ?? [])
        if (task.crammedAt || task.queueTopAt || task.environmentId)
          need(task.environmentId ?? server.environmentId, task.threadId);
      for (const incident of incidents)
        if (
          incident.threadId &&
          (!incident.environmentId || incident.environmentId === server.environmentId)
        )
          need(server.environmentId, incident.threadId);
    }
    for (const [env, needed] of neededByEnv) {
      const shell = get(snapshot(env));
      if (!shell) continue;
      for (const row of shell.threads) {
        needed.delete(row.id);
        if (needed.size === 0) break;
      }
      for (const id of needed) get(mountFamily(env, id, "focus"));
    }
    return null;
  }).pipe(Atom.setIdleTTL(0), Atom.withLabel("focus:missing-threads"));
  const decisionHits = createEnvironmentQueryAtomFamily(runtime, {
    label: "focus:decisions",
    idleTtlMs: 30_000,
    execute: (q: string) => requestFocus("decisions?q=" + encodeURIComponent(q), DecisionHits),
  });
  const decisions = Atom.family((query: string) =>
    Atom.make((get) => {
      if (query.trim().length < 2 || query.length > 240) return [];
      return get(servers)
        .flatMap(({ environmentId, status }) => {
          if (status !== "live") return [];
          const result = get(decisionHits({ environmentId, input: query }));
          return AsyncResult.getOrElse(result, () => []).map((hit) => ({ ...hit, environmentId }));
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 8);
    }),
  );
  const graphVersion = Atom.family((_id: EnvironmentId) => Atom.make(0));
  const incidentsVersion = Atom.family((_id: EnvironmentId) => Atom.make(0));
  const graphRefresh = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => `${get(graphVersion(id))}:${get(chatStart(id))}`),
  );
  const incidentsRefresh = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => `${get(incidentsVersion(id))}:${get(chatStart(id))}`),
  );
  const incidentsQuery = createEnvironmentQueryAtomFamily(runtime, {
    label: "focus:incidents",
    idleTtlMs: 15 * 60_000,
    staleTimeMs: 3_000,
    refreshIntervalMs: 5_000,
    refreshTrigger: ({ environmentId }) => incidentsRefresh(environmentId),
    execute: ({
      environmentId,
      recentHours,
      limit,
    }: {
      environmentId: EnvironmentId;
      recentHours: number;
      limit: number;
    }) =>
      requestFocus(
        `incidents?recent_hours=${recentHours}&limit=${limit}`,
        UnifiedIncidentFeed,
      ).pipe(
        Effect.filterOrFail(
          (result) => result.environmentId === environmentId,
          () =>
            new FocusRequestError({
              status: 409,
              message: "The incident feed belongs to another server.",
            }),
        ),
      ),
  });
  const incidentQuery = createEnvironmentQueryAtomFamily(runtime, {
    label: "focus:incident",
    idleTtlMs: 15 * 60_000,
    staleTimeMs: 3_000,
    refreshIntervalMs: 5_000,
    refreshTrigger: ({ environmentId }) => incidentsRefresh(environmentId),
    execute: ({
      environmentId,
      incidentId,
    }: {
      environmentId: EnvironmentId;
      incidentId: string;
    }) =>
      requestFocus(`incidents/${encodeURIComponent(incidentId)}`, UnifiedIncidentFeed).pipe(
        Effect.filterOrFail(
          (result) => result.environmentId === environmentId,
          () =>
            new FocusRequestError({
              status: 409,
              message: "The incident belongs to another server.",
            }),
        ),
      ),
  });
  const graphQuery = createEnvironmentQueryAtomFamily(runtime, {
    label: "focus:graph",
    idleTtlMs: 15 * 60_000,
    staleTimeMs: 30_000,
    refreshIntervalMs: 30_000,
    refreshTrigger: ({ environmentId }) => graphRefresh(environmentId),
    execute: ({
      environmentId,
      includeParked,
    }: {
      environmentId: EnvironmentId;
      includeParked: boolean;
    }) =>
      requestFocus(`graph?includeParked=${Number(includeParked)}`, FactoryGraphResponse).pipe(
        Effect.filterOrFail(
          (result) => result.environmentId === environmentId,
          () =>
            new FocusRequestError({ status: 409, message: "The graph belongs to another server." }),
        ),
      ),
  });
  const digestQuery = createEnvironmentQueryAtomFamily(runtime, {
    label: "focus:digest",
    idleTtlMs: 15 * 60_000,
    staleTimeMs: 30_000,
    refreshIntervalMs: 60_000,
    refreshTrigger: ({ environmentId }) => graphRefresh(environmentId),
    execute: ({
      environmentId,
      windowHours,
    }: {
      environmentId: EnvironmentId;
      windowHours: number;
    }) =>
      requestFocus(`digest?window_hours=${windowHours}`, FactoryDigest).pipe(
        Effect.filterOrFail(
          (result) => result.environmentId === environmentId,
          () =>
            new FocusRequestError({
              status: 409,
              message: "The digest belongs to another server.",
            }),
        ),
      ),
  });
  const refreshBoardAndGraph = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
  ) => {
    registry.update(graphVersion(environmentId), (n) => n + 1);
    registry.update(incidentsVersion(environmentId), (n) => n + 1);
    registry.refresh(rawBoard(environmentId));
  };
  const publicLineup = {
    ...lineup,
    overlayAtom: effectiveOverlay,
  };
  return {
    board,
    lineup: publicLineup,
    refreshBoardAndGraph,
    incidents: ({
      environmentId,
      input,
    }: {
      environmentId: EnvironmentId;
      input?: { recentHours?: number; limit?: number } | null;
    }) =>
      incidentsQuery({
        environmentId,
        input: {
          environmentId,
          recentHours: input?.recentHours ?? 24,
          limit: input?.limit ?? 20,
        },
      }),
    incident: ({
      environmentId,
      incidentId,
    }: {
      environmentId: EnvironmentId;
      incidentId: string;
    }) =>
      incidentQuery({
        environmentId,
        input: { environmentId, incidentId },
      }),
    graph: ({
      environmentId,
      input,
    }: {
      environmentId: EnvironmentId;
      input?: { includeParked?: boolean } | null;
    }) =>
      graphQuery({
        environmentId,
        input: {
          environmentId,
          includeParked: input?.includeParked ?? true,
        },
      }),
    digest: ({
      environmentId,
      input,
    }: {
      environmentId: EnvironmentId;
      input?: { windowHours?: number } | null;
    }) =>
      digestQuery({
        environmentId,
        input: { environmentId, windowHours: input?.windowHours ?? 24 },
      }),
    searchTasks: createEnvironmentQueryAtomFamily(runtime, {
      label: "focus:searchTasks",
      staleTimeMs: 15_000,
      refreshTrigger: ({ environmentId }) => graphVersion(environmentId),
      execute: (input: FactorySearchTasksInput) => {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(input))
          if (value !== undefined) params.set(key, String(value));
        return requestFocus("graph/search?" + params, FactorySearchTasksResult).pipe(
          Effect.filterOrFail(
            (result) => result.environmentId === input.environmentId,
            () =>
              new FocusRequestError({
                status: 409,
                message: "The results belong to another server.",
              }),
          ),
        );
      },
    }),
    getTask: createEnvironmentQueryAtomFamily(runtime, {
      label: "focus:getTask",
      idleTtlMs: 15 * 60_000,
      staleTimeMs: 15_000,
      refreshTrigger: ({ environmentId }) => graphVersion(environmentId),
      execute: ({ environmentId, nodeId }: FactoryGetTaskInput) =>
        requestFocus(
          "graph/task?" + new URLSearchParams({ environmentId, nodeId }),
          FactoryGetTaskResult,
        ).pipe(
          Effect.filterOrFail(
            (result) => result.environmentId === environmentId && result.node.id === nodeId,
            () =>
              new FocusRequestError({
                status: 409,
                message: "The detail belongs to another task.",
              }),
          ),
        ),
    }),
    graphReport: createEnvironmentQueryAtomFamily(runtime, {
      label: "focus:graphReport",
      idleTtlMs: 15 * 60_000,
      staleTimeMs: 15_000,
      refreshTrigger: ({ environmentId }) => graphVersion(environmentId),
      execute: ({ environmentId, nodeId }: { environmentId: EnvironmentId; nodeId: string }) =>
        requestFocus("graph/report?nodeId=" + encodeURIComponent(nodeId), FactoryGraphReport).pipe(
          Effect.filterOrFail(
            (result) => result.environmentId === environmentId && result.nodeId === nodeId,
            () =>
              new FocusRequestError({
                status: 409,
                message: "The report belongs to another task.",
              }),
          ),
        ),
    }),
    graphAction: createEnvironmentCommand(runtime, {
      label: "focus:graphAction",
      execute: (input: FactoryGraphAction, registry, environmentId) => {
        if (input.environmentId !== environmentId)
          return Effect.fail(
            new FocusRequestError({
              status: 409,
              message: "This request belongs to another server.",
            }),
          );
        const executeAction = () =>
          requestFocus("graph/action", FactoryGraphActionResult, input).pipe(
            Effect.filterOrFail(
              (result) => matchesGraphAction(input, result),
              () =>
                new FocusRequestError({
                  status: 409,
                  message: "Check-In returned a different node.",
                }),
            ),
          );
        if (input.action === "reopen_in_lineup") {
          return Effect.context<
            EnvironmentRegistry | HttpClient.HttpClient | R | EnvironmentSupervisor
          >().pipe(
            Effect.flatMap((context) =>
              Effect.promise(() =>
                lineup.runExclusive(registry, {
                  environmentId,
                  run: () =>
                    Effect.runPromiseExit(Effect.provide(executeAction(), context)).then(
                      AsyncResult.fromExit,
                    ),
                  onBoardRefresh: () => refreshBoardAndGraph(registry, environmentId),
                }),
              ),
            ),
            Effect.flatMap((result) =>
              result._tag === "Success"
                ? Effect.succeed(result.value)
                : Effect.failCause(result.cause),
            ),
          );
        }
        return executeAction().pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (input.action === "set_lineup" && lineup.isInFlight(registry, environmentId)) {
                return;
              }
              refreshBoardAndGraph(registry, environmentId);
            }),
          ),
        );
      },
    }),
    servers,
    mountRows,
    inactive: Atom.make(null),
    decisions,
    goal: createEnvironmentQueryAtomFamily(runtime, {
      label: "focus:goal",
      staleTimeMs: 5_000,
      execute: (threadId: ThreadId) =>
        requestFocus("thread/" + encodeURIComponent(threadId) + "/capsule", FactoryCapsule),
    }),
    answer: createEnvironmentCommand(runtime, {
      label: "focus:answer",
      execute: (input: FactoryOpsAction, registry, environmentId) => {
        if (input.environmentId !== environmentId)
          return Effect.fail(
            new FocusRequestError({
              status: 409,
              message: "This request belongs to another server.",
            }),
          );
        return requestFocus("ops-action", FactoryOpsActionResult, input).pipe(
          Effect.filterOrFail(
            (result) =>
              result.environmentId === environmentId && result.threadId === input.threadId,
            () =>
              new FocusRequestError({
                status: 409,
                message: "The server returned a different thread.",
              }),
          ),
          Effect.ensuring(Effect.sync(() => registry.refresh(rawBoard(environmentId)))),
        );
      },
    }),
  };
}
