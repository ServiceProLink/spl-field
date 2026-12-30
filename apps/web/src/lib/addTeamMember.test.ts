import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("invite form is not nested in the estimate or visit form, and the invite link stays visible", () => {
  const invite = readFileSync(join(root, "components/add-team-member.tsx"), "utf8");
  const estimate = readFileSync(join(root, "app/estimates/new/page.tsx"), "utf8");
  const visits = readFileSync(join(root, "components/job-visits.tsx"), "utf8");
  assert.match(estimate, /<form[\s\S]*MemberSelect/);
  assert.match(visits, /data-testid="job-visit-form"[\s\S]*MemberSelect/);
  assert.doesNotMatch(invite, /<form[\s>]/);
  assert.match(invite, /createPortal/);
  assert.match(invite, /document\.body/);
  assert.match(invite, /type="button"/);
  assert.match(invite, /stopPropagation/);
  assert.match(invite, /add-team-invite/);
  assert.match(invite, /Copy invite link/);
});

test("saving an invite does not submit an outer estimate or visit form", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1:4311/estimates/new" });
  const { window } = dom;
  const globals = globalThis as Record<string, unknown>;
  for (const [key, value] of Object.entries({
    window,
    document: window.document,
    localStorage: window.localStorage,
    HTMLElement: window.HTMLElement,
    HTMLButtonElement: window.HTMLButtonElement,
    HTMLInputElement: window.HTMLInputElement,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    Event: window.Event,
    InputEvent: window.InputEvent,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
  })) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: window.navigator });
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  window.localStorage.setItem("spl.token", "test-token");

  const invites: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      return Response.json({ user: { role: "owner" } });
    }
    if (url.endsWith("/team/invite")) {
      invites.push(url);
      return Response.json({ userId: "user_new", inviteUrl: "https://app.example/invite/abc" });
    }
    return Response.json({});
  }) as typeof fetch;

  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { register } = await import("node:module");
  const { pathToFileURL } = await import("node:url");
  register("./alias-loader.mjs", pathToFileURL(join(root, "lib/addTeamMember.test.ts")));
  const { AddTeamMember } = await import("../components/add-team-member");

  for (const formId of ["estimate-form", "job-visit-form"]) {
    invites.length = 0;
    document.body.innerHTML = "";
    let outerSubmits = 0;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const form = document.createElement("form");
    form.id = formId;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      outerSubmits += 1;
    });
    host.appendChild(form);
    const mount = document.createElement("div");
    form.appendChild(mount);

    const rootUi = createRoot(mount);
    await React.act(async () => {
      rootUi.render(React.createElement(AddTeamMember, { onAdded: () => undefined }));
    });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    const open = document.querySelector("[data-testid=add-team-member]") as HTMLButtonElement | null;
    assert.ok(open, `${formId} shows Add team member`);
    await React.act(async () => { open!.click(); });

    const name = document.querySelector("#add-team-member-name") as HTMLInputElement;
    const email = document.querySelector("#add-team-member-email") as HTMLInputElement;
    assert.ok(name && email, `${formId} opens the invite dialog outside the form`);
    assert.equal(form.contains(document.querySelector("[data-testid=add-team-form]")), false);
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    await React.act(async () => {
      setValue.call(name, "Pat Crew");
      name.dispatchEvent(new window.Event("input", { bubbles: true }));
      setValue.call(email, "pat@example.com");
      email.dispatchEvent(new window.Event("input", { bubbles: true }));
    });

    const save = document.querySelector("[data-testid=add-team-save]") as HTMLButtonElement;
    await React.act(async () => { save.click(); });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

    assert.equal(outerSubmits, 0, `${formId} was not submitted by the invite`);
    assert.equal(invites.length, 1);
    const link = document.querySelector("[data-testid=add-team-invite]");
    assert.ok(link?.textContent?.includes("https://app.example/invite/abc"), "invite link stays visible after the dialog closes");
    await React.act(async () => { rootUi.unmount(); });
  }
});

test("a click inside the portaled add-team dialog keeps the picker and dialog open", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1:4311/estimates/new" });
  const { window } = dom;
  for (const [key, value] of Object.entries({
    window,
    document: window.document,
    localStorage: window.localStorage,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    MouseEvent: window.MouseEvent,
    MutationObserver: window.MutationObserver,
    getComputedStyle: window.getComputedStyle.bind(window),
  })) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  window.localStorage.setItem("spl.token", "test-token");
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/auth/me")) return Response.json({ user: { role: "owner" } });
    return Response.json({});
  }) as typeof fetch;

  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { register } = await import("node:module");
  const { pathToFileURL } = await import("node:url");
  register("./alias-loader.mjs", pathToFileURL(join(root, "lib/addTeamMember.test.ts")));
  const { OptionPicker } = await import("../components/option-picker");
  const { AddTeamMember } = await import("../components/add-team-member");

  const mount = document.createElement("div");
  document.body.appendChild(mount);
  const rootUi = createRoot(mount);
  await React.act(async () => {
    rootUi.render(React.createElement(OptionPicker, {
      label: "Estimator",
      options: [{ id: "u1", label: "Dawn" }],
      value: null,
      onChange: () => undefined,
      footer: React.createElement(AddTeamMember, { onAdded: () => undefined }),
    }));
  });
  await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

  const picker = document.querySelector("[aria-label='Estimator']") as HTMLButtonElement;
  await React.act(async () => { picker.click(); });
  const add = document.querySelector("[data-testid=add-team-member]") as HTMLButtonElement;
  assert.ok(add, "picker footer shows Add team member");
  await React.act(async () => { add.click(); });

  const name = document.querySelector("#add-team-member-name") as HTMLInputElement;
  assert.ok(name, "dialog is open");
  await React.act(async () => {
    name.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
  });
  assert.ok(document.querySelector("[data-testid=add-team-dialog]"), "clicking the Name field leaves the dialog open");
  assert.ok(document.querySelector("#add-team-member-name"), "Name field is still mounted");
  await React.act(async () => { rootUi.unmount(); });
});
