import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EmergencyThreadDisplay } from "@t3tools/client-runtime/state/factory-board";
import {
  filterSearchableThreads,
  groupProjectIdsByEnvironment,
  leadFor,
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type EnvironmentThreadSearchMatch,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  canLeadThreadList,
  type ThreadListMessageMatches,
} from "@t3tools/client-runtime/state/thread-list";
import {
  foldSearchQuery,
  rankMessageMatches,
  scoreThreadSearch,
  type ThreadSearchSubject,
} from "@t3tools/shared/paletteSearch";
import * as Atom from "effect/reactivity/Atom";
import { useMemo, useState } from "react";

import { scopedProjectKey } from "../../lib/scopedEntities";
import { useThreadSearch } from "../../state/queries";
import { emergencyThreadDisplaysAtom } from "./useEmergencyThreadTitle";

const NO_MATCHES: ReadonlyMap<string, EnvironmentThreadSearchMatch & { readonly leads: boolean }> =
  new Map();
const noEmergencies = Atom.make<ReadonlyMap<string, EmergencyThreadDisplay>>(new Map());

interface EmergencySearchRow {
  readonly key: string;
  readonly stored: ThreadSearchSubject;
  readonly live: ThreadSearchSubject;
}

/**
 * The emergency chats only their live title or agent role finds, best first. A chat its stored
 * title already finds is left to the list's own ranking.
 */
function liveTitleMatches(
  rows: ReadonlyArray<EmergencySearchRow>,
  query: string,
  now: number,
): ReadonlyArray<string> {
  const folded = foldSearchQuery(query);
  if (folded.length === 0) return [];
  return rows
    .flatMap(({ key, stored, live }) => {
      const match = scoreThreadSearch(folded, live, now, { picks: false });
      if (match === null || match.contextOnly) return [];
      const listed = scoreThreadSearch(folded, stored, now, { picks: false });
      return listed === null || listed.contextOnly ? [{ key, score: match.score }] : [];
    })
    .sort((a, b) => b.score - a.score)
    .map(({ key }) => key);
}

/**
 * Shared thread-list search state: scopes multi-environment server search,
 * matches non-scratch project titles and environment labels, and returns
 * stable maps: `searchMatches` holds the settled message matches a row quotes, and `listMatches`
 * adds the emergency chats found by the live title their rows show, for `useThreadList`.
 */
export function useThreadListSearchMatches(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly environmentLabelsById: ReadonlyMap<EnvironmentId, string>;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly projectRefs: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }> | null;
  readonly query: string;
  readonly selectedThreadKey: string | null;
}) {
  const [now] = useState(() => Date.now());
  const [shownOrder, setShownOrder] = useState<ShownOrder | null>(null);
  const environmentLabelById =
    input.environmentLabelsById.size <= 1 ? undefined : input.environmentLabelsById;
  const projectTitleByKey = useMemo(
    () =>
      new Map(
        input.projects
          .filter((project) => !project.isScratch)
          .map(
            (project) =>
              [scopedProjectKey(project.environmentId, project.id), project.title] as const,
          ),
      ),
    [input.projects],
  );
  const environmentLabels =
    environmentLabelById === undefined
      ? undefined
      : Object.fromEntries(
          input.environmentIds.flatMap((environmentId) => {
            const label = environmentLabelById.get(environmentId);
            return label === undefined ? [] : [[environmentId, label]];
          }),
        );
  const search = useThreadSearch(input.environmentIds, input.query, {
    ...(input.projectRefs === null
      ? {}
      : { projectIdsByEnvironment: groupProjectIdsByEnvironment(input.projectRefs) }),
    ...(environmentLabels === undefined ? {} : { environmentLabels }),
  });
  const hasMatches = search.matches.length > 0;
  const subjectByKey = useMemo(
    () =>
      new Map(
        (hasMatches ? filterSearchableThreads(input.threads) : []).map((thread) => [
          threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
          threadSearchSubject(
            thread,
            projectTitleByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null,
            environmentLabelById?.get(thread.environmentId) ?? null,
          ),
        ]),
      ),
    [environmentLabelById, hasMatches, input.threads, projectTitleByKey],
  );
  const rankedKeys = useMemo(() => {
    if (search.matches.length === 0) return [];
    return rankMessageMatches(
      search.matches,
      (match) => subjectByKey.get(threadSearchMatchKey(match)),
      foldSearchQuery(search.query),
      now,
      { picks: false },
    ).map(threadSearchMatchKey);
  }, [now, search.matches, search.query, subjectByKey]);
  const matchByKey = useMemo(
    () => new Map(search.matches.map((match) => [threadSearchMatchKey(match), match])),
    [search.matches],
  );
  // A list shows every match, so nothing is cut; late ones go below once settled.
  const order = nextShownOrder(shownOrder, search.query, rankedKeys, Number.POSITIVE_INFINITY, {
    locked: search.isSettled,
    canLead: (key) =>
      canLeadThreadList({
        match: matchByKey.get(key),
        subject: subjectByKey.get(key),
        openThreadKey: input.selectedThreadKey,
        query: search.query,
        now,
      }),
  });
  if (order !== shownOrder) setShownOrder(order);
  const leadKey = leadFor(order, input.query);
  const searchMatches = useMemo(() => {
    if (order.keys.length === 0) return NO_MATCHES;
    return new Map(
      order.keys.flatMap((key) => {
        const match = matchByKey.get(key);
        return match ? [[key, { ...match, leads: key === leadKey }] as const] : [];
      }),
    );
  }, [leadKey, matchByKey, order]);
  const displays = useAtomValue(
    input.query.trim() === "" ? noEmergencies : emergencyThreadDisplaysAtom,
  );
  const emergencyRows = useMemo(
    () =>
      displays.size === 0
        ? []
        : filterSearchableThreads(input.threads).flatMap((thread): EmergencySearchRow[] => {
            const { environmentId, id: threadId } = thread;
            const display = displays.get(threadKey({ environmentId, threadId }));
            if (!display?.title) return [];
            const stored = threadSearchSubject(
              thread,
              projectTitleByKey.get(scopedProjectKey(environmentId, thread.projectId)) ?? null,
              environmentLabelById?.get(environmentId) ?? null,
            );
            return [
              {
                key: threadSearchMatchKey({ environmentId, threadId }),
                stored,
                live: { ...stored, title: `${display.roleLabel} · ${display.title}` },
              },
            ];
          }),
    [displays, environmentLabelById, input.threads, projectTitleByKey],
  );
  // Joined, so a board update that finds the same chats keeps the list's map.
  const liveKeys = useMemo(
    () => liveTitleMatches(emergencyRows, input.query, now).join("\n"),
    [emergencyRows, input.query, now],
  );
  const listMatches = useMemo((): ThreadListMessageMatches => {
    if (liveKeys === "") return searchMatches;
    const matches = new Map<string, { readonly leads: boolean }>();
    // A title match outranks a message match, so the best one takes the lead.
    for (const key of liveKeys.split("\n")) matches.set(key, { leads: matches.size === 0 });
    for (const key of searchMatches.keys()) {
      if (!matches.has(key)) matches.set(key, { leads: false });
    }
    return matches;
  }, [liveKeys, searchMatches]);
  return {
    search,
    searchMatches,
    listMatches,
    projectTitleByKey,
    environmentLabelById,
  };
}
