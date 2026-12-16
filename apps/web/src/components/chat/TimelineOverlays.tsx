import { T } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, PaperclipIcon } from "lucide-react";

import { Button } from "../ui/button";

export function WorkspaceFileDropOverlay() {
  return (
    <div
      className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-primary/[0.035]"
      data-chat-workspace-drop-overlay="true"
    >
      <div
        role="status"
        className="flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
      >
        <PaperclipIcon className="size-4 text-primary" aria-hidden="true" />
        <T>Drop files to attach</T>
      </div>
    </div>
  );
}

/**
 * Sits `bottom` pixels up, clear of the composer and its attached banners. Offers a 1-click
 * jump to the top of a long latest reply when its start is off-screen above, and a scroll-to-end
 * pill when scrolled away from the bottom.
 */
export function ScrollToEndButton(props: {
  readonly bottom: number;
  readonly summary: string | null;
  readonly showScrollToEnd?: boolean;
  readonly showJumpToReplyTop?: boolean;
  readonly onScrollToEnd: () => void;
  readonly onJumpToReplyTop?: () => void;
}) {
  const showEnd = props.showScrollToEnd ?? true;
  const showTop = Boolean(props.showJumpToReplyTop && props.onJumpToReplyTop);
  if (!showEnd && !showTop) return null;
  return (
    <div
      className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex items-center justify-center gap-1.5 py-1.5"
      style={{ bottom: props.bottom }}
    >
      {showTop ? (
        <Button
          data-scroll-to-reply-top="true"
          onPointerDown={(event) => event.preventDefault()}
          onClick={props.onJumpToReplyTop}
          className="pointer-events-auto"
          size="xs"
          variant="glass"
        >
          <ChevronUpIcon className="size-3.5" />
          <T>Top of reply</T>
        </Button>
      ) : null}
      {showEnd ? (
        <Button
          data-scroll-to-end="true"
          onPointerDown={(event) => event.preventDefault()}
          onClick={props.onScrollToEnd}
          className="pointer-events-auto"
          size="xs"
          variant="glass"
        >
          <ChevronDownIcon className="size-3.5" />
          <T>Scroll to end</T>
          {props.summary === null ? null : (
            <span className="text-muted-foreground">
              <span aria-hidden>· </span>
              {props.summary}
            </span>
          )}
        </Button>
      ) : null}
    </div>
  );
}
