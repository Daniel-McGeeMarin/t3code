import { it } from "@effect/vitest";
import * as Story from "../../testkit/story/Story.ts";

it.effect("resumes an unchanged shell but reloads after either migration changes", () => {
  const { Shell } = Story;
  const box = Shell.box("shell-fork-migration", {
    serverConfig: { shellThreadFamilies: true, shellOlderSettled: true },
  });
  const fullLoad = { ...Shell.FAMILY_FLAGS, resumeFrom: undefined };
  const setForkMigration = (databaseForkMigration: number) =>
    Story.Host.configure(box, "set fork migration", (host) => {
      host.descriptor = { ...host.descriptor, databaseForkMigration };
    });

  return Story.make({ name: "shell-fork-migration", hosts: [box] })(
    setForkMigration(10001),
    Shell.open(box, { databaseMigration: 70, http: "snapshot" }),
    Shell.acceptSub(box),
    Shell.expectSnapshot(box, { generationPositive: true, await: true }),
    Shell.reconnect(box, { minGeneration: 2 }),
    Shell.acceptSub(box, { match: { afterSequence: Shell.HTTP_SEQUENCE } }),
    Shell.expectCounts(box, { http: 1 }),
    Shell.reconnect(box, { minGeneration: 3, databaseMigration: 71 }),
    Shell.acceptSub(box),
    Shell.expectCounts(box, { http: 2 }),
    setForkMigration(10002),
    Shell.reconnect(box, { minGeneration: 4 }),
    Shell.acceptSub(box),
    Shell.expectHttpQueries(box, [fullLoad, fullLoad, fullLoad]),
  );
});
