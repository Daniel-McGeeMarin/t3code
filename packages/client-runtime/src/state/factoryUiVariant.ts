// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import type { FactoryTurnRole } from "@t3tools/contracts/factory";
import type { FactoryUiVariant } from "@t3tools/contracts/settings";

export interface FactoryUiVariantOption {
  readonly value: FactoryUiVariant;
  readonly name: string;
  /** For a control with room for one word. */
  readonly shortName: string;
  readonly description: string;
  readonly mobileDescription: string;
  readonly recommended?: true;
}

/** The three Factory designs in the order every picker lists them. */
export const factoryUiVariants: readonly FactoryUiVariantOption[] = [
  {
    value: "hybrid",
    name: "Hybrid",
    shortName: "Hybrid",
    recommended: true,
    description:
      "A slim vitals strip and the three-column agent graph, with pages of their own for live agents and for the lineup and its history. The task card beside a chat stays compact.",
    mobileDescription:
      "Vitals strip and tappable agent graph, with a view each for live agents and the lineup.",
  },
  {
    value: "opus",
    name: "Opus 5.6",
    shortName: "Opus",
    description:
      "Everything on one overview: the full vitals strip, the three-column agent graph with each agent's model, and four tabs.",
    mobileDescription: "One long overview with the full vitals strip, and four tabs.",
  },
  {
    value: "astra",
    name: "Astra 6.3",
    shortName: "Astra",
    description:
      "Report and decisions first, a compact branching agent tree, a searchable lineup history, and Next in lineup folded into the sidebar.",
    mobileDescription:
      "Decisions and report first, a branching agent tree, and Next in lineup in the thread list.",
  },
];

export const factoryUiVariantOption = (variant: FactoryUiVariant) =>
  factoryUiVariants.find(({ value }) => value === variant) ?? factoryUiVariants[0]!;

/** How the Astra design names a turn. The other two use the board's own step names. */
export const astraTurnActivity: Record<FactoryTurnRole, string> = {
  plan: "Planning the work",
  execute: "Implementing changes",
  repair: "Fixing issues",
  review: "Reviewing changes",
  emergency: "Responding to incident",
  rollout: "Verifying rollout",
  custom: "Working on request",
};
