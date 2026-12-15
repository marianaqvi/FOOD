# FOOD FARM — Brand and UX guidelines

## Concept
A little world inside FOOD. FOOD FARM is the digital habitat, Mallows are its inhabitants, FARM ARCADE is its playground. The website is an extension of the interactive LED installation, not an admin dashboard. Use FOOD FARM without a registered trademark symbol unless registration is confirmed.

## Visual identity
Retro-digital minimalism, contemporary editorial design and playful physical computing. Dark, spacious, tactile and quietly futuristic. Use the original FOOD logo unchanged and the custom FARM SVG in V2: matching extreme weight, condensed geometry, cap height and off-white tone, with the right edge gradually eaten away by square pixels. Keep the mark primarily solid (roughly 90%). Optional subtle regeneration animation; never use generic pixel type for the entire wordmark. The supplied SVG is a custom visual approximation, not a known original font.

| Token | Hex | Role |
|---|---|---|
| Farm Black | #0B0D0A | Background |
| Charcoal | #141713 | Secondary surfaces |
| Moss | #263B1D | Pixel textures, depth |
| Electric Lime | #C5F66B | Active controls, focus, accents |
| Chalk | #F1F2EB | Primary text, wordmark |
| Muted | #A1A69A | Secondary text |
| Border | #30352B | Quiet dividers |

Aim for about 75% near-black, 15% charcoal/moss and 10% accent/light visual emphasis, with accessible text contrast. Character colours can provide additional personality. Typography: custom FOOD FARM logo; contemporary clean sans-serif (Inter, Geist or Helvetica Neue) for interface and headings; Geist Mono/IBM Plex Mono or restrained pixel lettering for small instrument details. Pixel art belongs in the sprites, LED preview, clock/weather, controller arrows and dithered graphics. No gratuitous glow, glassmorphism, heavy shadows, esports visuals or generic SaaS card grid.

## References and what to borrow
- [Apple](https://www.apple.com/uk/iphone/) — hierarchy, product-first presentation, generous negative space, progressive disclosure, clear interaction.
- [Nothing](https://nothing.tech/) — dot matrix, hardware/software continuity, monochromatic restraint.
- [Teenage Engineering](https://teenage.engineering/products/ep-133) — tactile hardware-inspired controls and playful industrial design.
- [Playdate](https://play.date/) — premium and charming low-resolution pixel graphics.
- Studioform (supplied image) — oversized editorial masthead, not its colour scheme or product imagery.
- Wii Mii Plaza — inhabitants with personality and a shared world.
- PlayStation directional pad — familiar directional controls, rendered in a custom pixel style.

## Information architecture
Home: masthead (wordmark, London analogue clock/weather, restrained navigation), immersive live display (square 64 × 64, never stretched), contextual scene selector and schedule, compact arcade entry, character bubbles/gallery and contextual editor, message composer. Technical controls go into a settings drawer. On mobile preserve the same hierarchy with comfortable touch targets and a compact resident grid.

Arcade: dedicated /arcade route. Small FOOD FARM wordmark, Return to farm, Mallow Tennis title, player identities and score, square live game preview, tactile four-direction controller, contextual match action, connection/session status. No admin controls while playing. Prioritise the preview and controls in one mobile viewport. Match lifecycle: enter arcade → choose existing Mallow → solo or join colleague → play → celebration/score → return to farm. Future games (maze, race) are ideas, not current requirements.

## Motion
Masthead pixel reveal; hover wave/blink/jump using existing sprites where possible; selected bubble lime outline; new Mallow pixel reveal; colour changes immediate locally; save confirmation pulse; message delivery status; tiny weather animation; slow dithered background. Most UI transitions 150–300ms. Use existing animation assets and CSS/canvas; respect reduced motion. Do not animate every surface or interrupt essential polling.

## Layout and UX principles
Desktop horizontal margins roughly 40–64px; major section spacing roughly 64–100px, adjusted responsively. One focal point per section. No unnecessary duplicate controls. Use visible focus, semantic elements, labelled colour controls, clear preview versus live state, and meaningful pending/error/offline states. Retain safety warnings even when settings are collapsed. V2 screenshot and HTML are the current visual target; use V1 only to understand the original design direction.
