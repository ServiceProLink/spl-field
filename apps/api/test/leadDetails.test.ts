import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

const DAWN = "dmenke2222@gmail.com";
const ADAM = "lukekeenum@gmail.com";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("office can assign a lead, tag it, and attach a photo; installers cannot edit it", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);

  const created = await ctx.app.request("/leads", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Pat", lastName: "Lee", phone: "8505550101", assigneeUserId: adam.user.id, tags: ["garage", "hot"] }),
  });
  assert.equal(created.status, 201);
  const lead = ((await created.json()) as { lead: { id: string; assigneeUserId: string; assigneeName: string; tags: string[]; attachmentCount: number } }).lead;
  assert.equal(lead.assigneeUserId, adam.user.id);
  assert.ok(lead.assigneeName);
  assert.deepEqual(lead.tags, ["garage", "hot"]);
  assert.equal(lead.attachmentCount, 0);

  const patched = await ctx.app.request(`/leads/${lead.id}`, {
    method: "PATCH",
    headers: auth(dawn.token),
    body: JSON.stringify({ tags: ["garage", "follow-up"], assigneeUserId: dawn.user.id }),
  });
  assert.equal(patched.status, 200);
  const after = ((await patched.json()) as { lead: { tags: string[]; assigneeUserId: string; assigneeName: string } }).lead;
  assert.deepEqual(after.tags, ["garage", "follow-up"]);
  assert.equal(after.assigneeUserId, dawn.user.id);
  assert.ok(after.assigneeName);

  const uploaded = await ctx.app.request(`/leads/${lead.id}/attachments`, {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ contentType: "image/png", dataBase64: PNG, caption: "Driveway photo" }),
  });
  assert.equal(uploaded.status, 201);
  const attachment = ((await uploaded.json()) as { attachment: { id: string; caption: string } }).attachment;
  assert.equal(attachment.caption, "Driveway photo");

  const listed = ((await (await ctx.app.request(`/leads/${lead.id}/attachments`, { headers: auth(dawn.token) })).json()) as { attachments: { id: string }[] }).attachments;
  assert.equal(listed.length, 1);
  assert.equal(listed[0]!.id, attachment.id);

  const content = await ctx.app.request(`/lead-attachments/${attachment.id}/content`, { headers: auth(dawn.token) });
  assert.equal(content.status, 200);
  assert.equal(content.headers.get("Content-Type"), "image/png");
  assert.ok((await content.arrayBuffer()).byteLength > 0);

  const board = ((await (await ctx.app.request("/leads", { headers: auth(dawn.token) })).json()) as { leads: { id: string; attachmentCount: number; tags: string[] }[] }).leads.find((item) => item.id === lead.id)!;
  assert.equal(board.attachmentCount, 1);
  assert.deepEqual(board.tags, ["garage", "follow-up"]);

  assert.equal((await ctx.app.request(`/leads/${lead.id}`, { method: "PATCH", headers: auth(adam.token), body: JSON.stringify({ tags: ["nope"] }) })).status, 403);
  assert.equal((await ctx.app.request(`/leads/${lead.id}/attachments`, { method: "POST", headers: auth(adam.token), body: JSON.stringify({ contentType: "image/png", dataBase64: PNG }) })).status, 403);
});

test("a lead assigned to someone else is hidden from an installer", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN);
  const adam = await login(ctx.app, ADAM);
  const created = await ctx.app.request("/leads", {
    method: "POST",
    headers: auth(dawn.token),
    body: JSON.stringify({ firstName: "Sam", lastName: "Ray", assigneeUserId: dawn.user.id }),
  });
  const id = ((await created.json()) as { lead: { id: string } }).lead.id;
  assert.equal((await ctx.app.request(`/leads/${id}/attachments`, { headers: auth(adam.token) })).status, 404);
  const mine = ((await (await ctx.app.request("/leads", { headers: auth(adam.token) })).json()) as { leads: { id: string }[] }).leads;
  assert.equal(mine.some((item) => item.id === id), false);
});
