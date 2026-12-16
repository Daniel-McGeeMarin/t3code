/** How much of a reply's start may sit above the reading area before a jump to it is worth offering. */
const REPLY_TOP_HIDDEN_SLACK = 24;
/** The gap left between the top bar and a reply jumped to. */
const REPLY_TOP_GAP = 12;

/** Where "Top of reply" scrolls: the row, and how far below the viewport's top edge it lands. */
export interface ThreadFeedReplyTop {
  readonly rowId: string;
  readonly viewOffset: number;
}

type ReplyRow =
  | { readonly type: "message"; readonly id: string; readonly message: { readonly role: string } }
  | { readonly type: string; readonly id: string };

/**
 * The reply being read: the feed's last message, when the assistant wrote it. Once the user has
 * sent the next message the reply above is history, and work rows after a reply do not hide it.
 */
export function latestReplyRowId(rows: ReadonlyArray<ReplyRow>): string | null {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.type !== "message" || !("message" in row)) continue;
    return row.message.role === "assistant" ? row.id : null;
  }
  return null;
}

/**
 * The jump to offer, or null while the reply's start is on screen (a short reply, or a long one
 * read from its top) or still below the viewport (reading earlier history).
 */
export function resolveReplyTopJump(input: {
  readonly rowId: string | null;
  /** The row's top edge in scroll coordinates, or undefined before the list has placed it. */
  readonly rowTop: number | undefined;
  readonly scrollOffset: number;
  /** Height of the bar drawn over the top of the list. */
  readonly topInset: number;
  /** The list already offsets its scroll targets by the inset (a native content inset). */
  readonly insetIsNative: boolean;
}): ThreadFeedReplyTop | null {
  const { rowId, rowTop } = input;
  if (rowId === null || rowTop === undefined || !Number.isFinite(rowTop)) return null;
  if (rowTop >= input.scrollOffset + input.topInset - REPLY_TOP_HIDDEN_SLACK) return null;
  return { rowId, viewOffset: REPLY_TOP_GAP + (input.insetIsNative ? 0 : input.topInset) };
}
