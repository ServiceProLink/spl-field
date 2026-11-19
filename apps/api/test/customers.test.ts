import assert from "node:assert/strict";
import test from "node:test";
import { DAWN_EMAIL } from "../src/seed";
import { auth, createContext, login } from "./helpers";

test("customers stay inside the company and the crew only sees their own", async () => {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  const adam = await login(ctx.app, "lukekeenum@gmail.com");
  const office = await ctx.app.request("/customers", { headers: auth(dawn.token) });
  assert.equal(office.status, 200);
  const officeBody = (await office.json()) as { customers: { lastName: string }[] };
  assert.equal(officeBody.customers.some((customer) => customer.lastName === "Sample"), true);
  const crew = await ctx.app.request("/customers", { headers: auth(adam.token) });
  const crewBody = (await crew.json()) as { customers: { firstName: string }[] };
  assert.equal(crewBody.customers.some((customer) => customer.firstName === "Pat"), true);
  assert.equal(crewBody.customers.some((customer) => customer.firstName === "Jordan"), false);
  assert.equal(ctx.ghl.messages.length, 0);
  assert.equal(ctx.ghl.opportunityWrites.length, 0);
});
