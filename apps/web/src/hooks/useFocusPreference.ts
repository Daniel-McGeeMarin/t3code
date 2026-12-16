import * as Schema from "effect/Schema";
import { useLocalStorage, writeLocalStorageValue } from "./useLocalStorage";

const modeKey = "t3code:sidebar:focus";
export const setSidebarFocus = (focus: boolean) =>
  writeLocalStorageValue(modeKey, () => focus, true, Schema.Boolean);
export const toggleSidebarFocus = () =>
  writeLocalStorageValue(modeKey, (value) => !value, true, Schema.Boolean);
export const useFocusPreference = () => useLocalStorage(modeKey, true, Schema.Boolean);
