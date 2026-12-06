# Drywall Estimator

I got tired of doing quick takeoffs in my notes app on the job, so I made this. You punch in room sizes on your phone and it gives you a rough material list: sheets, mud, tape, screws, and a ballpark cost if you add prices.

It's a starting point, not a bid. Every job is different.

**Try it live:** https://andreigsava-wq.github.io/drywall-estimator/

![The estimator in a browser: two rooms on the left, and a material takeoff on the right.](screenshot.png)

## How to use it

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

It's just HTML, CSS, and JavaScript. No build step. From this folder, run `python3 -m http.server` and open http://localhost:8000. `node test-calc.mjs` runs the math checks.

## What's next

I'd like to save jobs and export a simple PDF quote. Not there yet.

Built with help from Grok.
