import assert from "node:assert/strict";
import test from "node:test";
import { one, run } from "../src/db";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

// Dispatch timeline drag-to-reschedule: /calendar/move validation, overlap heads-up, estimate status kept.
const CREW_LEAD = "lukekeenum@gmail.com";
type Ctx = ReturnType<typeof createContext>;
const send = (ctx: Ctx, method: string, path: string, token: string, body?: unknown) =>
  ctx.app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const iso = (hour: number, minute = 0) => new Date(Date.UTC(2031, 2, 4, hour + 6, minute)).toISOString();

function keysIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysIn(item, found));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) (found.add(key), keysIn(item, found));
  return found;
}

async function newEstimate(ctx: Ctx, token: string, last: string) {
  const response = await send(ctx, "POST", "/estimates", token, { firstName: "Timeline", lastName: last, address1: "1 Test St", city: "Pensacola" });
  assert.equal(response.status, 201, await response.clone().text());
  return (await response.json()).estimate.id as string;
}

test("dispatch timeline move: validates times, warns about overlaps, keeps an approved estimate's status, crew can't move", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const calendar = await (await send(ctx, "GET", "/calendar", dawn.token)).json();
  const person = calendar.people[0].id as string;
  for (const key of ["unitCost", "cost", "profit", "margin"]) assert.equal(keysIn(calendar).has(key), false, `/calendar leaked ${key}`);

  const first = await newEstimate(ctx, dawn.token, "First");
  const moved = await send(ctx, "POST", "/calendar/move", dawn.token, { kind: "estimate", id: first, assigneeUserId: person, startsAt: iso(9), endsAt: iso(10) });
  assert.equal(moved.status, 200, await moved.clone().text());
  assert.deepEqual((await moved.json()).conflicts, []);
  assert.equal(one<{ status: string }>(ctx.db, `SELECT status FROM estimates WHERE id = ?`, first)?.status, "scheduled");

  const second = await newEstimate(ctx, dawn.token, "Second");
  const clash = await (await send(ctx, "POST", "/calendar/move", dawn.token, { kind: "estimate", id: second, assigneeUserId: person, startsAt: iso(9, 30), endsAt: iso(10, 30) })).json();
  assert.ok(clash.conflicts.some((item: { id: string }) => item.id === first), "overlap with the first visit is reported");
  const later = await (await send(ctx, "POST", "/calendar/move", dawn.token, { kind: "estimate", id: second, assigneeUserId: person, startsAt: iso(10), endsAt: iso(11) })).json();
  assert.deepEqual(later.conflicts, [], "back-to-back visits are not a conflict");

  for (const bad of [
    { startsAt: iso(11), endsAt: iso(10) },
    { startsAt: iso(11), endsAt: iso(11) },
    { startsAt: "not-a-date", endsAt: iso(11) },
    { startsAt: iso(11) },
    { startsAt: iso(8), endsAt: new Date(Date.parse(iso(8)) + 40 * 86_400_000).toISOString() },
  ]) {
    const response = await send(ctx, "POST", "/calendar/move", dawn.token, { kind: "estimate", id: first, ...bad });
    assert.equal(response.status, 400, JSON.stringify(bad));
  }

  run(ctx.db, `UPDATE estimates SET status = 'customer_approved' WHERE id = ?`, first);
  assert.equal((await send(ctx, "POST", "/calendar/move", dawn.token, { kind: "estimate", id: first, assigneeUserId: null, startsAt: iso(13), endsAt: iso(14) })).status, 200);
  const after = one<{ status: string; assignee_user_id: string | null }>(ctx.db, `SELECT status, assignee_user_id FROM estimates WHERE id = ?`, first);
  assert.equal(after?.status, "customer_approved", "moving an approved estimate doesn't knock it back to scheduled");
  assert.equal(after?.assignee_user_id, null, "dropping on Unassigned clears the assignee");

  const crew = await login(ctx.app, CREW_LEAD);
  assert.equal((await send(ctx, "POST", "/calendar/move", crew.token, { kind: "estimate", id: second, startsAt: iso(15), endsAt: iso(16) })).status, 403);
  assert.equal((await send(ctx, "POST", "/calendar/move", dawn.token, { kind: "estimate", id: "est_nope", startsAt: iso(15), endsAt: iso(16) })).status, 404);
  assert.equal((await send(ctx, "POST", "/calendar/move", dawn.token, { kind: "estimate", id: second, assigneeUserId: "usr_not_here", startsAt: iso(15), endsAt: iso(16) })).status, 400);
});
