import { LegalChrome } from "@/components/LegalChrome";

export default function PrivacyPage() {
  return (
    <LegalChrome
      title="Privacy policy"
      lede="Applies to DealSteward on the web. Service Pro Link LLC runs the software. Each brokerage decides what client and deal information it enters and is responsible for that information."
    >
      <section>
        <h2 className="text-xl font-semibold">Who is responsible</h2>
        <p className="mt-2">Service Pro Link LLC (“we”) provides DealSteward. The brokerage you work for, or that represents you, decides what client and property information it stores. We process that information on the brokerage&apos;s behalf. Clients of a brokerage should contact that brokerage first.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">What we collect</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Account details for brokerage staff: name, email, phone, and role.</li>
          <li>Client and party details the brokerage enters: name, phone, email, and property address.</li>
          <li>Deal documents, notes, dates, checklist items, and message drafts.</li>
          <li>Signature records: the name typed or the drawing, the time, the document fingerprint, and the IP address of the signing request.</li>
          <li>A sign-in token stored in this browser. DealSteward does not set advertising cookies and does not use an advertising or analytics tracker.</li>
          <li>Short-term server logs kept by the host to run and secure the app.</li>
        </ul>
      </section>
      <section>
        <h2 className="text-xl font-semibold">How it is used and shared</h2>
        <p className="mt-2">Only to run the brokerage&apos;s deals: files, dates, documents, and messages the brokerage approves. Each brokerage&apos;s data is kept separate. Message drafts that use the assistant are sent to the configured model provider to produce a suggestion. We do not sell personal information.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">How long it is kept</h2>
        <p className="mt-2">Until the brokerage deletes it or closes its account. A closed brokerage&apos;s data is permanently deleted 30 days after closing, except records the law requires us to keep.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">California residents</h2>
        <p className="mt-2">This short notice supplements the policy above. Categories we handle include identifiers (name, email, phone, property address), customer records (deal files and messages), and signature records (name, time, IP address). Sources are you, your brokerage, and what the brokerage types in. We use them to provide the software. We do not sell personal information and we do not share it for cross-context behavioral advertising. To ask for access, correction, or deletion, email admin@serviceprolink.io or use the deletion page. We will not discriminate against you for making a request.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">Deleting your data</h2>
        <p className="mt-2">If you cannot sign in, use the <a className="underline" href="/data-deletion">deletion request page</a>. Customers of a brokerage can ask that brokerage, or use the same page.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">Contact</h2>
        <p className="mt-2">Service Pro Link LLC · admin@serviceprolink.io · (844) 484-3800</p>
      </section>
    </LegalChrome>
  );
}
