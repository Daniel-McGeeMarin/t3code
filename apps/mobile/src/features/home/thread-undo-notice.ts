import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { useSyncExternalStore } from "react";

export interface ThreadUndoClaim {
  readonly isCurrent: () => boolean;
  readonly finish: () => void;
}

export interface CheckInPrompt {
  readonly landmark: string;
  readonly markDone: () => Promise<void>;
}

type UndoNotice = {
  readonly prompts?: readonly CheckInPrompt[];
  readonly action: "Settled" | "Snoozed" | "Unpinned";
  readonly count?: number;
  readonly sequence?: number;
  readonly claim: ThreadUndoClaim;
  readonly undo: () => Promise<void>;
};

let notice: UndoNotice | null = null;
let latestPublishedSequence = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function readThreadUndoNotice() {
  return notice;
}

export function dismissThreadUndoNotice() {
  const previous = notice;
  notice = null;
  clearTimeout(expiry);
  previous?.claim.finish();
  notify();
}

ThreadUndo.subscribe(() => {
  if (notice !== null && !notice.claim.isCurrent()) dismissThreadUndoNotice();
});

export function answerCheckInPrompt(prompt: CheckInPrompt, complete: boolean) {
  if (!notice || notice.prompts?.[0] !== prompt || !notice.claim.isCurrent()) return;
  const prompts = notice.prompts.slice(1);
  notice = { ...notice, prompts };
  clearTimeout(expiry);
  expiry = setTimeout(dismissThreadUndoNotice, prompts.length ? 12_000 : 5_000);
  notify();
  if (complete) void prompt.markDone();
}

export function showThreadUndoNotice(options: UndoNotice) {
  const sequence = options.sequence ?? ThreadUndo.nextSequence();
  if (!options.claim.isCurrent() || sequence < latestPublishedSequence) {
    options.claim.finish();
    return;
  }
  latestPublishedSequence = sequence;
  dismissThreadUndoNotice();
  notice = {
    ...options,
    sequence,
    undo: async () => {
      if (notice?.claim !== options.claim || !options.claim.isCurrent()) return;
      dismissThreadUndoNotice();
      await options.undo();
    },
  };
  notify();
  expiry = setTimeout(dismissThreadUndoNotice, options.prompts?.length ? 12_000 : 5_000);
}

export function useThreadUndoNotice() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, readThreadUndoNotice);
}
