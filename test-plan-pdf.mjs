import assert from "node:assert/strict";
import { estimate, summaryText } from "./calc.js";
import {
  feetPerUnitFromPreset,
  feetPerUnitFromCalibration,
  polylineLength,
  feetPerUnitFor,
  computeTakeoff,
  defaultCondition,
} from "./takeoff-calc.js";
import {
  planFileKey,
  formatBytes,
  runLengthFeet,
  wallTotals,
  applyWallTotals,
  estimateFromWalls,
  storedFileRecord,
  readPlanStore,
} from "./plan-pdf.js";

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// Architectural scales on a PDF (72 points per inch).
// 1/4" = 1'-0" is 18 points per foot. 1/8" = 1'-0" is 9.
close(feetPerUnitFromPreset(1 / 4), 1 / 18);
close(feetPerUnitFromPreset(1 / 8), 1 / 9);
close(feetPerUnitFromPreset(1 / 4, 72), 1 / 18);

// Two points on a 10 ft dimension, 180 points apart, match the 1/4" preset.
const calibrated = feetPerUnitFromCalibration([0, 0], [180, 0], 10);
close(calibrated, 1 / 18);
close(calibrated, feetPerUnitFromPreset(1 / 4));
assert.ok(Number.isNaN(feetPerUnitFromCalibration([0, 0], [0, 0], 10)));
assert.ok(Number.isNaN(feetPerUnitFromPreset(0)));

// Polyline length in page units, then in feet.
close(polylineLength([[0, 0], [180, 0], [180, 180]]), 360);
close(polylineLength([[0, 0], [30, 40]]), 50);
close(runLengthFeet([[0, 0], [180, 0], [180, 180]], 1 / 18), 20);
close(runLengthFeet([[0, 0], [30, 40]], 0.1), 5);
assert.equal(runLengthFeet([[0, 0]], 1 / 18), 0);
assert.equal(runLengthFeet([[0, 0], [180, 0]], 0), 0);

const fpu = feetPerUnitFromPreset(1 / 4);
const totals = wallTotals([
  { tag: "exterior", points: [[0, 0], [180, 0]], feetPerUnit: fpu },
  { tag: "interior", points: [[0, 0], [90, 0], [90, 90]], feetPerUnit: fpu },
  { tag: "exterior", points: [[0, 0], [180, 0]] },
  { tag: "note", points: [[0, 0], [180, 0]], feetPerUnit: fpu },
]);
close(totals.exteriorFeet, 10);
close(totals.interiorFeet, 10);
assert.equal(totals.unscaled, 1);

// Interior centreline is boarded on both faces. Exterior on one. No ceiling.
const only = estimateFromWalls(totals, { height: 8, sheetSize: "4x8", wastePercent: 0 });
assert.equal(only.wallSqFt, 240);
assert.equal(only.ceilingSqFt, 0);
assert.equal(only.netSqFt, 240);
assert.equal(only.sheets, 8);
assert.equal(only.completeCount, 1);
close(only.mudGallonsRaw, 2.4);

const interiorOnly = estimateFromWalls(
  { exteriorFeet: 0, interiorFeet: 10 },
  { height: 8, wastePercent: 0 }
);
assert.equal(interiorOnly.wallSqFt, 160);
assert.equal(interiorOnly.sheets, 5);

const exteriorOnly = estimateFromWalls(
  { exteriorFeet: 10, interiorFeet: 0 },
  { height: 8, wastePercent: 0 }
);
assert.equal(exteriorOnly.wallSqFt, 80);
assert.equal(exteriorOnly.sheets, 3);

// Negative lengths are dropped. A missing height adds no area.
const clamped = estimate({
  rooms: [],
  sheetSize: "4x8",
  wastePercent: 0,
  walls: { exteriorFeet: -5, interiorFeet: 4, height: 8 },
});
assert.equal(clamped.wallSqFt, 64);
const noHeight = estimateFromWalls({ exteriorFeet: 10, interiorFeet: 0 }, { height: 0, wastePercent: 0 });
assert.equal(noHeight.wallSqFt, 0);
assert.equal(noHeight.sheets, 0);
assert.equal(noHeight.completeCount, 0);

// Handoff keeps the rooms already in the estimate and adds the plan walls.
const rooms = [{ length: 12, width: 10, height: 8, doors: 1, windows: 1 }];
const before = estimate({ rooms, sheetSize: "4x8", wastePercent: 10 });
assert.equal(before.netSqFt, 436);
assert.equal(before.sheets, 15);
const handed = applyWallTotals(
  { rooms, sheetSize: "4x8", wastePercent: 10 },
  { exteriorFeet: 10, interiorFeet: 0 },
  8
);
assert.equal(handed.rooms, rooms);
assert.equal(handed.sheetSize, "4x8");
const after = estimate(handed);
assert.equal(after.wallSqFt, before.wallSqFt + 80);
assert.equal(after.ceilingSqFt, before.ceilingSqFt);
assert.equal(after.netSqFt, 436 + 80);
assert.equal(after.sheets, Math.ceil((516 * 1.1) / 32));

const text = summaryText(after, new Date("2026-12-13T12:00:00Z"));
assert.match(text, /Plan walls: 10 ft exterior \(1 side\), 0 ft interior \(2 sides\), 8 ft high/);
assert.match(text, /Sheets \(4x8\):/);

// A scale belongs to one file and page. Another file's page 0 must not leak in.
const fileA = planFileKey("A1.pdf", 1200);
const fileB = planFileKey("A2.pdf", 3400);
assert.notEqual(fileA, fileB);
assert.equal(planFileKey("A1.pdf", 1200), planFileKey("A1.pdf", 1200));
assert.notEqual(planFileKey("A1.pdf", 1200), planFileKey("A1.pdf", 1201));
const scales = {
  [`${fileA}#0`]: { feetPerUnit: 1 },
  [`${fileB}#0`]: { feetPerUnit: 0.5 },
  0: { feetPerUnit: 99 },
};
assert.equal(feetPerUnitFor(scales, { fileKey: fileA, page: 0 }), 1);
assert.equal(feetPerUnitFor(scales, { fileKey: fileB, page: 0 }), 0.5);
assert.equal(feetPerUnitFor(scales, { page: 0 }), 99);

const cond = { ...defaultCondition("linear"), id: "ext", height: 8, sides: 1, waste: 0, boardSize: "4x8" };
const takeoff = computeTakeoff({
  conditions: [cond],
  scales,
  measurements: [
    { conditionId: "ext", page: 0, fileKey: fileA, kind: "line", points: [[0, 0], [10, 0]] },
  ],
});
close(takeoff.rows[0].lf, 10);

// The saved record is name, size, scale, and points. A PDF body is not kept.
const record = storedFileRecord({
  name: "A1.pdf",
  size: 1200,
  data: "not-a-pdf-body",
  bytes: new Uint8Array([1, 2, 3, 4]),
  pages: {
    0: {
      feetPerUnit: 1 / 18,
      preset: "1/4",
      label: '1/4" = 1\'-0"',
      runs: [
        { tag: "exterior", points: [[0, 0], [18, 0]] },
        { tag: "interior", points: [[1]] },
      ],
    },
  },
});
assert.equal(record.data, undefined);
assert.equal(record.bytes, undefined);
assert.equal(record.name, "A1.pdf");
assert.equal(record.size, 1200);
assert.equal(record.pages["0"].runs.length, 1);
assert.equal(record.pages["0"].runs[0].tag, "exterior");
close(record.pages["0"].feetPerUnit, 1 / 18);

const stored = readPlanStore(JSON.stringify({
  version: 1,
  files: {
    [fileA]: {
      name: "A1.pdf",
      size: 1200,
      data: "X".repeat(5000),
      pages: record.pages,
    },
  },
}));
const saved = stored.files[fileA];
assert.equal(saved.data, undefined);
assert.ok(JSON.stringify(saved).length < 500);
assert.equal(saved.pages["0"].runs[0].points.length, 2);
assert.equal(formatBytes(1200), "1.2 KB");
assert.equal(formatBytes(50 * 1024 * 1024), "50 MB");

console.log("plan pdf: all checks passed");
