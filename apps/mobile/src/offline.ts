import AsyncStorage from "@react-native-async-storage/async-storage";
import { OfflineQueue, type OfflineAction } from "@serviceprolink/shared";
import { api, ApiError, apiUrl, bindOfflineQueue, getToken } from "./api";

const storage = {
  getItem: async (key: string) => (await bindOfflineQueue()).getItem(key),
  setItem: async (key: string, value: string) => (await bindOfflineQueue()).setItem(key, value),
  bind: bindOfflineQueue,
};

export const queue = new OfflineQueue(storage);

export async function runOrQueue(action: OfflineAction, attempt: () => Promise<void>): Promise<"sent" | "queued"> {
  const original = new OfflineQueue(await bindOfflineQueue());
  try {
    await attempt();
    return "sent";
  } catch (error) {
    if (error instanceof ApiError && error.status !== 0) throw error;
    await original.enqueue(action);
    return "queued";
  }
}

const LAST_SYNC_KEY = "spl.lastSyncAt";
export async function lastSyncedAt(): Promise<string | null> {
  return AsyncStorage.getItem(LAST_SYNC_KEY);
}

export async function flushQueue(): Promise<{ sent: number; kept: number; error?: string }> {
  const startToken = await getToken();
  const startBase = apiUrl();
  if (!startToken) {
    const kept = await queue.list();
    return { sent: 0, kept: kept.length };
  }
  const original = new OfflineQueue(await bindOfflineQueue());
  if ((await getToken()) !== startToken || apiUrl() !== startBase) return { sent: 0, kept: 0 };
  const result = await original.flush(async (action) => {
    if ((await getToken()) !== startToken || apiUrl() !== startBase) throw new Error("The signed-in session changed.");
    await dispatch(action);
  });
  // Gap 31: remember when the phone last reached the server with nothing left waiting (shown on More > Sync).
  if (!result.kept.length && (await getToken()) === startToken && apiUrl() === startBase) await AsyncStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
  return { sent: result.sent.length, kept: result.kept.length, error: result.kept[0]?.lastError };
}

async function dispatch(action: OfflineAction): Promise<void> {
  switch (action.kind) {
    case "start_job":
      await api(`/jobs/${action.jobId}/start`, { method: "POST" });
      return;
    case "complete_job":
      await api(`/jobs/${action.jobId}/complete`, { method: "POST", body: JSON.stringify(action.notifyCustomer === false ? { notifyCustomer: false } : {}) });
      return;
    case "checklist":
      await api(`/jobs/${action.jobId}/checklist/${action.itemId}`, {
        method: "POST",
        body: JSON.stringify({ completed: action.completed, reading: action.reading ?? null, note: action.note ?? null, ...(action.value !== undefined ? { value: action.value } : {}) }),
      });
      return;
    case "photo":
      await api(`/jobs/${action.jobId}/photos`, {
        method: "POST",
        body: JSON.stringify({
          contentType: action.contentType,
          dataBase64: action.dataBase64,
          checklistItemId: action.checklistItemId,
          category: action.category,
          caption: action.caption ?? null,
        }),
      });
      return;
    case "estimate_photo":
      await api(`/estimates/${action.estimateId}/photos`, {
        method: "POST",
        body: JSON.stringify({ contentType: action.contentType, dataBase64: action.dataBase64, category: action.category, caption: action.caption ?? null }),
      });
      return;
    case "message":
      await api(`/jobs/${action.jobId}/messages`, {
        method: "POST",
        body: JSON.stringify({ body: action.body, templateKey: action.templateKey, eta: action.eta }),
      });
      return;
    case "note":
      await api(`/jobs/${action.jobId}/notes`, { method: "POST", body: JSON.stringify({ body: action.body }) });
      return;
    case "clock":
      await api(`/jobs/${action.jobId}/time`, { method: "POST", body: JSON.stringify({ direction: action.direction }) });
      return;
    case "signature":
      await api(`/jobs/${action.jobId}/signature`, {
        method: "POST",
        body: JSON.stringify({ signerName: action.signerName, strokes: action.strokes }),
      });
      return;
    default:
      return;
  }
}
