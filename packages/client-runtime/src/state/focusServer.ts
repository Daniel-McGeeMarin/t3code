import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryOpsStrip, FocusItem, FocusSlot } from "@t3tools/contracts/factory";

export interface FocusServer {
  readonly environmentId: EnvironmentId;
  readonly board: FactoryOpsStrip | null;
  readonly status: "loading" | "live" | "stale" | "offline" | "unauthorized";
}

export function itemIsFresh(server: FocusServer, item: FocusItem | FocusSlot) {
  const board = server.board;
  return (
    server.status === "live" &&
    board?.environmentId === item.environmentId &&
    (item.id.startsWith("factory:")
      ? !!board.factoryBoard
      : board.sources[item.source].status === "fresh") &&
    !("staleEvidence" in item && item.staleEvidence) &&
    (!("incidentId" in item) || !item.incidentId || board.sources.pager.status === "fresh")
  );
}
