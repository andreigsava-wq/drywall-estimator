/**
 * Plan takeoff math (pure functions, no DOM). Coverage factors are
 * editable rules of thumb, not industry standards. Check them on your jobs.
 */

// Paper inches per real foot for common scales.
export const SCALE_PRESETS = [
  { id: "1/16", label: '1/16" = 1\'-0"', inPerFt: 1 / 16 },
  { id: "3/32", label: '3/32" = 1\'-0"', inPerFt: 3 / 32 },
  { id: "1/8", label: '1/8" = 1\'-0"', inPerFt: 1 / 8 },
  { id: "3/16", label: '3/16" = 1\'-0"', inPerFt: 3 / 16 },
  { id: "1/4", label: '1/4" = 1\'-0"', inPerFt: 1 / 4 },
  { id: "3/8", label: '3/8" = 1\'-0"', inPerFt: 3 / 8 },
  { id: "1/2", label: '1/2" = 1\'-0"', inPerFt: 1 / 2 },
  { id: "3/4", label: '3/4" = 1\'-0"', inPerFt: 3 / 4 },
  { id: "1", label: '1" = 1\'-0"', inPerFt: 1 },
  { id: "1:10", label: '1" = 10\'', inPerFt: 1 / 10 },
  { id: "1:20", label: '1" = 20\'', inPerFt: 1 / 20 },
  { id: "1:30", label: '1" = 30\'', inPerFt: 1 / 30 },
  { id: "1:40", label: '1" = 40\'', inPerFt: 1 / 40 },
  { id: "1:50", label: '1" = 50\'', inPerFt: 1 / 50 },
];

export const BOARD_SIZES = { "4x8": 32, "4x10": 40, "4x12": 48 };
export const BOARD_TYPES = ["Regular", "Type X", "Moisture resistant", "Abuse resistant"];

// Editable defaults. Same rules of thumb as the quick calculator.
export const DEFAULT_FACTORS = {
  mudGalPerSqft: 0.01, // ~1 gal per 100 SF of finished face, all coats
  mudBoxGal: 4.5, // boxed compound
  mudBucketGal: 5, // bucket
  tapeFtPerSqft: 0.375, // ~375 ft per 1,000 SF
  tapeRollFt: 250,
  screwsPerSqft: 1.25, // ~40 per 4x8 sheet, applied to every layer hung
  screwsPerLb: 90,
  screwLbsPerBox: 25,
};

/** units per inch: PDF pages are 72 points per inch; images use their DPI. */
export function feetPerUnitFromPreset(inPerFt, unitsPerInch = 72) {
  if (!(inPerFt > 0) || !(unitsPerInch > 0)) return NaN;
  return 1 / (inPerFt * unitsPerInch);
}

export function distance(a, b) {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

export function feetPerUnitFromCalibration(a, b, knownFeet) {
  const d = distance(a, b);
  if (!(d > 0) || !(knownFeet > 0)) return NaN;
  return knownFeet / d;
}

/** Parses 12, 12.5, 12', 12'6", 12' 6 1/2", 6", 12-6. Returns feet or NaN. */
export function parseFeetInches(text) {
  if (typeof text === "number") return text;
  const s = String(text || "").trim().replace(/[’′]/g, "'").replace(/[”″]/g, '"');
  if (!s) return NaN;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const m = s.match(/^(?:(\d+(?:\.\d+)?)\s*(?:'|ft|-)\s*)?(?:(\d+(?:\.\d+)?)?(?:\s+(\d+)\/(\d+))?\s*(?:"|in)?)?$/i);
  if (!m || (!m[1] && !m[2] && !m[3])) {
    const frac = s.match(/^(\d+)\/(\d+)\s*(?:"|in)$/i);
    return frac ? Number(frac[1]) / Number(frac[2]) / 12 : NaN;
  }
  const ft = m[1] ? Number(m[1]) : 0;
  let inches = m[2] ? Number(m[2]) : 0;
  if (m[3] && Number(m[4]) > 0) inches += Number(m[3]) / Number(m[4]);
  return ft + inches / 12;
}

export function formatFeetInches(feet) {
  if (!Number.isFinite(feet)) return "-";
  const sign = feet < 0 ? "-" : "";
  let totalIn = Math.round(Math.abs(feet) * 12 * 4) / 4;
  const f = Math.floor(totalIn / 12);
  const i = totalIn - f * 12;
  return `${sign}${f}'-${Number.isInteger(i) ? i : i.toFixed(2).replace(/0$/, "")}"`;
}

export function polylineLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distance(points[i - 1], points[i]);
  return total;
}

export function polygonArea(points) {
  if (points.length < 3) return 0;
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
}

/** Real-world quantity of one measurement: LF, SF, or EA. */
export function measureQuantity(m, feetPerUnit) {
  if (m.kind === "count") return 1;
  if (!(feetPerUnit > 0)) return 0;
  if (m.kind === "line") return polylineLength(m.points) * feetPerUnit;
  if (m.kind === "poly") return polygonArea(m.points) * feetPerUnit * feetPerUnit;
  return 0;
}

export function defaultCondition(type = "linear", n = 1) {
  const colors = ["#d9480f", "#1971c2", "#2f9e44", "#9c36b5", "#e8590c", "#0c8599", "#c2255c", "#5c940d"];
  return {
    id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: type === "linear" ? `Wall ${n}` : type === "area" ? `Ceiling ${n}` : `Count ${n}`,
    color: colors[(n - 1) % colors.length],
    type,
    height: 9,
    sides: type === "linear" ? 2 : 1,
    layers: 1,
    boardSize: "4x12",
    boardType: "Regular",
    waste: 10,
    unitCost: 0,
    costUnit: type === "count" ? "EA" : "sheet",
  };
}

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

const up = (v) => (v > 0 ? Math.ceil(v - 1e-9) : 0);

/**
 * Totals for one condition from its raw quantity.
 * linear: board SF = LF x height x sides x layers; finished face = LF x height x sides
 * area:   board SF = SF x layers; finished face = SF
 * count:  just EA. Mud and tape go on the finished (face) layer only.
 */
export function conditionTotals(cond, qty, factors = DEFAULT_FACTORS) {
  const f = { ...DEFAULT_FACTORS, ...factors };
  const layers = Math.max(1, Math.round(num(cond.layers, 1)));
  const sides = Math.max(1, Math.round(num(cond.sides, 1)));
  const height = Math.max(0, num(cond.height, 0));
  let lf = 0, sf = 0, ea = 0, faceSf = 0, boardSf = 0;
  if (cond.type === "linear") {
    lf = qty;
    faceSf = lf * height * sides;
    boardSf = faceSf * layers;
    sf = faceSf;
  } else if (cond.type === "area") {
    sf = qty;
    faceSf = sf;
    boardSf = sf * layers;
  } else {
    ea = qty;
  }
  const grossFaceSf = faceSf;
  const deducted = Math.min(grossFaceSf, Math.max(0, num(cond.deductSqFt, 0)));
  faceSf = grossFaceSf - deducted;
  if (cond.type === "linear" || cond.type === "area") sf = faceSf;
  boardSf = faceSf * layers;
  const waste = Math.max(0, num(cond.waste, 0)) / 100;
  const sheetArea = BOARD_SIZES[cond.boardSize] || 32;
  const boardSfWithWaste = boardSf * (1 + waste);
  const sheets = up(boardSfWithWaste / sheetArea);
  const mudGal = faceSf * f.mudGalPerSqft;
  const tapeFt = faceSf * f.tapeFtPerSqft;
  const screws = up(boardSfWithWaste * f.screwsPerSqft);
  const unitCost = Math.max(0, num(cond.unitCost, 0));
  const costQty = { sheet: sheets, SF: boardSf, LF: lf, EA: ea }[cond.costUnit] ?? 0;
  return {
    lf, sf, ea, faceSf, grossFaceSf, boardSf, boardSfWithWaste, sheets,
    mudGal, tapeFt, screws,
    cost: unitCost * costQty,
  };
}

/** Sum rows, then round packaging once on the totals. */
export function projectTotals(rows, factors = DEFAULT_FACTORS, prices = {}) {
  const f = { ...DEFAULT_FACTORS, ...factors };
  const t = rows.reduce(
    (a, r) => {
      for (const k of ["lf", "sf", "ea", "faceSf", "boardSf", "sheets", "mudGal", "tapeFt", "screws", "cost"]) a[k] += r[k] || 0;
      return a;
    },
    { lf: 0, sf: 0, ea: 0, faceSf: 0, boardSf: 0, sheets: 0, mudGal: 0, tapeFt: 0, screws: 0, cost: 0 }
  );
  t.mudBoxes = up(t.mudGal / f.mudBoxGal);
  t.mudBuckets = up(t.mudGal / f.mudBucketGal);
  t.tapeRolls = up(t.tapeFt / f.tapeRollFt);
  t.screwLbs = up(t.screws / f.screwsPerLb);
  t.screwBoxes = up(t.screwLbs / f.screwLbsPerBox);
  t.accessoryCost =
    t.mudBoxes * num(prices.mudBox) + t.tapeRolls * num(prices.tapeRoll) + t.screwLbs * num(prices.screwLb);
  t.totalCost = t.cost + t.accessoryCost;
  return t;
}

/** Scale for one measurement. A file key keeps each PDF's pages separate. */
export function feetPerUnitFor(scales, measurement) {
  if (!scales || !measurement) return undefined;
  if (measurement.fileKey) return scales[`${measurement.fileKey}#${measurement.page}`]?.feetPerUnit;
  return scales[measurement.page]?.feetPerUnit;
}

/** Per-condition rows from a project { conditions, measurements, scales }. */
export function computeTakeoff(project) {
  const factors = { ...DEFAULT_FACTORS, ...(project.factors || {}) };
  const rows = project.conditions.map((c) => {
    let qty = 0, unscaled = 0, measured = 0;
    for (const m of project.measurements) {
      if (m.conditionId !== c.id) continue;
      measured++;
      const fpu = feetPerUnitFor(project.scales, m);
      if (m.kind !== "count" && !(fpu > 0)) unscaled++;
      qty += measureQuantity(m, fpu);
    }
    if (!measured) {
      const manual = Number(c.manualQty);
      if (Number.isFinite(manual) && manual > 0) qty = manual;
    }
    return { condition: c, qty, unscaled, ...conditionTotals(c, qty, factors) };
  });
  return { rows, totals: projectTotals(rows, factors, project.prices || {}) };
}

function csvCell(v) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function totalsCsv(takeoff) {
  const r2 = (v) => (Math.round(v * 100) / 100).toString();
  const head = ["Condition", "Type", "Board", "LF", "SF (face)", "EA", "Board SF", "Sheets", "Mud gal", "Tape ft", "Screws", "Cost"];
  const lines = [head.join(",")];
  for (const r of takeoff.rows) {
    const c = r.condition;
    lines.push([c.name, c.type, c.type === "count" ? "" : `${c.boardSize} ${c.boardType}`, r2(r.lf), r2(r.sf), r.ea, r2(r.boardSf), r.sheets, r2(r.mudGal), r2(r.tapeFt), r.screws, r2(r.cost)].map(csvCell).join(","));
  }
  const t = takeoff.totals;
  lines.push(["TOTAL", "", "", r2(t.lf), r2(t.sf), t.ea, r2(t.boardSf), t.sheets, r2(t.mudGal), r2(t.tapeFt), t.screws, r2(t.cost)].map(csvCell).join(","));
  lines.push("");
  lines.push(`Mud boxes,${t.mudBoxes}`, `Mud buckets,${t.mudBuckets}`, `Tape rolls,${t.tapeRolls}`, `Screws lb,${t.screwLbs}`, `Screw boxes,${t.screwBoxes}`, `Accessory cost,${r2(t.accessoryCost)}`, `Total cost,${r2(t.totalCost)}`);
  lines.push("Rule-of-thumb estimate, not a bid.");
  return lines.join("\n");
}
