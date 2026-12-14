import { create } from "zustand";

import {
  factoryApi,
  type FactoryApi,
  type FactoryResult,
  type LineageTree,
  type OpsAction,
  type OpsActionResult,
  type OpsStripSnapshot,
} from "../../lib/factoryApi";
import type { OpsTab } from "./factory.logic";

interface FactoryUiState {
  readonly opsTab: OpsTab | null;
  readonly lineageOpen: boolean;
  /** Null while the tree loads; it is read again each time the drawer opens. */
  readonly lineage: FactoryResult<LineageTree> | null;
}

const INITIAL_UI: FactoryUiState = {
  opsTab: null,
  lineageOpen: false,
  lineage: null,
};

export const useFactoryUi = create<FactoryUiState>(() => INITIAL_UI);

export const DEFAULT_OPS_TAB: OpsTab = "incidents";

export function openOpsDrawer(tab: OpsTab = DEFAULT_OPS_TAB): void {
  useFactoryUi.setState({ opsTab: tab, lineageOpen: false });
  void refreshFactoryOps();
}

export function closeOpsDrawer(): void {
  useFactoryUi.setState({ opsTab: null });
}

export function toggleOpsDrawer(): void {
  if (useFactoryUi.getState().opsTab === null) openOpsDrawer();
  else closeOpsDrawer();
}

export function openLineageTree(api: Pick<FactoryApi, "lineage"> = factoryApi): void {
  useFactoryUi.setState({ lineageOpen: true, opsTab: null });
  void api.lineage().then((lineage) => {
    // A failed re-read keeps the tree already on screen.
    const shown = useFactoryUi.getState().lineage;
    if (lineage.status === "ok" || shown?.status !== "ok") useFactoryUi.setState({ lineage });
  });
}

export function closeLineageTree(): void {
  useFactoryUi.setState({ lineageOpen: false });
}

export type OpsAvailability = "unknown" | "available" | "unavailable";

interface FactoryOpsState {
  readonly availability: OpsAvailability;
  /** The last snapshot that loaded. It stays on screen while a later read fails. */
  readonly snapshot: OpsStripSnapshot | null;
  /** Why the newest read failed, while `snapshot` is older than it. */
  readonly staleReason: string | null;
}

const INITIAL_OPS: FactoryOpsState = { availability: "unknown", snapshot: null, staleReason: null };

export const useFactoryOps = create<FactoryOpsState>(() => INITIAL_OPS);

let inFlight: Promise<void> | null = null;

/** Reads the ops snapshot once; callers that overlap share the request in flight. */
export function refreshFactoryOps(api: Pick<FactoryApi, "opsStrip"> = factoryApi): Promise<void> {
  inFlight ??= api
    .opsStrip()
    .then((result) => {
      if (result.status === "ok") {
        useFactoryOps.setState({
          availability: "available",
          snapshot: result.data,
          staleReason: null,
        });
      } else if (result.status === "unavailable") {
        useFactoryOps.setState({ ...INITIAL_OPS, availability: "unavailable" });
      } else {
        useFactoryOps.setState({ staleReason: result.message });
      }
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Sends one ops action and re-reads the snapshot, so the drawer shows what the server now holds. */
export async function runFactoryOpsAction(
  action: OpsAction,
  api: Pick<FactoryApi, "opsAction" | "opsStrip"> = factoryApi,
): Promise<
  | { readonly ok: true; readonly result: OpsActionResult }
  | { readonly ok: false; readonly message: string | null }
> {
  const result = await api.opsAction(action);
  if (result.status !== "ok") {
    return { ok: false, message: result.status === "failed" ? result.message : null };
  }
  await refreshFactoryOps(api);
  return { ok: true, result: result.data };
}
