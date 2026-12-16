import type { GraphIndex } from "@t3tools/client-runtime/state/task-graph";
import type { FactoryGraphResponse, ScopedThreadRef } from "@t3tools/contracts";
import type { useFactoryLineup } from "../../hooks/useFactoryRoster";
import type { GraphCommands } from "./GraphControls";

export type GraphSkinId = "original" | "originalPlus" | "fable" | "astra";

export const GRAPH_SKIN_IDS: readonly GraphSkinId[] = [
  "original",
  "originalPlus",
  "fable",
  "astra",
];

export interface GraphSkinProps {
  readonly data: FactoryGraphResponse;
  readonly index: GraphIndex;
  readonly selected: string | null;
  readonly readOnly: boolean;
  readonly commands: GraphCommands;
  readonly lineup: ReturnType<typeof useFactoryLineup>;
  readonly onPick: (node?: string) => void;
  readonly onOpenChat: (ref: ScopedThreadRef, draft?: string) => void;
  readonly onOpenManager: () => void;
  readonly onClose: () => void;
  readonly skin: GraphSkinId;
  readonly onSelectSkin: (skin: GraphSkinId) => void;
}

const GRAPH_SKIN_STORAGE_KEY = "t3code:graphSkin";

export function isGraphSkinId(value: unknown): value is GraphSkinId {
  return value === "original" || value === "originalPlus" || value === "fable" || value === "astra";
}

export function readStoredGraphSkin(): GraphSkinId {
  try {
    const raw = window.localStorage.getItem(GRAPH_SKIN_STORAGE_KEY);
    return isGraphSkinId(raw) ? raw : "original";
  } catch {
    return "original";
  }
}

export function writeStoredGraphSkin(skin: GraphSkinId): void {
  try {
    window.localStorage.setItem(GRAPH_SKIN_STORAGE_KEY, skin);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}
