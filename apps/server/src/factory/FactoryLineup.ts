import {
  FactoryRosterSettings,
  type ServerSettings,
  type ServerSettingsError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { decode, type SourceIO } from "./SourceIO.ts";
import { FactoryError, invalid } from "./ThreadLedger.ts";

const path = "/api/factory/lineup";
const receipt = decode(
  "Check-In lineup",
  Schema.Struct({
    ok: Schema.Literal(true),
    lineup: FactoryRosterSettings,
    revision: Schema.Int,
  }),
);
type Change = (current: FactoryRosterSettings) => FactoryRosterSettings | string;

// Settings clients send a snapshot. Replay only the edit against a newer revision.
export function edit(base: FactoryRosterSettings, next: FactoryRosterSettings): Change {
  return (current) => {
    if (Equal.equals(base, current)) return next;
    function merge(before: readonly string[], after: readonly string[], latest: readonly string[]) {
      if (Equal.equals(before, after)) return latest;
      const kept = after.filter((key) => !before.includes(key) || latest.includes(key));
      return [...kept, ...latest.filter((key) => !before.includes(key) && !kept.includes(key))];
    }
    const size = next.size === base.size ? current.size : next.size;
    const locked = merge(base.locked, next.locked, current.locked);
    if (locked.length > size) return "The lineup has changed and has no free slot.";
    return {
      size,
      locked,
      benched: merge(base.benched, next.benched, current.benched)
        .filter((key) => !locked.includes(key))
        .slice(-200),
      queuePinned: merge(base.queuePinned ?? [], next.queuePinned ?? [], current.queuePinned ?? [])
        .filter((key) => !locked.includes(key))
        .slice(0, 200),
      emptySlots: Math.max(
        0,
        Math.min(size - locked.length, current.emptySlots + next.emptySlots - base.emptySlots),
      ),
    };
  };
}

export const make = Effect.fn("FactoryLineup.make")(function* (
  io: Pick<SourceIO, "checkin">,
  getSettings: Effect.Effect<ServerSettings, ServerSettingsError>,
  mirror: (
    factoryRoster: FactoryRosterSettings,
  ) => Effect.Effect<ServerSettings, ServerSettingsError>,
) {
  const lock = yield* Semaphore.make(1);
  const [latest, invalidate] = yield* Effect.cachedInvalidateWithTTL(
    io.checkin("GET", path).pipe(
      Effect.flatMap(receipt),
      Effect.catchIf(
        (error) => error.status === 404,
        () => Effect.succeed(null),
      ),
    ),
    "5 seconds",
  );
  const resolve = Effect.fn("FactoryLineup.resolve")(function* (
    local: FactoryRosterSettings,
    change?: Change,
  ) {
    if (change) yield* invalidate;
    for (let retry = 0; ; retry++) {
      const remote = yield* latest.pipe(
        Effect.catchIf(
          (error) => !change && error.status === 503,
          () => Effect.succeed(null),
        ),
      );
      if (!remote && retry)
        return yield* new FactoryError({
          status: 503,
          message: "Could not confirm the latest lineup.",
        });
      const seed =
        remote?.revision === 0 &&
        !remote.lineup.locked.length &&
        !remote.lineup.queuePinned?.length &&
        (local.locked.length || local.queuePinned?.length);
      const current = seed || !remote ? local : remote.lineup;
      const lineup = change ? change(current) : current;
      if (typeof lineup === "string") return yield* invalid(lineup);
      if (!remote || (!seed && Equal.equals(remote.lineup, lineup))) return lineup;
      const saved = yield* io
        .checkin("PUT", path, { lineup, expected_revision: remote.revision })
        .pipe(
          Effect.flatMap(receipt),
          Effect.ensuring(invalidate),
          Effect.catchIf(
            (error) => retry < 3 && error.status === 409 && error.code === "revision_conflict",
            () => Effect.succeed(null),
          ),
        );
      if (saved) return saved.lineup;
    }
  });
  const update = Effect.fn("FactoryLineup.update")(function* (change: Change | undefined) {
    const local = (yield* getSettings).factoryRoster;
    const confirmed = yield* resolve(local, change);
    if (!Equal.equals(local, confirmed)) yield* mirror(confirmed);
    return confirmed;
  }, lock.withPermits(1));
  return { read: update(undefined), update, resolve, serialized: lock.withPermits(1) };
});
export type FactoryLineup = Effect.Success<ReturnType<typeof make>>;
