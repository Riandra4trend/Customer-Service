# Design direction

Direction supplied by the product owner (answers recorded 2026-09-27). The hex values below are the
implementation of the chosen palette families; change them here and in `src/styles/tokens.css` together.

## Identity

- **Name / wordmark:** Customer Service Platform, set as text. There is no logo image; do not invent one.
- **Personality:** warm and friendly. Consumer-app warmth for customers, still efficient and scannable for
  staff who work a queue all day.
- **Languages:** Bahasa Indonesia and English, with a switcher. Chat content stays in the conversation's
  own language.
- **Themes:** light and dark, with a toggle (no product reason to force one).

## Palette

Deep green is the core brand color; amber is the single accent, used where something needs a person's
attention (SLA at risk, waiting customers, approval pending).

| Token | Light | Dark | Use |
|---|---|---|---|
| Brand green | `#1F5C45` | `#5FB08C` | Primary actions, active navigation, links |
| Brand green, strong | `#164634` | `#7CC4A3` | Hover / pressed |
| Amber accent | `#E3A23B` (fill), `#8A5A10` (text) | `#F0B65A` | Attention states only |
| Surface | `#FBF8F2` (warm off-white) | `#141A17` | Page background |
| Raised surface | `#FFFFFF` | `#1C2420` | Panels, chat bubbles |
| Ink | `#1E2622` | `#E9EEEA` | Body text |
| Muted ink | `#5B665F` | `#A6B2AB` | Secondary text (meets WCAG AA on both surfaces) |

Status colors for success / danger reuse green and a brick red (`#B3412E` light, `#E27A66` dark), always
paired with a text label, never color alone.

## Typography

- **IBM Plex Sans** for all interface text: friendly humanist shapes that stay legible in dense tables.
- **IBM Plex Mono** only for identifiers people copy or compare: order IDs (`ORD-10001`), case references,
  refund IDs, amounts in tables.

## Dials

Dial: ENERGY 2 / RHYTHM 2 / MOTION 1

- ENERGY 2: warm, not loud. Color is used for meaning, surfaces stay calm.
- RHYTHM 2: consistent app layouts with deliberate breaks (the chat is conversational, the staff
  screens are structured).
- MOTION 1: hover and focus states plus functional motion only (streaming text, typing indicator,
  panel open/close). Respect `prefers-reduced-motion`.
