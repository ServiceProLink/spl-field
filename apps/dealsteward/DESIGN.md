# DealSteward visual system

This pass is how the app should feel. It does not change who can see a file, what the + button creates, or when a draft is allowed to send.

The complaint was that DealSteward looked like a cheap website: a green bar, raw dates such as `2026-11-26`, and plain stacked text. Expensive software does the opposite. The chrome gets out of the way. Type, spacing, and status do the talking.

## What the research said

**Linear** rebuilt the sidebar, tabs, and headers to cut noise, line things up, and keep navigation dense. They use Inter for body text and Inter Display for headings, keep the chrome close to neutral, and raise contrast on the actual content. A later refresh made headers and icons smaller, softened borders, and rounded separators so structure is felt more than seen. Inbox rows lead with a person's face.

- [How we redesigned the Linear UI](https://linear.app/now/how-we-redesigned-the-linear-ui)
- [A calmer interface for a product in motion](https://linear.app/now/behind-the-latest-design-refresh)

**Vercel Geist** is a full system, not a palette: one sans for product UI, a small set of high-contrast neutrals, and named components for the things every app repeats (avatar, badge, skeleton, empty state, sheet, status dot, relative time). Backgrounds step from default to hover to active instead of inventing a new color per screen.

- [Geist](https://vercel.com/geist/introduction)
- [Geist colors](https://vercel.com/geist/colors)
- [Geist type](https://vercel.com/geist/typography)
- [Geist font](https://vercel.com/font)

**Follow Up Boss** treats the inbox as the product. Calls, texts, and email for a contact live in one thread, and that thread is the same on the desktop and the phone. Agents in the field should not learn a second layout.

- [Team Inbox](https://www.followupboss.com/features/team-inbox)
- [Inbox apps overview](https://help.followupboss.com/hc/en-us/articles/23459816940055-Inbox-Apps-Overview)

The same habits show up in Stripe Dashboard, Superhuman, Notion, Arc, Mercury, Ramp, and Attio, and in transaction tools such as Dotloop and SkySlope: one accent, lots of neutral, short labels, status as a chip, dates a person would say out loud, and a phone bar that feels like part of the device.

## Rules we are using

| Piece | Rule |
| --- | --- |
| Type | Geist, one family. Page title 22px, section 13px uppercase label, body 14px, meta 12px. No serif headings. |
| Color | Cool gray canvas (`#f4f5f7`), near-black ink, one teal accent (`#0f6e62`). Red is only for overdue and errors. |
| Chrome | Dark sidebar (`#101418`). Active item is a quiet lighter surface, not a white pill. |
| Depth | Hairline borders. Shadow only on the + sheet and the floating button. |
| Radius | 12px cards, 8px controls, full pills for status. |
| Icons | Lucide, 18px in the sidebar, 22px in the phone tab bar. Same icon for the same idea. |
| Dates | `Nov 26`, `Due today`, `Overdue 17 days`. Never a raw ISO date in the UI. |
| Stages | A chip with a color: lead, showing, offer, under contract, inspection, clear to close, closed. |
| People | Initials avatar, then name, then one line of context. |
| Empty | One sentence and what to do next. No blank box. |
| Loading | Skeleton rows, not the word "Loading". |
| Motion | 150ms color and the sheet rising 8px. Nothing bounces. |
| Phone | Sticky header, tab bar clear of the home indicator, + button sitting above the bar. |
| Access | Focus ring on every control. Text on teal and on the sidebar meets contrast. |

DealSteward green stays as the accent so it is still this product, not a copy of Linear. The forest-green page background is gone.
