import {
  LedgerEntry,
  OrchestrationV2RunJson,
  OrchestrationV2TurnItemJson,
  type ArtifactPublishInput,
  type FactoryCapsule,
  type LedgerNoteInput,
} from "@t3tools/contracts";
import { contextBoundaryOrdinal } from "../orchestration-v2/contextBoundary.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeUtil from "node:util";

export class FactoryError extends Schema.TaggedError<FactoryError>()("FactoryError", {
  message: Schema.String,
  status: Schema.Number,
  code: Schema.optionalKey(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}
export const invalid = (message: string) => new FactoryError({ message, status: 400 });

export interface HandoffHistory {
  readonly messageIds: readonly string[];
  readonly runIds: readonly string[];
  readonly forkId: string | undefined;
}

interface MessageRow {
  readonly messageId: string;
  readonly runId: string | null;
  readonly role: string;
  readonly text: string;
  readonly createdAt: string;
  readonly turn: number | null;
  readonly position?: number;
}
export interface HumanTurn extends MessageRow {
  answer: MessageRow | null;
}

function pairHumanSpine(messages: ReadonlyArray<MessageRow>) {
  const turns: HumanTurn[] = [];
  const latest = new Map<string | null, HumanTurn>();
  for (const message of messages) {
    if (message.role === "user") {
      const turn = { ...message, answer: null };
      turns.push(turn);
      latest.set(message.runId, turn);
    } else if (message.role === "assistant") {
      const turn = latest.get(message.runId);
      if (turn) turn.answer = message;
    }
  }
  return turns;
}

const clip = (s: string, n: number) => Array.from(s).slice(0, n).join("");
export const compact = (s: string, n: number) => clip(s.replace(/[\p{Cc}\s]+/gu, " ").trim(), n);
function renderDecisionCapsule(
  capsule: FactoryCapsule,
  spine: ReadonlyArray<HumanTurn>,
  workspace: string,
  delta: string,
) {
  const list = (entries: ReadonlyArray<LedgerEntry>) =>
    entries
      .map((e) => e.id + " " + (e.kind === "rejected" ? "Rejected · " : "") + e.text)
      .join(" | ") || "none";
  const human = spine
    .slice(-6)
    .map(
      (turn, i) =>
        `T${turn.turn ?? Math.max(1, spine.length - 5) + i} ${compact(turn.text, 42)}${turn.answer ? " → " + compact(turn.answer.text, 32) : ""}`,
    )
    .join(" | ");
  // A byte-level BPE cannot emit more tokens than UTF-8 bytes. Keep every section even
  // for dense code and non-Latin text, without depending on a provider's tokenizer.
  const parts: [string, string, number][] = [
    ["Charter v" + capsule.charterVersion, capsule.latestCharter ?? "none", 260],
    ["Binding (human)", list(capsule.bindingConstraints), 420],
    ["Advisory", list(capsule.advisoryItems), 155],
    ["Artifacts", list(capsule.artifacts), 135],
    ["Workspace", workspace, 80],
    ["Human spine (" + spine.length + ")", human, 160],
    ["Delta", delta + " " + list(capsule.openLoops), 95],
  ];
  const bytes = (s: string) => Buffer.byteLength(s, "utf8");
  const lines = ["Pinned Decision Capsule"];
  let free =
    1498 -
    bytes(lines[0]!) -
    parts.reduce((sum, [name, , n]) => sum + bytes(name + " · \n") + n, 0);
  for (const [, body, n] of parts) free += Math.max(0, n - bytes(body));
  for (const [name, body, n] of parts) {
    const more = Math.min(free, Math.max(0, bytes(body) - n));
    free -= more;
    let text = body;
    if (bytes(body) > n + more) {
      const buf = Buffer.from(body);
      text =
        buf
          .subarray(0, n + more - 3)
          .toString()
          .replace(/�$/, "") + "…";
    }
    lines.push(name + " · " + text.replace(/[\r\n]+/g, " "));
  }
  return lines.join("\n");
}

export const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const decodeFields = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);
export const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
const decodeEntry = Schema.decodeUnknownSync(LedgerEntry);
export const humanMessage = (
  sql: SqlClient.SqlClient,
) => sql`m.role='user' AND json_valid(m.payload_json) AND json_extract(m.payload_json,'$.createdBy')='user'
    AND json_extract(m.payload_json,'$.senderThreadId') IS NULL AND json_extract(m.payload_json,'$.linkedSender') IS NULL
    AND json_extract(m.payload_json,'$.scheduledTaskId') IS NULL AND json_extract(m.payload_json,'$.notification') IS NULL`;
export function seedCharter(sql: SqlClient.SqlClient, id: string) {
  // A thread imported before charter capture may already have older human input.
  return sql`INSERT INTO thread_ledger(thread_id,seq,kind,text,evidence_message_id,evidence_turn,basis,check_json,created_at)
      SELECT m.thread_id,(SELECT coalesce(max(seq),0)+1 FROM thread_ledger WHERE thread_id=${id}),
        'charter',substr(json_extract(m.payload_json,'$.text'),1,240),m.message_id,
        (SELECT ordinal FROM orchestration_v2_projection_runs WHERE run_id=m.run_id),'human_ratified','{"version":0}',m.created_at
      FROM orchestration_v2_projection_messages m WHERE m.thread_id=${id} AND ${humanMessage(sql)}
        AND NOT EXISTS (SELECT 1 FROM thread_ledger WHERE thread_id=${id} AND kind='charter')
      ORDER BY m.created_at,m.rowid LIMIT 1`;
}
const decodeRun = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2RunJson));
const decodePrompt = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));

const trim240 = (text: string) => clip(text, 240);
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const human = humanMessage(sql);
  const workspace = Effect.fn("ThreadLedger.workspace")(function* (id: string) {
    const [row] = yield* sql<{ cwd: string | null; branch: string | null; title: string }>`
      SELECT t.title,coalesce(json_extract(t.payload_json,'$.worktreePath'),p.workspace_root) cwd,
        json_extract(t.payload_json,'$.branch') branch FROM orchestration_v2_projection_threads t
        LEFT JOIN projection_projects p ON p.project_id=t.project_id WHERE t.thread_id=${id} AND t.deleted_at IS NULL`;
    if (!row) return yield* new FactoryError({ message: "Thread not found", status: 404 });
    return row;
  });
  const spine = Effect.fn("ThreadLedger.humanSpine")(function* (
    id: string,
    preview = false,
    boundary = 0,
    history?: HandoffHistory,
  ) {
    const rows =
      yield* sql<MessageRow>`SELECT m.message_id AS messageId,m.run_id AS runId,m.role,r.ordinal AS turn,
      ${preview ? sql`substr(json_extract(m.payload_json,'$.text'),1,160)` : sql`json_extract(m.payload_json,'$.text')`} AS text,
      m.created_at AS createdAt FROM orchestration_v2_projection_messages m
      LEFT JOIN orchestration_v2_projection_runs r ON m.run_id=r.run_id
      WHERE m.thread_id=${id} AND m.streaming=0 AND ((${human}) OR m.role='assistant')
        AND ${
          history
            ? sql`m.message_id IN (SELECT value FROM json_each(${encodeJson(history.messageIds)}))`
            : sql`(${boundary}=0 OR r.ordinal >= ${boundary})`
        }
      ORDER BY m.created_at,m.rowid`;
    return pairHumanSpine(rows);
  });
  const evidence = (id: string, messageId?: string) =>
    sql<MessageRow>`
    SELECT m.message_id AS messageId,m.run_id AS runId,m.role,r.ordinal AS turn,
    json_extract(m.payload_json,'$.text') AS text,m.created_at AS createdAt,m.rowid AS position
    FROM orchestration_v2_projection_messages m LEFT JOIN orchestration_v2_projection_runs r ON m.run_id=r.run_id
    WHERE m.thread_id=${id} AND ${human} AND ${messageId === undefined ? sql`1` : sql`m.message_id=${messageId}`}
    ORDER BY m.created_at,m.rowid LIMIT 1`.pipe(Effect.map((rows) => rows[0]));
  const entries = Effect.fn("ThreadLedger.entries")(function* (
    id: string,
    history?: HandoffHistory,
  ) {
    // A later revision must not supersede a constraint in an earlier fork. Notes without
    // message evidence (including artifacts) belong only to the runs that produced them.
    const source = history
      ? sql`(
          WITH visible AS (
            SELECT l.* FROM thread_ledger l
            WHERE l.thread_id=${id}
              -- Ledger rows are admitted by their immutable producing run ordinal. A rollback
              -- may rewrite completed_at, so timestamps cannot establish fork membership.
              AND (
                (l.evidence_message_id IS NOT NULL OR ${history.forkId === undefined ? sql`1` : sql`l.created_at <= (SELECT created_at FROM orchestration_v2_projection_threads WHERE thread_id=${history.forkId})`})
                AND (
                (l.evidence_message_id IS NULL AND l.evidence_turn IS NOT NULL AND EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_runs r
                  WHERE r.thread_id=l.thread_id AND r.ordinal=l.evidence_turn
                    AND r.run_id IN (SELECT value FROM json_each(${encodeJson(history.runIds)}))
                ))
                OR (l.evidence_message_id IS NOT NULL AND l.evidence_message_id IN
                  (SELECT value FROM json_each(${encodeJson(history.messageIds)})))
                )
              )
          )
          SELECT l.*, coalesce(t.status,l.status) AS visible_status FROM visible l
          LEFT JOIN ledger_transitions t ON t.thread_id=l.thread_id AND t.entry_id=l.id
            AND t.cause IN (SELECT id FROM visible)
        )`
      : sql`current_thread_ledger`;
    const rows = yield* sql<{
      check_json: string | null;
    }>`SELECT thread_id AS threadId,id,kind,text,evidence_message_id AS evidenceMessageId,evidence_turn AS evidenceTurn,basis,check_json,
        ${history ? sql`visible_status` : sql`status`} AS status,supersedes,revisit_if AS revisitIf,created_at AS createdAt
        FROM ${source} WHERE thread_id=${id} ORDER BY seq`;
    return rows.map((row) =>
      decodeEntry({ ...row, check: row.check_json ? decodeFields(row.check_json) : null }),
    );
  });
  const append = Effect.fn("ThreadLedger.append")(function* (
    id: string,
    entry: {
      kind: LedgerEntry["kind"];
      text: string;
      basis: LedgerEntry["basis"];
      source?: MessageRow | undefined;
      check?: LedgerEntry["check"] | undefined;
      supersedes?: string | undefined;
      revisitIf?: string | undefined;
    },
  ) {
    const now = yield* nowIso;
    const [row] = yield* sql<{
      id: string;
    }>`INSERT INTO thread_ledger(thread_id,seq,kind,text,evidence_message_id,evidence_turn,basis,check_json,supersedes,revisit_if,created_at)
      SELECT ${id},coalesce((SELECT max(seq) FROM thread_ledger WHERE thread_id=${id}),0)+1,${entry.kind},${entry.text},${entry.source?.messageId ?? null},
      coalesce(${entry.source?.turn ?? null}, (SELECT CASE WHEN status='rolled_back' THEN NULL ELSE ordinal END
        FROM orchestration_v2_projection_runs WHERE thread_id=${id}
        ORDER BY ordinal DESC LIMIT 1)),
      ${entry.basis},${entry.check ? encodeJson(entry.check) : null},${entry.supersedes ?? null},${entry.revisitIf ?? null},${now}
      RETURNING id`;
    return row!.id;
  });
  const seed = Effect.fn("ThreadLedger.seed")(function* (id: string) {
    yield* workspace(id);
    yield* seedCharter(sql, id);
  });
  const note = (id: string, input: LedgerNoteInput) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* seed(id);
        if (!input.text.trim()) return yield* invalid("A ledger note needs text.");
        const current = yield* entries(id);
        const source = input.evidenceMessageId
          ? yield* evidence(id, input.evidenceMessageId)
          : undefined;
        const locked =
          input.kind === "constraint" ||
          input.kind === "charter" ||
          input.basis === "human_ratified";
        if ((locked || input.evidenceMessageId) && !source)
          return yield* invalid("Cite a human message in this thread.");
        if (locked && !source?.text.includes(input.text))
          return yield* invalid("Use a verbatim excerpt from the cited human message.");
        const charter = current.find((e) => e.kind === "charter" && e.status === "active");
        const superseded = new Set(
          typeof input.supersedes === "string" ? [input.supersedes] : input.supersedes,
        );
        if (input.kind === "charter" && charter) superseded.add(charter.id);
        const active = new Map(
          current.filter((item) => item.status === "active").map((item) => [item.id, item]),
        );
        for (const key of superseded) {
          const item = active.get(key);
          if (
            !item ||
            (item.kind !== input.kind && !(input.kind === "charter" && item.kind === "constraint"))
          )
            return yield* invalid(
              "Only active entries of the same kind or overridden charter constraints can be superseded.",
            );
          if (!locked || !item.evidenceMessageId || !source) continue;
          const old = yield* evidence(id, item.evidenceMessageId);
          if (
            old &&
            (old.createdAt > source.createdAt ||
              (old.createdAt === source.createdAt && old.position! >= source.position!))
          )
            return yield* invalid("Cite a newer human turn to revise a binding entry.");
        }
        const entryId = yield* append(id, {
          ...input,
          source,
          basis: locked ? "human_ratified" : (input.basis ?? "argued"),
          // The charter points to the previous version. Transitions retain all overrides.
          supersedes: input.kind === "charter" ? charter?.id : superseded.values().next().value,
        });
        for (const key of superseded)
          yield* sql`INSERT INTO ledger_transitions VALUES (${id},${key},'superseded',${entryId})`;
        return entryId;
      }),
    );
  const activeBindings = Effect.fn("ThreadLedger.activeBindings")(function* (id: string) {
    const rows = yield* sql<{
      text: string;
    }>`WITH RECURSIVE parents(id,depth,inherited_runs,boundary_ordinal) AS (
      VALUES(${id},0,NULL,NULL)
      UNION
      SELECT json_extract(t.payload_json,'$.lineage.parentThreadId'),p.depth+1,t.fork_run_ids_json,
        CASE WHEN t.fork_run_ids_json IS NULL THEN (
          SELECT r.ordinal FROM orchestration_v2_projection_runs r
          WHERE r.thread_id=json_extract(t.payload_json,'$.forkedFrom.threadId')
            AND r.run_id=json_extract(t.payload_json,'$.forkedFrom.runId')
        ) END
      FROM parents p JOIN orchestration_v2_projection_threads t ON t.thread_id=p.id
      WHERE json_extract(t.payload_json,'$.lineage.parentThreadId') IS NOT NULL
    )
      SELECT l.text FROM current_thread_ledger l JOIN parents p ON p.id=l.thread_id
      WHERE l.status='active' AND l.kind='constraint' AND l.basis='human_ratified'
        AND (
          p.depth=0 OR p.inherited_runs IS NULL AND p.boundary_ordinal IS NULL
          OR p.inherited_runs IS NULL AND l.evidence_turn <= p.boundary_ordinal
          OR p.inherited_runs IS NOT NULL AND l.evidence_turn IN (
            SELECT r.ordinal FROM orchestration_v2_projection_runs r
            WHERE r.thread_id=l.thread_id AND r.run_id IN (SELECT value FROM json_each(p.inherited_runs))
          )
        )
      ORDER BY l.created_at,l.seq`;
    return rows.length
      ? "Binding human constraints\n" + rows.map((r) => "- " + r.text).join("\n") + "\n\n"
      : "";
  });
  const read = Effect.fn("ThreadLedger.read")(function* (
    id: string,
    boundary = 0,
    history?: HandoffHistory,
  ) {
    const location = yield* workspace(id);
    const all = (yield* entries(id, history)).filter(
      (entry) => boundary === 0 || (entry.evidenceTurn ?? 0) >= boundary,
    );
    const active = all.filter((e) => e.status === "active");
    const charters = all.filter((e) => e.kind === "charter");
    const version = Math.max(0, charters.length - 1);
    const turns = yield* spine(id, true, boundary, history);
    const latestCharter =
      history || boundary > 0
        ? (charters.at(-1)?.text ?? turns[0]?.text ?? null)
        : version === 0
          ? ((yield* evidence(id))?.text ?? null)
          : charters.at(-1)!.text;
    const capsule: FactoryCapsule = {
      charterVersion: version,
      latestCharter,
      bindingConstraints: active.filter(
        (e) => e.kind === "constraint" && e.basis === "human_ratified",
      ),
      advisoryItems: active.filter((e) => e.kind === "decision" || e.kind === "rejected"),
      artifacts: active.filter((e) => e.kind === "artifact" && e.check?.ref),
      openLoops: active.filter((e) => e.kind === "open" || e.kind === "want"),
      humanSpineCount: turns.length,
    };
    return { capsule, turns, location };
  });
  const contextBoundary = Effect.fn("ThreadLedger.contextBoundary")(function* (id: string) {
    const resets = yield* sql<{ run: string; prompt: string | null }>`
      SELECT r.payload_json AS run,
        (SELECT i.payload_json FROM orchestration_v2_projection_turn_items i
          WHERE i.thread_id=r.thread_id AND i.run_id=r.run_id AND i.type='user_message'
          ORDER BY i.ordinal LIMIT 1) AS prompt
      FROM orchestration_v2_projection_runs r
      WHERE r.thread_id=${id} AND json_extract(r.payload_json,'$.freshContext')=1`;
    return contextBoundaryOrdinal({
      runs: yield* Effect.forEach(resets, (row) => decodeRun(row.run)),
      turnItems: yield* Effect.forEach(
        resets.flatMap((row) => (row.prompt ? [row.prompt] : [])),
        (prompt) => decodePrompt(prompt),
      ),
    });
  });
  const render = Effect.fn("ThreadLedger.render")(function* (
    id: string,
    delta: string,
    history?: HandoffHistory,
  ) {
    // Fork history already accounts for /clear at the fork point, even if the parent cleared again.
    const boundary = history ? 0 : yield* contextBoundary(id);
    const { capsule, turns, location } = yield* read(id, boundary, history);
    return (
      renderDecisionCapsule(
        capsule,
        turns,
        [location.branch, location.cwd].filter(Boolean).join(" ") || "unknown",
        delta,
      ) + "\n\n"
    );
  });
  const publish = (id: string, input: ArtifactPublishInput) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* seed(id);
        if (!input.ref.trim() || !input.name.trim())
          return yield* invalid("Publish a named immutable reference.");
        const check = { ...input.fields, name: input.name, ref: input.ref };
        const existing = (yield* entries(id)).find(
          (e) => e.kind === "artifact" && e.check?.name === input.name,
        );
        if (existing && !NodeUtil.isDeepStrictEqual(existing.check, check))
          return yield* invalid("This artifact name already has an immutable reference.");
        return (
          existing?.id ??
          (yield* append(id, {
            kind: "artifact",
            text: trim240(input.name + " · " + input.ref),
            basis: "measured",
            check,
          }))
        );
      }),
    );
  return { workspace, spine, entries, note, activeBindings, read, render, publish };
});
