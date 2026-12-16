import { EnvironmentId, type FactoryOpsStrip, type PipelineHealth } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { dismissPipelineNotice, selectPipelineNotice } from "./pipelineHealth.ts";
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
  it("shows nothing for a healthy or unreported pipeline", () => {
    expect(selectPipelineNotice([server()], {})).toBeNull();
    expect(selectPipelineNotice([server(health("2026-12-16T14:20:00Z", []))], {})).toBeNull();
    expect(selectPipelineNotice([{ ...server(), board: null, status: "offline" }], {})).toBeNull();
  });

  it("stays hidden through later reports of the same problems and when one clears", () => {
    const review = problem("review", "2026-12-16T14:00:00Z", "critical");
    const queue = problem("queue", "2026-12-16T14:02:00Z");
    const shown = selectPipelineNotice(
      [server(health("2026-12-16T14:02:00Z", [review, queue]))],
      {},
    );
    expect(shown?.health.items).toEqual([review, queue]);
    const hidden = dismissPipelineNotice({}, shown!);
    // The checker writes a new report every run. Nothing about the problems changed.
    expect(
      selectPipelineNotice([server(health("2026-12-16T14:04:00Z", [review, queue]))], hidden),
    ).toBeNull();
    expect(
      selectPipelineNotice([server(health("2026-12-16T14:06:00Z", [review]))], hidden),
    ).toBeNull();
  });

  it("shows again for a new problem, a worse one, a returning one and a silent checker", () => {
    const queue = problem("queue", "2026-12-16T14:02:00Z");
    const hidden = dismissPipelineNotice(
      {},
      selectPipelineNotice([server(health("2026-12-16T14:02:00Z", [queue]))], {})!,
    );
    const shows = (next: PipelineHealth) =>
      selectPipelineNotice([server(next)], hidden)?.health === next;
    expect(
      shows(health("2026-12-16T14:04:00Z", [queue, problem("nightly", "2026-12-16T14:04:00Z")])),
    ).toBe(true);
    expect(shows(health("2026-12-16T14:04:00Z", [{ ...queue, severity: "critical" }]))).toBe(true);
    expect(shows(health("2026-12-16T15:00:00Z", [problem("queue", "2026-12-16T15:00:00Z")]))).toBe(
      true,
    );
    expect(shows(health("2026-12-16T14:02:00Z", [queue], true))).toBe(true);
  });

  it("hides a silent checker once, and one server's hide leaves another server's warning", () => {
    const silent = health("2026-12-16T13:00:00Z", [], true);
    const hidden = dismissPipelineNotice({}, selectPipelineNotice([server(silent)], {})!);
    expect(selectPipelineNotice([server(silent)], hidden)).toBeNull();
    expect(selectPipelineNotice([server(silent), server(silent, lab)], hidden)?.environmentId).toBe(
      lab,
    );
  });

  it("keeps each server's hide when another server is hidden after it", () => {
    const queue = problem("queue", "2026-12-16T14:02:00Z");
    const servers = [
      server(health("2026-12-16T14:02:00Z", [queue])),
      server(health("2026-12-16T14:02:00Z", [queue]), lab),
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
      server(health("2026-12-16T14:04:00Z", [{ ...queue, severity: "critical" as const }])),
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
