# FOOD FARM redesign and FARM ARCADE

Design source: `reference/FOOD-FARM-Master-Design-Kit/` (V2). Branch `design/food-farm`.

## Pages
- `/` homepage: masthead (FOOD logo, FARM lettering, London clock, weather), the display, arcade entry, Meet the
  Mallows, Say something, settings drawer. Styles in `web/src/app/farm.css`, scoped under `.farm`.
- `/arcade` game chooser. `/arcade/tennis`, `/arcade/bounce`, `/arcade/this-or-that`.
- `/test` and `/classic` keep their old look.

## The games
The board runs every game; phones send only directions or a choice. Each board module has a TypeScript twin used to
draw on phones, held equal by the `scripts/export_*golden.py --check` scripts and the parity tests. All games use the
canonical idle Mallow. A game or a vote takes the display and the farm returns afterwards. Blackout and classic mode
come first. The pixel caps are unchanged; court lines are dotted to stay inside them.

- **Tennis** (`tennis.py`): a colleague or the computer, first to five.
- **Bounce** (`bounce.py`; the build notes called it Keepy Uppy): one player, left and right only, the ball speeds up,
  a miss shows a slow GAME OVER.
- **This or That** (`vote.py`, `server/ballot.ts`): anyone adds a question with two answers, starts it or deletes it.
  Up to four Mallows gather and walk to their answer (left answer left, right answer right). One vote each, changeable.
  Closes on Done or at the set London time (default 12:00). Saved on the server, so it survives a restart. A game
  interrupts a vote and the vote comes back. Scheduled gradients still play over an open vote. A short word filter
  rejects obvious rudeness.

One match at a time (Tennis or Bounce); the server (`server/game.ts`) keeps the lobby, secret keys and time-outs.

## Try it without the board (never while the real board is connected to the same server)
Server and relay as in `docs/phones.md`, then:

```bash
python3 scripts/sim_board.py --url http://192.168.0.150:3000 --mqtt 192.168.0.150:1883
```

The page labels this "Simulated display".

## Decisions that differ from the design kit
- Sprites are the canonical idle Mallow, which is the same drawing as the prototype's.
- No practice mode (owner).
- "Play on display" appears only for the two gradients (nothing else can be played).
- The roster and "Which Mallow are you?" are one section: selecting a bubble edits, "This is me" claims.

## Not done
- The board still has the older firmware: it needs a deploy (owner approval, USB) before any game or vote can show
  on the panels. With no practice mode, Tennis and Bounce cannot be played until then (voting still counts).
- Nothing is hosted: the Mac must be on, and voting from home is not possible.
- Not tried on real phones.

Screenshots: `docs/food-farm/` (`before-home.jpg`, then `after-*`).
