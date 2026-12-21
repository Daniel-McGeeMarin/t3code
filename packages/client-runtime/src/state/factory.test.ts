import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Story from "../../testkit/story/Story.ts";
import { requestFocus } from "./factory.ts";

it.effect("signs Focus at each relay origin and surfaces the second 401", () => {
  const { CURRENT_ORIGIN, RENEWED_ORIGIN } = Story.HttpAuth;
  const box = Story.HttpAuth.host("focus-relay", {
    httpBaseUrl: CURRENT_ORIGIN,
    aliasOrigins: [RENEWED_ORIGIN],
    dpopEnabled: true,
  });
  return Story.make({
    name: "focus-relay-origin-rotation",
    initialCloudAccount: { accountId: "account-1" },
    hosts: [box],
  })(
    Story.Relay.linkHost(box, { httpBaseUrl: CURRENT_ORIGIN }),
    Story.Client.registerRelay(box),
    Story.Client.awaitConnected(box),
    Story.do("rotate the relay origin when the first credential is rejected", (state) =>
      Effect.gen(function* () {
        const host = state.host(box);
        const path = "/api/factory/ops-strip";
        host.setHttpHandler(path, () =>
          Effect.sync(() => {
            state.relay.linkHost(host, { httpBaseUrl: RENEWED_ORIGIN });
            return Response.json({ error: "Sign in" }, { status: 401 });
          }),
        );
        const error = yield* state
          .registry()
          .run(box.environmentId, requestFocus("ops-strip", Schema.String))
          .pipe(Effect.provide(state.runtimeContext()), Effect.flip);
        expect(error).toMatchObject({ _tag: "FocusRequestError", status: 401 });
        const requests = host.httpRequests.filter((request) => request.pathname === path);
        expect(requests.map((request) => request.url)).toEqual([
          CURRENT_ORIGIN + path,
          RENEWED_ORIGIN + path,
        ]);
        const proofs = state.dpopSigner.proofs.filter(
          (proof) => new URL(proof.url).pathname === path,
        );
        expect(proofs.map((proof) => proof.url)).toEqual(requests.map((request) => request.url));
        const headers = requests.map((request) => request.headers.dpop);
        expect(headers).toEqual([expect.any(String), expect.any(String)]);
        expect(headers[0]).not.toBe(headers[1]);
      }),
    ),
  );
});
