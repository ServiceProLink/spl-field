import { CA_NOTICE_SECTIONS, CA_NOTICE_UPDATED } from "@serviceprolink/shared";
import { LegalDoc } from "@/components/legal-doc";

/** California privacy notice (same text the phone app shows under More → Legal). */
export default function CaliforniaPrivacyPage() {
  return <LegalDoc title="California privacy notice" updated={CA_NOTICE_UPDATED} sections={CA_NOTICE_SECTIONS} footer={<a className="text-accent" href="/privacy">App privacy policy</a>} />;
}
