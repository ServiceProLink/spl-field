import assert from "node:assert/strict";
import test from "node:test";
import { run } from "../src/db";
import { auth, createContext, login } from "./helpers";

const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";

const body = async <T>(r: Response) => (await r.json()) as T;

test("inbox: unread counts, categories, mark read when opening a thread, field techs only see their jobs", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const jobs = (await body<{ jobs: { id: string; customer?: { firstName?: string }; assigneeUserId?: string | null }[] }>(
    await ctx.app.request("/jobs", { headers: auth(dawn.token) }),
  )).jobs;
  const job = jobs[0];
  assert.ok(job, "seed should include a job");
  const detail = await body<{ job: { id: string; customer: { id?: string }; companyId?: string } }>(
    await ctx.app.request(`/jobs/${job.id}`, { headers: auth(dawn.token) }),
  );
  const full = (ctx.db.prepare(`SELECT id, company_id, customer_id FROM jobs WHERE id = ?`).get(job.id) as { id: string; company_id: string; customer_id: string });
  run(
    ctx.db,
    `INSERT INTO messages (id, company_id, job_id, customer_id, direction, body, automated, status, created_at)
     VALUES (?, ?, ?, ?, 'inbound', ?, 0, 'sent', ?)`,
    "sms_inbox_1",
    full.company_id,
    full.id,
    full.customer_id,
    "Can you come Thursday?",
    "2026-10-22T16:00:00.000Z",
  );

  const emptyCalls = await body<{ category: string; conversations: unknown[]; note: string | null; unreadTotal: number }>(
    await ctx.app.request("/inbox?category=calls", { headers: auth(dawn.token) }),
  );
  assert.equal(emptyCalls.category, "calls");
  assert.equal(emptyCalls.conversations.length, 0);
  assert.ok(emptyCalls.note && emptyCalls.note.toLowerCase().includes("call"));
  assert.equal(emptyCalls.unreadTotal, 1);

  const inbox = await body<{ conversations: { jobId: string; unread: number; waitingOnUs: boolean; lastMessage: { body: string } }[]; unreadTotal: number }>(
    await ctx.app.request("/inbox", { headers: auth(dawn.token) }),
  );
  const thread = inbox.conversations.find((item) => item.jobId === job.id);
  assert.ok(thread);
  assert.equal(thread.unread, 1);
  assert.equal(thread.waitingOnUs, true);
  assert.equal(thread.lastMessage.body, "Can you come Thursday?");
  assert.equal(inbox.unreadTotal, 1);

  const unreadOnly = await body<{ conversations: { jobId: string }[] }>(await ctx.app.request("/inbox?filter=unread", { headers: auth(dawn.token) }));
  assert.ok(unreadOnly.conversations.some((item) => item.jobId === job.id));

  const threadRes = await ctx.app.request(`/jobs/${job.id}/messages`, { headers: auth(dawn.token) });
  assert.equal(threadRes.status, 200);
  const after = await body<{ conversations: { jobId: string; unread: number }[]; unreadTotal: number }>(
    await ctx.app.request("/inbox", { headers: auth(dawn.token) }),
  );
  const read = after.conversations.find((item) => item.jobId === job.id);
  assert.ok(read);
  assert.equal(read.unread, 0);
  assert.equal(after.unreadTotal, 0);

  const adam = await login(ctx.app, ADAM);
  const adamInbox = await ctx.app.request("/inbox", { headers: auth(adam.token) });
  assert.ok(adamInbox.status === 200 || adamInbox.status === 403, `unexpected ${adamInbox.status}`);
  if (adamInbox.status === 200) {
    const listed = await body<{ conversations: { jobId: string }[] }>(adamInbox);
    // Adam only sees threads on jobs he's assigned to (or his crew). Unassigned office jobs stay hidden.
    const sees = listed.conversations.some((item) => item.jobId === job.id);
    const assigned = Boolean((jobs.find((j) => j.id === job.id) as { assigneeUserId?: string | null } | undefined)?.assigneeUserId);
    if (!assigned) assert.equal(sees, false);
  }
});
