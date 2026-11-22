import assert from "node:assert/strict";
import test from "node:test";
import { many, one } from "../src/db";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createAssignedJob, createContext, login } from "./helpers";

// "Everything we create can be edited or deleted": deletes go to Recently deleted (restorable), money history is never deleted,
// field techs can't delete customers/estimates/jobs/invoices, and the trash never exposes cost data.
const OWNER = "rickmauro1@hotmail.com";
const CREW_LEAD = "lukekeenum@gmail.com";
type Ctx = ReturnType<typeof createContext>;

async function json<T = any>(response: Response): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`not json (${response.status}): ${text.slice(0, 200)}`);
  }
}
const send = (ctx: Ctx, method: string, path: string, token: string, body?: unknown) =>
  ctx.app.request(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

function keysIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysIn(item, found));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) (found.add(key), keysIn(item, found));
  return found;
}

async function trashIdFor(ctx: Ctx, token: string, recordId: string) {
  const items = (await json(await send(ctx, "GET", "/trash", token))).items as { id: string; recordId: string }[];
  const found = items.find((item) => item.recordId === recordId);
  assert.ok(found, `${recordId} should be in Recently deleted`);
  return found.id;
}

test("customer edit: office edits contact details with validation; crew can't", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const { jobId } = await createAssignedJob(ctx);
  const customerId = (await json(await send(ctx, "GET", `/jobs/${jobId}`, dawn.token))).job.customer.id as string;
  const ok = await send(ctx, "PATCH", `/customers/${customerId}`, dawn.token, { firstName: "Pat", lastName: "Edited", email: "pat.edited@example.com", phone: "(850) 555-0199", address1: "12 New St", city: "Navarre", state: "FL", postalCode: "32566" });
  assert.equal(ok.status, 200, await ok.clone().text());
  const after = (await json(await send(ctx, "GET", `/customers/${customerId}`, dawn.token))).customer;
  assert.equal(after.firstName, "Pat");
  assert.equal(after.lastName, "Edited");
  assert.equal(after.email, "pat.edited@example.com");
  assert.equal(after.city, "Navarre");
  assert.ok(String(after.phone).endsWith("8505550199"));
  for (const bad of [{ firstName: "" }, { email: "nope" }, { phone: "12" }, { firstName: { x: 1 } }, { city: "x".repeat(500) }]) {
    assert.equal((await send(ctx, "PATCH", `/customers/${customerId}`, dawn.token, bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  const crew = await login(ctx.app, CREW_LEAD);
  assert.equal((await send(ctx, "PATCH", `/customers/${customerId}`, crew.token, { firstName: "Crew" })).status, 403);
});

test("estimate delete: crew blocked, office deletes to Recently deleted, public link dies, restore brings back options and lines", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const created = (await json(await send(ctx, "POST", "/estimates", dawn.token, { firstName: "Trash", lastName: "Test", address1: "1 Test St", city: "Pensacola" }))).estimate;
  const optionId = created.options[0].id;
  assert.equal((await send(ctx, "PATCH", `/estimates/${created.id}`, dawn.token, { optionId, lines: [{ kind: "service", name: "Flake floor", qty: 400, unitPrice: 6 }] })).status, 200);
  const crew = await login(ctx.app, CREW_LEAD);
  assert.equal((await send(ctx, "DELETE", `/estimates/${created.id}`, crew.token)).status, 403, "field techs can't delete estimates");
  const preview = (await json(await send(ctx, "GET", `/delete-preview/estimate/${created.id}`, dawn.token))).preview;
  assert.equal(preview.canDelete, true);
  assert.equal(preview.blocked, null);
  assert.match(preview.label, /Estimate/);
  const crewPreview = (await json(await send(ctx, "GET", `/delete-preview/estimate/${created.id}`, crew.token))).preview;
  assert.equal(crewPreview.canDelete, false);

  assert.equal((await send(ctx, "DELETE", `/estimates/${created.id}`, dawn.token)).status, 200);
  assert.equal((await send(ctx, "GET", `/estimates/${created.id}`, dawn.token)).status, 404);
  assert.equal((await ctx.app.request(`/public/estimates/${created.publicToken}`)).status, 404, "customer link stops working");
  assert.equal((await send(ctx, "DELETE", `/estimates/${created.id}`, dawn.token)).status, 404, "double delete is a clean 404");
  const listed = (await json(await send(ctx, "GET", "/estimates", dawn.token))).estimates as { id: string }[];
  assert.equal(listed.some((item) => item.id === created.id), false);

  const trash = await json(await send(ctx, "GET", "/trash", dawn.token));
  for (const key of ["unitCost", "cost", "profit", "payload", "payload_json", "rows"]) assert.equal(keysIn(trash).has(key), false, `trash list exposed ${key}`);
  const trashId = await trashIdFor(ctx, dawn.token, created.id);
  assert.equal((await send(ctx, "POST", `/trash/${trashId}/restore`, crew.token)).status, 403);
  assert.equal((await send(ctx, "POST", `/trash/${trashId}/restore`, dawn.token)).status, 200);
  const back = (await json(await send(ctx, "GET", `/estimates/${created.id}`, dawn.token))).estimate;
  assert.equal(back.options[0].lines[0].name, "Flake floor");
  assert.equal(back.options[0].lines[0].qty, 400);
  assert.equal((await send(ctx, "POST", `/trash/${trashId}/restore`, dawn.token)).status, 404, "can't restore twice");
});

test("customer delete cascades jobs/notes/unpaid invoices, keeps expenses and hours (unlinked), restore relinks everything", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const owner = await login(ctx.app, OWNER);
  const { jobId } = await createAssignedJob(ctx);
  const customerId = (await json(await send(ctx, "GET", `/jobs/${jobId}`, dawn.token))).job.customer.id as string;
  assert.equal((await send(ctx, "POST", `/jobs/${jobId}/notes`, dawn.token, { body: "Gate code 1234" })).status, 201);
  const invoice = (await json(await send(ctx, "POST", `/jobs/${jobId}/invoice`, owner.token))).invoice;
  const expense = (await json(await send(ctx, "POST", "/expenses", owner.token, { vendor: "Supply Co", category: "Materials", amount: 120, spentOn: "2026-10-05", jobId }))).expense;
  assert.ok(expense?.id, "expense created");

  const preview = (await json(await send(ctx, "GET", `/delete-preview/customer/${customerId}`, dawn.token))).preview;
  assert.equal(preview.counts.jobs, 1);
  assert.equal(preview.counts.invoices, 1);
  assert.equal(preview.counts.notes, 1);
  assert.ok(preview.warnings.some((line: string) => /Expenses/.test(line)));

  const crew = await login(ctx.app, CREW_LEAD);
  assert.equal((await send(ctx, "DELETE", `/customers/${customerId}`, crew.token)).status, 403, "field techs can't delete customers");
  assert.equal((await send(ctx, "DELETE", `/customers/${customerId}`, dawn.token)).status, 200);
  assert.equal((await send(ctx, "GET", `/customers/${customerId}`, dawn.token)).status, 404);
  assert.equal((await send(ctx, "GET", `/jobs/${jobId}`, dawn.token)).status, 404);
  assert.equal((await send(ctx, "GET", `/invoices/${invoice.id}`, owner.token)).status, 404);
  assert.equal(one<{ job_id: string | null }>(ctx.db, `SELECT job_id FROM expenses WHERE id = ?`, expense.id)?.job_id, null, "expense kept, unlinked");
  for (const path of ["/customers", "/jobs", "/invoices", "/calendar", "/pipeline"]) assert.ok((await send(ctx, "GET", path, owner.token)).status < 500, `${path} still loads`);

  const trashId = await trashIdFor(ctx, dawn.token, customerId);
  assert.equal((await send(ctx, "POST", `/trash/${trashId}/restore`, dawn.token)).status, 200);
  const job = (await json(await send(ctx, "GET", `/jobs/${jobId}`, dawn.token))).job;
  assert.ok(job.notes.some((note: { body: string }) => note.body === "Gate code 1234"));
  assert.equal((await send(ctx, "GET", `/invoices/${invoice.id}`, owner.token)).status, 200);
  assert.equal(one<{ job_id: string | null }>(ctx.db, `SELECT job_id FROM expenses WHERE id = ?`, expense.id)?.job_id, jobId, "expense relinked");
});

test("money is never deleted: a paid invoice blocks deleting it, its job and its customer; invoice lines lock but title/due date stay editable", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const { jobId } = await createAssignedJob(ctx);
  const customerId = (await json(await send(ctx, "GET", `/jobs/${jobId}`, dawn.token))).job.customer.id as string;
  const invoice = (await json(await send(ctx, "POST", `/jobs/${jobId}/invoice`, owner.token))).invoice;

  const edited = await send(ctx, "PATCH", `/invoices/${invoice.id}`, dawn.token, { title: "Garage floor", dueDate: "2026-12-31", lines: [{ name: "Garage floor coating", qty: 2, unitPrice: 750 }, { name: "Stem wall", qty: 1, unitPrice: 100 }] });
  assert.equal(edited.status, 200, await edited.clone().text());
  const after = (await edited.json()).invoice;
  assert.equal(after.subtotal, 1600);
  assert.equal(after.dueDate, "2026-12-31");
  assert.equal(after.lines.some((line: Record<string, unknown>) => "unitCost" in line), false);
  for (const bad of [{ lines: [] }, { lines: [{ name: "", qty: 1, unitPrice: 1 }] }, { lines: [{ name: "x", qty: -1, unitPrice: 1 }] }, { dueDate: "soon" }]) {
    assert.equal((await send(ctx, "PATCH", `/invoices/${invoice.id}`, dawn.token, bad)).status, 400, JSON.stringify(bad));
  }
  const crew = await login(ctx.app, CREW_LEAD);
  assert.equal((await send(ctx, "PATCH", `/invoices/${invoice.id}`, crew.token, { title: "x" })).status, 403);
  assert.equal((await send(ctx, "DELETE", `/invoices/${invoice.id}`, crew.token)).status, 403);

  assert.equal((await send(ctx, "POST", `/invoices/${invoice.id}/payments`, owner.token, { method: "check", amount: 500 })).status, 201);
  assert.equal((await send(ctx, "PATCH", `/invoices/${invoice.id}`, dawn.token, { lines: [{ name: "Cheaper", qty: 1, unitPrice: 1 }] })).status, 409);
  assert.equal((await send(ctx, "PATCH", `/invoices/${invoice.id}`, dawn.token, { dueDate: "2027-01-15" })).status, 200);
  for (const [kind, recordId, path] of [["invoice", invoice.id, `/invoices/${invoice.id}`], ["job", jobId, `/jobs/${jobId}`], ["customer", customerId, `/customers/${customerId}`]]) {
    const preview = (await json(await send(ctx, "GET", `/delete-preview/${kind}/${recordId}`, owner.token))).preview;
    assert.match(String(preview.blocked), /\$500\.00 in recorded payments/);
    const response = await send(ctx, "DELETE", path, owner.token);
    assert.equal(response.status, 409, `${kind} with a payment can't be deleted`);
  }
  assert.equal((await send(ctx, "GET", `/jobs/${jobId}`, owner.token)).status, 200);
});

test("notes, photos, time entries, price book, events, leads, lead sources: edit/delete rules and restore order", async () => {
  const ctx = createContext();
  const owner = await login(ctx.app, OWNER);
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const { jobId } = await createAssignedJob(ctx);
  await send(ctx, "POST", `/jobs/${jobId}/notes`, dawn.token, { body: "Office note" });
  await send(ctx, "POST", `/jobs/${jobId}/notes`, crew.token, { body: "Crew note" });
  const notes = many<{ id: string; body: string }>(ctx.db, `SELECT id, body FROM notes WHERE job_id = ?`, jobId);
  const officeNote = notes.find((note) => note.body === "Office note")!.id;
  const crewNote = notes.find((note) => note.body === "Crew note")!.id;
  assert.equal((await send(ctx, "PATCH", `/notes/${crewNote}`, crew.token, { body: "Crew note, fixed" })).status, 200, "author edits own note");
  assert.equal((await send(ctx, "PATCH", `/notes/${officeNote}`, crew.token, { body: "hijack" })).status, 403, "crew can't edit the office's note");
  assert.equal((await send(ctx, "PATCH", `/notes/${crewNote}`, dawn.token, { body: "" })).status, 400);
  assert.equal((await send(ctx, "DELETE", `/notes/${officeNote}`, crew.token)).status, 403);
  assert.equal((await send(ctx, "DELETE", `/notes/${crewNote}`, crew.token)).status, 200, "author deletes own note");

  // Restore order: a note whose job is also deleted needs the job back first.
  assert.equal((await send(ctx, "DELETE", `/notes/${officeNote}`, dawn.token)).status, 200);
  const noteTrash = await trashIdFor(ctx, dawn.token, officeNote);
  assert.equal((await send(ctx, "DELETE", `/jobs/${jobId}`, dawn.token)).status, 200);
  const restoreEarly = await send(ctx, "POST", `/trash/${noteTrash}/restore`, dawn.token);
  assert.equal(restoreEarly.status, 409);
  assert.equal((await restoreEarly.json()).error?.code ?? "RESTORE_PARENT_FIRST", "RESTORE_PARENT_FIRST");
  assert.equal((await send(ctx, "POST", `/trash/${await trashIdFor(ctx, dawn.token, jobId)}/restore`, dawn.token)).status, 200);
  assert.equal((await send(ctx, "POST", `/trash/${noteTrash}/restore`, dawn.token)).status, 200);

  // Crew sees only what they deleted themselves.
  const crewTrash = (await json(await send(ctx, "GET", "/trash", crew.token))).items as { kind: string }[];
  assert.ok(crewTrash.length >= 1 && crewTrash.every((item) => item.kind === "note"));

  // Time entry: office only, audited.
  const now = ctx.now.value.getTime();
  const at = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  assert.equal((await send(ctx, "POST", "/time/shifts", dawn.token, { userId: crew.user.id, clockIn: at(-30), clockOut: at(-26), reason: "Missed" })).status, 201);
  const shift = one<{ id: string }>(ctx.db, `SELECT id FROM time_shifts WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`, crew.user.id)!.id;
  assert.equal((await send(ctx, "DELETE", `/time/shifts/${shift}`, crew.token)).status, 403);
  assert.equal((await send(ctx, "DELETE", `/time/shifts/${shift}`, dawn.token)).status, 200);
  assert.ok(one(ctx.db, `SELECT id FROM time_audit WHERE shift_id = ? AND action = 'deleted'`, shift));
  assert.equal((await send(ctx, "POST", `/trash/${await trashIdFor(ctx, dawn.token, shift)}/restore`, dawn.token)).status, 200);
  assert.ok(one(ctx.db, `SELECT id FROM time_shifts WHERE id = ?`, shift));

  // Price book: needs manage_price_book.
  const item = (await json(await send(ctx, "POST", "/price-book/items", owner.token, { name: "Trash me", unitPrice: 5, unitCost: 2 }))).item;
  assert.equal((await send(ctx, "DELETE", `/price-book/items/${item.id}`, crew.token)).status, 403);
  assert.equal((await send(ctx, "DELETE", `/price-book/items/${item.id}`, dawn.token)).status, 200);

  // Event, lead source: office only.
  const event = (await json(await send(ctx, "POST", "/events", dawn.token, { name: "Supplier visit", startsAt: at(5), endsAt: at(6) })));
  const eventId = (event.event ?? event).id as string;
  assert.equal((await send(ctx, "DELETE", `/events/${eventId}`, crew.token)).status, 403);
  assert.equal((await send(ctx, "DELETE", `/events/${eventId}`, dawn.token)).status, 200);
  const source = (await json(await send(ctx, "POST", "/lead-sources", owner.token, { name: "Yard sign" }))).source;
  assert.equal((await send(ctx, "DELETE", `/lead-sources/${source.id}`, crew.token)).status, 403);
  assert.equal((await send(ctx, "DELETE", `/lead-sources/${source.id}`, dawn.token)).status, 200);

  // Permanent delete is owner-only and final.
  const pbTrash = await trashIdFor(ctx, dawn.token, item.id);
  assert.equal((await send(ctx, "DELETE", `/trash/${pbTrash}`, dawn.token)).status, 403);
  assert.equal((await send(ctx, "DELETE", `/trash/${pbTrash}`, owner.token)).status, 200);
  assert.equal((await send(ctx, "POST", `/trash/${pbTrash}/restore`, owner.token)).status, 404);
  assert.equal((await send(ctx, "POST", `/trash/trash_nope/restore`, owner.token)).status, 404);
  assert.equal((await send(ctx, "GET", `/delete-preview/bogus/${jobId}`, owner.token)).status, 400);
});

test("job, estimate option, lead and event edits: office only, validated; a clocked-in shift can't be deleted", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const crew = await login(ctx.app, CREW_LEAD);
  const { jobId } = await createAssignedJob(ctx);

  // Job details
  const edited = await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, { title: "Garage floor, 2 car", monetaryValue: 2450.504, address1: "9 Edit Ave", city: "Milton", state: "FL", postalCode: "32570" });
  assert.equal(edited.status, 200, await edited.clone().text());
  const job = (await json(await send(ctx, "GET", `/jobs/${jobId}`, dawn.token))).job;
  assert.equal(job.title, "Garage floor, 2 car");
  assert.equal(job.monetaryValue, 2450.5);
  assert.equal(job.city, "Milton");
  for (const bad of [{ title: "" }, { monetaryValue: -5 }, { title: "x".repeat(300) }]) assert.equal((await send(ctx, "PATCH", `/jobs/${jobId}`, dawn.token, bad)).status, 400, JSON.stringify(bad).slice(0, 40));

  // Estimate options: rename, remove (never the last one)
  const estimate = (await json(await send(ctx, "POST", "/estimates", dawn.token, { firstName: "Opt", lastName: "Test", address1: "2 Test St", city: "Pensacola" }))).estimate;
  const first = estimate.options[0].id as string;
  assert.equal((await send(ctx, "PATCH", `/estimates/${estimate.id}`, dawn.token, { removeOptionId: first })).status, 409, "can't remove the only option");
  const two = (await json(await send(ctx, "PATCH", `/estimates/${estimate.id}`, dawn.token, { addOption: true }))).estimate;
  const second = two.options.find((option: { id: string }) => option.id !== first).id as string;
  assert.equal((await send(ctx, "PATCH", `/estimates/${estimate.id}`, dawn.token, { optionId: second, lines: [{ kind: "service", name: "Metallic", qty: 10, unitPrice: 9 }] })).status, 200);
  assert.equal((await send(ctx, "PATCH", `/estimates/${estimate.id}`, dawn.token, { renameOption: { id: second, name: "Premium metallic" } })).status, 200);
  assert.equal(one<{ name: string }>(ctx.db, `SELECT name FROM estimate_options WHERE id = ?`, second)!.name, "Premium metallic");
  assert.equal((await send(ctx, "PATCH", `/estimates/${estimate.id}`, crew.token, { removeOptionId: second })).status, 403);
  assert.equal((await send(ctx, "PATCH", `/estimates/${estimate.id}`, dawn.token, { removeOptionId: second })).status, 200);
  assert.equal(one(ctx.db, `SELECT id FROM estimate_lines WHERE option_id = ?`, second), undefined);

  // Lead details
  const leadId = "lead_edit_test";
  const stamp = ctx.now.value.toISOString();
  ctx.db.prepare(`INSERT INTO leads (id, company_id, number, first_name, last_name, status, created_at, updated_at, last_activity_at) VALUES (?, 'co_fortress', 'LD-9101', 'Lee', 'Old', 'New', ?, ?, ?)`).run(leadId, stamp, stamp, stamp);
  assert.equal((await send(ctx, "PATCH", `/leads/${leadId}`, dawn.token, { firstName: "Leigh", lastName: "New", phone: "850-555-0142", email: "leigh@example.com", value: 1200 })).status, 200);
  const lead = one<{ first_name: string; phone: string; value: number }>(ctx.db, `SELECT first_name, phone, value FROM leads WHERE id = ?`, leadId)!;
  assert.equal(lead.first_name, "Leigh");
  assert.equal(lead.value, 1200);
  assert.ok(lead.phone.endsWith("8505550142"));
  assert.equal((await send(ctx, "PATCH", `/leads/${leadId}`, dawn.token, { email: "nope" })).status, 400);
  assert.equal((await send(ctx, "PATCH", `/leads/${leadId}`, crew.token, { firstName: "Crew" })).status, 403);

  // Events
  const at = (hours: number) => new Date(ctx.now.value.getTime() + hours * 3_600_000).toISOString();
  const created = await json(await send(ctx, "POST", "/events", dawn.token, { name: "Supplier visit", startsAt: at(5), endsAt: at(6) }));
  const eventId = (created.event ?? created).id as string;
  assert.equal((await send(ctx, "PATCH", `/events/${eventId}`, dawn.token, { name: "Supplier visit (moved)", startsAt: at(7), endsAt: at(8) })).status, 200);
  assert.equal((await send(ctx, "PATCH", `/events/${eventId}`, dawn.token, { startsAt: at(9), endsAt: at(8) })).status, 400, "end before start");
  assert.equal((await send(ctx, "PATCH", `/events/${eventId}`, dawn.token, { name: "" })).status, 400);
  assert.equal((await send(ctx, "PATCH", `/events/${eventId}`, crew.token, { name: "Crew" })).status, 403);

  // A shift that's still running can't be deleted.
  assert.equal((await send(ctx, "POST", "/time/clock-in", crew.token, { jobId: null })).status < 300, true);
  const open = one<{ id: string }>(ctx.db, `SELECT id FROM time_shifts WHERE user_id = ? AND clock_out IS NULL`, crew.user.id)!.id;
  const preview = (await json(await send(ctx, "GET", `/delete-preview/time_shift/${open}`, dawn.token))).preview;
  assert.match(preview.blocked, /clocked in/);
  const blocked = await send(ctx, "DELETE", `/time/shifts/${open}`, dawn.token);
  assert.equal(blocked.status, 409);
});
