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

export const decode = <A, I>(source: string, schema: Schema.Codec<A, I>) => {
  const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(schema));
  return (text: string) =>
    parse(text).pipe(Effect.mapError((error) => unavailable(source, 502, error)));
};

// The installed tools own URL discovery and credentials. Use their authenticated
// clients for the two resources without structured CLI flags. Bodies stay off argv.
const request = `import json,runpy,shutil,sys,urllib.error,urllib.request
try:
    if sys.argv[1]=="hub":
        hub=runpy.run_path(shutil.which("hub"))
        print(json.dumps(hub["hub_api"]("POST","/api/v1/checkin/todos",json.load(sys.stdin),timeout=5)))
    else:
        ops=runpy.run_path(shutil.which("gcb-ops"))
        url,token=ops["_resolve_incident_api"]()
        headers={"Accept":"application/json","Content-Type":"application/json"}
        if token: headers["Authorization"]="Bearer "+token
        req=urllib.request.Request(url+"/v1/"+sys.argv[2],data=sys.stdin.buffer.read() or None,headers=headers)
        with urllib.request.urlopen(req,timeout=5) as res: print(res.read().decode())
except urllib.error.HTTPError as ex:
    sys.exit(77 if ex.code in (401,403) else 1)`;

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
      return yield* unavailable(command, unauthorized ? 401 : 503);
    }
    return result.stdout;
  });
  return {
    hub: (...args: string[]) => run("hub", [...args, "--json"]),
    createTodo: (body: object) => run("python3", ["-I", "-c", request, "hub"], encodeJson(body)),
    pager: (path: string, body?: object) =>
      run("python3", ["-I", "-c", request, "pager", path], body ? encodeJson(body) : ""),
  };
});
export type SourceIO = Effect.Success<typeof make>;
