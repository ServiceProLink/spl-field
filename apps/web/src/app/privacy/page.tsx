/** ServiceProLink platform privacy policy (the URL for Apple and Google Play). Draft wording for SPL to review with counsel. */
export default function PrivacyPage() {
  return (
    <article className="mx-auto max-w-2xl px-6 py-12">
      <p className="display text-4xl text-accent">ServiceProLink</p>
      <h1 className="display mt-2 text-4xl">Privacy policy</h1>
      <p className="mt-4 text-sm text-muted">Applies to the ServiceProLink web app and the ServiceProLink phone app. Service Pro Link LLC runs the platform; each contractor company that signs up controls its own customer data.</p>
      <h2 className="mt-8 text-xl font-semibold">Who is responsible</h2>
      <p className="mt-2 text-sm">Service Pro Link LLC (“ServiceProLink”) provides the software. The contractor company you work for, or hired, decides what customer and job information it enters and is responsible for it. ServiceProLink processes that information on the company&apos;s behalf.</p>
      <h2 className="mt-8 text-xl font-semibold">What the apps collect</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
        <li>Account details for staff: name, email, phone, role.</li>
        <li>Customer details a company enters or receives from its own GoHighLevel account: name, phone, email, job-site address.</li>
        <li>Job photos, drawn signatures, notes, estimates, invoices and payment status.</li>
        <li>Texts sent through the company&apos;s own business number and replies received in its GoHighLevel account.</li>
        <li>Clock-in and clock-out times, and location at clock-in when the company turns that on and the person allows it.</li>
      </ul>
      <h2 className="mt-8 text-xl font-semibold">How it is used and shared</h2>
      <p className="mt-2 text-sm">Only to run the company&apos;s jobs: scheduling, checklists, estimates, invoices and customer texts. Each company&apos;s data is kept separate from every other company. Data goes to the services the company connects: its GoHighLevel location (CRM and texting), Stripe (card and bank payments) and, if turned on, its accounting software. We do not sell personal information or use it for advertising.</p>
      <h2 className="mt-8 text-xl font-semibold">How long it is kept</h2>
      <p className="mt-2 text-sm">Until the company deletes it or closes its account. A closed company&apos;s data is permanently deleted 30 days after closing, except records the law requires us to keep. Photo share links expire after 90 days.</p>
      <h2 className="mt-8 text-xl font-semibold">Deleting your data</h2>
      <p className="mt-2 text-sm">In the app: <b>My account → Delete my account</b>, or <b>Close company</b> for owners. Without signing in: <a className="text-accent" href="/delete-account">request deletion here</a>. Customers of a contractor can ask that contractor, or use the same page.</p>
      <h2 className="mt-8 text-xl font-semibold">Contact</h2>
      <p className="mt-2 text-sm">Service Pro Link LLC · privacy questions: support@serviceprolink.io</p>
      <p className="mt-8 text-xs text-muted">Draft for review. Last updated November 2026.</p>
    </article>
  );
}
