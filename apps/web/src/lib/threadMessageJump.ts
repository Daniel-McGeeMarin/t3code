import { create } from "zustand";

export interface MessageJump {
  readonly threadKey: string;
  readonly messageId: string;
}

export const useThreadMessageJump = create<{
  pending: MessageJump | null;
  viewed: (MessageJump & { latestTurn: number | undefined }) | null;
  highlighted: MessageJump | null;
}>(() => ({ pending: null, viewed: null, highlighted: null }));

export function requestThreadMessageJump(
  threadKey: string,
  messageId: string,
  latestTurn?: number,
) {
  const request = { threadKey, messageId };
  useThreadMessageJump.setState({
    pending: request,
    viewed: { ...request, latestTurn },
    highlighted: null,
  });
  // A cancelled navigation must not hijack a later ordinary thread open.
  setTimeout(() => {
    if (useThreadMessageJump.getState().pending === request)
      useThreadMessageJump.setState({ pending: null, viewed: null });
  }, 30_000);
}

export function highlightThreadMessage(request: MessageJump) {
  if (useThreadMessageJump.getState().pending !== request) return;
  useThreadMessageJump.setState({ pending: null, highlighted: request });
  setTimeout(() => {
    if (useThreadMessageJump.getState().highlighted === request)
      useThreadMessageJump.setState({ highlighted: null });
  }, 1500);
}
