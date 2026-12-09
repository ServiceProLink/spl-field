import assert from "node:assert/strict";
import test from "node:test";
import { auth, createContext, login } from "./helpers";

// Dec 9, 2026: in-app "Send feedback" and the SPL admin poll GET /admin/feedback?since=
const body = async <T>(r: Response) => (await r.json()) as T;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("in-app feedback saves details; admin poll needs the service token and respects since", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, "dmenke2222@gmail.com");
  process.env.FEEDBACK_ADMIN_TOKEN = "test-admin-token-0123456789";
  try {
    const before = "2020-01-01T00:00:00.000Z";
    const created = await ctx.app.request("/feedback", {
      method: "POST",
      headers: auth(dawn.token),
      body: JSON.stringify({
        message: "Clock in button is hidden", category: "bug", route: "Time clock", source: "More",
        appVersion: "1.0.0", updateId: "01a25b10-95e2", deviceModel: "Samsung SM-F966U", os: "Android 16",
        screenshot: { contentType: "image/png", dataBase64: PNG },
      }),
    });
    assert.equal(created.status, 201);
    const saved = (await body<{ feedback: { id: string; category: string; hasScreenshot: boolean } }>(created)).feedback;
    assert.equal(saved.category, "bug");
    assert.equal(saved.hasScreenshot, true);

    assert.equal((await ctx.app.request("/admin/feedback")).status, 401, "no token");
    assert.equal((await ctx.app.request("/admin/feedback", { headers: { authorization: "Bearer wrong-token-0123456789" } })).status, 401, "wrong token");

    type Admin = { items: { id: string; category: string | null; screen: string | null; appVersion: string | null; updateId: string | null; device: { model: string | null; os: string | null }; user: { name: string; role: string }; screenshotUrl: string | null }[]; nextSince: string | null };
    const admin = await body<Admin>(await ctx.app.request(`/admin/feedback?since=${encodeURIComponent(before)}`, { headers: { authorization: "Bearer test-admin-token-0123456789" } }));
    const item = admin.items.find((entry) => entry.id === saved.id);
    assert.ok(item, "new report is in the poll");
    assert.equal(item!.screen, "Time clock");
    assert.equal(item!.device.model, "Samsung SM-F966U");
    assert.equal(item!.updateId, "01a25b10-95e2");
    assert.ok(item!.screenshotUrl);

    const shot = await ctx.app.request(item!.screenshotUrl!, { headers: { "x-feedback-key": "test-admin-token-0123456789" } });
    assert.equal(shot.status, 200);
    assert.equal(shot.headers.get("content-type"), "image/png");

    const later = await body<Admin>(await ctx.app.request(`/admin/feedback?since=${encodeURIComponent(admin.nextSince!)}`, { headers: { authorization: "Bearer test-admin-token-0123456789" } }));
    assert.equal(later.items.some((entry) => entry.id === saved.id), false, "already-seen report not returned again");
  } finally {
    delete process.env.FEEDBACK_ADMIN_TOKEN;
  }
});
