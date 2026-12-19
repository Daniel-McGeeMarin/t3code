import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProcessRunner from "../processRunner.ts";

const TERMINAL_COOLDOWN_MS = 60 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;
const MAX_CANDIDATES = 5;

type Candidate = { readonly threadId: string; readonly worktreePath: string };

export const isStrictlyInside = (root: string, candidate: string) => {
  const normalizedRoot = root.replaceAll("\\", "/").replace(/\/+$/, "");
  const normalizedCandidate = candidate.replaceAll("\\", "/");
  return (
    normalizedCandidate.startsWith(normalizedRoot + "/") && normalizedCandidate !== normalizedRoot
  );
};

export const make = Effect.fn("FactoryWorktreePruner.make")(function* (managedRoot: string) {
  const sql = yield* SqlClient.SqlClient;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const checked = new Map<string, number>();
  let lastSweep = 0;

  const exists = (path: string) =>
    fileSystem.stat(path).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );

  const prune = Effect.fn("FactoryWorktreePruner.prune")(function* (candidate: Candidate) {
    const path = pathService.resolve(candidate.worktreePath);
    if (candidate.worktreePath !== path) return;
    const now = yield* Clock.currentTimeMillis;
    const retryAt = checked.get(path);
    if (retryAt !== undefined && retryAt > now) return;
    if (!(yield* exists(path))) {
      checked.set(path, Number.POSITIVE_INFINITY);
      return;
    }
    const [realRoot, realCandidate] = yield* Effect.all([
      fileSystem.realPath(managedRoot),
      fileSystem.realPath(path),
    ]).pipe(Effect.orElseSucceed(() => ["", ""] as const));
    if (!realRoot || !realCandidate || !isStrictlyInside(realRoot, realCandidate)) return;

    const [activeLease] = yield* sql`
      SELECT 1 FROM factory_leases l
      JOIN orchestration_v2_projection_threads t ON t.thread_id=l.thread_id
      WHERE l.state NOT IN ('shipped','stopped')
        AND json_extract(t.payload_json,'$.worktreePath')=${candidate.worktreePath}
      LIMIT 1`;
    const [unsettledThread] = yield* sql`
      SELECT 1 FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND archived_at IS NULL
        AND json_extract(payload_json,'$.worktreePath')=${candidate.worktreePath}
        AND json_extract(payload_json,'$.settledAt') IS NULL
        AND json_extract(payload_json,'$.settledOverride') IS NOT 'settled'
      LIMIT 1`;
    if (activeLease || unsettledThread) {
      checked.set(path, now + SWEEP_INTERVAL_MS);
      return;
    }

    const status = yield* processRunner.run({
      command: "git",
      args: ["status", "--porcelain", "--untracked-files=all"],
      cwd: path,
      maxOutputBytes: 64 * 1024,
      outputMode: "truncate",
    });
    if (status.code !== 0 || status.stdout.length > 0) {
      checked.set(path, now + TERMINAL_COOLDOWN_MS);
      return;
    }
    const common = yield* processRunner.run({
      command: "git",
      args: ["rev-parse", "--git-common-dir"],
      cwd: path,
      maxOutputBytes: 16 * 1024,
      outputMode: "truncate",
    });
    if (common.code !== 0 || !common.stdout.trim()) {
      checked.set(path, now + TERMINAL_COOLDOWN_MS);
      return;
    }
    const gitCommonDir = pathService.resolve(path, common.stdout.trim());
    const repoRoot = pathService.dirname(gitCommonDir);
    const removed = yield* processRunner.run({
      command: "git",
      args: ["-C", repoRoot, "worktree", "remove", path],
      cwd: repoRoot,
      maxOutputBytes: 16 * 1024,
      outputMode: "truncate",
    });
    checked.set(path, removed.code === 0 ? Number.POSITIVE_INFINITY : now + TERMINAL_COOLDOWN_MS);
  });

  const sweep = Effect.fn("FactoryWorktreePruner.sweep")(function* () {
    lastSweep = yield* Clock.currentTimeMillis;
    const rows = yield* sql<Candidate>`
      SELECT l.thread_id threadId,
        json_extract(t.payload_json,'$.worktreePath') worktreePath
      FROM factory_leases l
      JOIN orchestration_v2_projection_threads t ON t.thread_id=l.thread_id
      WHERE l.state IN ('shipped','stopped')
        AND json_extract(t.payload_json,'$.worktreePath') IS NOT NULL
      ORDER BY l.rowid
      LIMIT ${MAX_CANDIDATES * 10}`;
    const eligible = rows
      .filter((row) => {
        const path = pathService.resolve(row.worktreePath);
        const retryAt = checked.get(path);
        return retryAt === undefined || retryAt <= lastSweep;
      })
      .slice(0, MAX_CANDIDATES);
    yield* Effect.forEach(eligible, prune, { concurrency: 2, discard: true });
  });

  return {
    sweep,
    get lastSweep() {
      return lastSweep;
    },
  };
});
