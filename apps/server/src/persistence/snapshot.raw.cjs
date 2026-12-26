const { workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const database = new DatabaseSync(workerData.sourcePath, { readOnly: true });
try {
  const legacy = database
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name IN ('orchestration_events', 'projection_threads', 'messages') LIMIT 1",
    )
    .get();
  if (legacy) {
    if (database.prepare("PRAGMA auto_vacuum").get().auto_vacuum === 0) {
      database.exec("PRAGMA auto_vacuum = INCREMENTAL");
    }
    database.prepare("VACUUM INTO ?").run(workerData.snapshotPath);
  }
} finally {
  database.close();
}
