import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryAgentEntry, FactoryAgentRoutingConfig } from "@t3tools/contracts/factory";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor, type ProviderInstanceEntry } from "../../providerInstances";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  FACTORY_LADDER_MAX_AGENTS,
  FACTORY_ROLE_GROUPS,
  factoryAgentOptionSelections,
  filterFactoryRoles,
  moveFactoryAgent,
  nextFactoryFallback,
  pickFactoryAgent,
  removeFactoryAgent,
  withFactoryAgentOptions,
  type FactoryAgentCandidate,
  type FactoryRoleEntry,
  type FactoryRoleFilter,
  type FactoryRoleGroup,
} from "./FactorySettingsPanel.logic";
import { SettingsGroup } from "./SettingsGroup";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsSection } from "./settingsLayout";

/** The selected environment's providers and models, which the ladders choose from. */
export interface FactoryAgentCatalog {
  readonly environmentId: EnvironmentId | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: UnifiedSettings;
}

function LadderAgentRow({
  agent,
  index,
  count,
  roleLabel,
  catalog,
  instanceEntries,
  disabled,
  onChange,
  onMove,
  onRemove,
  onOpenProviderSetup,
}: {
  readonly agent: FactoryAgentEntry;
  readonly index: number;
  readonly count: number;
  readonly roleLabel: string;
  readonly catalog: FactoryAgentCatalog;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly disabled: boolean;
  readonly onChange: (agent: FactoryAgentEntry) => void;
  readonly onMove: (direction: -1 | 1) => void;
  readonly onRemove: () => void;
  readonly onOpenProviderSetup: ((instanceId: ProviderInstanceId) => void) | undefined;
}) {
  const gt = useGT();
  const entry = instanceEntries.find((candidate) => candidate.instanceId === agent.provider);
  // A provider this environment does not know still has to be shown and kept as configured.
  const instanceId = entry?.instanceId ?? (agent.provider as ProviderInstanceId);
  const position =
    index === 0
      ? gt({ context: "the first agent a role tries" })`Primary`
      : gt`Fallback ${{ number: index }}`;
  const name = `${agent.provider}:${agent.model}`;
  const storedOptions = Object.entries(agent.options ?? {});
  const note =
    entry === undefined
      ? gt`This provider is not set up on the selected environment. It stays as configured.`
      : !entry.enabled
        ? gt`This provider is turned off on the selected environment. It stays as configured.`
        : null;

  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      <span className="flex w-20 shrink-0">
        <Badge variant={index === 0 ? "info" : "outline"}>{position}</Badge>
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <ProviderModelPicker
          environmentId={catalog.environmentId}
          disabled={disabled}
          activeInstanceId={instanceId}
          model={agent.model}
          lockedProvider={null}
          instanceEntries={instanceEntries}
          modelOptionsByInstance={getCustomModelOptionsByInstance(
            catalog.settings,
            catalog.providers,
            instanceId,
            agent.model,
          )}
          isComposerOwned={false}
          popupAlign="start"
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          triggerAriaLabel={gt`${{ position }} agent for ${{ role: roleLabel }}`}
          {...(entry === undefined ? { triggerLabel: name } : {})}
          {...(onOpenProviderSetup ? { onOpenProviderSetup } : {})}
          onInstanceModelChange={(provider, model) =>
            onChange(pickFactoryAgent(agent, provider, model))
          }
        />
        {entry === undefined ? (
          storedOptions.length === 0 ? null : (
            <span className="font-mono text-xs text-muted-foreground">
              {storedOptions.map(([option, value]) => `${option}=${String(value)}`).join(" ")}
            </span>
          )
        ) : (
          <TraitsPicker
            provider={entry.driverKind}
            instanceId={entry.instanceId}
            models={entry.models}
            model={agent.model}
            modelOptions={factoryAgentOptionSelections(agent)}
            allowPromptInjectedEffort={false}
            disabled={disabled}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            onModelOptionsChange={(options) => onChange(withFactoryAgentOptions(agent, options))}
          />
        )}
        {note === null ? null : (
          <span className="basis-full text-xs text-warning-foreground">{note}</span>
        )}
      </div>
      <div className="flex shrink-0 items-center">
        <SharedTooltipTrigger
          label={gt`Move up`}
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Move ${{ name }} up in ${{ role: roleLabel }}`}
              disabled={disabled || index === 0}
              onClick={() => onMove(-1)}
            />
          }
        >
          <ArrowUpIcon />
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          label={gt`Move down`}
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Move ${{ name }} down in ${{ role: roleLabel }}`}
              disabled={disabled || index === count - 1}
              onClick={() => onMove(1)}
            />
          }
        >
          <ArrowDownIcon />
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          label={count === 1 ? gt`A role keeps at least one agent` : gt`Remove`}
          render={
            <Button
              size="icon-xs"
              variant="ghost-destructive"
              aria-label={gt`Remove ${{ name }} from ${{ role: roleLabel }}`}
              aria-disabled={disabled || count === 1}
              onClick={() => {
                if (!disabled && count > 1) onRemove();
              }}
            />
          }
        >
          <Trash2Icon />
        </SharedTooltipTrigger>
      </div>
    </li>
  );
}

function RoleLadder({
  entry,
  issue,
  catalog,
  instanceEntries,
  candidates,
  disabled,
  onChainChange,
  onOpenProviderSetup,
}: {
  readonly entry: FactoryRoleEntry;
  readonly issue: string | undefined;
  readonly catalog: FactoryAgentCatalog;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly candidates: ReadonlyArray<FactoryAgentCandidate>;
  readonly disabled: boolean;
  readonly onChainChange: (chain: ReadonlyArray<FactoryAgentEntry>) => void;
  readonly onOpenProviderSetup: ((instanceId: ProviderInstanceId) => void) | undefined;
}) {
  const gt = useGT();
  const { key, role } = entry;
  const { chain } = role;
  const fallback =
    chain.length >= FACTORY_LADDER_MAX_AGENTS ? null : nextFactoryFallback(chain, candidates);
  const addDisabledReason =
    chain.length >= FACTORY_LADDER_MAX_AGENTS
      ? gt`A role has at most ${{ max: FACTORY_LADDER_MAX_AGENTS }} agents.`
      : fallback === null
        ? gt`Every available model is already on this ladder.`
        : null;

  return (
    <div
      role="group"
      aria-label={role.label}
      className="space-y-2.5 px-3 py-3 sm:px-4"
      data-factory-role={key}
    >
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h4 className="text-sm font-medium text-foreground">{role.label}</h4>
          <Badge variant="outline" size="sm">
            <code className="font-mono">{key}</code>
          </Badge>
        </div>
        {role.description ? (
          <p className="text-xs text-muted-foreground">{role.description}</p>
        ) : null}
      </div>
      <ol className="space-y-1.5" aria-label={gt`Agents for ${{ role: role.label }}`}>
        {chain.map((agent, index) => (
          <LadderAgentRow
            // oxlint-disable-next-line react/no-array-index-key -- a ladder may list one model twice, so only its position tells two rows apart
            key={index}
            agent={agent}
            index={index}
            count={chain.length}
            roleLabel={role.label}
            catalog={catalog}
            instanceEntries={instanceEntries}
            disabled={disabled}
            onChange={(next) =>
              onChainChange(chain.map((current, at) => (at === index ? next : current)))
            }
            onMove={(direction) => onChainChange(moveFactoryAgent(chain, index, direction))}
            onRemove={() => onChainChange(removeFactoryAgent(chain, index))}
            onOpenProviderSetup={onOpenProviderSetup}
          />
        ))}
      </ol>
      {issue === undefined ? null : (
        <p role="alert" className="text-xs text-destructive-foreground">
          {issue}
        </p>
      )}
      <SharedTooltipTrigger
        label={addDisabledReason ?? gt`Add an agent to try after the others`}
        render={
          <Button
            size="xs"
            variant="ghost"
            aria-label={gt`Add fallback to ${{ role: role.label }}`}
            aria-disabled={disabled || fallback === null}
            onClick={() => {
              if (!disabled && fallback !== null) onChainChange([...chain, fallback]);
            }}
          />
        }
      >
        <PlusIcon />
        <T>Add fallback</T>
      </SharedTooltipTrigger>
    </div>
  );
}

export function FactoryAgentLaddersSection({
  id,
  roles,
  issues,
  catalog,
  disabled,
  onChainChange,
  onOpenProviderSetup,
}: {
  readonly id: string;
  readonly roles: FactoryAgentRoutingConfig["roles"];
  readonly issues: Readonly<Record<string, string>>;
  readonly catalog: FactoryAgentCatalog;
  readonly disabled: boolean;
  readonly onChainChange: (roleKey: string, chain: ReadonlyArray<FactoryAgentEntry>) => void;
  readonly onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState<FactoryRoleFilter>("all");
  const [query, setQuery] = useState("");
  const instanceEntries = providerInstanceEntriesFor(catalog.providers, catalog.settings, null);
  const candidates = instanceEntries
    .filter((entry) => entry.enabled && entry.installed && entry.isAvailable)
    .map((entry) => ({
      provider: entry.instanceId,
      models: entry.models
        .toSorted(
          (left, right) => Number(right.isDefault ?? false) - Number(left.isDefault ?? false),
        )
        .map((model) => model.slug),
    }));
  const groupLabel = (group: FactoryRoleGroup) =>
    group === "factory"
      ? gt`Factory roles`
      : group === "review"
        ? gt`Review & CI`
        : group === "workflow"
          ? gt`Workflows`
          : gt`Specialists`;
  const visible = filterFactoryRoles(roles, filter, query);
  const groups = FACTORY_ROLE_GROUPS.map((group) => ({
    group,
    entries: visible.filter((entry) => entry.role.group === group),
  })).filter(({ entries }) => entries.length > 0);

  return (
    <SettingsSection
      id={id}
      variant="plain"
      title={gt`Default agents and fallbacks`}
      description={gt`The agent each Factory role starts on, and the ones it falls back to in order when that agent fails.`}
    >
      <div className="flex flex-wrap items-center gap-2 px-3 pb-1.5 sm:px-4">
        <ToggleGroup
          aria-label={gt`Role group`}
          variant="segmented"
          value={[filter]}
          onValueChange={(next) => {
            const selected = next[0] as FactoryRoleFilter | undefined;
            if (selected !== undefined) setFilter(selected);
          }}
        >
          <Toggle value="all">
            <T context="filter that shows every role group">All</T>
          </Toggle>
          {FACTORY_ROLE_GROUPS.map((group) => (
            <Toggle key={group} value={group}>
              {groupLabel(group)}
            </Toggle>
          ))}
        </ToggleGroup>
        <InputGroup className="min-w-40 flex-1 basis-48">
          <InputGroupAddon>
            <SearchIcon aria-hidden className="size-3.5" />
          </InputGroupAddon>
          <InputGroupInput
            type="text"
            role="searchbox"
            enterKeyHint="search"
            aria-label={gt`Filter roles`}
            placeholder={gt`Filter roles, providers or models`}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </InputGroup>
      </div>
      {groups.length === 0 ? (
        <SettingsGroup>
          <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4" role="status">
            <T>No roles match.</T>
          </p>
        </SettingsGroup>
      ) : (
        <div className="space-y-4">
          {groups.map(({ group, entries }) => (
            <div key={group} className="space-y-1.5">
              <h3 className="px-3 text-xs font-medium text-muted-foreground sm:px-4">
                {groupLabel(group)}
              </h3>
              <SettingsGroup>
                {entries.map((entry) => (
                  <RoleLadder
                    key={entry.key}
                    entry={entry}
                    issue={issues[entry.key]}
                    catalog={catalog}
                    instanceEntries={instanceEntries}
                    candidates={candidates}
                    disabled={disabled}
                    onChainChange={(chain) => onChainChange(entry.key, chain)}
                    onOpenProviderSetup={onOpenProviderSetup}
                  />
                ))}
              </SettingsGroup>
            </div>
          ))}
        </div>
      )}
    </SettingsSection>
  );
}
