"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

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

function label(row: Row) {
  if (row.unreadCount > 0) return "Unread";
  if (row.lastStatus === "draft" || row.draftCount > 0) return "Draft waiting";
  if (row.lastChannel === "note") return "Note";
  return "Caught up";
}

export default function MessagesPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ conversations: Row[] }>("/dealsteward/inbox").then((data) => setRows(data.conversations)).catch((err: Error) => setError(err.message));
  }, []);

  return (
    <div data-testid="messages-screen">
      <h1 className="text-2xl">Messages</h1>
      <p className="mt-1 text-sm text-muted">One conversation per client. Drafts stay here until you approve them.</p>
      {error ? <p className="mt-3 text-sm text-coral">{error}</p> : null}
      <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-white">
        {rows.map((row) => (
          <li key={row.id}>
            <Link href={`/messages/${row.id}`} className="block px-3 py-2" data-testid={`conversation-${row.id}`}>
              <span className="font-semibold">{row.name}</span>
              <span className="text-xs text-brass"> · {label(row)}</span>
              <span className="block text-xs text-muted">{row.propertyAddress}</span>
              {row.lastBody ? <span className="mt-0.5 block truncate text-sm">{row.lastBody}</span> : null}
            </Link>
          </li>
        ))}
        {rows.length === 0 ? <li className="px-3 py-3 text-sm text-muted">No conversations yet.</li> : null}
      </ul>
    </div>
  );
}
