# Drywall Estimator

[![Live demo](https://img.shields.io/badge/live_demo-GitHub_Pages-2ea44f?style=flat-square)](https://andreigsava-wq.github.io/drywall-estimator/)
[![CI](https://github.com/andreigsava-wq/drywall-estimator/actions/workflows/ci.yml/badge.svg)](https://github.com/andreigsava-wq/drywall-estimator/actions/workflows/ci.yml)

I got tired of doing quick takeoffs in my notes app on the job, so I made this. You punch in room sizes on your phone, or import a floor plan, and it gives you a rough material list: sheets, mud, tape, screws, and a ballpark cost if you add prices.

It's a starting point, not a bid. Every job is different.

**Try it live:** https://andreigsava-wq.github.io/drywall-estimator/

![The estimator in a browser: two rooms on the left, and a material takeoff on the right.](screenshot.png)

<img src="screenshot-phone.png" alt="The same estimator on a phone." width="280">

## Part of a four-app toolkit

The apps pass small JSON files around. Nothing is uploaded.

| Path | App | Hands on |
| --- | --- | --- |
| Floor plan | [Home Design Planner](https://andreigsava-wq.github.io/home-design-planner/) → [Drywall Estimator](https://andreigsava-wq.github.io/drywall-estimator/) | `floor-plan.json` in, sheets, mud, tape, and screws out. `drywall-takeoff.json` round-trips here |
| Site | [Home Design Planner](https://andreigsava-wq.github.io/home-design-planner/) → [City Planner](https://andreigsava-wq.github.io/city-planner/) → [Infrastructure Estimator](https://andreigsava-wq.github.io/infrastructure-estimator/) | `building-type.json`, then `site-summary.json`, then cost per dwelling unit and per acre |

Drywall reads the floor plan (wall lengths). The City Planner reads the building type (footprint, floors, units). They are two exports from the same drawing. The formats are in [SCHEMA.md](SCHEMA.md). Each app also works on its own. Header links are relative (`../home-design-planner/` and so on), so they work on GitHub Pages and, locally, if you serve the folder that holds the repos.

## Features

- **Quick calculator** for rooms: length, width, ceiling height, doors, windows, sheet size, waste, optional prices.
- **Plan takeoff** on a PDF or image: scale or calibrate, draw linear / area / count conditions, edit handles, undo.
- **Several PDFs at once.** Add them together or drop them on the plan. Thumbnails, zoom, and page to page across the set. Lengths copy into the quick calculator. The files stay on your device.
- **Import floor plan** from the Home Design Planner. Shared walls are counted once. Exterior gets one side of board, interior gets two. Openings come off the face they sit on.
- **Export takeoff** writes `urban-dev/drywall-takeoff` (version 1) so the same file loads again here.
- **Materials list:** copy, print, or CSV. The plan tab also exports a condition CSV.
- Coverage factors (mud, tape, screws, packaging) are editable. Autosave stays in the browser.
- No build step, no runtime dependencies, no account, no analytics. pdf.js is vendored.

## Plan takeoff

The **Plan takeoff** tab works like a stripped-down On-Screen Takeoff, right in the browser. Plans and takeoffs stay on your device.

1. **Add PDFs** – one or more PDFs, or an image. Drop them on the plan or use Add PDFs. Scroll to zoom, drag to pan, pinch on a tablet. Page arrows or PageUp/PageDown move through every file.
2. **Scale** – pick a preset per page (1/16" up to 1" = 1'-0", plus 1" = 10'/20'/30'/40'/50'), or hit **Calibrate**, click two ends of a known dimension, and type the length (`12'6"`, `12.5`, `10-6` all work). For images, set the DPI so presets line up. Each page keeps its own scale.
3. **Conditions** – Linear (walls), Area (ceilings, soffits), or Count (doors, marks). Each has a name, color, wall height, sides (1 or 2), layers, board size (4x8/4x10/4x12), board type (regular, type X, moisture, abuse), waste %, and an optional unit cost (per sheet, SF, LF, or EA).
4. **Draw** – click a condition, then click points on the plan. Double-click or Enter finishes a run or closes an area; Backspace drops the last point; Esc cancels. Counts are one click each. **Select** (V) to pick a measurement, drag its square handles to edit, Delete to remove. Undo/Redo with Ctrl+Z / Ctrl+Y.
5. **Import floor plan** – pick `floor-plan.json` from the Home Design Planner (or a `drywall-takeoff.json` that has walls rather than rooms). Exterior length, interior length, and ceiling area show up as conditions. Change the height if 8 ft is wrong. A typed length is used when you have not drawn on a sheet.
6. **Totals** – per condition and overall: LF, SF, EA, sheets (by board size and type), mud gallons → boxes or buckets, tape → rolls, screws → lbs and boxes, and cost.
7. **Saving** – conditions and measurements autosave in the browser. **Export project** is this app's own file (reopen the plan on the other machine). **Export takeoff** is the shared format. **Export CSV** is the condition table. **Print** prints the totals. The PDF itself is not saved.

## Plan PDFs

Add one or more PDFs with the file picker or by dropping them on the plan. Each file shows its name, page count, and size, and can be removed. Pages render in the browser only when you open them: the sheet on screen, and small thumbnails for the pages in the strip. Thumbnails let go of their canvases when they scroll out of view, so a large set does not keep every page in memory. Nothing is uploaded. The PDF stays on your device and is not stored by the app.

Set the scale from the list (including 1/4" = 1'-0" and 1/8" = 1'-0") or click two points on a known dimension and type the length. Draw a wall with clicks, and double-click to finish. Tag the run Exterior (one side of board) or Interior (both sides). The running total is in feet. **Add to estimate** copies those lengths and the wall height into the quick calculator.

Measurements are kept for the session, and in this browser under the file name and size, so opening the same file again brings the lengths back.

## Quick calculator

Add each room (length, width, ceiling height, doors, and windows). Pick a sheet size and a waste percentage. Prices are optional.

**Copy summary**, **Print**, and **Export CSV** keep the shopping list. **Export takeoff** writes the shared file, and importing that file fills the rooms back in. A floor plan with real wall geometry opens on the Plan takeoff tab instead, so a shared wall is not entered twice.

## How the math works

These are field rules of thumb, not a bid. The same defaults are on the page, and the plan tab lets you change them.

### Quick calculator

- Walls = `2 × (length + width) × height`. That is the inside face of the four walls. Enter every room and a shared wall is counted once in each room, which is the two faces of that partition.
- Ceiling = `length × width`.
- Each door is 3 × 7 ft (21 sq ft). Each window is 3 × 5 ft (15 sq ft). Openings come off the walls, never the ceiling, and never more than the wall area.
- Net = walls − openings + ceiling.
- Waste (default 10%, clamped to 0–50%) is added to the net area **before** dividing into sheets.
- Sheets = `ceil(net × (1 + waste) / sheet area)`. A 4×8 is 32 sq ft. A 4×12 is 48 sq ft. The whole job rounds up once.
- Joint compound = `net × 0.01` gallons (about 1 gallon per 100 sq ft, all coats), shown to the next 0.5 gallon, then `ceil(gallons / 4.5)` boxes.
- Tape = `net × 0.375` feet (about 375 ft per 1,000 sq ft), in 250 ft rolls.
- Screws = `ceil(area with waste × 1.25)` (about 40 per 4×8), then `ceil(screws / 90)` pounds.

Mud, tape, and the net area use the finished face. Screws follow the area with waste, since that is the board you hang.

### Plan takeoff

- Linear board = `LF × height × sides × layers`. The finished face is `LF × height × sides` (one layer of finish).
- Area board = `SF × layers`. The finished face is the area once.
- `deductSqFt` (openings brought in from a floor plan) comes off the finished face first, and is capped at that face.
- Waste is applied to the board area, then that condition's sheets round up. Conditions are added after that, so two conditions can each round up.
- Mud and tape use the finished face only. Screws use every layer, after waste.
- Boxes, buckets, rolls, and screw pounds round up once on the job total, not on each condition. Defaults: 4.5 gal per box, 5 gal per bucket, 250 ft per roll, 90 screws per pound, 25 lb per box.

### Floor plan import

- Lengths come from the room outlines, in feet. A run with a room on both sides is interior (`sides` 2). A run with a room on one side is exterior (`sides` 1). Overlapping collinear edges count once.
- Ceiling area is the sum of the room areas.
- An opening uses its drawn width. A door is 7 ft high and a window is 5 ft high when the file doesn't say. An opening on an interior wall is deducted from both faces.
- The Home Design Planner does not store a ceiling height, so missing heights start at 8 ft. `ceilingHeightFt` on a tagged `urban-dev/floor-plan` file is used when it is present (clamped to 6–30).
- A building-type file is refused. That export has a footprint and a cost, not wall lengths. A site summary is refused the same way. A newer takeoff version is refused instead of being half-read.

## Run it locally

No build step and no dependencies. From this folder:

```
python3 -m http.server
```

Open http://localhost:8000.

Tests are plain Node, no install:

```
npm test
```

That runs `node test-calc.mjs`, `node test-takeoff.mjs`, `node test-interchange.mjs`, and `node test-plan-pdf.mjs`. The same command is what [CI](.github/workflows/ci.yml) runs on push and pull request, on the current Node LTS.

pdf.js 4.10.38 (Apache-2.0) is vendored in `vendor/pdfjs/`, so the site needs no CDN. Fonts (Source Sans 3 and Source Serif 4) are self-hosted under the SIL Open Font License, in `fonts/`.

## Files

- `calc.js`: quick-calculator math (rooms, waste, sheets, mud, tape, screws), plus wall lengths handed off from a plan.
- `plan-pdf.js`: file key (name and size), polyline feet, exterior and interior totals, and the handoff into `estimate()`.
- `takeoff-calc.js`: scale, calibration, lengths, areas, condition totals. A condition can carry a typed length (`manualQty`) and an opening deduction. A measurement can name the file it was drawn on.
- `interchange.js`: floor-plan import, drywall-takeoff export/import, and the materials CSV.
- `app.js` and `takeoff-app.js`: the two tabs.
- `test-calc.mjs`, `test-takeoff.mjs`, `test-interchange.mjs`, `test-plan-pdf.mjs`: the math checks.
- `SCHEMA.md`: the shared file formats.

## Not built

- Auto-detect walls or door swings on a scanned plan.
- Deductions you draw on the sheet (cut an opening out of a wall you traced) and arcs. A condition with no drawing can take a typed length; openings from a floor plan are a single deducted area, not a shape on the page.
- A separate PDF quote. Print covers the totals.

Built with help from Grok.
