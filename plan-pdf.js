/**
 * Plan-PDF measurements. Pure functions: scale is applied by the caller,
 * lengths stay in memory, and nothing here holds PDF bytes.
 */
import { estimate } from "./calc.js";
import { polylineLength } from "./takeoff-calc.js";

export const PLAN_STORE_KEY = "drywall-estimator:plan-pdf:v1";

/** localStorage key for one file. Name and size only, never the PDF bytes. */
export function planFileKey(name, size) {
  return `${String(name ?? "")}\n${Number(size) || 0}`;
}

export function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${trimOne(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${trimOne(n / (1024 * 1024))} MB`;
  return `${trimOne(n / (1024 * 1024 * 1024))} GB`;
}

function trimOne(n) {
  return String(Math.round(n * 10) / 10);
}

/** Real feet along a polyline. feetPerUnit is real feet per page unit (PDF point or image pixel). */
export function runLengthFeet(points, feetPerUnit) {
  if (!(feetPerUnit > 0) || !Array.isArray(points) || points.length < 2) return 0;
  return polylineLength(points) * feetPerUnit;
}

/**
 * Sum finished-face lengths. Exterior and interior are both centreline feet;
 * interior is doubled later, when the area is figured. Runs with no scale are counted
 * in `unscaled` and left out of the totals.
 */
export function wallTotals(runs) {
  let exteriorFeet = 0;
  let interiorFeet = 0;
  let unscaled = 0;
  for (const run of Array.isArray(runs) ? runs : []) {
    const tag = run?.tag === "interior" ? "interior" : run?.tag === "exterior" ? "exterior" : "";
    if (!tag) continue;
    if (!(run.feetPerUnit > 0)) {
      unscaled += 1;
      continue;
    }
    const feet = runLengthFeet(run.points, run.feetPerUnit);
    if (tag === "interior") interiorFeet += feet;
    else exteriorFeet += feet;
  }
  return { exteriorFeet, interiorFeet, unscaled };
}

/** Copy wall totals into the object estimate() already reads. Other fields are kept. */
export function applyWallTotals(input, totals, height) {
  const base = input && typeof input === "object" ? input : {};
  return {
    ...base,
    walls: {
      exteriorFeet: Math.max(0, Number(totals?.exteriorFeet) || 0),
      interiorFeet: Math.max(0, Number(totals?.interiorFeet) || 0),
      height,
    },
  };
}

/** Handoff: wall totals in, the same estimate() result the quick calculator shows. */
export function estimateFromWalls(totals, options = {}) {
  return estimate(applyWallTotals({
    rooms: options.rooms || [],
    sheetSize: options.sheetSize || "4x8",
    wastePercent: options.wastePercent ?? 10,
    prices: options.prices,
  }, totals, options.height));
}

function cleanRuns(runs) {
  if (!Array.isArray(runs)) return [];
  const out = [];
  for (const run of runs) {
    if (!run || typeof run !== "object") continue;
    const points = [];
    for (const p of Array.isArray(run.points) ? run.points : []) {
      if (!Array.isArray(p) || p.length < 2) continue;
      const x = Number(p[0]);
      const y = Number(p[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      points.push([x, y]);
    }
    if (points.length < 2) continue;
    out.push({ tag: run.tag === "interior" ? "interior" : "exterior", points });
  }
  return out;
}

/**
 * One file's saved measurements. Only name, size, scale, and points.
 * Any PDF payload on the input is dropped.
 */
export function storedFileRecord({ name, size, pages }) {
  const cleanPages = {};
  for (const [page, rec] of Object.entries(pages || {})) {
    if (!rec || typeof rec !== "object") continue;
    const feetPerUnit = Number(rec.feetPerUnit);
    cleanPages[String(page)] = {
      feetPerUnit: feetPerUnit > 0 ? feetPerUnit : null,
      preset: typeof rec.preset === "string" ? rec.preset : "",
      label: typeof rec.label === "string" ? rec.label : "",
      runs: cleanRuns(rec.runs),
    };
  }
  return {
    name: String(name ?? ""),
    size: Number(size) || 0,
    pages: cleanPages,
  };
}

/** Read the plan-measurement store. Entries are cleaned, so a PDF body cannot come back out. */
export function readPlanStore(raw) {
  let parsed = raw;
  if (typeof raw === "string") {
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
  }
  const files = {};
  const source = parsed && typeof parsed === "object" && parsed.files && typeof parsed.files === "object"
    ? parsed.files
    : {};
  for (const [key, rec] of Object.entries(source)) {
    if (!rec || typeof rec !== "object") continue;
    files[key] = storedFileRecord(rec);
  }
  return { version: 1, files };
}
