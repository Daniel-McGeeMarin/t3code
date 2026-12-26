import type { FactoryTaskSearchMatch } from "@t3tools/contracts/factory";
import {
  findSearchTokenRanges,
  foldSearchQuery,
  matchSearchFields,
  rankSearchItems,
  scoreSearchTerms,
  SEARCH_RECENCY_HALF_LIFE_MS,
  searchHintTokens,
  type SearchRange,
  type WeightedSearchField,
} from "./paletteSearch.ts";

export interface FactorySearchHint {
  readonly field: string;
  readonly label: string;
  readonly text: string;
  readonly ranges: ReadonlyArray<SearchRange>;
}

export interface FactoryTaskSearchResult {
  readonly score: number;
  readonly quality: number;
  readonly wholeWords: boolean;
  readonly strong: boolean;
  readonly ranges: ReadonlyArray<SearchRange>;
  readonly explain?: () => FactorySearchHint | undefined;
  readonly use: number;
}

// Snapshots, graph nodes and history rows carry different subsets of the same fields.
type TaskFields = Partial<
  Record<
    | "landmark"
    | "description"
    | "brief"
    | "project"
    | "repo"
    | "threadTitle"
    | "threadId"
    | "incidentKey"
    | "mergedSha"
    | "deliveryIntentId"
    | "humanQuestion"
    | "humanRecommended"
    | "lane"
    | "state"
    | "status"
    | "triageState"
    | "doneOutcome"
    | "deliveryStage"
    | "autonomy"
    | "priority"
    | "kind"
    | "owner"
    | "acceptance"
    | "reportSummary"
    | "starterPrompt"
    | "contextPacket"
    | "sleepReason"
    | "inactiveReason"
    | "updatedAt"
    | "doneAt",
    string | null
  >
> & {
  readonly title: string;
  readonly gate?: { readonly question: string } | null;
  readonly origin?: { readonly prUrl?: string; readonly incidentKey?: string } | null;
  readonly turns?: ReadonlyArray<{
    readonly turnSeq: number;
    readonly role: string;
    readonly brief?: string | null;
  }>;
};
type Task = TaskFields & { readonly id: string };
type Field = WeightedSearchField & { readonly field: string; readonly label: string };

const aliases = new Map([
  ["waiting_human", "Needs you"],
  ["waiting_release", "Waiting on release"],
  ["merged", "Shipped"],
  ["auto", "Autonomous"],
  ["done", "Completed"],
]);

const cache = new WeakMap<TaskFields, ReadonlyArray<Field>>();

function taskFields(task: TaskFields, id: string): ReadonlyArray<Field> {
  const cached = cache.get(task);
  if (cached) return cached;
  const name = task.landmark?.trim() || task.title;
  const fields: Field[] = [
    { field: "displayName", label: "Title", value: name, weight: 1, midWord: true },
  ];
  const add = (
    field: string,
    label: string,
    text: string | null | undefined,
    weight: number,
    flags: Pick<WeightedSearchField, "context" | "keyword" | "midWord" | "minTokenLength"> = {
      midWord: true,
    },
  ) => {
    if (!text) return;
    const value = text
      .replace(/\*\*|`+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (value) fields.push({ field, label, value, weight, ...flags });
  };
  const description = task.description || task.brief;
  if (name !== task.title) add("title", "Title", task.title, 0.95);
  add("id", "Task ID", id, 0.95);
  add("incidentKey", "Incident", task.incidentKey, 0.95);
  add("mergedSha", "Commit", task.mergedSha, 0.95, { keyword: true, minTokenLength: 7 });
  add("deliveryIntentId", "Delivery", task.deliveryIntentId, 0.95);
  add("threadId", "Thread ID", task.threadId, 0.95);
  add("origin.prUrl", "Pull request", task.origin?.prUrl, 0.95);
  add("origin.incidentKey", "Incident", task.origin?.incidentKey, 0.95);
  const numbers = new Set<string>();
  for (const text of [task.origin?.prUrl, task.title, description, task.reportSummary]) {
    if (!text) continue;
    for (const match of text.matchAll(
      /(?:\/pulls?\/|\b(?:pr|pull(?: request)?)\s*#?|#)(\d+)\b/gi,
    )) {
      numbers.add(match[1]!);
    }
  }
  for (const number of numbers) {
    add("pr", "Pull request", `PR #${number}`, 0.95, { keyword: true });
    add("pr", "Pull request", `Pull ${number}`, 0.95, { keyword: true });
  }
  if (task.threadTitle !== name && task.threadTitle !== task.title)
    add("threadTitle", "Chat", task.threadTitle, 0.82);
  add("humanQuestion", "Question", task.humanQuestion, 0.78);
  add("humanRecommended", "Recommendation", task.humanRecommended, 0.78);
  add("gate.question", "Question", task.gate?.question, 0.78);
  add("project", "Cluster", task.project || task.repo, 0.68, { context: true });
  const metadata = (field: string, label: string, value: string | null | undefined) => {
    if (!value) return;
    const weight = field === "lane" ? 0.65 : 0.62;
    add(field, label, value, weight, { keyword: true });
    if (field !== "owner") add(field, label, aliases.get(value), weight, { keyword: true });
  };
  metadata("lane", "Lane", task.lane);
  metadata("state", "State", task.state);
  if (task.status !== task.state) metadata("status", "Status", task.status);
  if (task.triageState === "parked") metadata("triageState", "Status", task.triageState);
  metadata("doneOutcome", "Outcome", task.doneOutcome);
  metadata("deliveryStage", "Delivery", task.deliveryStage);
  metadata("autonomy", "Autonomy", task.autonomy);
  metadata("priority", "Priority", task.priority);
  metadata("kind", "Kind", task.kind);
  metadata("owner", "Owner", task.owner);
  add("description", "Brief", description, 0.64);
  add("acceptance", "Acceptance", task.acceptance, 0.6);
  add("reportSummary", "Report", task.reportSummary, 0.6);
  if (task.starterPrompt !== description)
    add("starterPrompt", "Starter prompt", task.starterPrompt, 0.58);
  add("contextPacket", "Context", task.contextPacket, 0.55);
  add("sleepReason", "Sleep reason", task.sleepReason, 0.58);
  add("inactiveReason", "Inactive reason", task.inactiveReason, 0.58);
  for (const turn of task.turns ?? []) {
    add(
      "turns",
      `Turn #${turn.turnSeq}`,
      [turn.role, turn.brief].filter(Boolean).join(" · "),
      0.58,
    );
  }
  cache.set(task, fields);
  return fields;
}

function snippet(
  { field, label, value }: Field,
  ranges: ReadonlyArray<SearchRange>,
): FactorySearchHint {
  const first = ranges[0]!;
  let start = Math.max(0, Math.min(first.start - 64, value.length - 160));
  let end = Math.min(value.length, Math.max(start + 160, first.end));
  if (start > 0) {
    const space = value.indexOf(" ", start);
    if (space >= start && space < first.start) start = space + 1;
    if (/[\uDC00-\uDFFF]/.test(value[start]!)) start--;
  }
  if (end < value.length) {
    const space = value.lastIndexOf(" ", end);
    if (space >= first.end) end = space;
    if (/[\uDC00-\uDFFF]/.test(value[end]!)) end++;
  }
  const prefix = start ? "…" : "";
  const offset = prefix.length - start;
  return {
    field,
    label,
    text: prefix + value.slice(start, end) + (end < value.length ? "…" : ""),
    ranges: ranges
      .filter((range) => range.start >= start && range.end <= end)
      .map((range) => ({ start: range.start + offset, end: range.end + offset })),
  };
}

function explain(
  query: string,
  fields: ReadonlyArray<Field>,
  options?: { readonly typos?: boolean },
) {
  // Prefer one field that explains the whole query, then the strongest part of a cross-field hit.
  const bestFor = (queries: ReadonlyArray<string>) => {
    let best: { field: Field; score: number; ranges: ReadonlyArray<SearchRange> } | undefined;
    for (const field of fields.slice(1)) {
      for (const part of queries) {
        const match = matchSearchFields(part, [field], options);
        if (match?.primaryRanges.length && (!best || match.quality > best.score))
          best = { field, score: match.quality, ranges: match.primaryRanges };
      }
    }
    return best && snippet(best.field, best.ranges);
  };
  return bestFor([query]) ?? bestFor(searchHintTokens(query));
}

function recency(now: number, at: number) {
  return 2 ** (-Math.max(0, now - at) / SEARCH_RECENCY_HALF_LIFE_MS);
}

function scoreTask(
  normalizedQuery: string,
  task: TaskFields,
  id: string,
  now: number,
  options?: { readonly typos?: boolean },
): FactoryTaskSearchResult | null {
  const fields = taskFields(task, id);
  const match = matchSearchFields(normalizedQuery, fields, options);
  if (!match) return null;
  const use = Date.parse(task.doneAt ?? task.updatedAt ?? "") || 0;
  const done = task.status === "done" || task.state === "done" || !!task.doneAt;
  return {
    score: match.quality * (1 + 0.16 * recency(now, use) + (done ? 0 : 0.06)),
    quality: match.quality,
    wholeWords: match.wholeWords,
    strong: match.strong,
    ranges: match.primaryRanges,
    use,
    ...(match.primaryRanges.length
      ? {}
      : { explain: () => explain(normalizedQuery, fields, options) }),
  };
}

export function scoreFactoryTask(
  normalizedQuery: string,
  task: Task,
  now: number,
  options?: { readonly typos?: boolean },
): FactoryTaskSearchResult | null {
  return scoreTask(normalizedQuery, task, task.id, now, options);
}

export function rankFactoryTasks<T extends Task>(
  tasks: ReadonlyArray<T>,
  query: string,
  now: number,
) {
  const normalized = foldSearchQuery(query);
  return rankSearchItems(tasks, (task, options) =>
    scoreFactoryTask(normalized, task, now, options),
  );
}

export function matchesFactoryTaskQuery(
  task: Task,
  query: string,
  serverMatchIds?: ReadonlySet<string>,
): boolean {
  if (serverMatchIds?.has(task.id)) return true;
  const normalized = foldSearchQuery(query);
  return (
    !normalized ||
    matchSearchFields(normalized, taskFields(task, task.id), { typos: true }) !== null
  );
}

function serverHint(match: FactoryTaskSearchMatch, query: string): FactorySearchHint {
  const ranges = findSearchTokenRanges(match.snippet, query);
  return {
    field: match.field ?? match.source,
    label:
      match.label ??
      (match.source === "user" ? "You" : match.source === "assistant" ? "Assistant" : "Ledger"),
    text: match.snippet,
    ranges: ranges.length
      ? ranges
      : (scoreSearchTerms(foldSearchQuery(query), [match.snippet])?.ranges ?? []),
  };
}

function contentScore(match: FactoryTaskSearchMatch, task: Task, now: number) {
  const source = match.source === "user" ? 1.35 : match.source === "ledger" ? 1.15 : 1;
  const at = Date.parse(match.messageCreatedAt ?? task.doneAt ?? task.updatedAt ?? "") || 0;
  return source * (1 + Math.log2(1 + (match.hits ?? 1))) * (1 + 0.1 * recency(now, at));
}

export function splitFactoryTaskSearchResults<T extends Task>(
  tasks: ReadonlyArray<T>,
  query: string,
  serverMatches: Readonly<Record<string, FactoryTaskSearchMatch>> | undefined,
  now: number,
) {
  const direct = new Set<string>();
  const serverHit = (id: string) =>
    serverMatches && Object.hasOwn(serverMatches, id) ? serverMatches[id] : undefined;
  const directMatches = rankFactoryTasks(tasks, query, now).map(({ item, match }) => {
    direct.add(item.id);
    const serverMatch = serverHit(item.id);
    // The server ranks the whole graph but only needs snippets for the requested page.
    return {
      item,
      ranges: match.ranges,
      serverMatch,
      get hint() {
        if (match.ranges.length) return undefined;
        return match.explain?.() ?? (serverMatch && serverHint(serverMatch, query));
      },
    };
  });
  const contentMatches = tasks
    .flatMap((item) => {
      const serverMatch = serverHit(item.id);
      if (direct.has(item.id) || !serverMatch) return [];
      return [
        {
          item,
          serverMatch,
          ranges: [] as readonly SearchRange[],
          get hint() {
            return serverHint(serverMatch, query);
          },
          score: contentScore(serverMatch, item, now),
        },
      ];
    })
    .sort(
      (a, b) =>
        (b.serverMatch.quality ?? 1) - (a.serverMatch.quality ?? 1) ||
        b.score - a.score ||
        (b.serverMatch.messageCreatedAt ?? "").localeCompare(a.serverMatch.messageCreatedAt ?? ""),
    );
  return { directMatches, contentMatches };
}

export function rankLineupHistory<T extends TaskFields & { readonly nodeId: string }>(
  rows: ReadonlyArray<T>,
  query: string,
  now: number,
) {
  const normalized = foldSearchQuery(query);
  if (!normalized) return unfiltered(rows);
  return rankSearchItems(rows, (row, options) =>
    scoreTask(normalized, row, row.nodeId, now, options),
  ).map(({ item, match }) => ({ item, ranges: match.ranges, hint: match.explain?.() }));
}

function unfiltered<T>(items: ReadonlyArray<T>) {
  return items.map((item) => ({ item, ranges: [] as readonly SearchRange[], hint: undefined }));
}

export function rankFactoryClusters<T extends { readonly name: string }>(
  clusters: ReadonlyArray<T>,
  query: string,
) {
  const normalized = foldSearchQuery(query);
  if (!normalized) return unfiltered(clusters);
  return rankSearchItems(clusters, (item, options) =>
    scoreSearchTerms(normalized, [item.name], options),
  ).map(({ item, match }) => ({ item, ranges: match.ranges }));
}

export function rankTaskPickerItems<T extends Task>(
  tasks: ReadonlyArray<T>,
  query: string,
  now: number,
) {
  if (!foldSearchQuery(query)) return unfiltered(tasks);
  return rankFactoryTasks(tasks, query, now).map(({ item, match }) => ({
    item,
    ranges: match.ranges,
    hint: match.explain?.(),
  }));
}
