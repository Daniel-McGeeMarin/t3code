import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE thread_ledger (
    thread_id TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT GENERATED ALWAYS AS ('L'||seq) STORED,
    kind TEXT NOT NULL CHECK(kind IN ('charter','constraint','decision','rejected','artifact','want','open')),
    text TEXT NOT NULL CHECK(length(text)<=240), evidence_message_id TEXT, evidence_turn INTEGER,
    basis TEXT NOT NULL CHECK(basis IN ('human_ratified','measured','argued')),
    check_json TEXT CHECK(check_json IS NULL OR json_valid(check_json)), status TEXT NOT NULL DEFAULT 'active'
      CHECK(status IN ('active','superseded','retired')), supersedes TEXT, revisit_if TEXT,
    created_at TEXT NOT NULL, PRIMARY KEY(thread_id,seq), UNIQUE(thread_id,id)
  )`;
  yield* sql`CREATE UNIQUE INDEX ledger_artifacts ON thread_ledger(thread_id,json_extract(check_json,'$.name')) WHERE kind='artifact'`;
  yield* sql`CREATE TABLE ledger_transitions (
    thread_id TEXT NOT NULL, entry_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('superseded','retired')),
    cause TEXT NOT NULL, PRIMARY KEY(thread_id,entry_id)
  )`;
  yield* sql`CREATE VIEW current_thread_ledger AS
    SELECT l.thread_id,l.seq,l.id,l.kind,l.text,l.evidence_message_id,l.evidence_turn,l.basis,l.check_json,
      COALESCE(t.status,l.status) status,l.supersedes,l.revisit_if,l.created_at
    FROM thread_ledger l LEFT JOIN ledger_transitions t ON t.thread_id=l.thread_id AND t.entry_id=l.id`;
  yield* sql`CREATE TABLE factory_splits (
    child_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL, relationship TEXT NOT NULL CHECK(relationship IN ('detour','spinoff'))
  )`;
  yield* sql`CREATE TABLE factory_awaits (
    consumer TEXT NOT NULL, producer TEXT NOT NULL, name TEXT NOT NULL, predicate TEXT NOT NULL,
    deadline TEXT NOT NULL, park_attempted INTEGER NOT NULL DEFAULT 0, want_id TEXT, artifact_id TEXT, todo_id TEXT, done_at TEXT,
    PRIMARY KEY (consumer,producer,name)
  )`;
  yield* sql`CREATE INDEX factory_await_producer ON factory_awaits(producer,name) WHERE done_at IS NULL`;
  yield* sql`CREATE TABLE factory_settlements (
    thread_id TEXT NOT NULL, settled_at TEXT NOT NULL, receipt_json TEXT, PRIMARY KEY(thread_id,settled_at)
  )`;
  yield* sql`CREATE TRIGGER factory_queue_settlement AFTER UPDATE ON orchestration_v2_projection_threads
    WHEN json_valid(new.payload_json) AND json_valid(old.payload_json) AND json_extract(new.payload_json,'$.settledOverride')='settled'
      AND json_extract(new.payload_json,'$.settledAt') IS NOT NULL
      AND json_extract(old.payload_json,'$.settledAt') IS NOT json_extract(new.payload_json,'$.settledAt')
    BEGIN
      INSERT OR IGNORE INTO factory_settlements(thread_id,settled_at)
      VALUES(new.thread_id,json_extract(new.payload_json,'$.settledAt'));
    END`;
  yield* sql`CREATE TRIGGER factory_initial_charter AFTER INSERT ON orchestration_v2_projection_messages
    WHEN new.role='user' AND json_valid(new.payload_json) AND json_extract(new.payload_json,'$.createdBy')='user'
      AND json_extract(new.payload_json,'$.senderThreadId') IS NULL AND json_extract(new.payload_json,'$.linkedSender') IS NULL
      AND json_extract(new.payload_json,'$.scheduledTaskId') IS NULL AND json_extract(new.payload_json,'$.notification') IS NULL
      AND NOT EXISTS (SELECT 1 FROM thread_ledger l WHERE l.thread_id=new.thread_id AND l.kind='charter')
    BEGIN
      INSERT INTO thread_ledger(thread_id,seq,kind,text,evidence_message_id,evidence_turn,basis,check_json,created_at)
      SELECT m.thread_id,(SELECT coalesce(max(seq),0)+1 FROM thread_ledger WHERE thread_id=m.thread_id),
        'charter',substr(json_extract(m.payload_json,'$.text'),1,240),m.message_id,
        (SELECT ordinal FROM orchestration_v2_projection_runs WHERE run_id=m.run_id),'human_ratified','{"version":0}',m.created_at
      FROM orchestration_v2_projection_messages m WHERE m.thread_id=new.thread_id AND m.role='user'
        AND json_valid(m.payload_json) AND json_extract(m.payload_json,'$.createdBy')='user' AND json_extract(m.payload_json,'$.scheduledTaskId') IS NULL
        AND json_extract(m.payload_json,'$.notification') IS NULL AND json_extract(m.payload_json,'$.senderThreadId') IS NULL
        AND json_extract(m.payload_json,'$.linkedSender') IS NULL ORDER BY m.created_at,m.rowid LIMIT 1;
    END`;
  yield* sql`CREATE TABLE factory_exports (
    thread_id TEXT NOT NULL, entry_id TEXT NOT NULL, todo_id TEXT, PRIMARY KEY(thread_id,entry_id)
  )`;
  yield* sql`CREATE TABLE factory_launches(ref TEXT PRIMARY KEY,thread_id TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_rounds (
    thread_id TEXT NOT NULL, request_key TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(thread_id,request_key)
  )`;
  yield* sql`CREATE TABLE review_decisions (
    thread_id TEXT PRIMARY KEY, choice TEXT, updated_at TEXT NOT NULL
  )`;
});
