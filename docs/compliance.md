# SPL Field compliance (DSK Law NFL-82B-KRM)

Updated December 25, 2026 after Paul Daley's December 18, 2026 legal review.

SPL Field is the product name. The contractor is the sender of customer texts, calls and emails. ServiceProLink is the technology provider.

## Consent records

`consent_records` stores phone, email, company, channel (sms / call / email), disclosure text and version, timestamp, source, IP address, and a snapshot of opt-out history.

Consent is accepted on `POST /webhooks/web-form/:companyId` (`sms_consent`, `call_consent`, `email_consent`, `consent_disclosure`, `consent_version`) and on office create/edit of customers, leads and jobs. Checkboxes start unchecked.

## SMS opt-out and HELP

STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE, OPT OUT and plain-English revocation are honored. One non-marketing confirmation is sent on the first opt-out. HELP names the contractor and lists `admin@serviceprolink.io` and `(844) 484-3800`. Each company has an `opt_out_log`.

## Florida calls and do-not-call

Phone-collection forms show Florida telephonic sales call consent: named caller, calling technology, authorized number, and that consent is not required to purchase. `do_not_call` blocks outbound and AI calling.

## Commercial email

`email_opted_out` is enforced on customer email sends. Commercial emails include a 30-day signed unsubscribe link (`/unsubscribe/:token` and `POST /public/unsubscribe/:token`). Inbound unsubscribe mail is recorded even when the sender is not yet a customer.

## Contractor controls

AI rep, auto-replies and automated pipeline texts require a certified consent basis or at least one granted consent record. Pipeline automations still check SMS opt-out when `customerId` is missing by matching the lead phone.

## Contact

`admin@serviceprolink.io` · `(844) 484-3800`
