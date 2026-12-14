import { createFileRoute } from "@tanstack/react-router";
import { GraphPage } from "../components/graph/GraphPage";

function parameter(value: unknown) {
  return typeof value === "string" && value.length <= 200 && value.trim() ? value : undefined;
}

export const Route = createFileRoute("/_chat/graph")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): { env?: string | undefined; node?: string | undefined } => ({
    env: parameter(raw.env),
    node: parameter(raw.node),
  }),
  component: GraphPage,
});
