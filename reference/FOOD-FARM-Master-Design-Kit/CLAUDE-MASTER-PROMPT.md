# FOOD FARM — Master Claude Code implementation prompt (V1 + V2)

Act as a digital art director, senior UI/UX designer, creative technologist and frontend engineer. Implement a premium, playful redesign of the existing FOOD interactive LED display website called **FOOD FARM**, including **FARM ARCADE**, a dedicated mobile-first games experience. This is the digital extension of a physical installation at FOOD Arts & Technology in London, not a generic admin dashboard or an esports website.

Read README.md and BRAND-AND-UX.md in this design kit. Inspect the V2 HTML prototypes, desktop/mobile screenshots, original references and custom FARM SVG. V2 supersedes V1 wherever they differ. V1 is included for context. The HTML prototypes are design references, not production components; their data and local game simulation must not replace existing working state or APIs.

## 1. Audit the repository before editing

Inspect the current application and latest documentation. If accessible on the local network, inspect the running application at http://192.168.0.150:3000/ and capture baseline screenshots. Inspect at least:

- `CLAUDE.md` and relevant project documentation
- `web/src/app/page.tsx` and `web/src/app/world.css`
- `web/src/components/world/WorldRoom.tsx`, `You.tsx`, `MallowSprite.tsx`, `PixelView.tsx`
- `web/src/lib/preview-world.ts`, `mirror.ts`, `api-client.ts`, `clock.ts`, `schema.ts`, `server/weather.ts`
- `firmware/worldapp.py`, related world/device code, existing routes, tests and any prior game examples.

Identify current functionality, API contracts, state ownership, duplicated UI, existing preview modes, hardware communication and the actual game infrastructure. The supplied repository has a reference to future games in worldapp.py; an older maze example was identified in previous review. Do not assume a working tennis engine or multiplayer protocol exists. Confirm against the actual checkout. The existing WorldRoom uses a 64 × 64 display preview and reports a live mirror lag of about three seconds; verify current transport before attempting real-time game integration.

## 2. Art direction and design system

The aesthetic is retro-digital minimalism combined with contemporary editorial design and playful physical computing. Reference Apple for hierarchy and immersive product storytelling, Nothing for dot-matrix design, Teenage Engineering for tactile hardware controls, Studioform for the large masthead, Playdate for premium pixel graphics, Wii Mii Plaza for the residents, and PlayStation for the directional pad.

Brand: FOOD FARM (no registered trademark symbol unless confirmed). Optional line: A little world inside FOOD. The Mallows are inhabitants and FARM ARCADE is their playground.

Palette: #0B0D0A Farm Black, #141713 Charcoal, #263B1D Moss, #C5F66B Electric Lime, #F1F2EB Chalk, #A1A69A muted text and #30352B borders. Keep near-black dominant; use lime deliberately and allow resident colours to introduce personality.

Use the original FOOD logo unchanged and the supplied V2 `farm-wordmark.svg` as the starting point for FARM. Match FOOD's extreme weight, condensed geometry, cap height, colour and spacing so the whole title reads as one coherent brand. FARM should dissolve into little square pixels towards the right-hand edge, with most of the letters solid and legible (about 90%). Optional very subtle disappearing/regenerating pixels with reduced-motion support. This SVG is a custom approximation rather than a verified original font. Do not revert to the V1 generic bold FARM typography.

Use clean sans-serif UI typography (Inter, Geist or Helvetica Neue), and restrained monospaced or pixel typography for technical/instrument labels. Introduce ordered dithering, pixel gradients and subtle LED-inspired textures. Do not pixelate all text or use excessive glow, thick borders, glassmorphism, large shadows, excessive rounded cards, generic dashboard grids or esports styling. Main desktop margins around 40–64px and section spacing around 64–100px, with responsive adjustments.

## 3. Homepage information architecture

Replace the sticky two-column dashboard with an immersive single-column experience, prioritising the display, then resident interactions, then secondary controls. The order is masthead, display and scene controls, compact arcade entry, resident gallery and editor, message composer. Move technical controls to a settings drawer. Preserve all current functionality even if it is no longer visible by default.

### Masthead

Large FOOD FARM wordmark at top left, spanning a substantial portion of available width. A compact pixel-art analogue clock and pixel-art London weather indicator at top right with actual temperature/condition. Use existing server clock synchronisation and environment endpoint; do not add duplicate services or independent time sources. Show unavailable/stale/mock weather honestly. Minimal navigation: The World, Mallows, Games, Message, Settings. On phones arrange instruments below or alongside title without crowding.

### Live display hero

The installation is the focal point. Create a full-width immersive stage beneath the masthead with the existing square 64 × 64 PixelView centred and visually dominant. Dark dithered moss/lime surroundings may extend the atmosphere but must never stretch, crop or obscure the actual canvas. Use existing preview and mirror engines, not decorative mock state. Prioritise the title, instruments and display in the initial viewport.

Integrate a compact status indicator and distinguish connected, offline, local simulation, live mirror, test scene, draft message and game modes. Do not call a local preview live or claim zero latency. Consolidate the current preview and playback controls into a scene selector: Now / Mallows / Green gradient / FOOD. Selecting a scene changes local preview only; it must not automatically command hardware. Provide contextual Play on display and Stop actions for supported scenes; preserve existing durations and backdrop lock behaviour. Reduce Coming Up to a compact schedule line with optional disclosure of full schedule. Never hide active hardware safety warnings.

### Compact arcade entry

Add a Games navigation link and a small full-width entry immediately below scene controls (not inside technical settings). Use a small pixel-art tennis illustration, FARM ARCADE label, heading “Fancy a game?”, supporting line “Turn your phone into a controller.” and Enter arcade action. When real matches are active, reflect actual match state and show the appropriate watch, join or resume action. The arcade entry must not dominate the habitat page.

### Meet the Mallows

A spacious horizontal gallery of circular character bubbles, responsive grid on smaller screens. Use canonical MallowSprite geometry and animation assets with the character's assigned colour and name below. Indicate selection, ownership and guest status without clutter. Hover may trigger a local wave, blink or jump. Selected bubble has subtle lime outline.

Merge the You component and Your Mallows roster into a single coherent visual experience. Preserve claim, release, heartbeat, guest, regular, leave, edit, add and remove behaviour and all roles/capacity constraints. Do not conflate selecting for editing with claiming a character on a phone. Keep those states/actions distinct. Derive capacity from existing settings, not a hardcoded four or five.

Selecting a resident reveals one contextual editor: editable name, interactive preview, circular draggable hue wheel with marker, saturation and brightness adjustment, optional hex input or accessible native colour picker, Save and Cancel. Update local character colour immediately while dragging but persist only on explicit save through existing validated operations. Handle pending changes, conflicts, errors and cancellation. Empty circular bubbles with plus signs represent available places and open the same editor for new characters. Destructive and rare actions belong in contextual menus, with confirmation for removal. Preserve all validation, unique names, roles and capacity.

### Say something

One message composer: text field, compact colour control, Send to display, Clear message and Discard draft when applicable. Preserve validation, supported characters, reserved text zone, sizing and one-line display constraints. Reflect local drafts in the main preview with unmistakable Draft label. Do not transmit while typing. Retain saved, sending, applied, offline and failure states.

### Technical settings drawer

Desktop right-side drawer; mobile accessible modal or full-screen sheet. Group display power, brightness, world/classic mode; environment/scheduled gradients and capacity; preview LED dots/reserved message zone; maintenance, gradient lock and diagnostics; history and undo; connection test and sign-out. Preserve access, permissions, validation and active hardware warnings. Do not weaken power safety to make the UI simpler.

## 4. Dedicated FARM ARCADE route

Create `/arcade` with room to extend to other games later. First game: **Mallow Tennis** (Pong/retro-tennis inspired). The player controls their existing Mallow; opponent is a colleague's claimed Mallow or a CPU in solo mode. Reuse identities, colours and canonical pixel sprites where possible. Future maze and race games are optional concepts, not mandatory implementation now.

Active game screen: small FOOD FARM wordmark, Return to farm action, game title, two identities and live score, large square game feed, pixel D-pad, contextual start/join/pause/rematch actions and honest connection/session status. Provide an exit/return flow that cleans up or leaves the match appropriately. No character editor, message composer, main farm navigation or hardware settings in the active game screen. Keep the same dark palette, clean typography, dithered detail and tactile controls as the homepage. Refer to V2 arcade screenshot and playable prototype.

### Controller UX

The phone is the controller for the physical display. Create a PlayStation-inspired four-direction pixel D-pad, near-black surfaces, subtle borders and lime pressed feedback. Make controls tactile with small depression on press. Support touch and pointer input, press-and-hold, simultaneous directions where applicable, keyboard arrows and WASD, input cancellation on pointer release/cancel, focus loss and disconnect. Optional subtle haptics if supported. Use accessible button labels, keyboard focus and comfortable touch targets. No extra joystick or action button unless mechanics require it. On mobile prioritise game preview plus D-pad in the same viewport without compromising accessibility.

### Initial tennis mechanics

Two Mallows on opposite sides of a 64 × 64 pixel tennis court, with simple rackets. Move within own half; auto-return the ball when it contacts the racket. First to five points wins (initial tunable proposal, not a pre-existing requirement). Use assigned Mallow colours and simple court lines for actual LED legibility. Winning Mallow can perform an existing celebration animation. Prototype mechanics and controls locally first; the supplied demo is not the production engine.

### Authoritative match state and hardware integration

Audit current mirror/device communication, relay, roster, claims and world engine. Design one authoritative game-session state so both phones and the physical display share the same match. Do not run independent production simulations per phone. Choose transport based on the actual architecture and latency measurements, not assumptions. Existing normal mirror latency may be unsuitable for games; implement and measure an appropriate lower-latency path or clearly identify the blocker. Keep real synchronised and local demo modes visibly distinct. Use authenticated/authorised player input and enforce character ownership, office-network restrictions and capacity.

Support waiting for opponent, starting, active gameplay, disconnect/reconnect, completion, rematch and exit/cleanup. Define stale-input expiry and release held movement on disconnect. Prevent two controllers from unintentionally controlling the same claimed Mallow. While an active hardware match runs, temporarily switch physical display from habitat to game mode. Define priority rules for scheduled backdrops and message overlays so they do not unexpectedly interrupt matches, while safety restrictions always take precedence. On normal completion, abandonment or error restore previous habitat state without losing roster/settings; implement and test cleanup/fail-safe behaviour. Never imply a match is running on hardware until confirmed by real state. Do not flash firmware, deploy or send experimental hardware commands without explicit approval. If real hardware integration requires approval or is not feasible in the current environment, deliver the tested simulation and documented integration boundary instead of faking success.

## 5. Motion, responsive design and accessibility

Subtle masthead pixel reveal, gentle Mallow hover/reactions, selection outline, new-character pixel reveal, immediate local colour feedback, short save confirmation, message delivery status, tiny animated pixel weather and slowly evolving dithered background. Most transitions around 150–300ms; world can move more slowly. Use CSS, canvas and existing animation architecture; avoid unnecessary heavy dependencies. Honour prefers-reduced-motion, pause decorative offscreen animation where appropriate without interrupting polling/device synchronisation.

Design from the start at 1440px, 1024px, 768px and 390px. On mobile use nearly full-width display, responsive resident gallery and compact settings. Ensure meaningful focus states, accessible colour control alternatives, semantic buttons, keyboard navigation, sufficient contrast and touch targets. Ensure controller interaction does not accidentally scroll page while pressed, without disabling normal scrolling elsewhere.

## 6. Non-negotiable engineering constraints

Preserve existing Next.js/React architecture, validated API contracts, server state, authentication, office Wi-Fi restrictions, conflict/revision handling, classic/test routes, canonical sprite assets, hardware renderer and normal habitat behaviours. Do not change electrical limits, brightness ceilings, background power budgets or restart locks. Do not delete functionality merely because it is hidden. Do not use mock data in production or replace real weather/time/preview sources with independent approximations. Scope styles to avoid breaking classic and connection-test routes. Reuse existing state and APIs; avoid duplicated state logic. Make changes on a separate branch where appropriate and preserve unrelated work.

## 7. Implementation and acceptance checks

1. Inspect existing source and local application; record current features, baseline screenshots, state flows and any blockers.
2. Implement homepage redesign using production components and the V2 design kit.
3. Implement and test dedicated arcade interface and local game mechanics. Establish synchronised game-session architecture and simulation tests before any physical integration. Keep hardware commands gated; do not flash or deploy without approval.
4. Run the repository's appropriate test commands; for the web package, verify `npm run typecheck`, `npm test`, `npm run build` (inspect prerequisites, package manager and project docs first). Run applicable existing firmware/world tests in a safe local environment if touched. Report any failures accurately.
5. Verify desktop/mobile layouts, logo proportions and pixel erosion, clock/weather states, display aspect ratio, scene selection vs explicit playback, draft message vs live state, connection/offline behaviour, character name/colour CRUD and ownership, capacity, history/undo, settings, authentication, classic/test routes, focus and reduced motion.
6. Verify arcade keyboard/touch/hold/release, score and win, solo and multiplayer state (where implemented), ownership, disconnect/reconnect, exit, restore habitat and safety-priority behaviour. Use simulated transport/device for tests; no unapproved live hardware changes.
7. Capture before/after screenshots at relevant widths and provide a concise summary of changed files, decisions, actual tests/results, remaining limitations and any hardware integration approval needed.

Do not stop at proposing a plan: implement the redesign and safe simulation in the existing repository, within the permissions and constraints above. Distinguish completed production functionality from prototype behaviour and unresolved integration. The final design should feel like visiting a little world, not managing a screen: distinctive, editorial, tactile, playful and quietly futuristic.
