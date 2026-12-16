export function splitAndroidHeaderActions<
  Action extends {
    readonly overflowOnly?: boolean;
    readonly label?: string;
    readonly badge?: string;
  },
>(actions: ReadonlyArray<Action>, wide: boolean) {
  // A labelled or badged action is a screen's primary one: it stays in the bar at any width.
  const primary = (action: Action) => action.label !== undefined || action.badge !== undefined;
  const plain = actions.filter((action) => !primary(action));
  const inline = plain.filter((action) => !action.overflowOnly);
  const directCount = plain.length > 2 ? (wide ? 3 : 1) : inline.length;
  const direct = new Set(inline.slice(0, directCount));
  const visibleActions = actions.filter((action) => primary(action) || direct.has(action));
  return {
    visibleActions,
    overflowActions: actions.filter((action) => !visibleActions.includes(action)),
  };
}
