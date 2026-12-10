"use client";

import { useEffect, useState } from "react";
import { mobileAccess, type MobileAccess, type MobileAccessInput } from "@serviceprolink/shared";
import { api } from "@/lib/api";

/**
 * The signed-in person's role + Team-page switches, as the same access flags the phone uses (Dec 10 2026).
 * Used only to hide controls the API would refuse (for example a dispatcher whose "Add and edit jobs" switch is off).
 * One /auth/me call is shared by every component on the page.
 */
let cached: Promise<MobileAccessInput> | null = null;

function load(): Promise<MobileAccessInput> {
  if (!cached) {
    cached = api<{ user?: { role?: string }; features?: MobileAccessInput["features"]; permissions?: MobileAccessInput["permissions"] }>("/auth/me")
      .then((me) => ({ role: me.user?.role ?? null, features: me.features ?? null, permissions: me.permissions ?? null }))
      .catch(() => {
        cached = null;
        return { role: null, features: null, permissions: null };
      });
  }
  return cached;
}

/** null until /auth/me answers. */
export function useMyAccess(): MobileAccess | null {
  const [access, setAccess] = useState<MobileAccess | null>(null);
  useEffect(() => {
    let live = true;
    void load().then((input) => { if (live) setAccess(mobileAccess(input)); });
    return () => { live = false; };
  }, []);
  return access;
}
