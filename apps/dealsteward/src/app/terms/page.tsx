import { LegalChrome } from "@/components/LegalChrome";

export default function TermsPage() {
  return (
    <LegalChrome
      title="Terms of service"
      lede="These terms are between Service Pro Link LLC and the brokerage that uses DealSteward. A brokerage's own client agreements, listing agreements, and Florida brokerage relationship forms are separate."
    >
      <section>
        <h2 className="text-xl font-semibold">Software, not a brokerage</h2>
        <p className="mt-2">DealSteward is software for organizing deals, dates, documents, and messages. Service Pro Link LLC is not a real estate brokerage, not a law firm, and not a title company. Nothing in the app is legal, tax, lending, or title advice. Sample templates and statute excerpts are labeled as samples. Confirm every form and date with your broker and attorney.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">Your license and disclosures</h2>
        <p className="mt-2">The brokerage is responsible for its own real estate licenses, Fair Housing compliance, Equal Housing Opportunity advertising, and the brokerage relationship disclosures Florida law requires, including the notices under section 475.278. DealSteward does not choose clients, neighborhoods, or which relationship form a brokerage must use.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">Accounts and data</h2>
        <p className="mt-2">The person who sets up the brokerage is responsible for who they invite and what those people do in the app. The brokerage owns its client and deal data. Each brokerage is kept separate from every other brokerage. DealSteward uses that data only to provide the service.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">Messages, email, and acceptable use</h2>
        <p className="mt-2">The brokerage is responsible for consent before texting or emailing a client, and for honoring STOP replies. Drafts stay unsent until a person approves them. Do not send unlawful messages or spam, and do not try to reach another brokerage&apos;s data. The sample brokerage does not send real texts or emails.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">AI drafts</h2>
        <p className="mt-2">When a draft is generated, the text you supply is sent to the model provider configured for this deployment so it can suggest a reply. A person reviews and edits that suggestion before anything is saved as ready to send. The suggestion is not a message until someone approves it.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">Electronic signatures</h2>
        <p className="mt-2">A signer who checks the consent box agrees to sign electronically under the federal E-SIGN Act and the Florida Uniform Electronic Transaction Act. The record stores the time, the signature, and the document fingerprint.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">No warranty</h2>
        <p className="mt-2">The service is provided as is. Liability of Service Pro Link LLC is limited to the fees the brokerage paid for DealSteward in the last 3 months. This limit is a draft term for counsel to confirm.</p>
      </section>
    </LegalChrome>
  );
}
