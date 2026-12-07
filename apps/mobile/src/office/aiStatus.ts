import { useEffect, useState } from "react";
import { api, ApiError } from "../api";

export type AskStatus = {
  available: boolean;
  mode: "full" | "help" | "off";
  suggestions: string[];
  ai: { connected: boolean; dailyCap: number; usedToday: number; canDraft: boolean };
};

export type AskStatusState = { loading: boolean; status: AskStatus | null; error: string };

/** GET /ask once. A 404 (Ask not turned on for this install) is "not available", not an error. */
export function useAskStatus(): AskStatusState {
  const [state, setState] = useState<AskStatusState>({ loading: true, status: null, error: "" });
  useEffect(() => {
    let live = true;
    api<AskStatus>("/ask")
      .then((status) => live && setState({ loading: false, status, error: "" }))
      .catch((err) => {
        if (!live) return;
        if (err instanceof ApiError && err.status === 404) setState({ loading: false, status: { available: false, mode: "off", suggestions: [], ai: { connected: false, dailyCap: 0, usedToday: 0, canDraft: false } }, error: "" });
        else setState({ loading: false, status: null, error: err instanceof ApiError && err.status === 0 ? "Offline. Ask needs a connection." : "Ask isn't reachable right now." });
      });
    return () => { live = false; };
  }, []);
  return state;
}
