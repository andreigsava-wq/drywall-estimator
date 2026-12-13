import assert from "node:assert/strict";
import * as T from "./takeoff-calc.js";

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// Scale: 1/4" = 1' on a PDF (72 pt/in) -> 18 pt per foot
close(T.feetPerUnitFromPreset(1 / 4), 1 / 18);
close(T.feetPerUnitFromPreset(1 / 8), 1 / 9);
close(T.feetPerUnitFromPreset(1 / 10), 1 / 7.2); // 1" = 10'
close(T.feetPerUnitFromPreset(1 / 4, 150), 1 / 37.5); // image at 150 dpi
close(T.feetPerUnitFromCalibration([0, 0], [300, 400], 25), 0.05);
assert.ok(Number.isNaN(T.feetPerUnitFromCalibration([1, 1], [1, 1], 10)));

// Feet-inch parsing
close(T.parseFeetInches("12"), 12);
close(T.parseFeetInches("12'6\""), 12.5);
close(T.parseFeetInches("12' 6 1/2\""), 12 + 6.5 / 12);
close(T.parseFeetInches("6\""), 0.5);
close(T.parseFeetInches("10-6"), 10.5);
assert.equal(T.formatFeetInches(12.5), "12'-6\"");

// Lengths and areas
close(T.polylineLength([[0, 0], [3, 4], [3, 10]]), 11);
close(T.polygonArea([[0, 0], [10, 0], [10, 5], [0, 5]]), 50);
close(T.polygonArea([[0, 0], [0, 5], [10, 5], [10, 0]]), 50); // either winding
const fpu = 1 / 18;
close(T.measureQuantity({ kind: "line", points: [[0, 0], [180, 0]] }, fpu), 10);
close(T.measureQuantity({ kind: "poly", points: [[0, 0], [180, 0], [180, 180], [0, 180]] }, fpu), 100);
assert.equal(T.measureQuantity({ kind: "line", points: [[0, 0], [9, 0]] }, undefined), 0);

// Linear wall: 100 LF, 9' high, 2 sides, 1 layer, 4x12, 10% waste
const wall = { ...T.defaultCondition("linear"), height: 9, sides: 2, layers: 1, boardSize: "4x12", waste: 10, unitCost: 15, costUnit: "sheet" };
const w = T.conditionTotals(wall, 100);
close(w.faceSf, 1800);
close(w.boardSf, 1800);
assert.equal(w.sheets, Math.ceil((1800 * 1.1) / 48)); // 42 (41.25 -> 42)
close(w.mudGal, 18);
close(w.tapeFt, 675);
assert.equal(w.screws, Math.ceil(1980 * 1.25)); // 2475
close(w.cost, 42 * 15);

// Two layers double board and screws but not mud or tape
const w2 = T.conditionTotals({ ...wall, layers: 2 }, 100);
close(w2.boardSf, 3600);
close(w2.mudGal, 18);
assert.equal(w2.sheets, Math.ceil((3600 * 1.1) / 48));

// Area ceiling: 400 SF, 4x8, 0 waste -> 13 sheets (12.5 up)
const ceil = { ...T.defaultCondition("area"), boardSize: "4x8", waste: 0, layers: 1 };
assert.equal(T.conditionTotals(ceil, 400).sheets, 13);

// Count: 7 doors at $5 EA
const cnt = { ...T.defaultCondition("count"), unitCost: 5, costUnit: "EA" };
const c = T.conditionTotals(cnt, 7);
assert.equal(c.ea, 7);
assert.equal(c.sheets, 0);
close(c.cost, 35);

// Project totals with packaging rounded once
const t = T.projectTotals([w, T.conditionTotals(ceil, 400), c], {}, { mudBox: 20, tapeRoll: 5, screwLb: 6 });
close(t.mudGal, 22);
assert.equal(t.mudBoxes, Math.ceil(22 / 4.5)); // 5
assert.equal(t.mudBuckets, Math.ceil(22 / 5)); // 5
assert.equal(t.tapeRolls, Math.ceil(825 / 250)); // 4
assert.equal(t.screwLbs, Math.ceil(t.screws / 90));
assert.equal(t.screwBoxes, Math.ceil(t.screwLbs / 25));
close(t.totalCost, t.cost + 5 * 20 + 4 * 5 + t.screwLbs * 6);

// Custom factor
const wf = T.conditionTotals(wall, 100, { mudGalPerSqft: 0.02 });
close(wf.mudGal, 36);

// End to end from a project, including an unscaled page
const project = {
  conditions: [wall],
  scales: { 0: { feetPerUnit: fpu } },
  measurements: [
    { conditionId: wall.id, page: 0, kind: "line", points: [[0, 0], [900, 0], [900, 900]] }, // 100 LF
    { conditionId: wall.id, page: 1, kind: "line", points: [[0, 0], [100, 0]] }, // no scale
  ],
};
const tk = T.computeTakeoff(project);
close(tk.rows[0].lf, 100);
assert.equal(tk.rows[0].unscaled, 1);
const csv = T.totalsCsv(tk);
assert.ok(csv.startsWith("Condition,Type"));
assert.ok(csv.includes("TOTAL"));

// Imported length (no drawing) and an opening deduction off the face only
const imported = {
  ...T.defaultCondition("linear"),
  id: "imp",
  height: 8,
  sides: 1,
  layers: 1,
  boardSize: "4x8",
  waste: 0,
  manualQty: 10,
  deductSqFt: 16,
};
const importedTakeoff = T.computeTakeoff({ conditions: [imported], measurements: [], scales: {} });
close(importedTakeoff.rows[0].lf, 10);
close(importedTakeoff.rows[0].faceSf, 64); // 10 x 8 - 16
assert.equal(importedTakeoff.rows[0].sheets, 2);
assert.equal(importedTakeoff.rows[0].unscaled, 0);

// A drawn measurement wins over a typed length
const drawn = T.computeTakeoff({
  conditions: [{ ...imported, manualQty: 50 }],
  scales: { 0: { feetPerUnit: fpu } },
  measurements: [{ conditionId: "imp", page: 0, kind: "line", points: [[0, 0], [180, 0]] }],
});
close(drawn.rows[0].lf, 10);

console.log("takeoff math: all checks passed");
