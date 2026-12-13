import { LegalChrome } from "@/components/LegalChrome";

export default function SmsTermsPage() {
  return (
    <LegalChrome
      title="SMS terms"
      lede="Texts from DealSteward are sent by the brokerage, and only after that brokerage records your consent. The Harbor & Pine sample office does not send real texts."
    >
      <section>
        <h2 className="text-xl font-semibold">What you may receive</h2>
        <p className="mt-2">Showing times, inspection windows, document reminders, and other messages about your transaction. Message frequency varies with the deal. Message and data rates may apply.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">Consent and quiet hours</h2>
        <p className="mt-2">A brokerage logs how you agreed before a text goes out. Automated texts wait until 8:00 AM–8:00 PM in the recipient&apos;s local time. Consent to texts is not a condition of buying or selling a home.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">STOP and HELP</h2>
        <p className="mt-2">Reply STOP to opt out. Reply HELP for help, or contact the brokerage that texted you. You can also email admin@serviceprolink.io or call (844) 484-3800 about the software. Your agent is the right person for questions about the transaction.</p>
      </section>
      <section>
        <h2 className="text-xl font-semibold">Email</h2>
        <p className="mt-2">Email from the brokerage is about the same transaction. It is not a marketing list. Ask your agent to stop if you do not want further email about the file.</p>
      </section>
    </LegalChrome>
  );
}
