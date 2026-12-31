import type { FocusServer } from "@t3tools/client-runtime/state/focus";
import {
  isFactoryIncidentServer,
  readIncidentFeed,
  type IncidentFeedEntry,
} from "@t3tools/client-runtime/state/incident-command";
import type { UnifiedIncidentFeed } from "@t3tools/contracts/factory";
import * as Option from "effect/Option";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { focusEnvironment } from "./focus";

export type IncidentFeed = IncidentFeedEntry;

export interface IncidentFeeds {
  readonly feeds: readonly IncidentFeed[];
  readonly loading: boolean;
  /** A Factory answered without a feed: it predates unified incidents, or the read failed. */
  readonly unavailable: boolean;
}

const EMPTY_FEEDS: IncidentFeeds = { feeds: [], loading: false, unavailable: false };

function incidentFeedsAtom(
  label: string,
  query: (server: FocusServer) => Atom.Atom<AsyncResult.AsyncResult<UnifiedIncidentFeed, unknown>>,
  allowBoardSeed: boolean,
) {
  return Atom.make((get): IncidentFeeds => {
    const feeds: IncidentFeed[] = [];
    let loading = false;
    let unavailable = false;
    for (const server of get(focusEnvironment.servers)) {
      if (!isFactoryIncidentServer(server)) continue;
      const read = readIncidentFeed(server, get(query(server)), { allowBoardSeed });
      if (read === "loading") loading = true;
      else if (read === "unavailable" || read === "unsupported") unavailable = true;
      else feeds.push(read);
    }
    // A poll toggles its waiting flag twice. Only a new answer re-renders the page.
    const previous = Option.getOrNull(get.self<IncidentFeeds>());
    return previous &&
      previous.loading === loading &&
      previous.unavailable === unavailable &&
      previous.feeds.length === feeds.length &&
      previous.feeds.every(
        (entry, i) =>
          entry.environmentId === feeds[i]?.environmentId &&
          entry.status === feeds[i]?.status &&
          entry.feed === feeds[i]?.feed,
      )
      ? previous
      : { feeds, loading, unavailable };
  }).pipe(Atom.withLabel(label));
}

export const recentIncidentFeedsAtom = incidentFeedsAtom(
  "web-incident-feeds",
  (server) => focusEnvironment.incidents({ environmentId: server.environmentId }),
  true,
);

const incidentLookupAtom = Atom.family((incidentId: string) =>
  incidentFeedsAtom(
    "web-incident-lookup",
    (server) => focusEnvironment.incident({ environmentId: server.environmentId, incidentId }),
    false,
  ),
);
const noLookupAtom = Atom.make(EMPTY_FEEDS);

/** Resolves an id the recent feed does not list, such as a chat folded into an older incident. */
export const incidentLookupFeedsAtom = (incidentId: string | null) =>
  incidentId === null ? noLookupAtom : incidentLookupAtom(incidentId);
