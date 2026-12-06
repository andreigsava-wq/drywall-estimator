
import assert from "node:assert/strict";
import {
  DOOR_SQFT,
  WINDOW_SQFT,
  MUD_GALLONS_PER_SQFT,
  MUD_BOX_GALLONS,
  TAPE_FEET_PER_SQFT,
  TAPE_ROLL_FEET,
  SCREWS_PER_SQFT,
  SCREWS_PER_POUND,
  roomTakeoff,
  estimate,
  summaryText,
} from "./calc.js";

// One 12 x 10 x 8 room, 1 door, 1 window, 10% waste, 4x8 sheets
const room = roomTakeoff({ length: 12, width: 10, height: 8, doors: 1, windows: 1 });
assert.equal(room.complete, true);
assert.equal(room.wallSqFt, 2 * (12 + 10) * 8); // 352
assert.equal(room.ceilingSqFt, 120);
assert.equal(room.openingSqFt, DOOR_SQFT + WINDOW_SQFT); // 36
assert.equal(room.netWallSqFt, 352 - 36);
assert.equal(room.netSqFt, 352 - 36 + 120); // 436

const one = estimate({
  rooms: [{ length: 12, width: 10, height: 8, doors: 1, windows: 1 }],
  sheetSize: "4x8",
  wastePercent: 10,
});
assert.equal(one.netSqFt, 436);
assert.equal(one.wasteSqFt, 43.6);
assert.equal(one.areaWithWaste, 479.6);
assert.equal(one.sheets, Math.ceil(479.6 / 32)); // 15
assert.equal(one.mudGallons, Math.ceil((436 * MUD_GALLONS_PER_SQFT) / 0.5) * 0.5);
assert.equal(one.mudBoxes, Math.ceil((436 * MUD_GALLONS_PER_SQFT) / MUD_BOX_GALLONS));
assert.equal(one.tapeRolls, Math.ceil((436 * TAPE_FEET_PER_SQFT) / TAPE_ROLL_FEET));
assert.equal(one.screwCount, Math.ceil(479.6 * SCREWS_PER_SQFT));
assert.equal(one.screwPounds, Math.ceil(one.screwCount / SCREWS_PER_POUND));
assert.equal(one.cost, null);

// Two rooms, 4x12 sheets, prices
const two = estimate({
  rooms: [
    { name: "Living", length: 16, width: 14, height: 9, doors: 2, windows: 3 },
    { name: "Bath", length: 8, width: 6, height: 8, doors: 1, windows: 1 },
  ],
  sheetSize: "4x12",
  wastePercent: 15,
  prices: { sheet: 14.5, mudBox: 18, tapeRoll: 4, screwsPound: 7 },
});
const living = two.rooms[0];
const bath = two.rooms[1];
assert.equal(living.wallSqFt, 2 * (16 + 14) * 9); // 540
assert.equal(living.ceilingSqFt, 224);
assert.equal(living.openingSqFt, 2 * 21 + 3 * 15); // 87
assert.equal(living.netSqFt, 540 - 87 + 224); // 677
assert.equal(bath.wallSqFt, 2 * (8 + 6) * 8); // 224
assert.equal(bath.ceilingSqFt, 48);
assert.equal(bath.netSqFt, 224 - 36 + 48); // 236
assert.equal(two.netSqFt, 677 + 236); // 913
assert.ok(Math.abs(two.wasteSqFt - 913 * 0.15) < 1e-9);
assert.equal(two.sheets, Math.ceil((913 * 1.15) / 48));
assert.ok(two.hasAnyPrice);
assert.equal(
  two.cost,
  two.sheets * 14.5 + two.mudBoxes * 18 + two.tapeRolls * 4 + two.screwPounds * 7
);

// Openings larger than walls get clamped
const tight = roomTakeoff({ length: 3, width: 3, height: 8, doors: 4, windows: 0 });
assert.equal(tight.wallSqFt, 96);
assert.equal(tight.openingSqFt, 84); // 4*21=84, still under 96
const over = roomTakeoff({ length: 3, width: 3, height: 8, doors: 8, windows: 0 });
assert.equal(over.openingsExceeded, true);
assert.equal(over.deductedSqFt, over.wallSqFt);
assert.equal(over.netWallSqFt, 0);
assert.equal(over.netSqFt, 9); // ceiling only

// Incomplete room is ignored in totals
const partial = estimate({
  rooms: [
    { length: 12, width: 10, height: 8 },
    { length: "", width: 10, height: 8 },
  ],
  sheetSize: "4x8",
  wastePercent: 10,
});
assert.equal(partial.completeCount, 1);
assert.equal(partial.netSqFt, 352 + 120);

// Waste bounds and empty estimate
const empty = estimate({ rooms: [], sheetSize: "4x8", wastePercent: 10 });
assert.equal(empty.sheets, 0);
assert.equal(empty.mudBoxes, 0);
assert.equal(empty.tapeRolls, 0);
assert.equal(empty.screwPounds, 0);

const clampedWaste = estimate({
  rooms: [{ length: 10, width: 10, height: 8 }],
  sheetSize: "4x8",
  wastePercent: 80,
});
assert.equal(clampedWaste.wastePercent, 50);

// Summary mentions rooms and disclaimer
const text = summaryText(two, new Date("2026-12-05T20:00:00-08:00"));
assert.match(text, /Living: 16 × 14 × 9 ft, 2 doors, 3 windows/);
assert.match(text, /Bath: 8 × 6 × 8 ft, 1 door, 1 window/);
assert.match(text, /Sheets \(4x12\):/);
assert.match(text, /rule-of-thumb estimates, not a bid/);
assert.match(text, /Rough material cost:/);

console.log("All calc tests passed.");
console.log(JSON.stringify({
  one: {
    netSqFt: one.netSqFt,
    sheets: one.sheets,
    mudGallons: one.mudGallons,
    mudBoxes: one.mudBoxes,
    tapeRolls: one.tapeRolls,
    tapeFeet: one.tapeFeet,
    screwCount: one.screwCount,
    screwPounds: one.screwPounds,
  },
  two: {
    netSqFt: two.netSqFt,
    areaWithWaste: two.areaWithWaste,
    sheets: two.sheets,
    mudGallons: two.mudGallons,
    mudBoxes: two.mudBoxes,
    tapeRolls: two.tapeRolls,
    screwCount: two.screwCount,
    screwPounds: two.screwPounds,
    cost: two.cost,
  },
}, null, 2));
