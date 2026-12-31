"use client";

import { createMediaUrlClient, type SignedMediaResponse } from "@serviceprolink/shared";
import { API_URL, api, getToken } from "@/lib/api";

export const mediaUrls = createMediaUrlClient({
  session() {
    const token = getToken();
    return token ? { base: API_URL, token } : null;
  },
  request(paths, session) {
    if (getToken() !== session.token) return Promise.reject(new Error("The signed-in session changed."));
    return api<SignedMediaResponse>("/media/signed-urls", { method: "POST", body: JSON.stringify({ paths }) });
  },
});

export async function fetchMedia(path: string): Promise<Response> {
  return fetch(await mediaUrls.get(path), { referrerPolicy: "no-referrer" });
}
