import type { FactoryUiVariant } from "@t3tools/contracts/settings";

import { updateClientSettings, useClientSettings } from "./useSettings";

/** The Factory design this client draws. Settings and the Factory bar both write this one value. */
export const useFactoryUiVariant = (): FactoryUiVariant =>
  useClientSettings((settings) => settings.factoryUiVariant);

export const setFactoryUiVariant = (factoryUiVariant: FactoryUiVariant) =>
  void updateClientSettings({ factoryUiVariant });
