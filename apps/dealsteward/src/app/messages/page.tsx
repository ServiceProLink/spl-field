"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { displayAddress } from "@/lib/format";
import { Avatar, EmptyState, PageHeader, Panel, SkeletonRows } from "@/components/ui";

type Row = {
  id: string;
  name: string;
  propertyAddress: string;
  lastBody: string | null;
  lastStatus: string | null;
  lastChannel: string | null;
  unreadCount: number;
  draftCount: number;
};

function label(row: Row): { text: string; className: string } {
  if (row.unreadCount > 0) return { text: "Unread", className: "bg-[#fdecec] text-coral" };
  if (row.lastStatus === "draft" || row.draftCount > 0) return { text: "Draft", className: "bg-[#f8f1e3] text-[#7a5410]" };
  if (row.lastChannel === "note") return { text: "Note", className: "bg-[#eef1f4] text-[#3c4654]" };
  return { text: "Caught up", className: "bg-[#eef6f4] text-[#0c5c52]" };
}

export default function MessagesPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ conversations: Row[] }>("/dealsteward/inbox").then((data) => setRows(data.conversations)).catch((err: Error) => setError(err.message));
  }, []);

  return (
    <div data-testid="messages-screen" className="mx-auto max-w-3xl">
      <PageHeader title="Messages" detail="One conversation per client. Drafts stay here until you approve them." />
      <p className="-mt-3 mb-4 text-[13px] text-muted">Looking for your brokerage? <Link href="/team-chat" className="font-semibold text-teal underline" data-testid="team-chat-link">Open team chat</Link></p>
      {error ? <p className="mb-3 text-sm text-coral">{error}</p> : null}
      {rows === null && !error ? <Panel className="p-4"><SkeletonRows /></Panel> : (
        <Panel>
          {(rows ?? []).length === 0 ? <EmptyState title="No conversations yet" detail="A text, email, or note shows up here as soon as you save one." /> : (rows ?? []).map((row) => {
            const status = label(row);
            return (
              <Link key={row.id} href={`/messages/${row.id}`} className="flex items-start gap-3 border-b border-line px-4 py-3 last:border-b-0 transition-colors hover:bg-paper" data-testid={`conversation-${row.id}`}>
                <Avatar name={row.name} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[14px] font-medium">{row.name}</span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${status.className}`}>{status.text}</span>
                  </span>
                  <span className="mt-0.5 block truncate text-[12px] text-muted">{displayAddress(row.propertyAddress)}</span>
                  {row.lastBody ? <span className="mt-1 block truncate text-[13px] text-ink/80">{row.lastBody}</span> : null}
                </span>
              </Link>
            );
          })}
        </Panel>
      )}
    </div>
  );
}
