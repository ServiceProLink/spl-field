export default function PrivacyPage() {
  return (
    <article className="mx-auto max-w-2xl px-6 py-12">
      <p className="display text-4xl">ServiceProLink</p>
      <h1 className="display mt-2 text-4xl">Privacy policy</h1>
      <p className="mt-4 text-sm text-muted">This page describes the ServiceProLink Crew app and the dispatcher that talks to the same API. It is the URL to give Apple and Google once this site is hosted.</p>
      <h2 className="mt-8 text-xl font-semibold">Who we are</h2>
      <p className="mt-2 text-sm">ServiceProLink is the field app for Fortress Floor Coatings, operated by Air Duct Cleaning of NWFL, LLC. The business phone is (850) 860-1181.</p>
      <h2 className="mt-8 text-xl font-semibold">What the crew app collects</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
        <li>Account name, email, and phone for people the office adds.</li>
        <li>Customer name, phone, email, and job-site address entered by the office or received from GoHighLevel.</li>
        <li>Photos of the job site, taken with the camera or chosen from the photo library.</li>
        <li>A customer signature (the drawn mark and the typed name) and job notes.</li>
        <li>Text messages the crew sends to the customer through the business number, and replies that arrive in GoHighLevel.</li>
        <li>Clock-in and clock-out times. The current crew app does not send GPS coordinates.</li>
      </ul>
      <h2 className="mt-8 text-xl font-semibold">What we do with it</h2>
      <p className="mt-2 text-sm">The data runs the job: the checklist, the schedule, and customer texts. When the office turns on live GoHighLevel mode, job fields and texts are sent to that company's GoHighLevel sub-account. We do not sell this data and we do not use it for advertising.</p>
      <h2 className="mt-8 text-xl font-semibold">How long it stays</h2>
      <p className="mt-2 text-sm">Job records, photos, and signatures stay on the company server until the office deletes them. A photo share link expires after 90 days. The phone keeps a copy of recent jobs and an offline queue until those changes sync or the person signs out.</p>
      <h2 className="mt-8 text-xl font-semibold">Contact</h2>
      <p className="mt-2 text-sm">Questions about this data go to the Fortress office at (850) 860-1181.</p>
    </article>
  );
}