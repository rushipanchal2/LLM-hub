# LLM hub logo

Asked for by Rishi on 2026-12-28: a hub logo aligned with the new ShipAI Academy logo.

The academy's mark is the terminal prompt `>_` drawn as a sailboat. The hub's is the same boat on the same blue tile,
with the `>` sail drawn as two providers joining at one hub. Side by side they read as one family, and the white dot
tells them apart at small sizes.

| Use | Colour |
|---|---|
| Tile | `#4F46E5` |
| Sail (the two providers) | `#F4A51C` |
| Hub dot and hull | `#FFFFFF` |

Name next to it: "LLM" in bold, "hub" in medium weight and the muted text colour, as the academy's header does.

| File | For |
|---|---|
| `llm-hub-tile.svg` | the logo, rounded tile |
| `llm-hub-tile-96.png`, `-256.png`, `-512.png` | places that don't take SVG |
| `llm-hub-square.svg` | full square, for round crops and phone icons |

On the site it comes from `dashboard/src/brand.ts` (header, sign-in page, `/favicon.svg`, `/favicon.ico`,
`/apple-touch-icon.png`). A test fails if that copy and `llm-hub-tile.svg` differ, so change both together.
