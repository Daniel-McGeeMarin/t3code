import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { planBackgroundAgentReorder } from "./threadOrder.ts";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

const ref = (environmentId: EnvironmentId, id: string) => ({
  environmentId,
  threadId: ThreadId.make(id),
});

describe("planBackgroundAgentReorder", () => {
  it("reuses existing sorted slots and omits unchanged items", () => {
    const a = ref(ENV_A, "a");
    const b = ref(ENV_A, "b");
    const c = ref(ENV_A, "c");
    const orders = new Map([
      [`${ENV_A}:a`, 100],
      [`${ENV_A}:b`, 200],
      [`${ENV_A}:c`, 300],
    ]);

    const plan = planBackgroundAgentReorder([a, c, b], orders);
    expect(plan.patches).toEqual([
      {
        environmentId: ENV_A,
        patch: { c: 200, b: 300 },
      },
    ]);
    expect(plan.nextOrderByKey).toEqual({
      [`${ENV_A}:c`]: 200,
      [`${ENV_A}:b`]: 300,
    });
  });

  it("returns no patches when the order is unchanged or fewer than two entries", () => {
    const a = ref(ENV_A, "a");
    const b = ref(ENV_A, "b");
    const orders = new Map([
      [`${ENV_A}:a`, 10],
      [`${ENV_A}:b`, 20],
    ]);

    expect(planBackgroundAgentReorder([a, b], orders)).toEqual({
      patches: [],
      nextOrderByKey: {},
    });
    expect(planBackgroundAgentReorder([a], orders)).toEqual({
      patches: [],
      nextOrderByKey: {},
    });
  });

  it("breaks ties strictly monotonically when existing orders collide", () => {
    const a = ref(ENV_A, "a");
    const b = ref(ENV_A, "b");
    const c = ref(ENV_A, "c");
    const orders = new Map([
      [`${ENV_A}:a`, 100],
      [`${ENV_A}:b`, 100],
      [`${ENV_A}:c`, 100],
    ]);

    const plan = planBackgroundAgentReorder([c, a, b], orders);
    expect(plan.patches).toEqual([
      {
        environmentId: ENV_A,
        patch: { a: 101, b: 102 },
      },
    ]);
    expect(plan.nextOrderByKey).toEqual({
      [`${ENV_A}:a`]: 101,
      [`${ENV_A}:b`]: 102,
    });
  });

  it("groups order updates per environment across linked environments", () => {
    const a = ref(ENV_A, "a");
    const b = ref(ENV_B, "b");
    const c = ref(ENV_A, "c");
    const orders = new Map([
      [`${ENV_A}:a`, 100],
      [`${ENV_B}:b`, 200],
      [`${ENV_A}:c`, 300],
    ]);

    const plan = planBackgroundAgentReorder([c, a, b], orders);
    expect(plan.patches).toEqual([
      {
        environmentId: ENV_A,
        patch: { c: 100, a: 200 },
      },
      {
        environmentId: ENV_B,
        patch: { b: 300 },
      },
    ]);
    expect(plan.nextOrderByKey).toEqual({
      [`${ENV_A}:c`]: 100,
      [`${ENV_A}:a`]: 200,
      [`${ENV_B}:b`]: 300,
    });
  });
});
