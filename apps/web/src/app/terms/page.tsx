import { TERMS_SECTIONS, TERMS_UPDATED } from "@serviceprolink/shared";
import { LegalDoc } from "@/components/legal-doc";

/** ServiceProLink App Terms (Version B, the single official copy). Each contractor's own estimate terms live at /terms/[company]. */
export default function PlatformTermsPage() {
  return <LegalDoc title="App terms of service" updated={TERMS_UPDATED} sections={TERMS_SECTIONS} footer={<a className="text-accent" href="/privacy">App privacy policy</a>} />;
}
