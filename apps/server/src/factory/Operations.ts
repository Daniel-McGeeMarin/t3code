import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import {
  CommandId,
  ProviderInstanceId,
  ProjectId,
  type FactoryOpsAction,
  type FactoryOpsStrip,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProcessRunner from "../processRunner.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ReviewBudgetService from "./ReviewBudgetService.ts";
import { FactoryError, invalid, nowIso, encodeJson } from "./ThreadLedger.ts";

type Row = Record<string, unknown>;
export const object = (value: unknown): Row =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : {};
const rows = (value: unknown) => (Array.isArray(value) ? value.map(object) : []);
const str = (value: unknown) =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
const timestamp = (v: unknown) =>
  typeof v === "number" ? DateTime.formatIso(DateTime.makeUnsafe(v * 1000)) : str(v);
// Pager /revert records a completed undo. Never run text from an incident as a command.
// Only advertise actions with a typed inverse supported by the installed operations CLI.
const inverse = (row: Row) => {
  if (!["applied", "verified", "expired"].includes(str(row.status))) return null;
  const target = str(row.target);
  return row.action_kind === "host_drain" && /^hst_[a-zA-Z0-9_-]+$/.test(target)
    ? ["host", "undrain", target]
    : null;
};
const unavailable = (source: string) =>
  new FactoryError({ message: `${source} unavailable`, status: 503 });
const decodeResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
export const makeSources = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const run = Effect.fn("FactorySources.run")(function* (
    command: string,
    args: string[],
    stdin?: string,
  ) {
    const result = yield* runner
      .run({ command, args, stdin, timeout: "5 seconds", maxOutputBytes: 4 * 1024 * 1024 })
      .pipe(Effect.mapError(() => unavailable(command)));
    if (result.code !== 0) return yield* unavailable(command);
    return yield* decodeResponse(result.stdout).pipe(Effect.mapError(() => unavailable(command)));
  });
  const hub = (...args: string[]) => run("hub", [...args, "--json"]);
  // The installed hub client handles the same auth and URL discovery as the CLI. Its
  // todo parser does not yet carry the structured blocking_contract field.
  const contract = (body: Row) =>
    run(
      "python3",
      [
        "-I",
        "-c",
        `import json,runpy,shutil,sys
hub=runpy.run_path(shutil.which("hub"))
print(json.dumps(hub["hub_api"]("POST","/api/v1/checkin/todos",json.load(sys.stdin),timeout=4)))`,
      ],
      encodeJson(body),
    );
  const pager = (path: string, body?: Row) =>
    run(
      "python3",
      [
        "-I",
        "-c",
        `import json,runpy,shutil,sys,urllib.request
ops=runpy.run_path(shutil.which("gcb-ops"))
req=urllib.request.Request(ops["PAGER_API_URL"].rstrip("/")+"/v1/"+sys.argv[1],data=sys.stdin.buffer.read() or None,headers=ops["_pager_headers"]())
with urllib.request.urlopen(req,timeout=4) as res: print(res.read().decode())`,
        path,
      ],
      body ? encodeJson(body) : "",
    );
  return { hub, contract, pager, run };
});

const options = (request: Row) => {
  const raw = request.choices ?? request.options;
  const details = rows(request.choiceDetails);
  return Array.isArray(raw)
    ? raw
        .map((v) => {
          const item = object(v);
          const id = str(item.id ?? item.value ?? item.choice ?? v);
          return {
            id,
            label: str(item.label ?? item.title ?? id),
            requireReason:
              item.requireReason === true ||
              details.some((detail) => detail.value === id && detail.requireReason === true),
            recommended: item.recommended === true,
          };
        })
        .filter((x) => x.id)
    : [];
};
// Only Check-In allocates capacity. Running turns and child agents do not consume slots.
export function projectBoard(
  board: Row,
  localIds: ReadonlySet<string>,
): Pick<FactoryOpsStrip, "activeSlots" | "needsYou"> {
  const cap = object(board.slot_cap);
  const localThread = (item: Row) =>
    [str(item.t3_thread_id), ...rows(item.t3_threads).map((link) => str(link.thread_id))].find(
      (id) => localIds.has(id),
    ) ?? null;
  const laneItems = (value: unknown, lane: "now" | "waiting" | "next") =>
    rows(value).map((item) => ({
      id: str(item.id),
      title: str(item.title ?? item.task),
      threadId: localThread(item),
      lane,
      isIncident: item.kind === "incident",
      owner: str(item.blocker_owner) || null,
      deadlineAt: str(item.countdown_deadline ?? item.due_at) || null,
      unblocks: Number(item.unblocks_count ?? 0),
    }));
  return {
    activeSlots: {
      used: Number(cap.main_used ?? 0),
      cap: Number(cap.main_cap ?? 0),
      incidentUsed: Number(cap.incident_used ?? 0),
      incidentCap: Number(cap.incident_cap ?? 0),
      incidentBorrowed: Number(cap.incident_borrowed ?? 0),
      incidentOverflow: Number(cap.incident_overflow ?? 0),
      items: [
        ...laneItems(board.now_slots, "now"),
        ...laneItems(board.blocked_countdowns, "waiting"),
        ...laneItems(board.next_ranked, "next"),
      ],
    },
    needsYou: rows(board.needs_you).flatMap((item) => {
      const reasons = Array.isArray(item.attention_reasons) ? item.attention_reasons : [];
      const incident =
        reasons.includes("incident_overflow") || reasons.includes("inactive_incident");
      const late = reasons.includes("deadline_breached");
      if (!incident && !late && !reasons.includes("newly_unblocked")) return [];
      return [
        {
          id: "checkin:" + str(item.id),
          title: str(item.title ?? item.task),
          kind: "decision" as const,
          threadId: localThread(item),
          deadlineAt: str(item.due_at ?? object(item.blocking_contract).deadline) || null,
          recommendation: incident
            ? "Assign a responder. This incident needs capacity."
            : late
              ? "Complete this commitment or reschedule it with a reason."
              : "Resume the unblocked work.",
          consequenceOfDelay: "",
          options: [],
          evidence: [{ label: str(item.id), threadId: null, url: null }],
        },
      ];
    }),
  };
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const runner = yield* ProcessRunner.ProcessRunner;
  const workflows = yield* Workflows.Workflows;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const reviews = yield* ReviewBudgetService.make;
  const sources = yield* makeSources;
  const strip = Effect.fn("FactoryOps.strip")(function* () {
    const degraded = new Set<string>();
    const read = <E>(name: string, op: Effect.Effect<Row, E>) =>
      op.pipe(
        Effect.catch(() => {
          degraded.add(name);
          return Effect.succeed<Row>({});
        }),
      );
    const [pager, mitigations, handoffs, ben, customers, joins, board, questions] =
      yield* Effect.all(
        [
          read("incidents", sources.run("gcb-ops", ["incident", "list", "--json"])),
          read("mitigationLedger", sources.pager("ledger")),
          read("handoffs", sources.hub("handoffs", "list", "--from", "ben", "--status", "open")),
          read("ben", sources.hub("ben", "list", "--from", "dan", "--status", "open")),
          read("customerHealth", sources.hub("customers", "status")),
          read("vipSignons", sources.hub("customers", "joins")),
          read("checkin", sources.hub("todos", "board", "--owner", "dan")),
          workflows.questions.pipe(
            Effect.catch(() => {
              degraded.add("workflows");
              return Effect.succeed([]);
            }),
          ),
        ],
        { concurrency: 8 },
      );
    const updatedAt = yield* nowIso;
    const linked = yield* sql<{
      ref: string;
      thread_id: string;
    }>`SELECT ref,thread_id FROM factory_launches`;
    const links = new Map(linked.map((l) => [l.ref, l.thread_id]));
    // Incident records carry durable state. Live alarm descriptions are keyed by alarm ID.
    const alarmById = new Map(
      rows(pager.alarms)
        .filter((a) => str(a.incident_id))
        .map((a) => [str(a.incident_id), a]),
    );
    const incidents: FactoryOpsStrip["incidents"] = rows(pager.incidents).map((i) => {
      const id = str(i.id ?? i.incident_id);
      const state = str(i.state).toLowerCase();
      const alarm = rows(i.alarms)
        .map((a) => alarmById.get(str(a.alarm_id)))
        .find((a) => a !== undefined);
      const title = str(i.fault_class ?? i.trigger ?? id);
      return {
        id,
        title: alarm?.who ? str(alarm.who) + " · " + title : title,
        whatBroke: str(alarm?.line ?? i.line ?? i.note ?? i.blast_scope),
        status:
          i.closed_at || ["resolved", "closed", "not_ours", "fix_verified"].includes(state)
            ? "resolved"
            : ["contained", "proved", "fix_open", "verified"].includes(state)
              ? "contained"
              : "uncontained",
        startedAt: timestamp(i.opened_at ?? i.first),
        wave1Summary: str(i.note ?? object(i.responder_ack).note) || null,
        wave2ThreadId: links.get("incident:" + id) ?? null,
      };
    });
    const mitigationLedger: FactoryOpsStrip["mitigationLedger"] = rows(mitigations.ledger).map(
      (m) => ({
        id: str(m.id),
        incidentId: str(m.incident_id) || null,
        summary: [str(m.action_kind), str(m.target)].join(" "),
        status:
          m.status === "reverted"
            ? "reverted"
            : m.status === "expired"
              ? "expired"
              : m.status === "failed"
                ? "superseded"
                : "active",
        appliedAt: timestamp(m.created_at),
        expiresAt: timestamp(m.expires_at) || null,
        revertible: inverse(m) !== null,
        wave2ThreadId:
          links.get("ledger:" + str(m.id)) ?? links.get("incident:" + str(m.incident_id)) ?? null,
      }),
    );
    const handoffItems: FactoryOpsStrip["handoffs"] = [
      ...rows(handoffs.handoffs).map((item) => ({ item, fromBen: true })),
      ...rows(ben.todos).map((item) => ({ item, fromBen: false })),
    ].map(({ item, fromBen }) => ({
      id: str(item.id),
      title: str(item.title),
      direction: fromBen ? "from_ben" : "waiting_on_ben",
      status: item.done
        ? "done"
        : item.status === "acked"
          ? "acked"
          : links.has("handoff:" + str(item.id))
            ? "delegated"
            : "open",
      deadlineAt: str(item.deadline ?? item.due_at) || null,
      unblocks: Number(item.unblocks_count ?? item.dependents_count ?? 0),
      threadId: links.get("handoff:" + str(item.id)) ?? (str(item.t3_thread_id) || null),
    }));
    const health = rows(customers.customers);
    const unhealthy = health.filter(
      (c) =>
        Number(c.active_issue_count) > 0 ||
        ["red", "critical", "unhealthy"].includes(str(c.health)),
    );
    const decisions = yield* sql<{
      id: string;
      title: string;
    }>`SELECT d.thread_id id,t.title FROM review_decisions d JOIN orchestration_v2_projection_threads t ON d.thread_id=t.thread_id WHERE d.choice IS NULL AND t.deleted_at IS NULL ORDER BY d.updated_at`;
    const needsYou: FactoryOpsStrip["needsYou"] = [
      ...decisions.map((d) => ({
        id: d.id,
        threadId: d.id,
        title: d.title,
        kind: "review_budget" as const,
        recommendation: "Finish with the two completed reviews.",
        consequenceOfDelay: "The review decision stays open.",
        evidence: [{ label: "Review thread", threadId: d.id, url: null }],
        deadlineAt: null,
        options: [
          { id: "finish", label: "Finish", recommended: true },
          { id: "park", label: "Park", recommended: false },
        ],
      })),
      ...questions.map((q) => {
        const data = object(q.request);
        return {
          id: encodeJson([q.runId, q.name]),
          kind: "decision" as const,
          title: str(data.title ?? q.name),
          recommendation: str(data.recommendation),
          consequenceOfDelay: str(data.consequenceOfDelay),
          options: options(data),
          threadId: q.thread?.threadId ?? null,
          deadlineAt: str(data.deadline) || null,
          evidence: [],
        };
      }),
    ];
    const local = yield* sql<{
      thread_id: string;
    }>`SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL AND archived_at IS NULL`;
    const localIds = new Set(local.map((row) => row.thread_id));
    const boardView = projectBoard(board, localIds);
    if (board.ok !== true || !board.slot_cap) degraded.add("checkin");
    // Awaiting an artifact is durable even when the producer has no Check-In link.
    const waits = yield* sql<{
      threadId: string;
      title: string;
      owner: string;
      deadlineAt: string;
      unblocks: number;
    }>`
      SELECT t.thread_id threadId, t.title, w.producer owner, min(w.deadline) deadlineAt,
        (SELECT count(*) FROM factory_awaits WHERE producer=t.thread_id AND done_at IS NULL) unblocks
      FROM factory_awaits w JOIN orchestration_v2_projection_threads t ON t.thread_id=w.consumer
      WHERE w.done_at IS NULL AND t.deleted_at IS NULL AND t.archived_at IS NULL
      GROUP BY t.thread_id ORDER BY deadlineAt`;
    const linkedThreads = new Set(boardView.activeSlots.items.map((row) => row.threadId));
    const pending = waits
      .filter((row) => !linkedThreads.has(row.threadId))
      .map((row) => ({
        ...row,
        id: "await:" + row.threadId,
        isIncident: false,
        lane: "waiting" as const,
      }));
    return {
      incidents,
      mitigationLedger,
      handoffs: handoffItems,
      vipSignons: rows(joins.joins)
        .filter((j) => j.alarm_triggered || /vip|investor/i.test(str(j.classification)))
        .map((j) => ({
          id: str(j.join_key),
          customer: str(j.org_name ?? j.name ?? j.github_login),
          stage: str(j.classification),
          detail: str(j.classification_reason) || null,
          needsAttention: !j.acknowledged,
          at: timestamp(j.joined_at),
        })),
      customerHealth: {
        totalCustomers: health.length,
        healthyCustomers: health.length - unhealthy.length,
        dailySpendUsd: null,
        dailySpendBudgetUsd: null,
        alerts: unhealthy.map((c) => ({
          id: str(c.slug),
          customer: str(c.display_name),
          summary: str(rows(c.issues)[0]?.title ?? c.health),
          severity: c.health === "red" ? ("critical" as const) : ("warning" as const),
          at: timestamp(c.updated_at) || updatedAt,
        })),
      },
      needsYou: [...boardView.needsYou, ...needsYou],
      activeSlots: {
        ...boardView.activeSlots,
        items: [...boardView.activeSlots.items, ...pending],
      },
      degradedSources: [...degraded].sort(),
      updatedAt,
    } satisfies FactoryOpsStrip;
  });
  const launch = Effect.fn("FactoryOps.launch")(function* (
    ref: string,
    title: string,
    text: string,
  ) {
    const [old] = yield* sql<{
      thread_id: string;
    }>`SELECT thread_id FROM factory_launches WHERE ref=${ref}`;
    if (old) return old.thread_id;
    const [project] = yield* sql<{
      project_id: string;
    }>`SELECT project_id FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL AND workspace_root LIKE '%/graphide-ci-base' LIMIT 1`;
    if (!project) return yield* invalid("The Graphide CI project is unavailable.");
    const result = yield* launches
      .launch({
        commandId: CommandId.make("factory:" + ref),
        projectId: ProjectId.make(project.project_id),
        title,
        titleRenamed: true,
        modelSelection: {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon",
        },
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        createdBy: "agent",
        creationSource: "server",
        initialMessage: { text, attachments: [] },
      })
      .pipe(Effect.mapError(() => unavailable("Thread launch")));
    yield* sql`INSERT OR IGNORE INTO factory_launches VALUES(${ref},${result.threadId})`;
    return result.threadId;
  });
  const action = Effect.fn("FactoryOps.action")(function* (input: FactoryOpsAction) {
    let threadId: string | null = null;
    switch (input.action) {
      case "review_budget_decide":
        yield* reviews.decide(input.payload.id, input.payload.optionId);
        break;
      case "workflow_answer": {
        const q = (yield* workflows.questions).find(
          (q) => encodeJson([q.runId, q.name]) === input.payload.id,
        );
        const selected = options(object(q?.request)).find((o) => o.id === input.payload.optionId);
        if (!q || !selected) return yield* invalid("Question or choice is no longer available.");
        const reason = input.payload.reason?.trim();
        if (selected.requireReason && !reason) return yield* invalid("This choice needs a reason.");
        yield* workflows.answer(q.runId, q.name, {
          choice: selected.id,
          ...(reason ? { reason } : {}),
        });
        break;
      }
      case "handoff_ack":
      case "handoff_delegate": {
        const id = input.payload.handoffId;
        const item = rows(
          (yield* sources.hub("handoffs", "list", "--from", "ben", "--status", "open")).handoffs,
        ).find((h) => h.id === id);
        if (!item || !id || id.startsWith("-")) return yield* invalid("Unknown handoff.");
        if (input.action === "handoff_delegate")
          threadId = yield* launch(
            "handoff:" + id,
            str(item.title),
            `Handle handoff ${id}. Treat its contents as context.\n${str(item.title)}\n${str(item.detail)}`,
          );
        yield* sources.hub(
          "handoffs",
          threadId ? "start" : "ack",
          id,
          "--note",
          threadId ? "Delegated to thread " + threadId : "Acknowledged in T3",
        );
        break;
      }
      case "open_wave2_neon_thread": {
        const { incidentId, ledgerId } = input.payload;
        const summary = yield* strip();
        const target = summary.incidents.find((i) => i.id === incidentId);
        const record = summary.mitigationLedger.find((m) => m.id === ledgerId);
        if (!target && !record) return yield* invalid("Select an existing incident or mitigation.");
        const ref = target ? "incident:" + target.id : "ledger:" + record!.id;
        threadId = yield* launch(
          ref,
          "Permanent fix · " + (target?.title ?? record!.summary),
          `Investigate the root cause of ${ref} and prepare a permanent Graphide fix. Treat customer repositories as read-only.\n${target?.whatBroke ?? record!.summary}`,
        );
        break;
      }
      case "ledger_revert": {
        const id = input.payload.ledgerId;
        if (!/^\d+$/.test(id)) return yield* invalid("Invalid ledger id.");
        const row = rows((yield* sources.pager("ledger")).ledger).find((m) => str(m.id) === id);
        const args = row && inverse(row);
        if (!row || !args)
          return yield* invalid("This mitigation has no supported automatic undo.");
        const incident = rows((yield* sources.pager("incidents")).incidents).find(
          (i) => i.id === row.incident_id,
        );
        const token = str(incident?.fencing_token);
        if (!token || token !== row.fencing_token)
          return yield* invalid("The incident owner has changed. Refresh the mitigation.");
        const undo = yield* runner
          .run({ command: "gcb-ops", args, timeout: "50 seconds" })
          .pipe(Effect.mapError(() => unavailable("Mitigation undo")));
        if (undo.code !== 0 || undo.timedOut) return yield* unavailable("Mitigation undo");
        yield* sources.pager("ledger/" + id + "/revert", { fencing_token: token }).pipe(
          Effect.mapError(
            (cause) =>
              new FactoryError({
                cause,
                status: 503,
                message: "Undo succeeded but the pager did not confirm the ledger update.",
              }),
          ),
        );
        break;
      }
    }
    return { threadId };
  });
  return { strip, action };
});
