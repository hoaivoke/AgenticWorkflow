import { createFileRoute } from "@tanstack/react-router";

import { AgentsDashboard } from "../pm/AgentsDashboard";

export const Route = createFileRoute("/_chat/agents")({
  component: AgentsDashboard,
});
