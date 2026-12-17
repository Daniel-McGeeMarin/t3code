import { resolveSymlinkTarget } from "@t3tools/shared/symlink";
import * as Effect from "effect/Effect";
import { acquireServiceSelectionLock } from "./cloud/serviceSelectionLock.ts";

// Lock the target so a linked settings file and its direct path share one writer.
// The selection lock publishes a unique owner atomically and reclaims dead processes.
export const withSettingsFileLock = Effect.fn("SettingsFile.withLock")(function* <
  A,
  E,
  R,
  LockError,
>(settingsPath: string, onError: (cause: unknown) => LockError, use: Effect.Effect<A, E, R>) {
  const target = yield* resolveSymlinkTarget(settingsPath).pipe(Effect.mapError(onError));
  return yield* Effect.acquireUseRelease(
    Effect.tryPromise({ try: () => acquireServiceSelectionLock(target), catch: onError }),
    () => use,
    (release) => Effect.try({ try: release, catch: onError }).pipe(Effect.ignore({ log: true })),
  );
});
