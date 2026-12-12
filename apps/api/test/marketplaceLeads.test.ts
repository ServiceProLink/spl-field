/**
 * Angi / HomeAdvisor and Thumbtack lead notification emails -> pipeline (Dec 12 2026, Michael: "We need leads from
 * Angies List and Thumbtack to land in the pipeline also"). Fixtures are modeled on real Fortress emails with every
 * customer name, phone, email, street and id replaced by made-up values.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { many, one, run } from "../src/db";
import { DAWN_EMAIL, IDS } from "../src/seed";
import { normalizeInboundEmail } from "../src/services/inboundEmail";
import { parseMarketplaceLead } from "../src/services/marketplaceLeads";
import { auth, createContext, login } from "./helpers";

type Ctx = ReturnType<typeof createContext>;

let seq = 0;
async function sendEmail(ctx: Ctx, companyId: string, token: string, email: Record<string, unknown>) {
  const payload = { message_id: "<mk" + (seq += 1) + "@mail.test>", to: "office@example.com", ...email };
  const res = await ctx.app.request("/webhooks/inbound-email/" + companyId + "?token=" + encodeURIComponent(token), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  return { status: res.status, data: (await res.json()) as any };
}

async function setup() {
  const ctx = createContext();
  const dawn = await login(ctx.app, DAWN_EMAIL);
  run(ctx.db, "UPDATE companies SET website = 'https://www.fortress-flooring.com', support_email = 'admin@fortress-flooring.com', shop_phone = '+18505550100' WHERE id = ?", IDS.company);
  let settings = ((await (await ctx.app.request("/settings/inbound-email", { headers: auth(dawn.token) })).json()) as any).inboundEmail;
  baseline = new Set(many<{ id: string }>(ctx.db, "SELECT id FROM leads").map((row) => row.id));
  settings = ((await (await ctx.app.request("/settings/inbound-email", { method: "PATCH", headers: auth(dawn.token), body: JSON.stringify({ enabled: true, autoReplyEnabled: true }) })).json()) as any).inboundEmail;
  return { ctx, companyId: IDS.company, token: settings.token as string };
}

const count = (ctx: Ctx, sql: string, ...args: unknown[]) => one<{ n: number }>(ctx.db, sql, ...(args as never[]))!.n;
let baseline = new Set<string>();
const leads = (ctx: Ctx, companyId: string) => many<any>(ctx.db, "SELECT * FROM leads WHERE company_id = ? ORDER BY created_at, rowid", companyId).filter((row) => !baseline.has(row.id));

const ANGI_HEADERS = { "Feedback-ID": "1:2:h3.smtp.sendgrid.net:comm-engine-priority", "X-SG-EID": "abc", From: "Angi <no-reply@angi.com>" };
const TT_HEADERS = { "X-SG-EID": "abc", From: "Thumbtack <do-not-reply@pro.thumbtack.com>" };

const angiMatch = {
  from: "Angi <no-reply@angi.com>",
  subject: "New Customer Match: Concrete Floor Coating - Apply - from Angi #900000001",
  headers: ANGI_HEADERS,
  text: `.................................................................

If you would like to view the mobile version of this email click here.

http://m.homeadvisor.com/ld/example

.................................................................

Dear Michael,

You've been matched to a Coat Concrete Floors with Epoxy or Hybrid Polymer Lead!

Here is the customer's information for Job Number 900000001:


Customer Name      : Jane Sample
Contact Time       : Any Phone - Anytime
Daytime Phone      : 850-555-0142
Email              : jane.sample@example.com
Address            : 100 Sample Rd, Quincy, FL  32351

Click the link below to send an appointment with this customer:
http://pro.homeadvisor.com/sm/leads/pipeline?example=1

To set an appointment with this consumer visit .


Description        : Coat Concrete Floors with Epoxy or Hybrid Polymer
Address            : Quincy, FL 32351
Job Number         : 900000001

Comments           : I'm looking to have a coating applied to my existing concrete slab porch floor. The goal is to refresh and protect the surface.




Are you creating a positive initial impression with your HomeAdvisor
profile? Click here to see how this customer sees you:

http://pro.homeadvisor.com/profile/?example=1

Thank you for being a part of the Angi Network. We appreciate your business.

Pro Customer Care
Angi
(877) 947-3639

Terms of Use
Privacy Policy
Unsubscribe
`,
};

const angiNewLead = {
  from: "Angi <no-reply@angi.com>",
  subject: "New Lead",
  headers: ANGI_HEADERS,
  text: `You have a new lead!

          
        
        Seal Asphalt

      	   
    
        Customer Information	
    



    
    
        John Example	
    

    
        
            
        	
        
            
                (850) 555-0177 (tel://8505550177)
            
        	
    

    
    
        
            
        	
        
            
                john.example@example.com
            
        	
    

    
    
        
            
        	
        
            
                
                200 Example Cir, Panama City Beach, FL 32407
                 
            
        	
    

      Job information	
   



   
      
         Job #: &#173;900000002

      	
   
      Service description	
   





Comments:


I need my driveway repaired: please clean and fill existing cracks, then apply a fresh protective coat.
	







      	
   
      
             View Lead Details
            	
         

      
   
      Tips from Angi	
   



   
      
         Are you creating a positive initial impression with your Angi profile?
      	
   
      Need help?
 Call Pro Customer Care: (877) 947-3639 (tel:877-947-3639)	
   

            &#169; 1995-2026, Angi. All Rights Reserved.

            3815 River Crossing Pkwy, Suite 360, Indianapolis, IN 46240
        	
            
                Email Preferences
            We're here to help
            (877) 800-3177
`,
};

const ttLead = (name: string, service: string, place: string, bid: string, extra: string[] = []) => ({
  from: "Thumbtack <do-not-reply@pro.thumbtack.com>",
  subject: "🎉 New direct lead! " + name,
  headers: TT_HEADERS,
  text: `

 ${name.split(" ").map((p) => p[0]).join("")} 
${name}
 Direct lead

${service}

${place}
${extra.join("\n")}
You can call this customer after you reply.
View direct lead: https://www.thumbtack.com/bid/${bid}?bidPk=${bid}




Why did I get this?
> ${name} was looking for a pro and found you in Thumbtack search results.

Learn More: https://help.thumbtack.com/article/respond-to-leads
`,
});

const ttMessage = (name: string, quote: string, service: string, place: string, bid: string) => ({
  from: "Thumbtack <do-not-reply@pro.thumbtack.com>",
  subject: "You have a message from " + name,
  headers: TT_HEADERS,
  text: `You have a message from ${name}.
"${quote}"

${service}

${place}
You can call this customer after you reply.

Reply: https://www.thumbtack.com/dispatcher/message?source=email&bid_id=${bid}&bid_pk=${bid}&bidPk=${bid}
`,
});

test("Angi 'New Customer Match' (no-reply sender, marketing headers) becomes an Angi lead with the customer's own details", async () => {
  const { ctx, companyId, token } = await setup();
  const outboxBefore = count(ctx, "SELECT COUNT(*) AS n FROM outbox_messages WHERE company_id = ?", companyId);
  const res = await sendEmail(ctx, companyId, token, angiMatch);
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(res.data.action, "lead_created");
  const [lead] = leads(ctx, companyId);
  assert.equal(lead.source, "Angi");
  assert.equal(lead.first_name, "Jane");
  assert.equal(lead.last_name, "Sample");
  assert.equal(lead.phone, "+18505550142");
  assert.equal(lead.email, "jane.sample@example.com", "the customer's email, not Angi's no-reply sender");
  assert.equal(lead.address1, "100 Sample Rd");
  assert.equal(lead.city, "Quincy");
  assert.equal(lead.state, "FL");
  assert.equal(lead.postal_code, "32351");
  assert.equal(lead.external_id, "angi:900000001");
  assert.match(lead.notes, /Customer comments: I'm looking to have a coating applied/);
  assert.doesNotMatch(lead.notes, /positive initial impression/);
  const customer = one<any>(ctx.db, "SELECT email, phone FROM customers WHERE id = ?", lead.customer_id);
  assert.equal(customer.email, "jane.sample@example.com");
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM outbox_messages WHERE company_id = ?", companyId), outboxBefore, "no auto-reply to a marketplace lead");
  assert.ok(one(ctx.db, "SELECT 1 FROM lead_sources WHERE company_id = ? AND name = 'Angi'", companyId));
});

test("Angi 'New Lead' (HTML-style layout) extracts name, phone, email, address, job # and comments without the footer", async () => {
  const { ctx, companyId, token } = await setup();
  const res = await sendEmail(ctx, companyId, token, angiNewLead);
  assert.equal(res.data.action, "lead_created", JSON.stringify(res.data));
  const [lead] = leads(ctx, companyId);
  assert.equal(lead.source, "Angi");
  assert.equal(lead.first_name, "John");
  assert.equal(lead.last_name, "Example");
  assert.equal(lead.phone, "+18505550177");
  assert.equal(lead.email, "john.example@example.com");
  assert.equal(lead.address1, "200 Example Cir");
  assert.equal(lead.city, "Panama City Beach");
  assert.equal(lead.postal_code, "32407");
  assert.equal(lead.external_id, "angi:900000002");
  assert.match(lead.notes, /Seal Asphalt/);
  assert.match(lead.notes, /Customer comments: I need my driveway repaired/);
  assert.doesNotMatch(lead.notes, /Pro Customer Care|Indianapolis/);
});

test("the same Angi job delivered again (different message id) notes the existing lead instead of a duplicate", async () => {
  const { ctx, companyId, token } = await setup();
  await sendEmail(ctx, companyId, token, angiMatch);
  const again = await sendEmail(ctx, companyId, token, angiMatch);
  assert.equal(again.data.action, "lead_updated");
  assert.equal(again.data.reason, "marketplace_duplicate");
  assert.equal(leads(ctx, companyId).length, 1);
});

test("Thumbtack 'New direct lead' becomes a Thumbtack lead with name, city, state, ZIP and project details", async () => {
  const { ctx, companyId, token } = await setup();
  const res = await sendEmail(ctx, companyId, token, ttLead("Pat T.", "Epoxy Floor Coating", "Daphne, AL 36526", "500000000000000001", ["Dates: Dec 3-9", "Open to other dates you suggest", "", "Standard epoxy floor"]));
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(res.data.action, "lead_created");
  const [lead] = leads(ctx, companyId);
  assert.equal(lead.source, "Thumbtack");
  assert.equal(lead.first_name, "Pat");
  assert.equal(lead.last_name, "T.");
  assert.equal(lead.phone, null);
  assert.equal(lead.email, null, "never the Thumbtack no-reply sender");
  assert.equal(lead.city, "Daphne");
  assert.equal(lead.state, "AL");
  assert.equal(lead.postal_code, "36526");
  assert.equal(lead.external_id, "thumbtack:500000000000000001");
  assert.match(lead.notes, /Epoxy Floor Coating/);
  assert.match(lead.notes, /Standard epoxy floor/);
  assert.doesNotMatch(lead.notes, /Why did I get this/);
  assert.ok(one(ctx.db, "SELECT 1 FROM lead_sources WHERE company_id = ? AND name = 'Thumbtack'", companyId));
});

test("Thumbtack message email that arrives with the lead attaches to the same card; a message with no lead yet makes one", async () => {
  const { ctx, companyId, token } = await setup();
  await sendEmail(ctx, companyId, token, ttLead("Pat T.", "Epoxy Floor Coating", "Daphne, AL 36526", "500000000000000001"));
  const msg = await sendEmail(ctx, companyId, token, ttMessage("Pat T.", "Standard epoxy floor", "Epoxy Floor Coating", "Daphne, AL 36526", "500000000000000001"));
  assert.equal(msg.data.action, "lead_updated", JSON.stringify(msg.data));
  assert.equal(leads(ctx, companyId).length, 1);
  assert.match(leads(ctx, companyId)[0].notes, /"Standard epoxy floor"/);

  const lone = await sendEmail(ctx, companyId, token, ttMessage("Robin K.", "Two car garage", "Epoxy Floor Coating", "Mobile, AL 36695", "500000000000000009"));
  assert.equal(lone.data.action, "lead_created");
  const all = leads(ctx, companyId);
  assert.equal(all.length, 2);
  assert.equal(all[1].first_name, "Robin");
  assert.equal(all[1].city, "Mobile");
});

test("other Angi / Thumbtack mail is still filtered: Angi opportunities, Angi messages, Thumbtack reminders and newsletters", async () => {
  const { ctx, companyId, token } = await setup();
  const others = [
    { from: "Angi <newlead@homeadvisor.com>", subject: "New Opportunity: Asphalt Sealing", headers: { "X-SG-EID": "x" }, text: "A homeowner in Pensacola needs a pro for Asphalt Sealing.\n\nAsphalt Sealing\nPensacola, FL\nLead #: 900000003\n\n1 Review this Opportunity." },
    { from: "Angi <no-reply@angi.com>", subject: "New Angi message received", headers: ANGI_HEADERS, text: "Jane Sample has sent you a message about an Angi project.\nView & Reply\nEmail Preferences" },
    { from: "Angi Statements <billing@homeadvisor.com>", subject: "Monthly Angi Statement", headers: ANGI_HEADERS, text: "Your monthly statement is now available. Unsubscribe" },
    { from: "Thumbtack <do-not-reply@pro.thumbtack.com>", subject: "👋 Reminder: Pat T. is waiting.", headers: TT_HEADERS, text: "Direct lead Pat is waiting to hear from you." },
    { from: "Thumbtack <do-not-reply@pro.thumbtack.com>", subject: "Your weekly recommendations are in", headers: TT_HEADERS, text: "Personalized insights to boost your business. Unsubscribe" },
  ];
  for (const email of others) {
    const res = await sendEmail(ctx, companyId, token, email);
    assert.equal(res.data.action, "ignored", email.subject + " " + JSON.stringify(res.data));
    assert.equal(parseMarketplaceLead(normalizeInboundEmail(email)), null, email.subject);
  }
  assert.equal(leads(ctx, companyId).length, 0);
});

test("marketplace leads stay inside their own company", async () => {
  const { ctx, companyId, token } = await setup();
  const signup = await ctx.app.request("/public/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyName: "Bayou Epoxy Pros", ownerName: "Bea Bayou", email: "bea@bayouepoxy.example", password: "bayou long password", phone: "(904) 555-0199", city: "Jacksonville", state: "FL", postalCode: "32202", timezone: "America/New_York", acceptTerms: true }),
  });
  const other = ((await signup.json()) as any).companyId as string;
  await sendEmail(ctx, companyId, token, angiMatch);
  await sendEmail(ctx, companyId, token, ttLead("Pat T.", "Epoxy Floor Coating", "Daphne, AL 36526", "500000000000000001"));
  assert.equal(leads(ctx, companyId).length, 2);
  assert.equal(count(ctx, "SELECT COUNT(*) AS n FROM leads WHERE company_id = ?", other), 0);
});
