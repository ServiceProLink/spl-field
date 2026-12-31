import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { downloadCsv, saveCsv } from "./csv";

test("saveCsv escapes commas, quotes, and newlines per RFC 4180", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.serviceprolink.io/reports" });
  (globalThis as unknown as Record<string, unknown>).window = dom.window;
  (globalThis as unknown as Record<string, unknown>).document = dom.window.document;

  let capturedBlob: Blob | null = null;
  let downloadedName = "";
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = ((blob: Blob) => {
    capturedBlob = blob;
    return "blob:test-csv";
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => {};

  const origCreateEl = dom.window.document.createElement.bind(dom.window.document);
  dom.window.document.createElement = ((tag: string) => {
    const el = origCreateEl(tag);
    if (tag === "a") {
      el.click = () => { downloadedName = (el as HTMLAnchorElement).download; };
    }
    return el;
  }) as typeof dom.window.document.createElement;

  try {
    saveCsv("jobs.csv", [
      ["Customer", "Notes", "Amount"],
      ["Smith, Jane", 'Said "call first"\nGate 1234', 4250],
    ]);
    assert.equal(downloadedName, "jobs.csv");
    assert.ok(capturedBlob);
    const text = await (capturedBlob as Blob).text();
    assert.equal(text, 'Customer,Notes,Amount\n"Smith, Jane","Said ""call first""\nGate 1234",4250');
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

test("downloadCsv sends Bearer token, parses filename from Content-Disposition, and throws on error", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.serviceprolink.io/reports" });
  (globalThis as unknown as Record<string, unknown>).window = dom.window;
  (globalThis as unknown as Record<string, unknown>).document = dom.window.document;
  (globalThis as unknown as Record<string, unknown>).localStorage = dom.window.localStorage;
  dom.window.localStorage.setItem("spl.token", "tok_owner_csv");

  let sentAuth = "";
  let downloadedName = "";
  const origFetch = globalThis.fetch;
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:dl";
  URL.revokeObjectURL = () => {};
  const origCreateEl = dom.window.document.createElement.bind(dom.window.document);
  dom.window.document.createElement = ((tag: string) => {
    const el = origCreateEl(tag);
    if (tag === "a") el.click = () => { downloadedName = (el as HTMLAnchorElement).download; };
    return el;
  }) as typeof dom.window.document.createElement;

  try {
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentAuth = new Headers(init?.headers).get("authorization") ?? "";
      return new Response("a,b\n1,2", {
        status: 200,
        headers: { "content-disposition": 'attachment; filename="q4-export.csv"' },
      });
    }) as typeof fetch;

    await downloadCsv("from=2026-10-01");
    assert.equal(sentAuth, "Bearer tok_owner_csv");
    assert.equal(downloadedName, "q4-export.csv");

    globalThis.fetch = (async () => new Response("forbidden", { status: 403 })) as typeof fetch;
    await assert.rejects(() => downloadCsv("from=2026-10-01"), /Export failed/);
  } finally {
    globalThis.fetch = origFetch;
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});
