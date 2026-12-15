import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

import { parseTaskLinkHref, TASK_LINK_PROTOCOL } from "./appLinks.ts";
import { markdownLinkLabel } from "./markdownLinks.ts";
import { scanRawHtmlAnchors } from "./markdownHast.ts";

export { parseTaskLinkHref, TASK_LINK_PROTOCOL };

const bareId = /\b[a-z]{1,4}-[0-9a-f]{6,12}\b/;
const candidates = new RegExp(
  `${TASK_LINK_PROTOCOL}://(?:v1/)?([a-zA-Z0-9_-]{1,128})|${bareId.source}`,
  "g",
);
const prose = new RegExp(`(?:\\b[a-zA-Z][a-zA-Z0-9+.-]{0,31}:)?//[^\\s<>]+|${bareId.source}`, "g");
const parser = unified().use(remarkParse).use(remarkGfm);

/** A cheap subscription key. Markdown parsing decides which candidates are actually mentions. */
export function taskMentionIds(markdown: string): string[] {
  const ids = new Set<string>();
  for (const match of markdown.matchAll(candidates)) ids.add(match[1] ?? match[0]);
  return [...ids];
}

export function formatTaskLink(nodeId: string, label?: string): string {
  const id = nodeId.trim();
  const href = `${TASK_LINK_PROTOCOL}://${id}`;
  const text = markdownLinkLabel(label) || markdownLinkLabel(id) || "";
  return parseTaskLinkHref(href) === id ? `[${text}](${href})` : text;
}

// Collapse "Title (id)", "id (Title)" and their unparenthesized forms. Only consume whole labels.
function mentionRange(source: string, start: number, end: number, label: string) {
  const token = { start, end };
  if (start >= 2 && source.startsWith("**", start - 2) && source.startsWith("**", end)) {
    start -= 2;
    end += 2;
  }
  for (const text of [label, `**${label}**`]) {
    for (const [prefix, suffix] of [
      [`${text} (`, ")"],
      [`${text} `, ""],
    ] as const) {
      const left = start - prefix.length;
      if (
        left >= 0 &&
        source.startsWith(prefix, left) &&
        source.startsWith(suffix, end) &&
        (left === 0 || /[\s("“‘]/.test(source[left - 1]!))
      ) {
        return { start: left, end: end + suffix.length };
      }
    }
    for (const suffix of [` (${text})`, ` ${text}`]) {
      const right = end + suffix.length;
      if (
        source.startsWith(suffix, end) &&
        (right === source.length || /[\s.,!?:;)"”’]/.test(source[right]!))
      ) {
        return { start, end: right };
      }
    }
  }
  return token;
}

export function hydrateTaskMentions(
  markdown: string,
  resolveTask: (id: string) => { readonly label: string } | undefined,
): string {
  if (!markdown.includes(`${TASK_LINK_PROTOCOL}://`) && !bareId.test(markdown)) return markdown;
  // Use source ranges so unrelated formatting, escapes, indentation and line endings survive.
  const bom = markdown.startsWith("\uFEFF") ? "\uFEFF" : "";
  const source = markdown.slice(bom.length);
  let result = bom;
  let cursor = 0;
  function replace(id: string, start: number, end: number, explicit = false) {
    const label = resolveTask(id)?.label.trim();
    if (!label) return;
    if (!explicit) ({ start, end } = mentionRange(source, start, end, label));
    if (start < cursor) return;
    result += source.slice(cursor, start);
    // A preceding exclamation mark would change the new link into an image.
    if (result.endsWith("!") && /(?:^|[^\\])(?:\\\\)*!$/.test(result))
      result = result.slice(0, -1) + "\\!";
    result += formatTaskLink(id, label);
    cursor = end;
  }

  try {
    const tree = parser.parse(source);
    const { insideAnchor } = scanRawHtmlAnchors("html")(tree);
    const visit = (node: Nodes) => {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined || insideAnchor(node)) return;
      switch (node.type) {
        case "link": {
          const id = parseTaskLinkHref(node.url);
          if (id) replace(id, start, end, true);
          return;
        }
        case "linkReference":
        case "imageReference":
          return;
        case "inlineCode":
          if (bareId.exec(node.value)?.[0] === node.value) replace(node.value, start, end);
          return;
        case "text":
          for (const match of source.slice(start, end).matchAll(prose)) {
            if (match[0].includes("//")) continue;
            const offset = start + match.index;
            replace(match[0], offset, offset + match[0].length);
          }
          return;
        default:
          if ("children" in node) node.children.forEach(visit);
      }
    };
    visit(tree);
  } catch (error) {
    // GFM can exceed the stack on deeply nested Markdown.
    if (!(error instanceof RangeError)) throw error;
    return markdown;
  }
  return cursor === 0 ? markdown : result + source.slice(cursor);
}
