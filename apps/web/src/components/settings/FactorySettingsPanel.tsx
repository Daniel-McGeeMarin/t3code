import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryAgentConfigSnapshot,
  FactoryAgentRoutingConfig,
} from "@t3tools/contracts/factory";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { factoryUiVariants } from "@t3tools/client-runtime/state/factory-ui-variant";
import { isFactoryUiVariant } from "@t3tools/contracts/settings";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { plural, part, T, useGT, useMessages } from "gt-react";
import { type ReactNode, useContext, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { setFactoryUiVariant, useFactoryUiVariant } from "../../hooks/useFactoryUiVariant";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironmentProviders } from "../../state/environments";
import { factoryAgentConfigAtom } from "../../state/factoryAgentConfig";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { FactoryAgentLaddersSection, type FactoryAgentCatalog } from "./FactoryAgentLaddersSection";
import { FactoryProviderHealthSection } from "./FactoryProviderHealthSection";
import { FactoryRetryPolicySection } from "./FactoryRetryPolicySection";
import {
  countFactoryConfigChanges,
  validateFactoryConfig,
  withFactoryRetryPolicy,
  withFactoryRoleChain,
  type FactoryProviderQuickAction,
} from "./FactorySettingsPanel.logic";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

// These ids are the settings search targets in settingsSearch.ts.
const PROVIDER_HEALTH_ID = "factory-provider-health";
const RETRY_POLICY_ID = "factory-retry-policy";
const AGENTS_ID = "factory-agents";
const DESIGN_ID = "factory-ui-design";

function FactorySaveBar({
  changes,
  blocked,
  saving,
  error,
  onDiscard,
  onSave,
}: {
  readonly changes: number;
  /** A setting the Factory would reject keeps the draft from being sent. */
  readonly blocked: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
}) {
  const gt = useGT();
  return (
    <div
      role="region"
      aria-label={gt`Unsaved Factory changes`}
      className="sticky bottom-4 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border bg-popover px-3 py-2.5 shadow-lg sm:px-4"
    >
      <div className="min-w-0 flex-1 basis-56 space-y-0.5">
        <p className="text-sm font-medium text-foreground" aria-live="polite">
          {gt`${plural(
            { count: changes },
            {
              one: part`${{ count: changes }} unsaved change`,
              other: part`${{ count: changes }} unsaved changes`,
            },
          )}`}
        </p>
        {error !== null ? (
          <p role="alert" className="text-xs text-destructive-foreground">
            {gt`The Factory did not save: ${{ error }}`}
          </p>
        ) : blocked ? (
          <p className="text-xs text-destructive-foreground">
            <T>Fix the settings marked above to save.</T>
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button size="sm" variant="ghost" disabled={saving} onClick={onDiscard}>
          <T context="verb, drops unsaved settings changes">Discard</T>
        </Button>
        <Button size="sm" disabled={saving || blocked} onClick={onSave}>
          {saving ? <Spinner size="sm" aria-hidden /> : null}
          <T>Save changes</T>
        </Button>
      </div>
    </div>
  );
}

/**
 * The Factory's settings for one environment. It holds only the unsaved edits: what it shows
 * otherwise is `snapshot`, which the Factory alone owns.
 */
export function FactorySettingsView({
  snapshot,
  refreshing,
  readOnlyReason,
  catalog,
  onRefresh,
  onSave,
  onProviderAction,
  onOpenProviderSetup,
}: {
  readonly snapshot: FactoryAgentConfigSnapshot;
  readonly refreshing: boolean;
  /** Why this connection or scope can only look, if it can. */
  readonly readOnlyReason: string | null;
  readonly catalog: FactoryAgentCatalog;
  readonly onRefresh: () => void;
  /** Resolves to the Factory's reason for refusing, or null once the saved config is on screen. */
  readonly onSave: (config: FactoryAgentRoutingConfig) => Promise<string | null>;
  /** Resolves to the Factory's reason for refusing, or null once the new health is on screen. */
  readonly onProviderAction: (
    providerId: string,
    action: FactoryProviderQuickAction,
  ) => Promise<string | null>;
  readonly onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [draft, setDraft] = useState<FactoryAgentRoutingConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const config = draft ?? snapshot.config;
  const changes = draft === null ? 0 : countFactoryConfigChanges(snapshot.config, draft);
  const issues = validateFactoryConfig(config, m);
  const readOnly = readOnlyReason !== null;
  const locked = readOnly || saving;

  const edit = (update: (current: FactoryAgentRoutingConfig) => FactoryAgentRoutingConfig) => {
    setSaveError(null);
    setDraft((current) => update(current ?? snapshot.config));
  };
  const discard = () => {
    setDraft(null);
    setSaveError(null);
  };
  const save = async () => {
    if (draft === null || issues.count > 0) return;
    setSaving(true);
    setSaveError(null);
    const error = await onSave(draft);
    setSaving(false);
    if (error !== null) {
      setSaveError(error);
      return;
    }
    setDraft(null);
    toastManager.add({ type: "success", title: gt`Factory settings saved` });
  };
  const actOnProvider = async (providerId: string, action: FactoryProviderQuickAction) => {
    const error = await onProviderAction(providerId, action);
    if (error === null) return;
    toastManager.add({
      type: "error",
      title:
        action === "reset"
          ? gt`Could not reset ${{ provider: providerId }}`
          : action === "pause"
            ? gt`Could not pause ${{ provider: providerId }}`
            : gt`Could not unpause ${{ provider: providerId }}`,
      description: error,
    });
  };

  // Leaving the page or changing its scope drops the draft, so both ask first.
  useBlocker({
    disabled: changes === 0,
    shouldBlockFn: async ({ current, next }) =>
      (current.pathname !== next.pathname ||
        JSON.stringify(current.search) !== JSON.stringify(next.search)) &&
      !(await (requestConfirmDialog(gt`Leave without saving? Your Factory changes are lost.`, {
        variant: "destructive",
      }) ?? Promise.resolve(false))),
    enableBeforeUnload: () => changes > 0,
  });

  return (
    <>
      {readOnly ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4" role="note">
          {readOnlyReason}
        </p>
      ) : null}
      <FactoryProviderHealthSection
        id={PROVIDER_HEALTH_ID}
        providers={snapshot.providers}
        refreshing={refreshing}
        actionsDisabledReason={readOnlyReason}
        onRefresh={onRefresh}
        onAction={actOnProvider}
      />
      <FactoryRetryPolicySection
        id={RETRY_POLICY_ID}
        policy={config.retry_policy}
        issues={issues}
        disabled={locked}
        onChange={(patch) => edit((current) => withFactoryRetryPolicy(current, patch))}
      />
      <FactoryAgentLaddersSection
        id={AGENTS_ID}
        roles={config.roles}
        issues={issues.roles}
        catalog={catalog}
        disabled={locked}
        onChainChange={(roleKey, chain) =>
          edit((current) => withFactoryRoleChain(current, roleKey, chain))
        }
        onOpenProviderSetup={onOpenProviderSetup}
      />
      {changes > 0 || saving ? (
        <FactorySaveBar
          changes={changes}
          blocked={issues.count > 0}
          saving={saving}
          error={saveError}
          onDiscard={discard}
          onSave={() => void save()}
        />
      ) : null}
    </>
  );
}

/**
 * Which Factory design this client draws. It is the client's own preference, so it stays on the
 * page while the Factory is loading, offline or read-only.
 */
export function FactoryDesignSection() {
  const gt = useGT();
  const variant = useFactoryUiVariant();
  return (
    <SettingsSection
      id={DESIGN_ID}
      title={gt`Factory UI design`}
      description={gt`Changes Factory, the sidebar and the task card beside a chat right away, on this device only. You can also switch from the Factory bar.`}
    >
      <RadioGroup
        aria-label={gt`Factory UI design`}
        value={variant}
        onValueChange={(next: unknown) => {
          if (isFactoryUiVariant(next)) setFactoryUiVariant(next);
        }}
      >
        <div className="divide-y divide-border/60">
          {factoryUiVariants.map((option) => (
            <label
              key={option.value}
              data-factory-design-option={option.value}
              className={cn(
                "flex cursor-pointer items-start gap-3 px-3 py-3 first:rounded-t-xl last:rounded-b-xl hover:bg-foreground/3 sm:px-4",
                option.value === variant && "bg-foreground/4",
              )}
            >
              <Radio value={option.value} aria-label={option.name} className="mt-0.5" />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                  {option.name}
                  {option.recommended ? (
                    <Badge size="sm" variant="secondary">
                      <T>Recommended</T>
                    </Badge>
                  ) : null}
                </span>
                <span className="block max-w-[72ch] text-xs/5 text-muted-foreground">
                  {option.description}
                </span>
              </span>
            </label>
          ))}
        </div>
      </RadioGroup>
    </SettingsSection>
  );
}

function FactoryNotice({
  title,
  description,
  action,
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
}) {
  const gt = useGT();
  return (
    <SettingsPageContainer>
      <FactoryDesignSection />
      <SettingsSection id={PROVIDER_HEALTH_ID} title={gt`Factory`}>
        <SettingsRow title={title} description={description} control={action} />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function ConnectedFactorySettings({
  environmentId,
  environmentLabel,
  projectScoped,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly projectScoped: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const registry = useContext(RegistryContext);
  const configAtom = factoryAgentConfigAtom(environmentId);
  const query = useEnvironmentQuery(configAtom, m);
  const canWrite = useAtomValue(
    serverEnvironment.factoryUpdateAgentConfig.permissionAtom(environmentId),
  );
  const updateConfig = useAtomCommand(serverEnvironment.factoryUpdateAgentConfig, {
    reportFailure: false,
  });
  const runProviderAction = useAtomCommand(serverEnvironment.factoryProviderAction, {
    reportFailure: false,
  });
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  // The Factory's answer to a change is read back from it, so the page never shows a local guess.
  const reread = () =>
    executeAtomQuery(registry, configAtom, { refresh: true, reportFailure: false });

  if (query.data === null) {
    if (query.error === null) {
      return (
        <FactoryNotice
          title={
            <span className="inline-flex items-center gap-2" role="status" aria-live="polite">
              <Spinner size="sm" tone="muted" />
              <T>Loading Factory settings…</T>
            </span>
          }
        />
      );
    }
    const retry = (
      <Button variant="outline" size="sm" onClick={() => query.refresh()}>
        <T>Try again</T>
      </Button>
    );
    // The server answers with this error when it has no Factory to ask, or cannot reach it.
    return query.failure?._tag === "FactoryAgentConfigError" ? (
      <FactoryNotice
        title={gt`Factory is not available on ${{ environment: environmentLabel }}`}
        description={
          <>
            <T>
              This environment is not connected to a Factory, or cannot reach it. Choose another
              environment, or check its Factory connection.
            </T>{" "}
            <span role="alert">{query.error}</span>
          </>
        }
        action={retry}
      />
    ) : (
      <FactoryNotice
        title={<T>Couldn't load Factory settings</T>}
        description={<span role="alert">{query.error}</span>}
        action={retry}
      />
    );
  }

  return (
    <SettingsPageContainer>
      <FactoryDesignSection />
      <FactorySettingsView
        snapshot={query.data}
        refreshing={query.isPending}
        readOnlyReason={
          !canWrite
            ? gt`This connection can view Factory settings but lacks permission to change them.`
            : projectScoped
              ? gt`Factory settings apply to every project. Select All projects to change them.`
              : null
        }
        catalog={{ environmentId, providers, settings }}
        onRefresh={() => query.refresh()}
        onSave={async (config) => {
          const result = await updateConfig({ environmentId, input: config });
          if (result._tag === "Failure") return formatEnvironmentQueryError(result.cause, m);
          await reread();
          return null;
        }}
        onProviderAction={async (providerId, action) => {
          const result = await runProviderAction({
            environmentId,
            input: { providerId, action },
          });
          await reread();
          return result._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null;
        }}
        onOpenProviderSetup={(instanceId) =>
          void navigate({ to: "/settings/providers", search: { environmentId, instanceId } })
        }
      />
    </SettingsPageContainer>
  );
}

export function FactorySettingsPanel() {
  const gt = useGT();
  const { environment, scope } = useSettingsScope();
  if (environment === null || environment.connection.phase !== "connected") {
    return (
      <FactoryNotice
        title={
          scope.kind === "environment"
            ? gt`Reconnect ${{ label: scope.label }} to manage its Factory agents.`
            : gt`Connect an environment to manage its Factory agents.`
        }
      />
    );
  }
  return (
    <ConnectedFactorySettings
      key={environment.environmentId}
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
      projectScoped={scope.kind === "project" || scope.kind === "checkout"}
    />
  );
}
