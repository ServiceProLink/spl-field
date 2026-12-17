import { PRIVACY_SECTIONS, PRIVACY_UPDATED } from "@serviceprolink/shared";
import { LegalDoc } from "@/components/legal-doc";

/** ServiceProLink App Privacy Policy (the URL for Apple and Google Play). Text lives in packages/shared/src/legal.ts. */
export default function PrivacyPage() {
  return (
    <LegalDoc
      title="App privacy policy"
      updated={PRIVACY_UPDATED}
      sections={PRIVACY_SECTIONS}
      footer={<><a className="text-accent" href="/privacy/california">California privacy notice</a> · <a className="text-accent" href="/terms">App terms</a> · <a className="text-accent" href="/delete-account">Delete an account</a></>}
    />
  );
}
