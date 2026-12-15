/** Schemes the browser engine loads itself; every other scheme names an app the OS opens. */
const BROWSER_PROTOCOLS = [
  "about:",
  "blob:",
  "chrome:",
  "data:",
  "devtools:",
  "file:",
  "filesystem:",
  "http:",
  "https:",
  "javascript:",
  "view-source:",
];

const browserProtocols: ReadonlySet<string> = new Set(BROWSER_PROTOCOLS);

export const TASK_LINK_PROTOCOL = "t3-task";

// Graph actions address one literal node ID, never a path, query, or encoded URL.
export function parseTaskLinkHref(href: string): string | null {
  return /^t3-task:\/\/(?:v1\/)?([a-zA-Z0-9_-]{1,128})$/.exec(href.trim())?.[1] ?? null;
}

/** The normalized URL when it is an app link, such as `obsidian:` or `mailto:`, otherwise null. */
export function appLinkUrl(rawUrl: string): string | null {
  const url = URL.parse(rawUrl);
  if (url?.protocol === `${TASK_LINK_PROTOCOL}:` && !parseTaskLinkHref(rawUrl)) return null;
  return url === null || browserProtocols.has(url.protocol) ? null : url.href;
}
