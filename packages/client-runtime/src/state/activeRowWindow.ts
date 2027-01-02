/** Rows Active draws at first, and how many more each "Show more" reveals. */
export const ACTIVE_THREADS_INITIAL_COUNT = 80;
export const ACTIVE_THREADS_PAGE_COUNT = 80;

export interface ActiveRowWindowOptions<T> {
  /** Rows drawn before the window closes. Rows kept past it do not count. */
  readonly limit?: number | undefined;
  /** Items that name the same group are drawn together or not at all. */
  readonly groupOf?: ((item: T) => string | null | undefined) | undefined;
  /** An item in use, waiting on someone or ringing. It keeps its whole group drawn. */
  readonly isKept?: ((item: T) => boolean) | undefined;
  /** A group's heading, when the list carries one. It is not a thread. */
  readonly isHeading?: ((item: T) => boolean) | undefined;
  /** A member its collapsed group stands for. It counts as a thread and not as a drawn row. */
  readonly isCollapsed?: ((item: T) => boolean) | undefined;
}

export interface ActiveRowWindow<T> {
  /** In list order, and the same array as the input while nothing is hidden. */
  readonly visibleItems: readonly T[];
  readonly hiddenItems: readonly T[];
  /** Threads past the window, so a control can offer "Show N more". */
  readonly hiddenCount: number;
  readonly totalCount: number;
}

interface Block {
  rows: number;
  kept: boolean;
  shown: boolean;
}

/**
 * Draws the first `limit` rows of Active, and past them only what is kept. Run it before rows are
 * formatted: a list can hold thousands. A group is drawn whole or not at all, so a heading never
 * carries rows the user cannot see.
 */
export function windowActiveItems<T>(
  items: readonly T[],
  {
    limit = ACTIVE_THREADS_INITIAL_COUNT,
    groupOf,
    isKept,
    isHeading,
    isCollapsed,
  }: ActiveRowWindowOptions<T> = {},
): ActiveRowWindow<T> {
  // In the order each group or lone thread first appears. A group can list in several runs.
  const blocks: Block[] = [];
  const groups = new Map<string, Block>();
  let totalCount = 0;
  const blockOf = items.map((item) => {
    const group = groupOf?.(item) ?? null;
    let block = group === null ? undefined : groups.get(group);
    if (!block) {
      // A group's heading takes a row whether or not the list carries an item for it.
      block = { rows: group === null ? 0 : 1, kept: false, shown: true };
      blocks.push(block);
      if (group !== null) groups.set(group, block);
    }
    if (isHeading?.(item) !== true) {
      totalCount += 1;
      if (isCollapsed?.(item) !== true) block.rows += 1;
    }
    block.kept ||= isKept?.(item) === true;
    return block;
  });
  let drawn = 0;
  let hides = false;
  for (const block of blocks) {
    if (drawn < limit) drawn += block.rows;
    else if (!block.kept) {
      block.shown = false;
      hides = true;
    }
  }
  if (!hides) return { visibleItems: items, hiddenItems: [], hiddenCount: 0, totalCount };
  const visibleItems: T[] = [];
  const hiddenItems: T[] = [];
  let hiddenCount = 0;
  items.forEach((item, index) => {
    if (blockOf[index]!.shown) {
      visibleItems.push(item);
      return;
    }
    hiddenItems.push(item);
    if (isHeading?.(item) !== true) hiddenCount += 1;
  });
  return { visibleItems, hiddenItems, hiddenCount, totalCount };
}
