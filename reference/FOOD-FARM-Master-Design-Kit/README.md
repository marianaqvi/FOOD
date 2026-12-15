# FOOD FARM — Master Design Kit

**Start here.** This package consolidates the original FOOD FARM redesign and the second iteration introducing the custom FARM wordmark and FARM ARCADE. V2 is the current design; V1 is retained for context. All written implementation instructions are included in `CLAUDE-MASTER-PROMPT.md`. You do not need to paste the two previous chat prompts separately.

## Quick start
1. Extract this entire folder into the existing FOOD repository, preferably at `reference/FOOD-FARM-Master-Design-Kit/`. Keep the internal directory structure intact.
2. Open `design-v2/food-farm-v2.html` in a browser to explore the homepage. The Games link opens `food-farm-arcade.html` in the same folder. The arcade is a local playable simulation, not connected to the physical LED display.
3. Open the existing FOOD repository in your terminal. Review `git status` and preserve any current work. Create a fresh branch if appropriate:

   ```bash
   cd /path/to/FOOD
   git status
   git switch -c design/food-farm
   claude
   ```

4. Paste this one command into Claude Code:

   > Read reference/FOOD-FARM-Master-Design-Kit/README.md, BRAND-AND-UX.md and CLAUDE-MASTER-PROMPT.md in that folder. Inspect all V2 prototypes, SVG and desktop/mobile screenshots, then audit the existing repository and implement the master brief. V2 supersedes V1. Preserve all existing functionality and safety constraints; do not deploy to or flash the physical display. Implement and validate the arcade in simulation first. Report tests and remaining integration work.

   Alternatively, copy the full contents of `CLAUDE-MASTER-PROMPT.md` into Claude Code. Adjust the paths if you place the folder elsewhere.

## Contents
- `CLAUDE-MASTER-PROMPT.md` — combined V1 + V2 production implementation brief, including arcade architecture, constraints and acceptance tests.
- `BRAND-AND-UX.md` — brand identity, design tokens, information architecture, responsive behaviour, references and motion direction.
- `design-v2/` — current homepage and arcade HTML, custom FARM SVG, four desktop/mobile screenshots.
- `design-v1/` — first homepage HTML and two original screenshots; useful for design history only.
- `reference-images/` — original FOOD logo, LED preview, Studioform reference and Mallow sprite reference supplied with the brief.

## Important limitations
The HTML files are standalone design references with simulated state. The clock may run locally; weather, resident data, scheduling and connection states in the prototypes must not be mistaken for production data. The arcade prototype is a local game, not real multiplayer or hardware integration. The custom FARM SVG is an approximation of the FOOD letterforms, not a verified match to the original typeface.

The original `FOOD.zip` codebase is not duplicated in this design kit. Use the kit with your existing FOOD repository (or extract your original FOOD.zip separately). This avoids overwriting source files and unnecessarily duplicating the large archive. The private LAN URL cannot be inspected from outside the network; Claude should inspect the local running application if available.
