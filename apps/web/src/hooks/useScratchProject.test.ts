import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { createScratchProjectActions } from "./useScratchProject";

const local = "local" as EnvironmentId;
const remote = "remote" as EnvironmentId;
const other = "other" as EnvironmentId;

function scratchEnvironment(environmentId: EnvironmentId, scratchWorkspaceRoot: string | null) {
  return {
    environmentId,
    connection: { phase: "connected" },
    serverConfig: { scratchWorkspaceRoot },
  } as never;
}

function actions(
  primary: EnvironmentId | null,
  localRoot: string | null,
  remoteRoot: string | null = "/remote/scratch",
  loadBalancing?: { readonly enabled: boolean; readonly weights: Readonly<Record<string, number>> },
) {
  const environments = [
    scratchEnvironment(local, localRoot),
    scratchEnvironment(remote, remoteRoot),
    scratchEnvironment(other, "/other/scratch"),
  ];
  return createScratchProjectActions({
    environments: () => environments,
    primaryEnvironmentId: () => primary,
    ...(loadBalancing ? { loadBalancing: () => loadBalancing } : {}),
    registry: AtomRegistry.make(),
    handleNewThread: async () => null,
  });
}

describe("scratchEnvironmentId", () => {
  it("prefers the primary environment over the one on screen when load balancing is off", () => {
    expect(actions(local, "/local/scratch").scratchEnvironmentId(remote)).toBe(local);
    expect(actions(local, "/local/scratch").scratchEnvironmentId(null)).toBe(local);
  });

  it("prefers the highest-weighted connected environment when load balancing is enabled", () => {
    const lb = { enabled: true, weights: { [remote]: 100, [local]: 0, [other]: 0 } };
    expect(
      actions(local, "/local/scratch", "/remote/scratch", lb).scratchEnvironmentId(local),
    ).toBe(remote);
    expect(actions(local, "/local/scratch", "/remote/scratch", lb).scratchEnvironmentId(null)).toBe(
      remote,
    );
  });

  it("falls back to primary when all positive-weight environments are unavailable", () => {
    const lb = { enabled: true, weights: { [remote]: 100, [local]: 0, [other]: 0 } };
    expect(actions(local, "/local/scratch", null, lb).scratchEnvironmentId(null)).toBe(local);
  });
});
