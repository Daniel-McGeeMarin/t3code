import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type FactoryAgentConfigSnapshot,
  type FactoryAgentRoutingConfig,
} from "@t3tools/contracts/factory";
import { type ServerProvider } from "@t3tools/contracts/server";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { act, render } from "../../../test/render";
import { getClientSettings } from "../../hooks/useSettings";
import { FactoryDesignSection, FactorySettingsView } from "./FactorySettingsPanel";
import type { FactoryProviderQuickAction } from "./FactorySettingsPanel.logic";

const provider = (id: string, driver: string, model: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make(id),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

const catalog = {
  environmentId: null,
  settings: {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerInstances: {
      [ProviderInstanceId.make("alpha")]: { driver: ProviderDriverKind.make("codex") },
      [ProviderInstanceId.make("beta")]: { driver: ProviderDriverKind.make("claudeAgent") },
    },
  },
  providers: [provider("alpha", "codex", "large"), provider("beta", "claudeAgent", "medium")],
};

const health = (
  provider_id: string,
  status: "healthy" | "throttled" | "paused",
  consecutive_failures = 0,
) => ({
  provider_id,
  status,
  consecutive_failures,
  resets_at: null,
  last_error: status === "throttled" ? "upstream overloaded" : null,
  alert_sent_at: null,
  updated_at: "2026-01-01T00:00:00Z",
});

const snapshot: FactoryAgentConfigSnapshot = {
  updated_at: "2026-01-01T00:00:00Z",
  providers: [health("alpha:large", "healthy"), health("beta:medium", "throttled", 2)],
  config: {
    version: 1,
    retry_policy: {
      backoff_seconds: [30, 300],
      skip_backoff_on: ["usage_limit", "permission_error", "validation_error"],
      downgrade_priority_on_speed_unavailable: true,
      circuit_breaker_threshold: 2,
      circuit_breaker_cooldown_seconds: 600,
    },
    roles: {
      "factory.execute": {
        label: "Factory · Execute",
        group: "factory",
        description: "Default engineering task execution turn",
        chain: [
          { provider: "alpha", model: "large", options: { reasoningEffort: "high" } },
          { provider: "beta", model: "medium" },
        ],
      },
      "factory.emergency": {
        label: "Factory · Emergency",
        group: "factory",
        chain: [{ provider: "alpha", model: "large" }],
      },
      "review.post_merge": {
        label: "Review · Post-Merge",
        group: "review",
        chain: [{ provider: "retired", model: "legacy", options: { effort: "max" } }],
      },
    },
  },
};

/** Stands in for the Factory: it holds the one saved copy and answers when the test lets it. */
function Factory({
  readOnlyReason = null,
  saves,
  actions,
}: {
  readonly readOnlyReason?: string | null;
  readonly saves: Array<{
    readonly config: FactoryAgentRoutingConfig;
    readonly answer: (error: string | null) => void;
  }>;
  readonly actions: Array<{
    readonly providerId: string;
    readonly action: FactoryProviderQuickAction;
    readonly answer: (error: string | null) => void;
  }>;
}) {
  const [saved, setSaved] = useState(snapshot);
  return (
    <FactorySettingsView
      snapshot={saved}
      refreshing={false}
      readOnlyReason={readOnlyReason}
      catalog={catalog}
      onRefresh={() => {}}
      onSave={(config) =>
        new Promise((resolve) =>
          saves.push({
            config,
            answer: (error) => {
              if (error === null) setSaved((current) => ({ ...current, config }));
              resolve(error);
            },
          }),
        )
      }
      onProviderAction={(providerId, action) =>
        new Promise((resolve) =>
          actions.push({
            providerId,
            action,
            answer: (error) => {
              if (error === null) {
                setSaved((current) => ({
                  ...current,
                  providers: current.providers.map((row) =>
                    row.provider_id === providerId
                      ? health(providerId, action === "pause" ? "paused" : "healthy")
                      : row,
                  ),
                }));
              }
              resolve(error);
            },
          }),
        )
      }
    />
  );
}

it("sends the Factory only a valid draft and keeps the draft when the Factory refuses it", async () => {
  const saves: Parameters<typeof Factory>[0]["saves"] = [];
  await using screen = await render(<Factory saves={saves} actions={[]} />);
  const save = screen.getByRole("button", { name: "Save changes" });
  const firstWait = screen.getByRole("textbox", { name: "Retry wait 1" });
  await expect.element(save).not.toBeInTheDocument();

  await userEvent.click(
    screen.getByRole("button", { name: "Move alpha:large down in Factory · Execute" }),
  );
  await expect.element(screen.getByText("1 unsaved change")).toBeVisible();

  // The Factory rejects a wait under five seconds, so the draft is held back before it is sent.
  await userEvent.fill(firstWait, "2s");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByText("Each retry wait must be between 5s and 1h."))
    .toBeVisible();
  await expect.element(save).toBeDisabled();

  await userEvent.fill(firstWait, "not a duration");
  await userEvent.keyboard("{Enter}");
  await expect.element(firstWait).toHaveValue("2s");

  await userEvent.fill(firstWait, "45 seconds");
  await userEvent.keyboard("{Enter}");
  await expect.element(firstWait).toHaveValue("45s");
  await userEvent.click(
    screen.getByRole("button", { name: "Add fallback to Factory · Emergency" }),
  );
  await expect.element(screen.getByText("3 unsaved changes")).toBeVisible();

  await userEvent.click(save);
  await expect.element(save).toBeDisabled();
  await act(() => saves[0]!.answer("agent routing version must be 1"));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The Factory did not save: agent routing version must be 1");
  await expect.element(screen.getByText("3 unsaved changes")).toBeVisible();

  await userEvent.click(save);
  await act(() => saves[1]!.answer(null));
  await expect.element(save).not.toBeInTheDocument();
  expect(saves[1]!.config).toEqual({
    ...snapshot.config,
    retry_policy: { ...snapshot.config.retry_policy, backoff_seconds: [45, 300] },
    roles: {
      ...snapshot.config.roles,
      "factory.execute": {
        ...snapshot.config.roles["factory.execute"]!,
        chain: [
          { provider: "beta", model: "medium" },
          { provider: "alpha", model: "large", options: { reasoningEffort: "high" } },
        ],
      },
      "factory.emergency": {
        ...snapshot.config.roles["factory.emergency"]!,
        chain: [
          { provider: "alpha", model: "large" },
          { provider: "beta", model: "medium" },
        ],
      },
    },
  });
});

it("discards edits, keeps a role's last agent and keeps an agent this environment lacks", async () => {
  const saves: Parameters<typeof Factory>[0]["saves"] = [];
  await using screen = await render(<Factory saves={saves} actions={[]} />);

  // The only agent of a role stays: the Factory rejects a role without one.
  await expect
    .element(screen.getByRole("button", { name: "Remove alpha:large from Factory · Emergency" }))
    .toHaveAttribute("aria-disabled", "true");

  await userEvent.click(
    screen.getByRole("button", { name: "Remove beta:medium from Factory · Execute" }),
  );
  await userEvent.click(screen.getByRole("switch", { name: "Fall back to normal speed" }));
  await expect.element(screen.getByText("2 unsaved changes")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Discard" }));
  await expect
    .element(screen.getByRole("button", { name: "Remove beta:medium from Factory · Execute" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("switch", { name: "Fall back to normal speed" }))
    .toBeChecked();

  // A provider this environment does not have is shown as configured and saved untouched.
  await expect
    .element(screen.getByRole("button", { name: "Primary agent for Review · Post-Merge" }))
    .toMatchTextContent("retired:legacy");
  await expect.element(screen.getByText("effort=max")).toBeVisible();
  await userEvent.click(
    screen.getByRole("button", { name: "Add fallback to Review · Post-Merge" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await act(() => saves[0]!.answer(null));
  expect(saves[0]!.config.roles["review.post_merge"]!.chain).toEqual([
    { provider: "retired", model: "legacy", options: { effort: "max" } },
    { provider: "alpha", model: "large" },
  ]);
});

it("acts on a provider through the Factory and not at all from a read-only connection", async () => {
  const actions: Parameters<typeof Factory>[0]["actions"] = [];
  await using screen = await render(<Factory saves={[]} actions={actions} />);
  const rows = screen.getByRole("list", { name: "Provider health" }).getByRole("listitem");
  // The tripped provider is listed first.
  const tripped = rows.first();
  await expect
    .element(tripped)
    .toMatchTextContent(/beta:medium.*Throttled.*2 failures in a row.*upstream overloaded/);

  await userEvent.click(
    screen.getByRole("button", {
      name: "Clear the breaker and failure count for beta:medium",
    }),
  );
  expect(actions.map(({ providerId, action }) => [providerId, action])).toEqual([
    ["beta:medium", "reset"],
  ]);
  await act(() => actions[0]!.answer(null));
  await expect.element(rows.last()).toMatchTextContent(/beta:medium.*Healthy/);

  await userEvent.click(screen.getByRole("button", { name: "Stop routing turns to alpha:large" }));
  await act(() => actions[1]!.answer("Factory is unavailable."));
  await expect.element(rows.first()).toMatchTextContent(/alpha:large.*Healthy/);

  await screen.rerender(<Factory readOnlyReason="View only." saves={[]} actions={actions} />);
  await expect
    .element(screen.getByRole("button", { name: "Stop routing turns to alpha:large" }))
    .toHaveAttribute("aria-disabled", "true");
  await expect
    .element(screen.getByRole("switch", { name: "Fall back to normal speed" }))
    .toBeDisabled();
});

it("offers the three Factory designs and keeps the pick on this client", async () => {
  await using screen = await render(<FactoryDesignSection />);
  const design = (name: string) => screen.getByRole("radio", { name });
  await expect.element(design("Hybrid")).toBeChecked();
  await userEvent.click(screen.getByText("Astra 6.3"));
  await expect.element(design("Astra 6.3")).toBeChecked();
  await expect.element(design("Hybrid")).not.toBeChecked();
  expect(getClientSettings().factoryUiVariant).toBe("astra");
  await userEvent.click(design("Hybrid"));
  await expect.poll(() => getClientSettings().factoryUiVariant).toBe("hybrid");
});
