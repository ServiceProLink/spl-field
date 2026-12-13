import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../src/db";
import { ensureDealStewardDemo } from "../src/dealsteward/demo";
import { auth, createContext } from "./helpers";

async function call(ctx: ReturnType<typeof createContext>, token: string | null, method: string, path: string, body?: unknown) {
  const response = await ctx.app.request(path, {
    method,
    headers: token ? auth(token) : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: Record<string, any> = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: response.status, data, text };
}

test("calendar drag saves a showing immediately and a contract deadline only when asked", async () => {
  const ctx = createContext();
  ensureDealStewardDemo(ctx.db, ctx.now.value, ctx.uploadDir);
  const maya = (await call(ctx, null, "POST", "/dealsteward/demo/session", { persona: "maya" })).data.token as string;
  const priya = (await call(ctx, null, "POST", "/dealsteward/demo/session", { persona: "priya" })).data.token as string;

  const showing = await call(ctx, maya, "POST", "/dealsteward/calendar/events", {
    title: "Drag me showing",
    eventType: "showing",
    startAt: "2026-12-15T18:00:00.000Z",
    endAt: "2026-12-15T19:00:00.000Z",
    timezone: "America/New_York",
  });
  assert.equal(showing.status, 201, showing.text);
  const moved = await call(ctx, maya, "PATCH", `/dealsteward/calendar/events/${showing.data.event.id}`, {
    startAt: "2026-12-18T22:00:00.000Z",
    endAt: "2026-12-18T23:00:00.000Z",
  });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.data.event.startAt, "2026-12-18T22:00:00.000Z");
  assert.equal(one<{ start_at: string }>(ctx.db, `SELECT start_at FROM deal_events WHERE id = ?`, showing.data.event.id)?.start_at, "2026-12-18T22:00:00.000Z");

  const before = one<{ due_date: string }>(ctx.db, `SELECT due_date FROM deal_deadlines WHERE id = 'ddl_ds_inspection'`)!.due_date;
  assert.equal((await call(ctx, priya, "PATCH", "/dealsteward/calendar/deadlines/ddl_ds_inspection", { dueDate: "2026-12-26" })).status, 404);
  const shifted = await call(ctx, maya, "PATCH", "/dealsteward/calendar/deadlines/ddl_ds_inspection", { dueDate: "2026-12-26" });
  assert.equal(shifted.status, 200, shifted.text);
  assert.equal(shifted.data.deadline.title, "inspection deadline");
  assert.equal(shifted.data.deadline.startAt.slice(0, 10), "2026-12-26");
  assert.equal(one<{ due_date: string }>(ctx.db, `SELECT due_date FROM deal_deadlines WHERE id = 'ddl_ds_inspection'`)?.due_date, "2026-12-26");
  const undone = await call(ctx, maya, "PATCH", "/dealsteward/calendar/deadlines/ddl_ds_inspection", { dueDate: before });
  assert.equal(undone.status, 200);
  assert.equal(one<{ due_date: string }>(ctx.db, `SELECT due_date FROM deal_deadlines WHERE id = 'ddl_ds_inspection'`)?.due_date, before);

  const created = await call(ctx, maya, "POST", "/dealsteward/calendar/deadlines", { dealId: "deal_ds_buyer", type: "escrow", dueDate: "2026-12-20" });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.data.deadline.eventType, "escrow");
  assert.equal((await call(ctx, priya, "POST", "/dealsteward/calendar/deadlines", { dealId: "deal_ds_buyer", type: "escrow", dueDate: "2026-12-21" })).status, 404);
  assert.equal((await call(ctx, maya, "POST", "/dealsteward/calendar/deadlines", { type: "escrow", dueDate: "2026-12-21" })).status, 400);
});
