import { describe, expect, it } from "vite-plus/test";

import {
  computeDesiredActivityState,
  isNonSubmitClearInputType,
  parseRoutePath,
} from "./activityTelemetry";

describe("activityTelemetry", () => {
  it("transitions waiting to away after 180s idle while thread is running", () => {
    const base = 1_000_000;
    expect(
      computeDesiredActivityState({
        windowActive: true,
        now: base + 15_000,
        lastInputAt: base,
        lastComposeAt: 0,
        lastReviewAt: 0,
        threadStatus: "running",
      }),
    ).toBe("waiting");

    expect(
      computeDesiredActivityState({
        windowActive: true,
        now: base + 185_000,
        lastInputAt: base,
        lastComposeAt: 0,
        lastReviewAt: 0,
        threadStatus: "running",
      }),
    ).toBe("away");
  });

  it("does not treat delete or undo clears as prompt submission", () => {
    expect(isNonSubmitClearInputType("deleteContentBackward")).toBe(true);
    expect(isNonSubmitClearInputType("deleteByCut")).toBe(true);
    expect(isNonSubmitClearInputType("historyUndo")).toBe(true);
    expect(isNonSubmitClearInputType("insertText")).toBe(false);
    expect(isNonSubmitClearInputType(undefined)).toBe(false);
  });

  it("parses direct, threads, and linked routes", () => {
    expect(
      parseRoutePath(
        "/local/2fdb4159-7b02-4cab-9cdd-0743a21635f3",
        "monolith / fix bug",
      ),
    ).toEqual({
      thread_id: "2fdb4159-7b02-4cab-9cdd-0743a21635f3",
      environment_id: "local",
      project: "monolith",
      title: "fix bug",
    });

    expect(
      parseRoutePath(
        "/linked/via/remote-env/2fdb4159-7b02-4cab-9cdd-0743a21635f3",
        "dstack / analyze",
      ),
    ).toEqual({
      thread_id: "2fdb4159-7b02-4cab-9cdd-0743a21635f3",
      environment_id: "remote-env",
      project: "dstack",
      title: "analyze",
    });
  });
});
