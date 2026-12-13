"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { api, clearToken, getToken } from "@/lib/api";

export default function HomePage() {
  const router = useRouter();
  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    api<{ viewer: { oversight?: boolean } }>("/dealsteward/bootstrap")
      .then((boot) => router.replace(boot.viewer.oversight ? "/oversight" : "/pipeline"))
      .catch(() => {
        clearToken();
        router.replace("/login");
      });
  }, [router]);
  return <p className="text-muted">Opening DealSteward…</p>;
}
