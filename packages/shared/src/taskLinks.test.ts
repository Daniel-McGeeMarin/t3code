import { describe, expect, it } from "vite-plus/test";
import {
  formatTaskLink,
  hydrateTaskMentions,
  parseTaskLinkHref,
  taskMentionIds,
} from "./taskLinks.ts";

const id = "tk-a1b2c3d4";
const href = "t3-task://tk-a1b2c3d4";
const pill = "[Open queue](t3-task://tk-a1b2c3d4)";
const hydrate = (markdown: string) =>
  hydrateTaskMentions(markdown, (key) => (key === id ? { label: "Open queue" } : undefined));

describe("task links", () => {
  it("reads literal graph node IDs, including versioned links", () => {
    expect(parseTaskLinkHref(href)).toBe(id);
    expect(parseTaskLinkHref(" t3-task://v1/Task_2 ")).toBe("Task_2");
    expect(formatTaskLink(id)).toBe("[tk-a1b2c3d4](t3-task://tk-a1b2c3d4)");
    for (const value of [
      "",
      "t3-thread://v1/item",
      "https://example.com",
      "t3-task://",
      "t3-task:// ",
      "t3-task://v1/",
      "t3-task://v2/test",
      "t3-task://two words",
      "t3-task://a%20b",
      "t3-task://a?b",
      "t3-task://a#b",
      "t3-task://a/b",
      "t3-task://" + "a".repeat(129),
    ])
      expect(parseTaskLinkHref(value), value).toBeNull();
  });

  it("escapes literal labels and never injects a destination from an invalid ID", () => {
    const label = "  [test]   *queue* `v1`\n_ & <x> | \\ ";
    const formatted = formatTaskLink(id, label);
    expect(formatted).toBe(
      "[\\[test\\] \\*queue\\* \\`v1\\` \\_ \\& \\<x> \\| \\\\](t3-task://tk-a1b2c3d4)",
    );
    expect(hydrateTaskMentions(id, () => ({ label }))).toBe(formatted);
    expect(hydrateTaskMentions(formatted, () => ({ label }))).toBe(formatted);
    expect(formatTaskLink("x)[link](y", "safe")).toBe("safe");
  });

  it("relabels links and autolinks, leaving unresolved links intact", () => {
    const source = "[**Old**](t3-task://v1/tk-a1b2c3d4) <t3-task://tk-a1b2c3d4>";
    expect(hydrate(source)).toBe(pill + " " + pill);
    const unresolved = "[Label](t3-task://other) <t3-task://other>";
    expect(hydrate(unresolved)).toBe(unresolved);
    expect(taskMentionIds(source + " " + unresolved)).toEqual([id, "other"]);
  });

  it("hydrates only exact known IDs in prose and single-token code spans", () => {
    expect(hydrate("See tk-a1b2c3d4, `tk-a1b2c3d4` and **`tk-a1b2c3d4`**.")).toBe(
      "See " + pill + ", " + pill + " and **" + pill + "**.",
    );
    const unknown = "tk-a1b2c3d5 `tk-a1b2c3d5` xtk-a1b2c3d4 tk-a1b2c3d4x TK-a1b2c3d4";
    expect(hydrate(unknown)).toBe(unknown);
    const extremes = "a-abc123 wxyz-012345abcdef";
    expect(taskMentionIds(extremes + " abcde-abc123 a-12345 a-012345abcdef0")).toEqual(
      extremes.split(" "),
    );
    expect(hydrateTaskMentions(extremes, () => ({ label: "Title" }))).toBe(
      "[Title](t3-task://a-abc123) [Title](t3-task://wxyz-012345abcdef)",
    );
  });

  it("preserves code blocks, links, autolinks, URLs, images, and references byte for byte", () => {
    const protectedText = [
      "```js",
      id,
      "<t3-task://tk-a1b2c3d4>",
      "```",
      "~~~",
      "[Old](t3-task://tk-a1b2c3d4)",
      "~~~",
      "",
      "    tk-a1b2c3d4",
      "",
      "`run tk-a1b2c3d4` ```<t3-task://tk-a1b2c3d4>```",
      "[**tk-a1b2c3d4**](https://example.com/path(tk-a1b2c3d4))",
      "[`tk-a1b2c3d4`](other) ![tk-a1b2c3d4](image.png)",
      "<https://example.com/tk-a1b2c3d4> https://example.com?q=tk-a1b2c3d4",
      "https://example.com/tk-a1b2c3d4 custom://host/tk-a1b2c3d4 //example.com/tk-a1b2c3d4",
      '<a href="other">tk-a1b2c3d4 `tk-a1b2c3d4`</a>',
      "[tk-a1b2c3d4][ref]",
      "",
      "[ref]: /tk-a1b2c3d4",
      "",
    ].join("\r\n");
    expect(hydrate(protectedText + "\r\n" + id)).toBe(protectedText + "\r\n" + pill);
    expect(hydrate("~~~\n" + id)).toBe("~~~\n" + id);
  });

  it("collapses adjacent exact titles without swallowing neighboring words", () => {
    for (const text of [
      "Open queue (tk-a1b2c3d4)",
      "**Open queue** (`tk-a1b2c3d4`)",
      "`tk-a1b2c3d4` (Open queue)",
      "**`tk-a1b2c3d4`** (Open queue)",
      "Open queue tk-a1b2c3d4",
      "tk-a1b2c3d4 Open queue",
    ])
      expect(hydrate(text), text).toBe(pill);
    const url = "https://example.com/Queue";
    expect(hydrateTaskMentions(url + " " + id, () => ({ label: "Queue" }))).toBe(
      url + " " + formatTaskLink(id, "Queue"),
    );
    expect(hydrate("ReOpen queue tk-a1b2c3d4")).toBe("ReOpen queue " + pill);
    expect(hydrate("tk-a1b2c3d4 Open queues")).toBe(pill + " Open queues");
  });
});
