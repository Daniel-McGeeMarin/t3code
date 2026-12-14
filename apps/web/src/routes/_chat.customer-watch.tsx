import { createFileRoute } from "@tanstack/react-router";
import { CustomerWatchPage } from "../components/CustomerWatchPage";

export const Route = createFileRoute("/_chat/customer-watch")({
  validateSearch: (raw: Record<string, unknown>): { incident?: string | undefined } => ({
    incident:
      typeof raw.incident === "string" && raw.incident.length <= 128 ? raw.incident : undefined,
  }),
  component: CustomerWatchPage,
});
