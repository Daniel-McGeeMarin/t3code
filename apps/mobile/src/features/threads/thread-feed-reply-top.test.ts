import { describe, expect, it } from "vite-plus/test";

import { latestReplyRowId, resolveReplyTopJump } from "./thread-feed-reply-top";

const message = (id: string, role: "user" | "assistant") => ({
  type: "message" as const,
  id,
  message: { role },
});

describe("latestReplyRowId", () => {
  it("picks the assistant's last message, past any work rows after it", () => {
    expect(
      latestReplyRowId([
        message("ask", "user"),
        message("progress", "assistant"),
        { type: "run-fold", id: "fold" },
        message("answer", "assistant"),
        { type: "run-fold", id: "trailing" },
      ]),
    ).toBe("answer");
  });

  it("offers nothing once the user has sent the next message", () => {
    expect(
      latestReplyRowId([
        message("ask", "user"),
        message("answer", "assistant"),
        message("follow-up", "user"),
        { type: "pending-fold", id: "pending" },
      ]),
    ).toBeNull();
    expect(latestReplyRowId([])).toBeNull();
  });
});

describe("resolveReplyTopJump", () => {
  const base = { rowId: "answer", scrollOffset: 5_000, topInset: 100, insetIsNative: false };

  it("stays out of the way while the reply's start is on screen", () => {
    // A short reply at the end of the feed: its top is inside the viewport.
    expect(resolveReplyTopJump({ ...base, rowTop: 5_400 })).toBeNull();
    // Flush under the bar, where a jump lands it.
    expect(resolveReplyTopJump({ ...base, rowTop: 5_112 })).toBeNull();
    // A line of slack: a start that is barely clipped is not worth a control.
    expect(resolveReplyTopJump({ ...base, rowTop: 5_080 })).toBeNull();
  });

  it("offers the jump once the start is scrolled above the reading area", () => {
    // At the bottom of a long reply, or anywhere below its first lines.
    expect(resolveReplyTopJump({ ...base, rowTop: 1_200 })).toEqual({
      rowId: "answer",
      viewOffset: 112,
    });
    // A native content inset already clears the bar, so only the gap is added.
    expect(resolveReplyTopJump({ ...base, rowTop: 1_200, insetIsNative: true })).toEqual({
      rowId: "answer",
      viewOffset: 12,
    });
  });

  it("offers nothing without a placed reply", () => {
    expect(resolveReplyTopJump({ ...base, rowId: null, rowTop: 1_200 })).toBeNull();
    expect(resolveReplyTopJump({ ...base, rowTop: undefined })).toBeNull();
    expect(resolveReplyTopJump({ ...base, rowTop: Number.NaN })).toBeNull();
  });
});
