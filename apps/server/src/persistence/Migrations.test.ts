import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@t3tools/contracts/server";
import { ThreadId, EventId } from "@t3tools/contracts/baseSchemas";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import { databaseMigrationHeads } from "./databaseMigrationHead.ts";
import {
  BUILD_MIGRATION_HEAD,
  checkDatabaseFile,
  checkMigrationHistory,
  checkMigrations,
  migrationHeads,
  migrationManifest,
  runMigrations,
} from "./Migrations.ts";

const v2Migrations = migrationManifest.filter(([id]) => Math.abs(id) >= 55);
const newerMigrationId = BUILD_MIGRATION_HEAD + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

const checkTriggers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const triggers = yield* sql<{
    name: string;
    tbl_name: string;
  }>`SELECT name, tbl_name FROM sqlite_master
    WHERE type='trigger' AND tbl_name LIKE 'orchestration_v2_projection_%'`;
  assert.deepStrictEqual(
    triggers.filter((row) => !row.name.startsWith("orchestration_v2_")),
    [],
  );
});

// Build the last fork schema from its actual files, before any overlapping upstream step runs.
const seedPreviousFork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA journal_mode = WAL`;
  yield* sql`PRAGMA synchronous = NORMAL`;
  yield* runMigrations({ toMigrationInclusive: 135 });
  const files = [
    "136_ThreadLedger",
    "137_ThreadAttention",
    "138_ReviewBudget",
    "139_ReviewCycles",
    "140_ThreadStages",
    "141_StageFollowupsAndWaitDeadline",
    "142_SingleWriterFocusAndEventWaits",
    "143_FactoryModeSplit",
    "144_IdempotentFactorySettlements",
    "10001_FactoryUpstreamSeamCleanup",
    "10002_FactoryLeases",
    "10003_FactoryDeliveryRetries",
    "10004_RecoveryIntents",
    "10005_FactoryLeaseHumanResume",
    "10006_DropLegacyFactoryTables",
    "10007_ThreadRingIndex",
    "10008_FactoryProviderRecovery",
  ];
  yield* Migrator.make({})({
    loader: Migrator.fromGlob(
      Object.fromEntries(
        files.map((file) => [`${file}.ts`, () => import(`./Migrations/${file}.ts`)]),
      ),
    ),
  });
  yield* sql`INSERT INTO scheduled_tasks (
    task_id, title, prompt, enabled, schedule_json, project_id, workspace_strategy_json,
    model_selection_json, runtime_mode, interaction_mode, created_by, creation_source,
    created_at, updated_at, last_run_status, run_count
  ) VALUES ('task', 'Task', 'Run', 1, '{}', 'project', '{}', '{}', 'default', 'default',
    'user', 'web', '2026-12-16', '2026-12-16', 'idle', 0)`;
  yield* sql`INSERT INTO orchestration_v2_projection_threads (
    thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json
  ) VALUES ('thread','project','Widget','codex','default','default','2026-12-16','2026-12-16','{}')`;
  yield* sql`INSERT INTO orchestration_v2_projection_turn_items (
    turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
  ) VALUES ('widget', 'thread', 1024, 'dynamic_tool', 'completed', '2026-12-16', '{"toolName":"t3_widget_set"}')`;
  yield* sql`INSERT INTO factory_leases (
    thread_id, environment_id, factory_task_id, lease_id, fencing_token, attempt_num, autonomy,
    branch_name, state, lease_json, provider_retry_json
  ) VALUES ('thread', 'environment', 'task', 'lease', 1, 1, 'auto', 'main', 'active', '{}', '{}')`;
});

const schema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql`SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name`;
});

describe("runMigrations", () => {
  it("keeps upstream migrations pending after a higher fork receipt", () => {
    const recorded = [{ id: 10001, name: "FactoryUpstreamSeamCleanup" }];
    const reached = migrationHeads(recorded);
    assert.isTrue(reached(135));
    assert.isTrue(reached(144));
    assert.isFalse(reached(-136));
    assert.isFalse(reached(145));
    const upgraded = migrationHeads([...recorded, { id: -136, name: "NextUpstream" }]);
    assert.isTrue(upgraded(-136));
    assert.isFalse(upgraded(-137));
    assert.isFalse(upgraded(10002));
  });

  it.effect(
    "upgrades the previous fork in upstream order and rechecks without writes or warnings",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const filename = path.join(yield* fs.makeTempDirectoryScoped(), "statev2.sqlite");
        const file = NodeSqliteClient.layer({ filename });
        yield* seedPreviousFork.pipe(Effect.provide(file));
        yield* checkDatabaseFile(filename);
        assert.deepStrictEqual(databaseMigrationHeads(filename), {
          databaseMigration: 185,
          databaseForkMigration: 10009,
        });
        const fresh = yield* runMigrations().pipe(
          Effect.andThen(schema),
          Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
        );
        const warnings: string[] = [];
        const steps: string[] = [];
        const logger = Logger.make(({ logLevel, message }) => {
          if (logLevel === "Warn") warnings.push(String(message));
          if (String(message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE))
            steps.push(String(message));
        });
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const before = yield* history;
          assert.deepStrictEqual(
            before,
            migrationManifest.filter(
              ([id]) => (id > 0 && id <= 144) || (id >= 10001 && id <= 10008),
            ),
          );
          const expected = [
            ...Array.from({ length: BUILD_MIGRATION_HEAD - 135 }, (_, index) =>
              index < 9 ? -(136 + index) : 136 + index,
            ),
            10009,
          ];
          const { pending, preview } = yield* checkMigrations();
          assert.isFalse(preview);
          assert.deepStrictEqual(
            pending.map(([id]) => id),
            expected,
          );
          assert.deepStrictEqual(
            (yield* runMigrations()).map(([id]) => id),
            expected,
          );
          assert.isTrue(databaseMigrationProgress(steps[expected.indexOf(-139)]!)?.long);
          assert.isTrue(databaseMigrationProgress(steps[expected.indexOf(185)]!)?.long);
          assert.deepStrictEqual(yield* history, migrationManifest);
          assert.deepStrictEqual(yield* schema, fresh);
          assert.deepStrictEqual(
            yield* sql`SELECT send_mode, last_run_queued FROM scheduled_tasks`,
            [{ send_mode: "queue", last_run_queued: 0 }],
          );
          assert.deepStrictEqual(
            yield* sql`SELECT inline_work_output FROM orchestration_v2_projection_turn_items`,
            [{ inline_work_output: 1 }],
          );
          assert.deepStrictEqual(
            yield* sql`SELECT level, bucket, item_count
          FROM orchestration_v2_projection_turn_item_ordinal_buckets ORDER BY level`,
            [
              { level: 1, bucket: 0, item_count: 1 },
              { level: 2, bucket: 1, item_count: 1 },
            ],
          );
          assert.deepStrictEqual(yield* sql`SELECT provider_retry_json FROM factory_leases`, [
            { provider_retry_json: "{}" },
          ]);
          yield* sql`PRAGMA query_only = ON`;
          assert.deepStrictEqual(yield* runMigrations(), []);
          assert.deepStrictEqual(yield* history, migrationManifest);
          assert.strictEqual(steps.length, expected.length);
          assert.deepStrictEqual(warnings, []);
        }).pipe(
          Effect.provide(file),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("removes legacy projection triggers and rejects gaps in both migration histories", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* checkTriggers;
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id IN (135, -139, 10007)`;
      const exit = yield* Effect.exit(runMigrations());
      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "135_ScheduledTaskGateScript (recorded: nothing)");
      assert.include(String(exit), "-139_TurnItemFoldPlanningIndexes (recorded: nothing)");
      assert.include(String(exit), "10007_ThreadRingIndex (recorded: nothing)");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "keeps legacy Factory links through migration and a full replay without projection triggers",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const before = yield* history;
        const threadId = ThreadId.make("linked-chat");
        const thread = makeThread(threadId, DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"));
        const events = yield* EventStore.EventStoreV2;
        yield* events.append({
          events: [
            {
              type: "thread.created",
              threadId,
              id: EventId.make("create"),
              occurredAt: thread.createdAt,
              payload: thread,
            },
            {
              type: "thread.metadata-updated",
              threadId,
              id: EventId.make("rename"),
              occurredAt: thread.updatedAt,
              payload: { ...thread, title: "Updated" },
            },
          ],
        });
        yield* sql`INSERT INTO orchestration_v2_projection_threads
        (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,is_factory,created_at,updated_at,payload_json)
        SELECT stream_id, 'project', 'Updated', 'codex', 'default', 'default', 1, occurred_at, occurred_at, payload_json
        FROM orchestration_events WHERE event_id='rename'`;
        yield* runMigrations({ toMigrationInclusive: 10005 });
        assert.deepStrictEqual(yield* runMigrations(), [
          [10006, "DropLegacyFactoryTables"],
          [10007, "ThreadRingIndex"],
          [10008, "FactoryProviderRecovery"],
          [10009, "FactoryRevokedAndBootFence"],
        ]);
        assert.deepStrictEqual((yield* history).slice(0, before.length), before);
        yield* checkTriggers;
        assert.deepStrictEqual(
          yield* sql`SELECT name FROM sqlite_master WHERE name IN (
            'review_decisions','capture_requested_shipment',
            'factory_splits','factory_awaits','factory_settlements',
            'factory_exports','factory_launches','factory_pending_renames'
          )`,
          [],
        );
        const check = Effect.gen(function* () {
          const [row] =
            yield* sql`SELECT title,is_factory,json_type(payload_json,'$.isFactory') mode
          FROM orchestration_v2_projection_threads WHERE thread_id=${threadId}`;
          assert.deepStrictEqual(row, { title: "Updated", is_factory: 1, mode: "true" });
        });
        yield* check;
        assert.isTrue((yield* (yield* ProjectionReplay.ProjectionReplay).rebuild).valid);
        yield* check;
        assert.deepStrictEqual(yield* runMigrations(), []);
      }).pipe(
        Effect.provide(
          ProjectionReplay.layer.pipe(
            Layer.provideMerge(
              Layer.merge(
                EventStore.layer,
                ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
              ).pipe(
                Layer.provideMerge(
                  Layer.effectDiscard(runMigrations({ toMigrationInclusive: 144 })).pipe(
                    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
  );

  it.effect("applies the boot fence again after a rollback removed its receipt", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const applied = yield* schema;
      yield* sql`INSERT INTO factory_leases (
        thread_id, environment_id, factory_task_id, lease_id, fencing_token, attempt_num, autonomy,
        branch_name, state, lease_json, revoked_at
      ) VALUES ('kept', 'environment', 'task', 'kept', 1, 1, 'auto', 'main', 'revoked', '{}', 7),
        ('rolled-back', 'environment', 'task', 'other', 1, 1, 'auto', 'main', 'revoked', '{}', NULL)`;
      yield* sql`INSERT INTO server_boot_generations VALUES (1, 9)`;

      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = 10009`;
      const recorded = (yield* history).map(([id, name]) => ({ id, name }));
      assert.strictEqual(recorded.at(-1)?.id, 10008);
      assert.isUndefined(checkMigrationHistory(recorded).reason);

      assert.deepStrictEqual(yield* runMigrations(), [[10009, "FactoryRevokedAndBootFence"]]);
      assert.deepStrictEqual(yield* schema, applied);
      assert.deepStrictEqual(
        yield* sql`SELECT thread_id, revoked_at FROM factory_leases ORDER BY thread_id`,
        [
          { thread_id: "kept", revoked_at: 7 },
          { thread_id: "rolled-back", revoked_at: 0 },
        ],
      );
      assert.deepStrictEqual(yield* sql`SELECT generation FROM server_boot_generations`, [
        { generation: 9 },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      const executed = yield* runMigrations().pipe(
        Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
        Effect.provideService(Console.Console, {
          ...globalThis.console,
          log: (...args) => {
            output += `${NodeUtil.format(...args)}\n`;
          },
        }),
      );
      assert.deepStrictEqual(
        executed.toSorted(([a], [b]) => a - b),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps.map((step) => step && { current: step.current, total: step.total }),
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.isUndefined(steps[executed.findIndex(([id]) => id === 139)]?.long);
      assert.isTrue(steps[executed.findIndex(([id]) => id === -139)]?.long);
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => Math.abs(id) <= 84),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rejects unknown migrations but permits a lower partial target", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      const failure = yield* Effect.flip(runMigrations());
      assert.equal(failure._tag, "MigrationError");
      assert.include(failure.message, `${newerMigrationId}_NewerV2Migration`);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks one webhook task's claimed deliveries in delivery order", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT delivery_id, task_json, request_json, state FROM scheduled_task_webhook_pending
        WHERE task_id = 'task' AND state IN ('dispatching', 'running', 'completed', 'failed')
        ORDER BY due_at, rowid LIMIT 1
      `;
      const details = rows.map((row) => row.detail);
      assert.isTrue(
        details.some(
          (detail) =>
            detail.includes("idx_webhook_pending_task_due") && detail.includes("task_id=?"),
        ),
        details.join("\n"),
      );
      assert.isFalse(
        details.some((detail) => detail.includes("TEMP B-TREE")),
        details.join("\n"),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks the provider thread that owns a native id, past malformed payloads", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 163 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_threads
          (provider_thread_id, thread_id, provider, status, updated_at, payload_json, driver, provider_instance_id)
        VALUES
          ('owned', 'thread-a', 'codex', 'idle', '2026-01-01', '{"nativeThreadRef":{"nativeId":"n1"}}', 'codex', 'codex'),
          ('broken', 'thread-b', 'codex', 'idle', '2026-01-01', 'not json', 'codex', 'codex')
      `;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT 1 FROM orchestration_v2_projection_provider_threads
        WHERE driver = 'codex'
          AND provider_instance_id = 'codex'
          AND thread_id IS NOT 'thread-c'
          AND (
            CASE
              WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId')
            END
          ) = 'n1'
        LIMIT 1
      `;
      const details = rows.map((row) => row.detail).join("\n");
      assert.include(details, "orchestration_v2_projection_provider_threads_native_id_idx");
      assert.include(details, "<expr>=?");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("builds the latest authored message index past a malformed user message", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 183 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages
          (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
        VALUES ('broken', 'thread-a', 'user', 0, '2026-01-01', '2026-01-01', 'not json')
      `;

      yield* runMigrations({ toMigrationInclusive: 184 });

      const indexes = yield* sql`PRAGMA index_list(orchestration_v2_projection_messages)`;
      assert.include(
        indexes.map((index) => index.name),
        "orchestration_v2_projection_messages_latest_authored_idx",
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("strips image bytes stored before #49136 from tool rows with a viewedImagePath", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 131 });
      const data = "iVBORw0KGgo".padEnd(4096, "A");
      const payload = {
        id: "item-read",
        threadId: "thread-1",
        type: "dynamic_tool",
        status: "completed",
        toolName: "Read",
        viewedImagePath: "/repo/shot.png",
        input: { file_path: "/repo/shot.png" },
        output: {
          content: [{ type: "image", source: { type: "base64", data, media_type: "image/png" } }],
          structuredContent: { type: "image", file: { type: "image/png", sizeBytes: 3072 } },
        },
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          'item-read', 'thread-1', 1, 'dynamic_tool', 'completed',
          '2026-12-01T00:00:00.000Z', ${JSON.stringify(payload)}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json,
          application_event_version
        )
        VALUES (
          'event-read', 'thread', 'thread-1', 0, 'turn-item.updated', '2026-12-01T00:00:00.000Z',
          NULL, NULL, NULL, 'provider', ${JSON.stringify(payload)}, '{}', 2
        )
      `;

      yield* runMigrations();

      const [row] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = 'item-read'
      `;
      const source = JSON.parse(row!.payload_json).output.content[0].source;
      assert.isUndefined(source.data);
      assert.strictEqual(source.sizeBytes, 3072);
      const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event-read'
      `;
      assert.deepStrictEqual(JSON.parse(event!.payload_json), JSON.parse(row!.payload_json));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.map(([id, name]) => `${id}_${name}`).sort(),
      migrationManifest.map(([id, name]) => `${Math.abs(id)}_${name}`).sort(),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
