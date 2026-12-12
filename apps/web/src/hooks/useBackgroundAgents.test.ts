import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const updateSettingsMock = vi.hoisted(() => vi.fn());

vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: () => updateSettingsMock,
}));

import {
  sortBackgroundAgentThreads,
  useBackgroundAgentsStore,
  useBackgroundAndCriticalActions,
} from "./useBackgroundAgents";

const ENV_A = EnvironmentId.make("env-a");

function serverConfigWithBackground(
  backgroundAgentThreads: Record<string, number>,
): ReadonlyMap<EnvironmentId, EnvironmentServerConfig> {
  return new Map([
    [
      ENV_A,
      {
        settings: {
          backgroundAgentThreads,
        },
      } as unknown as EnvironmentServerConfig,
    ],
  ]);
}

afterEach(() => {
  updateSettingsMock.mockReset();
  useBackgroundAgentsStore.setState({ pendingBackground: {}, pendingCritical: {} });
});

describe("useBackgroundAgents reorder", () => {
  it("optimistically reorders immediately and persists updated slots", async () => {
    let resolveRpc!: () => void;
    updateSettingsMock.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveRpc = resolve;
      }),
    );

    const t1 = { environmentId: ENV_A, id: ThreadId.make("t1"), createdAt: "2026-01-01T00:00:00Z" };
    const t2 = { environmentId: ENV_A, id: ThreadId.make("t2"), createdAt: "2026-01-02T00:00:00Z" };
    const t3 = { environmentId: ENV_A, id: ThreadId.make("t3"), createdAt: "2026-01-03T00:00:00Z" };
    const configs = serverConfigWithBackground({ t1: 100, t2: 200, t3: 300 });

    const { reorderBackgroundAgents } = useBackgroundAndCriticalActions();
    reorderBackgroundAgents(
      [scopeThreadRef(ENV_A, t3.id), scopeThreadRef(ENV_A, t1.id), scopeThreadRef(ENV_A, t2.id)],
      configs,
    );

    const optimistic = sortBackgroundAgentThreads(
      [t1, t2, t3],
      configs,
      useBackgroundAgentsStore.getState().pendingBackground,
    );
    expect(optimistic.map((t) => t.id)).toEqual(["t3", "t1", "t2"]);
    expect(updateSettingsMock).toHaveBeenCalledExactlyOnceWith({
      environmentId: ENV_A,
      input: {
        patch: {
          backgroundAgentThreads: { t3: 100, t1: 200, t2: 300 },
        },
      },
    });

    resolveRpc();
    await Promise.resolve();
    await Promise.resolve();
    expect(useBackgroundAgentsStore.getState().pendingBackground).toEqual({});
  });

  it("does not clobber a newer drag's pending order when an earlier request settles", async () => {
    let resolveFirst!: () => void;
    let resolveSecond!: () => void;
    updateSettingsMock
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveSecond = resolve;
        }),
      );

    const t1 = scopeThreadRef(ENV_A, ThreadId.make("t1"));
    const t2 = scopeThreadRef(ENV_A, ThreadId.make("t2"));
    const t3 = scopeThreadRef(ENV_A, ThreadId.make("t3"));
    const configs = serverConfigWithBackground({ t1: 100, t2: 200, t3: 300 });

    const { reorderBackgroundAgents } = useBackgroundAndCriticalActions();
    // Drag 1: [t2, t1, t3] -> t2: 100, t1: 200
    reorderBackgroundAgents([t2, t1, t3], configs);
    // Drag 2 immediately after: [t3, t2, t1] -> t3: 100, t2: 200, t1: 300
    reorderBackgroundAgents([t3, t2, t1], configs);

    // First RPC finishes while second is still in flight
    resolveFirst();
    await Promise.resolve();
    await Promise.resolve();

    expect(useBackgroundAgentsStore.getState().pendingBackground).toEqual({
      [scopedThreadKey(t3)]: 100,
      [scopedThreadKey(t2)]: 200,
      [scopedThreadKey(t1)]: 300,
    });

    resolveSecond();
    await Promise.resolve();
    await Promise.resolve();
    expect(useBackgroundAgentsStore.getState().pendingBackground).toEqual({});
  });
});
