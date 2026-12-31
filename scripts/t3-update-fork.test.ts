// oxlint-disable effecttsgo/node-builtin-import -- Drives the real shell updater with fake system commands on PATH.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const script = NodePath.resolve(import.meta.dirname, "t3-update-fork.sh");

const fakeCommands = {
  // Downloads serve a release named after the requested tag; anything else is the health check.
  curl: `#!/usr/bin/env bash
out="" url="\${!#}"
while (( $# > 0 )); do [[ "$1" == -o ]] && out="$2"; shift; done
if [[ "$url" != https://github.com/* ]]; then
  [[ ! -e "$FAKE/unhealthy/$(basename "$(readlink -f "$T3_SERVER_BASE/current")")" ]]
  exit
fi
tag="$(basename "$(dirname "$url")")"
echo "$tag" >> "$FAKE/downloads"
[[ -p "$FAKE/gate-download-$tag" ]] && read -r _ < "$FAKE/gate-download-$tag"
[[ -e "$FAKE/missing/$tag" ]] && exit 22
dir="$(mktemp -d "$FAKE/pkg-XXXXXX")"
printf '#!/bin/sh\\necho "t3 %s"\\n' "$tag" > "$dir/t3"
chmod +x "$dir/t3"
tar -czf "$out" -C "$dir" t3
`,
  systemctl: `#!/usr/bin/env bash
case " $* " in
  *" stop "*)
    basename "$(readlink -f "$T3_SERVER_BASE/current")" >> "$FAKE/stops"
    ;;
  *" restart "*)
    release="$(basename "$(readlink -f "$T3_SERVER_BASE/current")")"
    echo "$release" >> "$FAKE/restarts"
    if [[ -x "$FAKE/boot/$release" ]]; then
      rm -f "$FAKE/unhealthy/$release"
      "$FAKE/boot/$release" || touch "$FAKE/unhealthy/$release"
    fi
    [[ -p "$FAKE/gate-restart-$release" ]] && read -r _ < "$FAKE/gate-restart-$release"
    ;;
esac
exit 0
`,
  // Real transient units inherit only what --setenv passes. Running the worker
  // in the foreground lets a test await it through the caller.
  "systemd-run": `#!/usr/bin/env bash
vars=()
while [[ "$1" == --* ]]; do
  [[ "$1" == --setenv=* ]] && vars+=("\${1#--setenv=}")
  shift
done
exec env -i HOME="$HOME" FAKE="$FAKE" "\${vars[@]}" "$@"
`,
  gh: `#!/usr/bin/env bash
case "$1 $2" in
  "release view") cat "$FAKE/latest" ;;
  *) cat "$FAKE/compare" ;;
esac
`,
};

interface Invocation {
  readonly done: Promise<{ readonly code: number | null; readonly output: string }>;
  /** Resolves once the text has been printed; rejects if the process ends first. */
  readonly printed: (text: string) => Promise<void>;
  readonly kill: () => void;
}

function sqlite(database: string, statement: string) {
  return NodeChildProcess.execFileSync("sqlite3", [database, statement], {
    encoding: "utf8",
  }).trim();
}

async function makeFixture() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-update-fork-"));
  const at = (...parts: ReadonlyArray<string>) => NodePath.join(root, ...parts);
  const releases = at("server/releases");
  await Promise.all(
    ["bin", "home", "fake/boot", "fake/unhealthy", "fake/missing", "server/releases/v1"].map(
      (directory) => NodeFSP.mkdir(at(directory), { recursive: true }),
    ),
  );
  for (const [name, source] of Object.entries(fakeCommands)) {
    await NodeFSP.writeFile(at("bin", name), source, { mode: 0o755 });
  }
  await NodeFSP.writeFile(NodePath.join(releases, "v1/t3"), "#!/bin/sh\necho t3 v1\n", {
    mode: 0o755,
  });
  await NodeFSP.symlink("releases/v1", at("server/current"));
  const children = new Set<NodeChildProcess.ChildProcess>();

  const start = (
    args: ReadonlyArray<string>,
    env: Readonly<Record<string, string>> = {},
  ): Invocation => {
    const child = NodeChildProcess.spawn(script, args, {
      env: {
        PATH: `${at("bin")}:/usr/local/bin:/usr/bin:/bin`,
        HOME: at("home"),
        FAKE: at("fake"),
        T3_SERVER_BASE: at("server"),
        T3_BIN_LINK: at("bin-link/t3"),
        T3_UPDATE_STATE_DIR: at("state"),
        T3_UPDATE_HEALTH_TIMEOUT_SECS: "1",
        T3_UPDATE_CHANGED_FILES_CMD: "echo apps/server/src/bin.ts",
        T3_UPDATE_SUBAGENT_COUNT_CMD: "echo 0",
        ...env,
      },
    });
    children.add(child);
    let output = "";
    let ended = false;
    const listeners = new Set<() => void>();
    const notify = () => listeners.forEach((listener) => listener());
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk) => {
        output += String(chunk);
        notify();
      });
    }
    const done = new Promise<{ code: number | null; output: string }>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => {
        children.delete(child);
        ended = true;
        notify();
        resolve({ code, output });
      });
    });
    const printed = (text: string) =>
      new Promise<void>((resolve, reject) => {
        const check = () => {
          if (output.includes(text)) resolve();
          else if (ended) reject(new Error(`Exited before printing "${text}":\n${output}`));
          else return;
          listeners.delete(check);
        };
        listeners.add(check);
        check();
      });
    return { done, printed, kill: () => child.kill("SIGKILL") };
  };

  const lines = async (name: string) =>
    NodeFS.existsSync(at("fake", name))
      ? (await NodeFSP.readFile(at("fake", name), "utf8")).trim().split("\n")
      : [];

  return {
    at,
    start,
    run: (args: ReadonlyArray<string>, env?: Readonly<Record<string, string>>) =>
      start(args, env).done,
    /** Blocks the matching fake command until the returned function is called. */
    gate: (name: string) => {
      const fifo = at("fake", `gate-${name}`);
      NodeChildProcess.execFileSync("mkfifo", [fifo]);
      return () => NodeFSP.writeFile(fifo, "go\n");
    },
    current: async () => NodePath.basename(await NodeFSP.readlink(at("server/current"))),
    restarts: () => lines("restarts"),
    stops: () => lines("stops"),
    /** Runs when the fake service starts this release; a non-zero exit makes it unhealthy. */
    onBoot: (release: string, source: string) =>
      NodeFSP.writeFile(at("fake/boot", release), `#!/usr/bin/env bash\n${source}\n`, {
        mode: 0o755,
      }),
    downloads: () => lines("downloads"),
    leftovers: async () => [
      ...(await NodeFSP.readdir(releases)).filter((name) => name.startsWith(".")),
      ...(await NodeFSP.readdir(at("state"))).filter((name) =>
        /pending|owed|pre-migration/.test(name),
      ),
    ],
    [Symbol.asyncDispose]: async () => {
      for (const child of children) child.kill("SIGKILL");
      await NodeFSP.rm(root, { recursive: true, force: true });
    },
  };
}

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("t3-update-fork", () => {
  it("coalesces requests made during an update to the newest one", async () => {
    await using fixture = await makeFixture();
    const openGate = fixture.gate("download-v2");
    const updater = fixture.start(["--foreground", "v2"]);
    await updater.printed("Downloading");

    for (const tag of ["v3", "v4"]) {
      expect(await fixture.run([tag])).toEqual({
        code: 0,
        output: expect.stringContaining(
          `Update already in progress; coalesced target ${tag} into pending queue`,
        ),
      });
    }
    await openGate();

    expect(await updater.done).toMatchObject({ code: 0 });
    expect(await fixture.downloads()).toEqual(["v2", "v4"]);
    expect(await fixture.restarts()).toEqual(["v4"]);
    expect(await fixture.current()).toBe("v4");
    expect(await fixture.leftovers()).toEqual([]);
  });

  it("applies a request that arrives while the service restarts", async () => {
    await using fixture = await makeFixture();
    const openGate = fixture.gate("restart-v2");
    const updater = fixture.start(["--foreground", "v2"]);
    await updater.printed("Restarting");
    await fixture.run(["v3"]);
    await openGate();

    expect(await updater.done).toMatchObject({ code: 0 });
    expect(await fixture.restarts()).toEqual(["v2", "v3"]);
    expect(await fixture.current()).toBe("v3");
  });

  it("leaves no request behind when many detached callers race", async () => {
    await using fixture = await makeFixture();
    const callers = Array.from({ length: 8 }, (_, index) => fixture.run([`v${index + 2}`]));
    for (const { code } of await Promise.all(callers)) expect(code).toBe(0);

    expect(await fixture.leftovers()).toEqual([]);
    expect((await fixture.restarts()).at(-1)).toBe(await fixture.current());
    expect(await fixture.current()).not.toBe("v1");
  });

  it("installs a copied --dir release through the detached worker", async () => {
    await using fixture = await makeFixture();
    const source = fixture.at("build");
    await NodeFSP.mkdir(source);
    await NodeFSP.writeFile(NodePath.join(source, "t3"), "#!/bin/sh\necho t3 v1\n", {
      mode: 0o755,
    });
    const openGate = fixture.gate("download-v2");
    const updater = fixture.start(["v2"]);
    await updater.printed("Downloading");
    await fixture.run(["--dir", source]);
    await NodeFSP.rm(source, { recursive: true });
    await openGate();

    expect(await updater.done).toMatchObject({ code: 0 });
    // A local build may reuse the installed version number and must still be applied.
    expect(await fixture.current()).toMatch(/^v1-\d+$/);
    expect(await fixture.restarts()).toHaveLength(1);
    expect(await fixture.leftovers()).toEqual([]);
  });

  it.each([
    ["web, docs and client-runtime", "apps/web/a.ts docs/b.md packages/client-runtime/c.ts", [], 0],
    ["a server file", "apps/web/a.ts apps/server/src/bin.ts", [], 1],
    ["a provider package", "packages/provider-pi/src/index.ts", [], 1],
    ["only web files, but forced", "apps/web/a.ts", ["--force-restart"], 1],
    ["an unknown set of files", "", [], 1],
  ])("with changes to %s", async (_name, files, args, restarts) => {
    await using fixture = await makeFixture();
    const result = await fixture.run(["--foreground", ...args, "v2"], {
      T3_UPDATE_CHANGED_FILES_CMD: `[[ $PREV_REF..$NEW_REF == v1..v2 ]] && printf '%s\\n' ${files}`,
    });
    expect(result.code).toBe(0);
    expect(await fixture.current()).toBe("v2");
    expect(await fixture.restarts()).toHaveLength(restarts);
    if (restarts === 0) {
      expect(result.output).toContain("Zero server files changed between v1 and v2");
    }
  });

  it("compares the resolved latest release and stops when it is already installed", async () => {
    await using fixture = await makeFixture();
    await NodeFSP.writeFile(fixture.at("fake/latest"), "v2\n");
    await NodeFSP.writeFile(fixture.at("fake/compare"), "apps/web/a.ts\n");
    const env = { T3_UPDATE_CHANGED_FILES_CMD: "" };
    expect((await fixture.run(["--foreground"], env)).output).toContain("Zero server files");
    expect((await fixture.run(["--foreground"], env)).output).toContain(
      "Already on target version v2",
    );
    expect(await fixture.downloads()).toEqual(["v2"]);
    expect(await fixture.restarts()).toEqual([]);
  });

  it("waits for native subagents recorded in the state database", async () => {
    await using fixture = await makeFixture();
    const database = fixture.at("state.sqlite");
    const sql = (statement: string) => sqlite(database, statement);
    sql(`PRAGMA journal_mode = WAL;
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, deleted_at TEXT);
      CREATE TABLE orchestration_v2_projection_subagents
        (thread_id TEXT, status TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_provider_threads
        (thread_id TEXT, payload_json TEXT, boot_generation INTEGER);
      CREATE TABLE server_boot_generations (id INTEGER PRIMARY KEY, generation INTEGER);
      INSERT INTO server_boot_generations VALUES (1, 7);
      INSERT INTO orchestration_v2_projection_threads VALUES ('live', NULL), ('gone', '2026');
      INSERT INTO orchestration_v2_projection_subagents VALUES
        ('live', 'pending', '{"origin":"provider_native"}'),
        ('live', 'running', '{"origin":"provider_native"}'),
        ('live', 'waiting', '{"origin":"provider_native"}'),
        ('live', 'completed', '{"origin":"provider_native"}'),
        ('live', 'running', '{"origin":"app_owned"}'),
        ('gone', 'running', '{"origin":"provider_native"}');
      INSERT INTO orchestration_v2_projection_provider_threads VALUES
        ('live', '{"pendingBackgroundTasks":[{"kind":"subagent"},{"kind":"command"}]}', 7),
        ('live', '{"pendingBackgroundTasks":[{"kind":"subagent"}]}', 6),
        ('live', '{}', NULL);`);
    const updater = fixture.start(["--foreground", "v2"], {
      T3_UPDATE_SUBAGENT_COUNT_CMD: "",
      T3_STATE_DB: database,
      T3_UPDATE_POLL_SECS: "1",
    });
    await updater.printed("Waiting for 4 active native subagent(s)");
    expect(await fixture.restarts()).toEqual([]);

    sql(`UPDATE orchestration_v2_projection_subagents SET status = 'completed'
      WHERE payload_json LIKE '%provider_native%' AND thread_id = 'live';`);
    await updater.printed("Waiting for 1 active native subagent(s)");
    expect(await fixture.restarts()).toEqual([]);

    sql(`UPDATE orchestration_v2_projection_provider_threads SET payload_json = '{}';`);
    expect(await updater.done).toMatchObject({ code: 0 });
    expect(await fixture.restarts()).toEqual(["v2"]);
  });

  it.each([
    ["sqlite3 is not installed", "sqlite3 is not installed"],
    ["the state database is missing", "missing.sqlite does not exist"],
    ["the state database is empty", "could not query"],
  ])("does not assume there are no subagents when %s", async (name, reason) => {
    await using fixture = await makeFixture();
    const database = fixture.at(name.includes("missing") ? "missing.sqlite" : "state.sqlite");
    if (!name.includes("missing")) await NodeFSP.writeFile(database, "");
    const env: Record<string, string> = {
      T3_UPDATE_SUBAGENT_COUNT_CMD: "",
      T3_STATE_DB: database,
      T3_UPDATE_WAIT_CAP_SECS: "1",
    };
    if (reason.startsWith("sqlite3")) {
      // Everything the updater and the fake commands run, except sqlite3.
      const tools = fixture.at("tools");
      await NodeFSP.mkdir(tools);
      const names =
        "basename bash cat chmod cp date dirname env find flock grep gzip head ln ls mkdir mktemp mv readlink rm sed sh sleep tar timeout touch tr";
      for (const tool of names.split(" ")) {
        await NodeFSP.symlink(`/usr/bin/${tool}`, NodePath.join(tools, tool));
      }
      env.PATH = `${fixture.at("bin")}:${tools}`;
    }

    const result = await fixture.run(["--foreground", "v2"], env);
    expect(result).toMatchObject({ code: 0 });
    expect(result.output.split("Cannot count native subagents")).toHaveLength(2);
    expect(result.output).toContain(reason);
    expect(result.output).toContain(
      "Wait cap (1s) reached with an unknown number of active native subagent(s)",
    );

    const urgent = await fixture.run(["--foreground", "--urgent", "v3"], env);
    expect(urgent).toMatchObject({ code: 0, output: expect.not.stringContaining("Waiting for") });
    expect(await fixture.restarts()).toEqual(["v2", "v3"]);
  });

  it("restarts once the wait cap expires", async () => {
    await using fixture = await makeFixture();
    const result = await fixture.run(["--foreground", "v2"], {
      T3_UPDATE_SUBAGENT_COUNT_CMD: "echo 2",
      T3_UPDATE_WAIT_CAP_SECS: "1",
    });
    expect(result.output).toContain(
      "Wait cap (1s) reached with 2 active native subagent(s); proceeding with restart",
    );
    expect(await fixture.restarts()).toEqual(["v2"]);
  });

  it("does not wait when the request is urgent", async () => {
    await using fixture = await makeFixture();
    const result = await fixture.run(["--foreground", "--urgent", "v2"], {
      T3_UPDATE_SUBAGENT_COUNT_CMD: "echo 2",
    });
    expect(result).toMatchObject({ code: 0, output: expect.not.stringContaining("Waiting for") });
    expect(await fixture.restarts()).toEqual(["v2"]);
  });

  // The poll interval outlasts the test timeout, so only the queued request can end these waits.
  it.each([
    ["the same target", "v2", ["v2"]],
    ["a newer target", "v3", ["v3"]],
  ])("wakes a waiting updater for an urgent request for %s", async (_name, tag, restarts) => {
    await using fixture = await makeFixture();
    const updater = fixture.start(["--foreground", "v2"], {
      T3_UPDATE_SUBAGENT_COUNT_CMD: "echo 2",
      T3_UPDATE_POLL_SECS: "600",
    });
    await updater.printed("Waiting for 2");
    await fixture.run(["--urgent", tag]);
    expect(await updater.done).toMatchObject({ code: 0 });
    expect(await fixture.restarts()).toEqual(restarts);
  });

  it("keeps waiting on a good target when a newer request cannot be downloaded", async () => {
    await using fixture = await makeFixture();
    await NodeFSP.writeFile(fixture.at("fake/missing/v3"), "");
    const updater = fixture.start(["--foreground", "v2"], {
      T3_UPDATE_SUBAGENT_COUNT_CMD: "echo 2",
      T3_UPDATE_POLL_SECS: "600",
    });
    await updater.printed("Waiting for 2");
    await fixture.run(["--urgent", "v3"]);
    await updater.printed("Keeping v2 as the update target");
    expect(await fixture.restarts()).toEqual([]);

    await fixture.run(["--urgent", "v2"]);
    expect(await updater.done).toMatchObject({ code: 0 });
    expect(await fixture.restarts()).toEqual(["v2"]);
  });

  it("rolls back to the previous release when the health check fails", async () => {
    await using fixture = await makeFixture();
    await NodeFSP.writeFile(fixture.at("fake/unhealthy/v2"), "");
    const result = await fixture.run(["--foreground", "v2"]);
    expect(result).toEqual({
      code: 1,
      output: expect.stringContaining("ROLLBACK OK: t3-server.service restored to v1"),
    });
    expect(await fixture.restarts()).toEqual(["v2", "v1"]);
    expect(await fixture.current()).toBe("v1");
    expect(await fixture.leftovers()).toEqual([]);
  });

  describe("rolling back after the new release migrated the database", () => {
    const commit = (id: number, name: string) =>
      `sqlite3 "$FAKE/state.sqlite" "INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${id}, '${name}') ON CONFLICT DO NOTHING"`;

    /** v1 knows migrations up to 171 and 10008, and like the real server refuses any other. */
    async function makeMigratedFixture() {
      const fixture = await makeFixture();
      const database = fixture.at("fake/state.sqlite");
      sqlite(
        database,
        `PRAGMA journal_mode = WAL;
        CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY NOT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, name VARCHAR(255) NOT NULL);
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (-144, 'Renumbered'),
          (54, 'BeforeV2'), (171, 'DeletedThreadWorktreeIndex'), (10007, 'ThreadRingIndex'),
          (10008, 'FactoryProviderRecovery');`,
      );
      await fixture.onBoot(
        "v1",
        `[[ "$(sqlite3 "$FAKE/state.sqlite" "SELECT COUNT(*) FROM effect_sql_migrations
          WHERE migration_id > 10008 OR migration_id BETWEEN 172 AND 10000")" == 0 ]]`,
      );
      return {
        fixture,
        env: { T3_STATE_DB: database },
        migrations: () =>
          sqlite(database, "SELECT migration_id FROM effect_sql_migrations ORDER BY 1").split("\n"),
      };
    }

    it("drops new fork migration records so the previous release starts", async () => {
      const { fixture, env, migrations } = await makeMigratedFixture();
      await using _ = fixture;
      const before = migrations();
      await fixture.onBoot("v2", `${commit(10009, "FactoryRevokedAndBootFence")}; exit 1`);

      const result = await fixture.run(["--foreground", "v2"], env);
      expect(result.code).toBe(1);
      expect(result.output).toContain(
        "Reverted fork migration record(s): 10009_FactoryRevokedAndBootFence\n",
      );
      expect(result.output).toContain("ROLLBACK OK: t3-server.service restored to v1");
      expect(migrations()).toEqual(before);
      expect(await fixture.stops()).toEqual(["v2"]);
      expect(await fixture.restarts()).toEqual(["v2", "v1"]);
      expect(await fixture.current()).toBe("v1");
      expect(await fixture.leftovers()).toEqual([]);
    });

    it("keeps new upstream migration records and reports them", async () => {
      const { fixture, env, migrations } = await makeMigratedFixture();
      await using _ = fixture;
      const before = migrations();
      await fixture.onBoot(
        "v2",
        `${commit(172, "PullRequestWatchCandidateIndex")}
        ${commit(10009, "FactoryRevokedAndBootFence")}; exit 1`,
      );

      const result = await fixture.run(["--foreground", "v2"], env);
      expect(result.code).toBe(1);
      expect(result.output).toContain(
        "ROLLBACK WARNING: new upstream migration(s) committed (> 171); cannot auto-revert upstream migration history",
      );
      expect(result.output).toContain("ROLLBACK FAILED");
      expect(migrations()).toEqual([...before.slice(0, 3), "172", ...before.slice(3), "10009"]);
    });

    it("refuses to drop receipts for fork migrations not verified replay-safe", async () => {
      const fixture = await makeFixture();
      await using _ = fixture;
      const database = fixture.at("fake/state.sqlite");
      sqlite(
        database,
        `PRAGMA journal_mode = WAL;
        CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY NOT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, name VARCHAR(255) NOT NULL);
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES
          (171, 'DeletedThreadWorktreeIndex'), (10007, 'ThreadRingIndex');`,
      );
      await fixture.onBoot(
        "v1",
        `[[ "$(sqlite3 "$FAKE/state.sqlite" "SELECT COUNT(*) FROM effect_sql_migrations WHERE migration_id > 10007")" == 0 ]]`,
      );
      await fixture.onBoot("v2", `${commit(10008, "FactoryProviderRecovery")}; exit 1`);

      const result = await fixture.run(["--foreground", "v2"], { T3_STATE_DB: database });
      expect(result.code).toBe(1);
      expect(result.output).toContain(
        "ROLLBACK WARNING: new fork migration(s) are not verified replay-safe; refusing auto-revert: 10008_FactoryProviderRecovery",
      );
      expect(result.output).toContain("ROLLBACK FAILED");
      expect(
        sqlite(database, "SELECT migration_id FROM effect_sql_migrations ORDER BY 1").split("\n"),
      ).toEqual(["171", "10007", "10008"]);
    });

    it("keeps new migrations when the release is healthy", async () => {
      const { fixture, env, migrations } = await makeMigratedFixture();
      await using _ = fixture;
      await fixture.onBoot("v2", commit(10009, "FactoryRevokedAndBootFence"));

      expect(await fixture.run(["--foreground", "v2"], env)).toMatchObject({ code: 0 });
      expect(migrations().at(-1)).toBe("10009");
      expect(await fixture.leftovers()).toEqual([]);
    });

    it("still returns to the last healthy release after an updater was killed", async () => {
      const { fixture, env, migrations } = await makeMigratedFixture();
      await using _ = fixture;
      const before = migrations();
      for (const release of ["v2", "v3"]) {
        await fixture.onBoot(release, `${commit(10009, "FactoryRevokedAndBootFence")}; exit 1`);
      }
      // The gate opens only after v2 has migrated, and the long timeout keeps v2 from rolling back.
      const openGate = fixture.gate("restart-v2");
      const killed = fixture.start(["--foreground", "v2"], {
        ...env,
        T3_UPDATE_HEALTH_TIMEOUT_SECS: "600",
      });
      await openGate();
      killed.kill();
      await killed.done;
      expect(migrations().at(-1)).toBe("10009");

      const result = await fixture.run(["--foreground", "v3"], env);
      expect(result.output).toContain("ROLLBACK OK: t3-server.service restored to v1");
      expect(migrations()).toEqual(before);
      expect(await fixture.current()).toBe("v1");
      expect(await fixture.leftovers()).toEqual([]);
    });
  });
});
