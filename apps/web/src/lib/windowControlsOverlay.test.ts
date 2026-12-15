import { describe, expect, it, vi } from "vite-plus/test";

import { isLinuxPlatform } from "./utils";
import {
  getElectronPlatformClassNames,
  syncDocumentElectronPlatformClasses,
} from "./windowControlsOverlay";

describe("electron platform classes", () => {
  it.each([
    ["Linux x86_64", true],
    ["Linux aarch64", true],
    ["linux", true],
    ["Win32", false],
    ["MacIntel", false],
    ["", false],
  ])("detects Linux platform string %j -> %s", (platform, expected) => {
    expect(isLinuxPlatform(platform)).toBe(expected);
  });

  it.each([
    ["Linux x86_64", ["electron", "electron-linux"]],
    ["Linux aarch64", ["electron", "electron-linux"]],
    ["Win32", ["electron", "electron-windows"]],
    ["Windows", ["electron", "electron-windows"]],
    ["MacIntel", ["electron"]],
    ["Darwin", ["electron"]],
  ])("resolves classes for %j", (platform, expected) => {
    expect(getElectronPlatformClassNames(platform)).toEqual(expected);
  });

  it("adds and removes platform classes on documentElement", () => {
    const classes = new Set<string>();
    vi.stubGlobal("document", {
      documentElement: {
        classList: {
          add: (...names: string[]) => {
            for (const name of names) classes.add(name);
          },
          remove: (...names: string[]) => {
            for (const name of names) classes.delete(name);
          },
        },
      },
    });

    try {
      const dispose = syncDocumentElectronPlatformClasses("Linux x86_64");
      expect([...classes]).toEqual(["electron", "electron-linux"]);
      dispose();
      expect([...classes]).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
