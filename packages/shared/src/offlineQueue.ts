export type OfflineAction =
  | { kind: "start_job"; jobId: string }
  | { kind: "complete_job"; jobId: string; notifyCustomer?: boolean }
  | {
      kind: "checklist";
      jobId: string;
      itemId: string;
      completed: boolean;
      reading?: string | null;
      note?: string | null;
      /** Answer for text / pass-fail / select items (HCP-style checklist types). */
      value?: string | string[] | null;
    }
  | {
      kind: "photo";
      jobId: string;
      checklistItemId?: string | null;
      category: "before" | "prep" | "during" | "after" | "issue";
      caption?: string | null;
      contentType: string;
      dataBase64: string;
    }
  | {
      kind: "estimate_photo";
      estimateId: string;
      category: "site" | "measurement" | "issue";
      caption?: string | null;
      contentType: string;
      dataBase64: string;
    }
  | { kind: "message"; jobId: string; body?: string; templateKey?: string; eta?: string }
  | { kind: "note"; jobId: string; body: string }
  | { kind: "clock"; jobId: string; direction: "in" | "out" }
  | { kind: "signature"; jobId: string; signerName: string; strokes: SignatureStroke[] };

export type SignaturePoint = { x: number; y: number };
export type SignatureStroke = { points: SignaturePoint[] };

export type QueuedOfflineAction = {
  id: string;
  createdAt: string;
  attempts: number;
  lastError?: string;
  action: OfflineAction;
};

export interface KeyValueStore {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  /** Optional: keep an operation tied to the user who started it. */
  bind?(): Promise<KeyValueStore>;
}

export const OFFLINE_QUEUE_KEY = "serviceprolink.offlineQueue.v1";

export function memoryStore(): KeyValueStore {
  const values = new Map<string, string>();
  return {
    getItem(key) {
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
  };
}

export class OfflineQueue {
  constructor(
    private readonly store: KeyValueStore,
    private readonly key = OFFLINE_QUEUE_KEY,
  ) {}

  async list(): Promise<QueuedOfflineAction[]> {
    const raw = await this.store.getItem(this.key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedOfflineAction[]) : [];
  }

  async count(): Promise<number> {
    return (await this.list()).length;
  }

  private async save(items: QueuedOfflineAction[]): Promise<void> {
    await this.store.setItem(this.key, JSON.stringify(items));
  }

  async enqueue(action: OfflineAction, now = new Date()): Promise<QueuedOfflineAction> {
    if (this.store.bind) return new OfflineQueue(await this.store.bind(), this.key).enqueue(action, now);
    const items = await this.list();
    const item: QueuedOfflineAction = {
      id: globalThis.crypto.randomUUID(),
      createdAt: now.toISOString(),
      attempts: 0,
      action,
    };
    items.push(item);
    await this.save(items);
    return item;
  }

  /**
   * Sends queued actions in order. Stops at the first failure so a later
   * "complete" cannot land before the checklist photo that was queued first.
   */
  async flush(
    send: (action: OfflineAction) => Promise<void>,
  ): Promise<{ sent: string[]; kept: QueuedOfflineAction[] }> {
    if (this.store.bind) return new OfflineQueue(await this.store.bind(), this.key).flush(send);
    const items = await this.list();
    const sent: string[] = [];
    const kept: QueuedOfflineAction[] = [];
    let blocked = false;
    for (const item of items) {
      if (blocked) {
        kept.push(item);
        continue;
      }
      try {
        await send(item.action);
        sent.push(item.id);
      } catch (error) {
        blocked = true;
        kept.push({
          ...item,
          attempts: item.attempts + 1,
          lastError: error instanceof Error ? error.message : "Sync failed",
        });
      }
    }
    await this.save(kept);
    return { sent, kept };
  }

  async clear(): Promise<void> {
    await this.save([]);
  }
}
