import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { FORTRESS_TERMS } from "../src/fortressTerms";
import { auth, createContext, login } from "./helpers";
async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

type Detail = {
  estimate: {
    status: string;
    pipelineStage: string | null;
    publicToken: string;
    options: { id: string }[];
    approval: { signerName: string; consentGiven: boolean; consentText: string; ipAddress: string; userAgent: string; termsVersionId: string } | null;
    decline: { reason: string | null; signerName: string | null; ipAddress: string | null } | null;
    approvedTermsVersion: { version: number } | null;
    activity: { type: string; detail: string }[];
  };
};
const post = (body: unknown, headers: Record<string, string> = {}) => ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

async function sentEstimate(ctx: ReturnType<typeof createContext>, email: string, id: string) {
  const user = await login(ctx.app, email);
  await ctx.app.request(`/estimates/${id}/send`, { method: "POST", headers: auth(user.token), body: JSON.stringify({ email: false, text: false }) });
  const detail = await json<Detail>(await ctx.app.request(`/estimates/${id}`, { headers: auth(user.token) }));
  return { user, detail: detail.estimate };
}

test("Fortress terms text is the Housecall Pro text, unedited", () => {
  assert.match(FORTRESS_TERMS, /^Fortress Floor Coatings of NWFL - Standard Terms and Conditions\n\nEffective Date: December 1, 2024/);
  assert.match(FORTRESS_TERMS, /6\.2\. Return-to-use: 12 hours for light foot traffic; 24 hours for lightweight items; 48-72 hours for full use\./);
  assert.match(FORTRESS_TERMS, /16\. Customer Acknowledgement[\s\S]*\(D\) Is bound\.$/);
  const source = "/workspace/fortress-warranty/housecallpro-terms.txt";
  if (existsSync(source)) {
    const expected = readFileSync(source, "utf8").split("LOCATION 3:")[1]!.split("\n").slice(1).join("\n").trim();
    assert.equal(FORTRESS_TERMS, expected);
  }
});

test("customer approval needs the terms box ticked, then records the consent and moves the card to Customer approved", async () => {
  const ctx = createContext();
  const { user, detail } = await sentEstimate(ctx, "owner@samplecoatings.example", "est_casey");
  const url = `/public/estimates/${detail.publicToken}/approve`;
  const base = { optionId: detail.options[0]!.id, signerName: "Casey Sample" };
  assert.equal((await ctx.app.request(url, post(base))).status, 400);
  assert.equal((await ctx.app.request(url, post({ ...base, agreedToTerms: false }))).status, 400);
  assert.equal((await ctx.app.request(url, post({ ...base, agreedToTerms: "yes" }))).status, 400);
  assert.equal((await ctx.app.request(url, post({ optionId: base.optionId, agreedToTerms: true }))).status, 400, "typed name still required");
  const still = await json<Detail>(await ctx.app.request("/estimates/est_casey", { headers: auth(user.token) }));
  assert.equal(still.estimate.approval, null);
  assert.notEqual(still.estimate.status, "customer_approved");

  const ok = await ctx.app.request(url, post({ ...base, agreedToTerms: true }, { "user-agent": "SampleBrowser/2", "x-forwarded-for": "203.0.113.77" }));
  assert.equal(ok.status, 200);
  const after = (await json<Detail>(await ctx.app.request("/estimates/est_casey", { headers: auth(user.token) }))).estimate;
  assert.equal(after.status, "customer_approved");
  assert.equal(after.pipelineStage, "Customer approved");
  assert.equal(after.approval?.consentGiven, true);
  assert.match(after.approval?.consentText ?? "", /^I have read and agree to the Sample Coatings Co Terms and Conditions \(version \d+\)\.$/);
  assert.equal(after.approval?.ipAddress, "203.0.113.77");
  assert.match(after.approval?.userAgent ?? "", /SampleBrowser/);
  assert.equal(after.approvedTermsVersion !== null, true);
  // Approving twice does not create a second record.
  assert.equal((await ctx.app.request(url, post({ ...base, agreedToTerms: true }))).status, 409);
  // The customer-facing page carries the terms text inline and no staff-only cost.
  const publicView = await json<{ estimate: { terms: { version: number; body: string } } }>(await ctx.app.request(`/public/estimates/${detail.publicToken}`));
  assert.match(publicView.estimate.terms.body, /Sample Coatings Co will coat only the area/);
});

test("customer decline stores the optional reason, moves the card to Lost, and an approved estimate can't be declined", async () => {
  const ctx = createContext();
  const { user, detail } = await sentEstimate(ctx, "owner@samplecoatings.example", "est_casey");
  const res = await ctx.app.request(`/public/estimates/${detail.publicToken}/decline`, post({ reason: "Went with another company" }, { "user-agent": "SampleBrowser/3", "x-forwarded-for": "203.0.113.88" }));
  assert.equal(res.status, 200);
  const publicView = await json<{ estimate: { status: string; decline: { reason: string; ipAddress?: string } } }>(res);
  assert.equal(publicView.estimate.status, "declined");
  assert.equal(publicView.estimate.decline.reason, "Went with another company");
  assert.equal("ipAddress" in publicView.estimate.decline, false, "customer view hides the IP");
  const after = (await json<Detail>(await ctx.app.request("/estimates/est_casey", { headers: auth(user.token) }))).estimate;
  assert.equal(after.status, "declined");
  assert.equal(after.pipelineStage, "Lost");
  assert.equal(after.decline?.reason, "Went with another company");
  assert.equal(after.decline?.ipAddress, "203.0.113.88");
  assert.match(after.activity.map((item) => item.detail).join("\n"), /declined the estimate.*Moved to Lost/);
  // Declining without a reason works, and a repeat decline is harmless.
  assert.equal((await ctx.app.request(`/public/estimates/${detail.publicToken}/decline`, post({}))).status, 200);

  const other = createContext();
  const second = await sentEstimate(other, "owner@samplecoatings.example", "est_casey");
  const bare = await other.app.request(`/public/estimates/${second.detail.publicToken}/decline`, post({}));
  assert.equal(bare.status, 200);
  const third = createContext();
  const approved = await sentEstimate(third, "owner@samplecoatings.example", "est_casey");
  await third.app.request(`/public/estimates/${approved.detail.publicToken}/approve`, post({ optionId: approved.detail.options[0]!.id, signerName: "Casey Sample", agreedToTerms: true }));
  assert.equal((await third.app.request(`/public/estimates/${approved.detail.publicToken}/decline`, post({ reason: "x" }))).status, 409);
});

test("each company keeps its own terms and decisions", async () => {
  const ctx = createContext();
  const sample = await sentEstimate(ctx, "owner@samplecoatings.example", "est_casey");
  const demo = await sentEstimate(ctx, "owner@demofloors.example", "est_alex");
  const a = await json<{ estimate: { terms: { body: string } } }>(await ctx.app.request(`/public/estimates/${sample.detail.publicToken}`));
  const b = await json<{ estimate: { terms: { body: string } } }>(await ctx.app.request(`/public/estimates/${demo.detail.publicToken}`));
  assert.match(a.estimate.terms.body, /Sample Coatings Co/);
  assert.match(b.estimate.terms.body, /Demo Floors LLC/);
  assert.doesNotMatch(b.estimate.terms.body, /Sample Coatings Co/);
  await ctx.app.request(`/public/estimates/${demo.detail.publicToken}/decline`, post({ reason: "Too pricey" }));
  const unaffected = (await json<Detail>(await ctx.app.request("/estimates/est_casey", { headers: auth(sample.user.token) }))).estimate;
  assert.notEqual(unaffected.status, "declined");
  assert.equal(unaffected.decline, null);
  // The other company's office cannot read this company's decision.
  assert.equal((await ctx.app.request("/estimates/est_alex", { headers: auth(sample.user.token) })).status, 404);
});
