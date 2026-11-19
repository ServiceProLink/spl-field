"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { colorForName, initials } from "@/lib/palette";

type User = { id: string; name: string; email: string; phone: string | null; role: string; active: boolean };

export default function TeamPage() {
  const [users, setUsers] = useState<User[]>([]);

  useEffect(() => {
    api<{ users: User[] }>("/users").then((data) => setUsers(data.users)).catch(() => setUsers([]));
  }, []);

  return (
    <div>
      <h1 className="text-2xl font-medium">Team members</h1>
      <div className="mt-3 overflow-x-auto rounded-lg border border-line bg-white">
        <table className="min-w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase text-muted"><tr><th className="px-3 py-2">Name</th><th className="px-3 py-2">Role</th><th className="px-3 py-2">Email</th><th className="px-3 py-2">Active</th></tr></thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id} className="border-t border-line">
                <td className="px-3 py-2">
                  <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] text-white" style={{ background: colorForName(user.name) }}>{initials(user.name)}</span>
                  {user.name}
                </td>
                <td className="px-3 py-2">{user.role}</td>
                <td className="px-3 py-2">{user.email}</td>
                <td className="px-3 py-2">{user.active ? "Yes" : "No"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
