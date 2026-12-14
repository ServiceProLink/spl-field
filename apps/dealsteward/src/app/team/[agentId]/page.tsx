"use client";

import { useParams } from "next/navigation";
import { AgentDashboard } from "@/components/Dashboard";

export default function AgentReadOnlyPage() {
  const params = useParams<{ agentId: string }>();
  return (
    <div>
      <p className="mb-3 text-[12px] text-muted">Read only. This is that agent's dashboard.</p>
      <AgentDashboard agentId={params.agentId} />
    </div>
  );
}
