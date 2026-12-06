/** ServiceProLink platform terms of service. Each contractor's own estimate terms live at /terms/[company]. Draft for SPL to review with counsel. */
export default function PlatformTermsPage() {
  return (
    <article className="mx-auto max-w-2xl px-6 py-12">
      <p className="display text-4xl text-accent">ServiceProLink</p>
      <h1 className="display mt-2 text-4xl">Terms of service</h1>
      <p className="mt-4 text-sm text-muted">These terms are between Service Pro Link LLC and the contractor company that signs up. A contractor&apos;s own terms for its customers are separate and appear on its estimates.</p>
      <ol className="mt-6 list-decimal space-y-3 pl-5 text-sm">
        <li><b>Accounts.</b> The person who signs up is the company owner and is responsible for who they invite and what those people do in the app.</li>
        <li><b>Your data.</b> Your company owns its customer and job data. We use it only to provide the service. Each company is kept separate from every other company.</li>
        <li><b>Connected services.</b> You connect your own GoHighLevel, Stripe and accounting accounts and follow their terms. You are responsible for getting customer consent before texting them, and for honoring STOP replies.</li>
        <li><b>Plans and billing.</b> New companies get a 30-day free trial that starts when texting is turned on for their account. Billing starts the day after the trial ends unless you cancel before then. If you cancel during the trial, you keep access until it ends and are not charged. After that, plans are billed monthly. If a payment fails and is not fixed within the grace period, the account becomes read-only until it is paid. Prices are shown before you subscribe.</li>
        <li><b>Closing your account.</b> You can close your company at any time from My account. Data is permanently deleted 30 days later.</li>
        <li><b>Acceptable use.</b> No unlawful messages, spam or attempts to reach another company&apos;s data.</li>
        <li><b>No warranty.</b> The service is provided as is. Our liability is limited to the fees you paid in the last 3 months.</li>
      </ol>
      <p className="mt-8 text-xs text-muted">Last updated November 2026. <a href="/privacy">Privacy policy</a></p>
    </article>
  );
}
