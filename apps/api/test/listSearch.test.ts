import assert from "node:assert/strict";
import test from "node:test";
import { run } from "../src/db";
import { matchesCustomerSearch } from "../src/services/search";
import { auth, createContext, login } from "./helpers";

const PAT = { firstName: "Pat", lastName: "Searchwell", phone: "+18505160304", email: "pat@example.com", address1: "742 Evergreen Terrace", city: "Pensacola", state: "FL", postalCode: "32503" };

test("matcher: name, address, zip and phone in any format; case-insensitive and partial", () => {
  const hit = (q: string) => matchesCustomerSearch(PAT, q);
  for (const q of ["pat", "SEARCH", "pat searchwell", "Searchwell Pat", "evergreen", "742 Evergreen", "pensa", "PENSACOLA", "32503", "325", "fl"]) assert.ok(hit(q), `should match ${q}`);
  for (const q of ["8505160304", "850-516-0304", "(850) 516-0304", "850.516.0304", "+1 850 516 0304", "18505160304", "516-0304", "5160304", "0304", "516 03", "(850)"]) assert.ok(hit(q), `phone should match ${q}`);
  for (const q of ["8505160305", "555-0188", "jordan", "gulf breeze", "pat jordan", "32563"]) assert.ok(!hit(q), `should not match ${q}`);
  assert.ok(hit(""), "empty query matches everything");
  // A customer with no phone never matches a phone-only query, but a zip or house number still can.
  assert.ok(!matchesCustomerSearch({ ...PAT, phone: null }, "516-0304"));
  assert.ok(matchesCustomerSearch({ ...PAT, phone: null }, "742"));
  // Mixed: a name word plus phone digits.
  assert.ok(hit("pat 0304"));
  assert.ok(!hit("pat 9999"));
  // Extra searchable text (the estimate number on the Estimates list).
  assert.ok(matchesCustomerSearch(PAT, "est-1101", ["EST-1101"]));
});

async function setup() {
  const ctx = createContext();
  const owner = await login(ctx.app, "owner@samplecoatings.example");
  run(ctx.db, `INSERT INTO counters (company_id, name, value) SELECT company_id, 'estimate', 1100 FROM estimates WHERE id = 'est_casey' ON CONFLICT(company_id, name) DO UPDATE SET value = 1100`);
  const create = async (body: Record<string, unknown>) => {
    const res = await ctx.app.request("/estimates", { method: "POST", headers: auth(owner.token), body: JSON.stringify(body) });
    assert.equal(res.status, 201);
    return ((await res.json()) as { estimate: { id: string; number: string } }).estimate;
  };
  const pat = await create(PAT);
  const lee = await create({ firstName: "Lee", lastName: "Otherly", phone: "(850) 555-0177", address1: "9 Harbor Rd", city: "Gulf Breeze", state: "FL", postalCode: "32563" });
  const customers = async (q: string) => {
    const res = await ctx.app.request(`/customers?q=${encodeURIComponent(q)}`, { headers: auth(owner.token) });
    assert.equal(res.status, 200);
    return ((await res.json()) as { customers: { firstName: string; lastName: string }[] }).customers.map((c) => `${c.firstName} ${c.lastName}`);
  };
  const estimates = async (q: string) => {
    const res = await ctx.app.request(`/estimates?q=${encodeURIComponent(q)}`, { headers: auth(owner.token) });
    assert.equal(res.status, 200);
    return ((await res.json()) as { estimates: { number: string; customer: { firstName: string; lastName: string } | null }[] }).estimates;
  };
  return { ctx, owner, pat, lee, customers, estimates };
}

test("GET /customers?q= searches name, street, city, zip and phone (formatting ignored)", async () => {
  const { customers } = await setup();
  const all = await customers("");
  assert.ok(all.includes("Pat Searchwell") && all.includes("Lee Otherly") && all.includes("Casey Sample"));
  const only = (list: string[], name: string) => assert.deepEqual(list, [name]);
  only(await customers("searchwell"), "Pat Searchwell");
  only(await customers("PAT SEARCH"), "Pat Searchwell");
  only(await customers("evergreen"), "Pat Searchwell");
  only(await customers("harbor rd"), "Lee Otherly");
  only(await customers("32503"), "Pat Searchwell");
  for (const q of ["8505160304", "850-516-0304", "(850) 516-0304", "+1 850-516-0304", "516-03"]) only(await customers(q), "Pat Searchwell");
  only(await customers("555-0177"), "Lee Otherly");
  assert.ok((await customers("gulf breeze")).includes("Lee Otherly"));
  assert.ok(!(await customers("gulf breeze")).includes("Pat Searchwell"));
  assert.deepEqual(await customers("zzz-no-such"), []);
});

test("GET /estimates?q= searches the estimate's customer name, address and phone, plus the estimate number", async () => {
  const { pat, lee, estimates } = await setup();
  const numbers = async (q: string) => (await estimates(q)).map((e) => e.number);
  assert.ok((await numbers("")).length >= 3);
  assert.deepEqual(await numbers("searchwell"), [pat.number]);
  assert.deepEqual(await numbers("742 evergreen"), [pat.number]);
  assert.deepEqual(await numbers("pensacola 32503"), [pat.number]);
  for (const q of ["8505160304", "850-516-0304", "(850) 516-0304", "0304"]) assert.deepEqual(await numbers(q), [pat.number], q);
  assert.deepEqual(await numbers("(850) 555-0177"), [lee.number]);
  assert.deepEqual(await numbers("Otherly Lee"), [lee.number]);
  assert.deepEqual(await numbers(lee.number.toLowerCase()), [lee.number]);
  assert.deepEqual(await numbers("no-such-customer"), []);
  // Results keep the full estimate shape the list needs (status, customer phone/address, totals).
  const [row] = await estimates("searchwell");
  assert.equal((row as unknown as { customer: { phone: string; postalCode: string } }).customer.postalCode, "32503");
});

test("search keeps crew scoping: a crew member never finds an unassigned estimate or customer by search", async () => {
  const ctx = createContext();
  const email = (role: string) => (ctx.db.prepare(`SELECT email FROM users WHERE company_id = 'co_fortress' AND role = ? AND active = 1 ORDER BY id LIMIT 1`).get(role) as { email: string }).email;
  const office = await login(ctx.app, email("owner"));
  const crew = await login(ctx.app, email("crew_member"));
  const res = await ctx.app.request("/estimates", { method: "POST", headers: auth(office.token), body: JSON.stringify(PAT) });
  assert.equal(res.status, 201);
  const officeHits = (await (await ctx.app.request(`/estimates?q=850-516-0304`, { headers: auth(office.token) })).json()) as { estimates: unknown[] };
  assert.equal(officeHits.estimates.length, 1);
  const crewEstimates = (await (await ctx.app.request(`/estimates?q=850-516-0304`, { headers: auth(crew.token) })).json()) as { estimates: unknown[] };
  assert.deepEqual(crewEstimates.estimates, []);
  const crewCustomers = (await (await ctx.app.request(`/customers?q=searchwell`, { headers: auth(crew.token) })).json()) as { customers: unknown[] };
  assert.deepEqual(crewCustomers.customers, []);
});
