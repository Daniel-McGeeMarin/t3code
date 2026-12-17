import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as ProcessRunner from "../processRunner.ts";
import { encodeJson, FactoryError } from "./ThreadLedger.ts";

export const unavailable = (source: string, status = 503, cause?: unknown) =>
  new FactoryError({ message: `${source} unavailable`, status, cause });

// The pager's freshness contract permits three minutes of lag and five
// seconds of clock skew. A successful response can still be an old snapshot.
export function isCurrent(at: string, sampled: string | null) {
  const age = sampled === null ? NaN : Date.parse(at) - Date.parse(sampled);
  return age >= -5_000 && age <= 180_000;
}

const decodeConflictPayload = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      code: Schema.optional(Schema.String),
      error: Schema.optional(Schema.String),
    }),
  ),
);

export const decode = <A, I>(source: string, schema: Schema.Codec<A, I>) => {
  const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(schema));
  return (text: string) =>
    parse(text).pipe(Effect.mapError((error) => unavailable(source, 502, error)));
};

// The installed tools own URL discovery and credentials. Use their authenticated
// clients for resources without structured CLI flags. Bodies stay off argv.
const request = `import contextlib,gzip,json,runpy,shutil,sys,urllib.error,urllib.request
try:
    if sys.argv[1]=="hub":
        hub=runpy.run_path(shutil.which("hub"))
        method,path=sys.argv[2:4]
        print(json.dumps(hub["hub_api"](method,"/api/v1/checkin/"+(path[5:] if path.startswith("/api/") else "todos"+path),None if method=="GET" else json.load(sys.stdin),timeout=5)))
    else:
        ops=runpy.run_path(shutil.which("gcb-ops"))
        url,token=ops["_resolve_incident_api"]()
        headers={"Accept":"application/json","Content-Type":"application/json"}
        if token: headers["Authorization"]="Bearer "+token
        req=urllib.request.Request(url+"/v1/"+sys.argv[2],data=sys.stdin.buffer.read() or None,headers=headers)
        with urllib.request.urlopen(req,timeout=5) as res: print(res.read().decode())
except urllib.error.HTTPError as ex:
    if ex.code in (400, 404, 409):
        with contextlib.suppress(ValueError, OSError, EOFError):
            raw=ex.read()
            body=json.loads(gzip.decompress(raw) if ex.headers.get("Content-Encoding")=="gzip" else raw)
            if isinstance(body,dict):
                print(json.dumps({"code": body.get("code") if isinstance(body.get("code"),str) else "", "error": body.get("error") if isinstance(body.get("error"),str) else ""}))
    sys.exit({400:64,401:77,403:77,404:66,409:75}.get(ex.code,1))`;

const boardIdentity = decode(
  "Check-In board",
  Schema.Struct({ ok: Schema.Literal(true), owner: Schema.NonEmptyString }),
);

export const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const run = Effect.fn("FocusSources.run")(function* (
    command: string,
    args: ReadonlyArray<string>,
    stdin?: string,
  ) {
    const result = yield* runner
      .run({ command, args, stdin, timeout: "7 seconds", maxOutputBytes: 4 * 1024 * 1024 })
      .pipe(Effect.mapError((error) => unavailable(command, 503, error)));
    if (
      result.code !== 0 ||
      result.timedOut ||
      result.stdoutTruncated ||
      result.stdoutInvalidUtf8
    ) {
      const unauthorized =
        result.code === 77 || /\b(?:401|403|unauthorized|forbidden)\b/i.test(result.stderr);
      if (args[3] === "hub" || args[3] === "pager") {
        const label = args[3] === "hub" ? "Check-In" : "Pager";
        const raw = result.stdout.trim();
        const parsed = decodeConflictPayload(raw);
        const code = parsed._tag === "Some" ? (parsed.value.code ?? "") : raw;
        const detail = parsed._tag === "Some" ? (parsed.value.error ?? "").trim() : "";
        if (result.code === 64)
          return yield* new FactoryError({
            status: 400,
            message: detail
              ? `${label} rejected the request: ${detail}`
              : `${label} rejected the requested change.`,
          });
        if (result.code === 66)
          return yield* new FactoryError({
            status: 404,
            message: detail
              ? `${label}: ${detail}`
              : `${label} could not find this item or action.`,
          });
        if (result.code === 75) {
          const message =
            code === "revision_conflict"
              ? "This task was updated elsewhere and refreshed to the latest version. Try again."
              : detail
                ? `${label} conflict: ${detail}`
                : `${label} reported a conflict. Refresh and try again.`;
          return yield* new FactoryError({
            status: 409,
            code,
            message,
          });
        }
      }
      return yield* unavailable(command, unauthorized ? 401 : 503);
    }
    return result.stdout;
  });
  const checkin = (
    method: "GET" | "PUT",
    path: "/api/factory/lineup" | "/api/dag/board?summary=1",
    body?: object,
  ) => run("python3", ["-I", "-c", request, "hub", method, path], body ? encodeJson(body) : "");
  const todo = (method: "GET" | "POST" | "PATCH", path: string, body?: object) =>
    run("python3", ["-I", "-c", request, "hub", method, path], body ? encodeJson(body) : "");
  const hub = (...args: string[]) => run("hub", [...args, "--json"]);
  const [board, clearBoard] = yield* Effect.cachedInvalidateWithTTL(
    checkin("GET", "/api/dag/board?summary=1"),
    "30 seconds",
  );
  const primaryOwner = board.pipe(
    Effect.flatMap(boardIdentity),
    Effect.map((b) => b.owner),
  );
  return {
    todo,
    checkin,
    hub,
    board,
    clearBoard,
    primaryOwner,
    createTodo: (body: object) => todo("POST", "", body),
    pager: (path: string, body?: object) =>
      run("python3", ["-I", "-c", request, "pager", path], body ? encodeJson(body) : ""),
  };
});
export type SourceIO = Effect.Success<typeof make>;
