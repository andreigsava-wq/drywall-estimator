# Drywall Estimator

I got tired of doing quick takeoffs in my notes app on the job, so I made this. You punch in room sizes on your phone and it gives you a rough material list: sheets, mud, tape, screws, and a ballpark cost if you add prices.

It's a starting point, not a bid. Every job is different.

**Try it live:** https://andreigsava-wq.github.io/drywall-estimator/

![The estimator in a browser: two rooms on the left, and a material takeoff on the right.](screenshot.png)

## Plan takeoff (OST-style)

The **Plan takeoff** tab works like a stripped-down On-Screen Takeoff, right in the browser. Nothing is uploaded anywhere; plans and takeoffs stay on your device.

1. **Open plan** – a PDF (any number of pages) or an image (PNG/JPG). Scroll to zoom, drag to pan, pinch on a tablet. Page arrows or PageUp/PageDown flip sheets.
2. **Scale** – pick a preset per page (1/16" up to 1" = 1'-0", plus 1" = 10'/20'/30'/40'/50'), or hit **Calibrate**, click two ends of a known dimension, and type the length (`12'6"`, `12.5`, `10-6` all work). For images, set the DPI so presets line up. Each page keeps its own scale.
3. **Conditions** – add Linear (walls), Area (ceilings, soffits) or Count (doors, marks). Each has a name, color, wall height, sides (1 or 2), layers, board size (4x8/4x10/4x12), board type (regular, type X, moisture, abuse), waste %, and an optional unit cost (per sheet, SF, LF, or EA).
4. **Draw** – click a condition, then click points on the plan. Double-click or Enter finishes a run or closes an area; Backspace drops the last point; Esc cancels. Counts are one click each. **Select** (V) to pick a measurement, drag its square handles to edit, Delete to remove. Undo/Redo with Ctrl+Z / Ctrl+Y.
5. **Totals** – per condition and overall: LF, SF, EA, sheets (by board size and type), mud gallons → boxes or buckets, tape → rolls, screws → lbs and boxes, and cost. Accessory prices and all coverage factors are editable under "Coverage factors".
6. **Saving** – everything autosaves in the browser (the plan file too). **Export project** saves a JSON file you can **Import** later or on another machine (reopen the plan file there). **Export CSV** gives the totals for a spreadsheet.

How the board math works: linear board SF = LF × height × sides × layers; area board SF = SF × layers. Waste is added before dividing into sheets. Mud and tape are figured on the finished face only; boards and screws on every layer. The default factors are the same rules of thumb as the quick calculator below, not industry standards – change them to match your crews.

## Quick calculator

The **Quick calculator** tab is the original room-by-room tool.

Add each room (length, width, ceiling height, doors, and windows). Pick a sheet size and a waste percentage. Prices are optional.

You can copy or print the summary if you want to keep it with the job.

## The assumptions

These are common field rules of thumb. I show them on the page too, because I don't want anyone treating the numbers as gospel.

- Doors are counted as 3 × 7 ft (21 sq ft). Windows are 3 × 5 ft (15 sq ft).
- Waste is added to the net area (walls + ceiling, minus openings) before dividing into sheets. I default to 10%.
- Joint compound: about 1 gallon per 100 sq ft, then rounded up into 4.5-gallon boxes.
- Tape: about 375 ft per 1,000 sq ft, in 250 ft rolls.
- Screws: about 40 per 4 × 8 sheet (1.25 per sq ft), at roughly 90 screws per pound.

Change the numbers if your job doesn't match that.

## Run it locally

It's just HTML, CSS, and JavaScript. No build step. From this folder, run `python3 -m http.server` and open http://localhost:8000. `node test-calc.mjs` and `node test-takeoff.mjs` run the math checks.

pdf.js 4.10.38 (Apache-2.0) is vendored in `vendor/pdfjs/`, so the site needs no CDN.

## Phase 2 ideas (not built)

- Auto-detect walls on a plan with [OpenCV.js](https://docs.opencv.org/4.x/d5/d10/tutorial_js_root.html) (line detection on the rendered page), then let you accept or tweak them.
- Auto-count door swings and symbol marks with OpenCV.js template matching.
- Deductions (cut openings out of a wall or area), arcs, and typed-in lengths.
- A printable PDF quote.

Built with help from Grok.
