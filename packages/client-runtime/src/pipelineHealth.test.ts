import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FactoryOpsStrip, type PipelineHealth } from "@t3tools/contracts/factory";
import { describe, expect, it } from "vite-plus/test";

import {
  dismissPipelineNotice,
  pipelineChecksDown,
  selectPipelineNotice,
} from "./pipelineHealth.ts";
import type { FocusServer } from "./state/focus.ts";

const studio = EnvironmentId.make("studio");
const lab = EnvironmentId.make("lab");
const fresh = { status: "fresh", asOf: "2026-12-16T14:20:00Z" } as const;
const problem = (key: string, since: string, severity: "warn" | "critical" = "warn") => ({
  key,
  title: key,
  severity,
  summary: "",
  detail: "",
  actionUrl: null,
  since,
});
const health = (
  updatedAt: string,
  items: PipelineHealth["items"],
  stale = false,
): PipelineHealth => ({
  ok: items.length === 0,
  stale,
  degradedCount: items.length,
  updatedAt,
  items,
});
const server = (pipelineHealth?: PipelineHealth, environmentId = studio): FocusServer => {
  const board: FactoryOpsStrip = {
    environmentId,
    updatedAt: fresh.asOf,
    incidents: [],
    needsYou: [],
    activeSlots: { items: [], used: 0, cap: 4 },
    sources: {
      pager: fresh,
      checkin: fresh,
      threads: fresh,
      workflows: fresh,
      handoffs: fresh,
      outgoing: fresh,
    },
    ...(pipelineHealth ? { pipelineHealth } : {}),
  };
  return { environmentId, status: "live", board };
};

describe("pipeline health notice", () => {
  const unreadable = problem("pipeline_health_malformed", "2026-12-16T14:00:00Z");

  it("hides healthy and missing reports and surfaces degraded checks", () => {
    expect(selectPipelineNotice([server()], {})).toBeNull();
    expect(selectPipelineNotice([server(health("2026-12-16T14:20:00Z", []))], {})).toBeNull();
    expect(selectPipelineNotice([{ ...server(), board: null, status: "offline" }], {})).toBeNull();
    const degraded = health("2026-12-16T14:20:00Z", [problem("queue", "2026-12-16T14:02:00Z")]);
    expect(pipelineChecksDown(degraded)).toBe(false);
    for (const warning of [
      degraded,
      { ...degraded, items: [], ok: true },
      { ...degraded, items: [], degradedCount: 0 },
      { ...degraded, ok: true, degradedCount: 0 },
    ]) {
      const notice = selectPipelineNotice([server(warning)], {});
      expect(notice?.kind).toBe("degraded");
      expect(
        selectPipelineNotice([server(warning)], dismissPipelineNotice({}, notice!)),
      ).toBeNull();
    }
    expect(pipelineChecksDown({ ...degraded, stale: true })).toBe(true);
    expect(pipelineChecksDown(health("2026-12-16T14:20:00Z", [unreadable]))).toBe(true);
  });

  it("reports an unreachable Factory independently of the pipeline report", () => {
    const source = server();
    const disconnected = {
      ...source,
      board: {
        ...source.board!,
        factoryHealth: {
          connected: false,
          unlaunchableCount: 0,
          runningCount: 0,
          queuedCount: 0,
          escalatedCount: 0,
          shippedCount: 0,
          doomLoopWarnings: 0,
          longAutoWarnings: 0,
          lanes: [],
          items: [
            {
              key: "factory_unavailable",
              severity: "critical" as const,
              title: "Unavailable",
              summary: "Missing graph",
            },
          ],
        },
      },
    };
    const notice = selectPipelineNotice([disconnected], {});
    expect(notice).toMatchObject({ kind: "factory_unreachable", detail: "Missing graph" });
    expect(selectPipelineNotice([disconnected], dismissPipelineNotice({}, notice!))).toBeNull();
    expect(selectPipelineNotice([{ ...disconnected, status: "unauthorized" }], {})).toBeNull();
    expect(selectPipelineNotice([{ ...disconnected, environmentId: lab }], {})).toBeNull();
  });

  it("stays hidden through later reports of the same problems and when one clears", () => {
    const queue = problem("queue", "2026-12-16T14:02:00Z");
    const shown = selectPipelineNotice(
      [server(health("2026-12-16T14:02:00Z", [unreadable, queue]))],
      {},
    );
    expect(shown?.kind).toBe("unreadable");
    expect(shown?.health?.items).toEqual([unreadable, queue]);
    const hidden = dismissPipelineNotice({}, shown!);
    // The checker writes a new report every run. Nothing about the problems changed.
    expect(
      selectPipelineNotice([server(health("2026-12-16T14:04:00Z", [unreadable, queue]))], hidden),
    ).toBeNull();
    expect(
      selectPipelineNotice([server(health("2026-12-16T14:06:00Z", [unreadable]))], hidden),
    ).toBeNull();
  });

  it("shows again for a new problem, a worse one, a returning one and a silent checker", () => {
    const hidden = dismissPipelineNotice(
      {},
      selectPipelineNotice([server(health("2026-12-16T14:02:00Z", [unreadable]))], {})!,
    );
    const shows = (next: PipelineHealth) =>
      selectPipelineNotice([server(next)], hidden)?.health === next;
    expect(
      shows(
        health("2026-12-16T14:04:00Z", [unreadable, problem("nightly", "2026-12-16T14:04:00Z")]),
      ),
    ).toBe(true);
    expect(shows(health("2026-12-16T14:04:00Z", [{ ...unreadable, severity: "critical" }]))).toBe(
      true,
    );
    expect(
      shows(
        health("2026-12-16T15:00:00Z", [
          problem("pipeline_health_malformed", "2026-12-16T15:00:00Z"),
        ]),
      ),
    ).toBe(true);
    expect(shows(health("2026-12-16T14:02:00Z", [unreadable], true))).toBe(true);
  });

  it("hides a silent checker once, and one server's hide leaves another server's warning", () => {
    const silent = health("2026-12-16T13:00:00Z", [], true);
    expect(selectPipelineNotice([server(silent)], {})?.kind).toBe("stale");
    const hidden = dismissPipelineNotice({}, selectPipelineNotice([server(silent)], {})!);
    expect(selectPipelineNotice([server(silent)], hidden)).toBeNull();
    expect(selectPipelineNotice([server(silent), server(silent, lab)], hidden)?.environmentId).toBe(
      lab,
    );
  });

  it("keeps each server's hide when another server is hidden after it", () => {
    const queue = problem("queue", "2026-12-16T14:02:00Z");
    const servers = [
      server(health("2026-12-16T14:02:00Z", [queue], true)),
      server(health("2026-12-16T14:02:00Z", [queue], true), lab),
    ];
    const first = selectPipelineNotice(servers, {})!;
    expect(first.environmentId).toBe(studio);
    const afterStudio = dismissPipelineNotice({}, first);
    const second = selectPipelineNotice(servers, afterStudio)!;
    expect(second.environmentId).toBe(lab);
    const afterBoth = dismissPipelineNotice(afterStudio, second);
    expect(afterBoth).toEqual({ studio: first.ids, lab: second.ids });
    expect(selectPipelineNotice(servers, afterBoth)).toBeNull();
    // Hiding the first server again, for a new problem, leaves the second hidden.
    const worse = [
      server(health("2026-12-16T14:04:00Z", [{ ...queue, severity: "critical" as const }], true)),
      servers[1]!,
    ];
    const third = selectPipelineNotice(worse, afterBoth)!;
    expect(third.environmentId).toBe(studio);
    expect(selectPipelineNotice(worse, dismissPipelineNotice(afterBoth, third))).toBeNull();
  });

  it("reads a server id that names an object method as nothing hidden", () => {
    const odd = EnvironmentId.make("constructor");
    const silent = health("2026-12-16T13:00:00Z", [], true);
    expect(selectPipelineNotice([server(silent, odd)], {})?.environmentId).toBe(odd);
  });
});
