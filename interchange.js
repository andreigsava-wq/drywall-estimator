/**
 * Shared-file import and export for the urban development toolkit.
 * Pure functions: no DOM, no storage. Lengths are feet, areas are square feet.
 *
 * urban-dev/drywall-takeoff  — this app writes it and reads it back.
 * urban-dev/floor-plan       — a Home Design Planner plan tagged with a schema.
 * An unlabeled floor-plan.json from that app (rooms with point outlines) is read too.
 *
 * Rules match SCHEMA.md: wrong schema refused, version required, newer versions
 * refused, bad numbers cleaned and clamped, unknown fields ignored.
 */

export const TAKEOFF_SCHEMA = "urban-dev/drywall-takeoff";
export const TAKEOFF_VERSION = 1;
export const FLOOR_PLAN_SCHEMA = "urban-dev/floor-plan";
export const FLOOR_PLAN_VERSION = 1;
export const BUILDING_TYPE_SCHEMA = "urban-dev/building-type";
export const SITE_SUMMARY_SCHEMA = "urban-dev/site-summary";

export const DEFAULT_CEILING_HEIGHT_FT = 8;
export const DOOR_HEIGHT_FT = 7;
export const WINDOW_HEIGHT_FT = 5;
export const DOOR_WIDTH_FT = 3;
export const WINDOW_WIDTH_FT = 3;
export const DOOR_SQFT = 21;
export const WINDOW_SQFT = 15;

const EPS = 1e-6;
const MAX_ROOMS = 500;
const MAX_WALLS = 2000;
const MAX_OPENINGS = 2000;
const FACTOR_KEYS = [
  "mudGalPerSqft",
  "mudBoxGal",
  "mudBucketGal",
  "tapeFtPerSqft",
  "tapeRollFt",
  "screwsPerSqft",
  "screwsPerLb",
  "screwLbsPerBox",
];

function round(n, digits = 3) {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

/** Blank, null, boolean, or non-numeric becomes fallback. Negatives stay, for the caller to clamp. */
export function cleanNumber(value, fallback = 0) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return fallback;
  const n = typeof value === "number" ? value : Number(String(value).replace(/,/g, ""));
  return Number.isFinite(n) ? n : fallback;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function cleanName(value, fallback) {
  const s = typeof value === "string" ? value.trim() : "";
  return (s || fallback).slice(0, 60);
}

function sheetSizeOf(value, fallback = "4x8") {
  return value === "4x8" || value === "4x10" || value === "4x12" ? value : fallback;
}

function boardTypeOf(value) {
  const allowed = ["Regular", "Type X", "Moisture resistant", "Abuse resistant"];
  return allowed.includes(value) ? value : "Regular";
}

function checkVersion(raw, newest) {
  const v = raw.version;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
    throw new Error("This file has no version number, so it was not read.");
  }
  if (v > newest) {
    throw new Error(`This file is version ${v}. Update the app to read it.`);
  }
}

function wasteOf(value) {
  if (value === undefined || value === null || value === "") return 10;
  const n = cleanNumber(value, NaN);
  if (!Number.isFinite(n)) return 10;
  return clamp(n, 0, 50);
}

function heightOf(value, fallback) {
  const n = cleanNumber(value, NaN);
  if (!Number.isFinite(n) || n <= 0) return { height: fallback, assumed: true };
  return { height: clamp(n, 6, 30), assumed: false };
}

function sidesOf(value) {
  const n = cleanNumber(value, 1);
  return n >= 1.5 ? 2 : 1;
}

function layersOf(value) {
  return clamp(Math.round(cleanNumber(value, 1)), 1, 3);
}

export function polygonArea(points) {
  if (!Array.isArray(points) || points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function pointInPolygon(p, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const a = points[i];
    const b = points[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Length of overlap between two segments if they are collinear, else 0. */
export function collinearOverlap(a1, b1, a2, b2, tol = 1e-4) {
  const len1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
  const len2 = Math.hypot(b2.x - a2.x, b2.y - a2.y);
  if (len1 < EPS || len2 < EPS) return 0;
  const ux = (b1.x - a1.x) / len1;
  const uy = (b1.y - a1.y) / len1;
  const off = (p) => Math.abs((p.x - a1.x) * uy - (p.y - a1.y) * ux);
  if (off(a2) > tol || off(b2) > tol) return 0;
  const s = (p) => (p.x - a1.x) * ux + (p.y - a1.y) * uy;
  const lo = Math.max(0, Math.min(s(a2), s(b2)));
  const hi = Math.min(len1, Math.max(s(a2), s(b2)));
  return Math.max(0, hi - lo);
}

/**
 * Unique wall centreline. A run with a room on both sides is interior (board both faces).
 * A run with a room on one side is exterior (one face). Shared walls count once.
 * Same rule as wallStats() in the Home Design Planner.
 */
export function classifyWalls(rooms) {
  const groups = [];
  for (const room of rooms) {
    const pts = room.points;
    for (let e = 0; e < pts.length; e += 1) {
      const a = pts[e];
      const b = pts[(e + 1) % pts.length];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < EPS) continue;
      let ux = (b.x - a.x) / len;
      let uy = (b.y - a.y) / len;
      if (ux < -EPS || (Math.abs(ux) <= EPS && uy < 0)) {
        ux = -ux;
        uy = -uy;
      }
      const c = a.x * uy - a.y * ux;
      let g = groups.find((q) => Math.abs(q.ux * uy - q.uy * ux) < 1e-9 && Math.abs(q.c - c) < 1e-4);
      if (!g) {
        g = { ux, uy, c, spans: [] };
        groups.push(g);
      }
      const s1 = a.x * g.ux + a.y * g.uy;
      const s2 = b.x * g.ux + b.y * g.uy;
      g.spans.push([Math.min(s1, s2), Math.max(s1, s2)]);
    }
  }
  const inAnyRoom = (p) => rooms.some((r) => pointInPolygon(p, r.points));
  let unique = 0;
  let exterior = 0;
  let interior = 0;
  for (const g of groups) {
    const cuts = [...new Set(g.spans.flat())].sort((m, n) => m - n);
    for (let k = 0; k + 1 < cuts.length; k += 1) {
      const s0 = cuts[k];
      const s1 = cuts[k + 1];
      if (s1 - s0 < EPS) continue;
      const sm = (s0 + s1) / 2;
      if (!g.spans.some(([lo, hi]) => lo - EPS <= sm && sm <= hi + EPS)) continue;
      const len = s1 - s0;
      unique += len;
      const nx = g.uy;
      const ny = -g.ux;
      const px = g.ux * sm + nx * g.c;
      const py = g.uy * sm + ny * g.c;
      const off = 0.01;
      const sideA = inAnyRoom({ x: px + nx * off, y: py + ny * off });
      const sideB = inAnyRoom({ x: px - nx * off, y: py - ny * off });
      if (sideA && sideB) interior += len;
      else exterior += len;
    }
  }
  return { uniqueLF: unique, exteriorLF: exterior, interiorLF: interior };
}

function cleanPoints(raw) {
  if (!Array.isArray(raw)) return [];
  const pts = [];
  for (const p of raw.slice(0, 200)) {
    if (!p || typeof p !== "object") continue;
    const x = cleanNumber(p.x, NaN);
    const y = cleanNumber(p.y, NaN);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const point = { x: clamp(x, -100000, 100000), y: clamp(y, -100000, 100000) };
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(point.x - last.x, point.y - last.y) > EPS) pts.push(point);
  }
  while (pts.length > 1 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) <= EPS) {
    pts.pop();
  }
  return pts;
}

/** Axis-aligned rectangle → { length, width } in feet. Anything else returns null. */
export function rectangleSize(points) {
  if (!Array.isArray(points) || points.length !== 4) return null;
  for (let i = 0; i < 4; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % 4];
    const dx = Math.abs(b.x - a.x);
    const dy = Math.abs(b.y - a.y);
    if (dx > 1e-4 && dy > 1e-4) return null;
    if (dx <= 1e-4 && dy <= 1e-4) return null;
  }
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const length = Math.max(...xs) - Math.min(...xs);
  const width = Math.max(...ys) - Math.min(...ys);
  if (length <= EPS || width <= EPS) return null;
  return { length, width };
}

function edgeIsInterior(rooms, room, edge) {
  const pts = room.points;
  const a = pts[edge];
  const b = pts[(edge + 1) % pts.length];
  for (const other of rooms) {
    if (other === room) continue;
    for (let e = 0; e < other.points.length; e += 1) {
      const c = other.points[e];
      const d = other.points[(e + 1) % other.points.length];
      if (collinearOverlap(a, b, c, d) > 0.05) return true;
    }
  }
  return false;
}

function openingDeduction(rooms, openings) {
  let exterior = 0;
  let interior = 0;
  for (const o of openings) {
    const room = rooms.find((r) => r.id === o.roomId);
    if (!room || (o.kind !== "door" && o.kind !== "window")) continue;
    const edge = o.edge;
    if (!Number.isInteger(edge) || edge < 0 || edge >= room.points.length) continue;
    const interiorWall = edgeIsInterior(rooms, room, edge);
    const area = o.widthFt * o.heightFt * o.count * (interiorWall ? 2 : 1);
    if (interiorWall) interior += area;
    else exterior += area;
  }
  return { exterior, interior };
}

function parseOpenings(raw, rooms) {
  const list = [];
  if (!Array.isArray(raw)) return list;
  for (const o of raw.slice(0, MAX_OPENINGS)) {
    if (!o || (o.type !== "door" && o.type !== "window" && o.kind !== "door" && o.kind !== "window")) continue;
    const kind = o.type === "window" || o.kind === "window" ? "window" : "door";
    const count = clamp(Math.round(cleanNumber(o.count, 1)), 1, 500);
    const width = clamp(cleanNumber(o.width ?? o.widthFt, kind === "door" ? DOOR_WIDTH_FT : WINDOW_WIDTH_FT), 0.5, 30);
    const height = clamp(cleanNumber(o.height ?? o.heightFt, kind === "door" ? DOOR_HEIGHT_FT : WINDOW_HEIGHT_FT), 0.5, 30);
    const edge = Number.isFinite(Number(o.edge)) ? Math.trunc(Number(o.edge)) : null;
    list.push({
      kind,
      count,
      widthFt: width,
      heightFt: height,
      roomId: o.roomId,
      edge,
    });
  }
  return list.filter((o) => !o.roomId || rooms.some((r) => r.id === o.roomId));
}

function looksLikeFloorPlan(raw) {
  return Array.isArray(raw.rooms) && raw.rooms.some((r) => r && Array.isArray(r.points));
}

function looksLikeTakeoffProject(raw) {
  return Array.isArray(raw.conditions) && Array.isArray(raw.measurements);
}

function baseModel(kind, source, name) {
  return {
    kind,
    source,
    name,
    destination: "walls",
    sheetSize: "4x8",
    wastePercent: 10,
    ceilingHeightFt: DEFAULT_CEILING_HEIGHT_FT,
    heightAssumed: true,
    rooms: [],
    walls: [],
    ceilings: [],
    exteriorLF: 0,
    interiorLF: 0,
    ceilingSqFt: 0,
    factors: null,
    prices: null,
    message: "",
  };
}

function planHeight(raw) {
  for (const key of ["ceilingHeightFt", "wallHeightFt", "ceilingHeight", "wallHeight"]) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== "") {
      return heightOf(raw[key], DEFAULT_CEILING_HEIGHT_FT);
    }
  }
  return { height: DEFAULT_CEILING_HEIGHT_FT, assumed: true };
}

function floorPlanToModel(raw) {
  const height = planHeight(raw);
  const model = baseModel("floor-plan", cleanName(raw.source, "home-design-planner"), cleanName(raw.buildingName || raw.name, "Floor plan"));
  model.ceilingHeightFt = height.height;
  model.heightAssumed = height.assumed;
  model.sheetSize = sheetSizeOf(raw.sheetSize, "4x8");
  model.wastePercent = wasteOf(raw.wastePercent);

  const rooms = [];
  let skipped = 0;
  for (const r of (Array.isArray(raw.rooms) ? raw.rooms : []).slice(0, MAX_ROOMS)) {
    const points = cleanPoints(r && r.points);
    if (points.length < 3 || polygonArea(points) <= 0.01) {
      skipped += 1;
      continue;
    }
    rooms.push({
      id: typeof r.id === "string" && r.id ? r.id : `room-${rooms.length + 1}`,
      name: cleanName(r.name, `Room ${rooms.length + 1}`),
      points,
    });
  }
  if (!rooms.length) {
    throw new Error("This floor plan has no rooms with a measurable outline.");
  }

  const walls = classifyWalls(rooms);
  const openings = parseOpenings(raw.openings, rooms);
  const deduct = openingDeduction(rooms, openings);
  model.exteriorLF = walls.exteriorLF;
  model.interiorLF = walls.interiorLF;
  model.ceilingSqFt = rooms.reduce((sum, r) => sum + polygonArea(r.points), 0);

  if (walls.exteriorLF > 0.01) {
    model.walls.push({
      name: "Exterior walls",
      lengthFt: walls.exteriorLF,
      heightFt: height.height,
      sides: 1,
      layers: 1,
      boardSize: model.sheetSize,
      boardType: "Regular",
      waste: model.wastePercent,
      deductSqFt: Math.min(deduct.exterior, walls.exteriorLF * height.height),
    });
  }
  if (walls.interiorLF > 0.01) {
    model.walls.push({
      name: "Interior walls",
      lengthFt: walls.interiorLF,
      heightFt: height.height,
      sides: 2,
      layers: 1,
      boardSize: model.sheetSize,
      boardType: "Regular",
      waste: model.wastePercent,
      deductSqFt: Math.min(deduct.interior, walls.interiorLF * height.height * 2),
    });
  }
  if (model.ceilingSqFt > 0.01) {
    model.ceilings.push({
      name: "Ceilings",
      areaSqFt: model.ceilingSqFt,
      layers: 1,
      boardSize: model.sheetSize,
      boardType: "Regular",
      waste: model.wastePercent,
      deductSqFt: 0,
    });
  }

  const doorCount = openings.filter((o) => o.kind === "door").reduce((s, o) => s + o.count, 0);
  const windowCount = openings.filter((o) => o.kind === "window").reduce((s, o) => s + o.count, 0);
  const heightNote = height.assumed
    ? `Ceiling height wasn't in the file, so walls are ${trim(height.height)} ft. Change the height on the condition if the job is different.`
    : `Wall height is ${trim(height.height)} ft.`;
  const skipNote = skipped ? ` ${skipped} ${skipped === 1 ? "room was" : "rooms were"} skipped because the outline could not be measured.` : "";
  model.message =
    `Imported ${model.name}: ${trim(walls.exteriorLF)} ft of exterior wall (1 side of board), ` +
    `${trim(walls.interiorLF)} ft of interior wall (2 sides), ${trim(model.ceilingSqFt)} sq ft of ceiling. ` +
    `${doorCount} ${doorCount === 1 ? "door" : "doors"} and ${windowCount} ${windowCount === 1 ? "window" : "windows"} ` +
    `come off the wall area (doors ${DOOR_HEIGHT_FT} ft high, windows ${WINDOW_HEIGHT_FT} ft high, using each opening's width). ` +
    `${heightNote} Board size starts at ${model.sheetSize} with ${trim(model.wastePercent)}% waste.${skipNote}`;
  return model;
}

function parseWall(raw, fallbackHeight, fallbackWaste, fallbackSheet, index) {
  const lengthFt = clamp(cleanNumber(raw.lengthFt ?? raw.length, 0), 0, 100000);
  if (!(lengthFt > 0)) return null;
  const h = heightOf(raw.heightFt ?? raw.height, fallbackHeight);
  return {
    name: cleanName(raw.name, `Wall ${index + 1}`),
    lengthFt,
    heightFt: h.assumed ? fallbackHeight : h.height,
    sides: sidesOf(raw.sides),
    layers: layersOf(raw.layers),
    boardSize: sheetSizeOf(raw.boardSize, fallbackSheet),
    boardType: boardTypeOf(raw.boardType),
    waste: raw.waste === undefined ? fallbackWaste : wasteOf(raw.waste),
    deductSqFt: clamp(cleanNumber(raw.deductSqFt, 0), 0, 1e7),
  };
}

function parseCeiling(raw, fallbackWaste, fallbackSheet, index) {
  const areaSqFt = clamp(cleanNumber(raw.areaSqFt ?? raw.area, 0), 0, 1e8);
  if (!(areaSqFt > 0)) return null;
  return {
    name: cleanName(raw.name, `Ceiling ${index + 1}`),
    areaSqFt,
    layers: layersOf(raw.layers),
    boardSize: sheetSizeOf(raw.boardSize, fallbackSheet),
    boardType: boardTypeOf(raw.boardType),
    waste: raw.waste === undefined ? fallbackWaste : wasteOf(raw.waste),
    deductSqFt: clamp(cleanNumber(raw.deductSqFt, 0), 0, 1e7),
  };
}

function parseQuickRoom(raw, fallbackHeight, index) {
  const length = clamp(cleanNumber(raw.lengthFt ?? raw.length, 0), 0, 200);
  const width = clamp(cleanNumber(raw.widthFt ?? raw.width, 0), 0, 200);
  if (!(length > 0) || !(width > 0)) return null;
  const h = heightOf(raw.heightFt ?? raw.height, fallbackHeight);
  return {
    name: cleanName(raw.name, `Room ${index + 1}`),
    length,
    width,
    height: h.assumed ? fallbackHeight : h.height,
    doors: clamp(Math.round(cleanNumber(raw.doors, 0)), 0, 50),
    windows: clamp(Math.round(cleanNumber(raw.windows, 0)), 0, 80),
  };
}

function cleanPrices(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const keys = ["sheet", "mudBox", "tapeRoll", "screwsPound", "screwLb"];
  const out = {};
  let any = false;
  for (const key of keys) {
    if (raw[key] === undefined) continue;
    out[key] = clamp(cleanNumber(raw[key], 0), 0, 1e7);
    any = true;
  }
  return any ? out : null;
}

function cleanFactors(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  let any = false;
  for (const key of FACTOR_KEYS) {
    if (raw[key] === undefined) continue;
    const n = cleanNumber(raw[key], NaN);
    if (!Number.isFinite(n)) continue;
    out[key] = clamp(n, 0, 100000);
    any = true;
  }
  return any ? out : null;
}

function parseTakeoff(raw) {
  checkVersion(raw, TAKEOFF_VERSION);
  const height = planHeight(raw);
  const model = baseModel("takeoff", cleanName(raw.source, "drywall-estimator"), cleanName(raw.name, "Drywall takeoff"));
  model.ceilingHeightFt = height.height;
  model.heightAssumed = height.assumed && raw.ceilingHeightFt === undefined && raw.wallHeightFt === undefined;
  model.sheetSize = sheetSizeOf(raw.sheetSize, "4x8");
  model.wastePercent = wasteOf(raw.wastePercent);
  model.prices = cleanPrices(raw.prices);
  model.factors = cleanFactors(raw.factors);

  model.rooms = (Array.isArray(raw.rooms) ? raw.rooms : [])
    .slice(0, MAX_ROOMS)
    .filter((r) => r && !Array.isArray(r.points))
    .map((r, i) => parseQuickRoom(r, height.height, i))
    .filter(Boolean);

  model.walls = (Array.isArray(raw.walls) ? raw.walls : [])
    .slice(0, MAX_WALLS)
    .map((w, i) => (w && typeof w === "object" ? parseWall(w, height.height, model.wastePercent, model.sheetSize, i) : null))
    .filter(Boolean);

  model.ceilings = (Array.isArray(raw.ceilings) ? raw.ceilings : [])
    .slice(0, MAX_WALLS)
    .map((c, i) => (c && typeof c === "object" ? parseCeiling(c, model.wastePercent, model.sheetSize, i) : null))
    .filter(Boolean);

  model.exteriorLF = model.walls.filter((w) => w.sides === 1).reduce((s, w) => s + w.lengthFt, 0);
  model.interiorLF = model.walls.filter((w) => w.sides === 2).reduce((s, w) => s + w.lengthFt, 0);
  model.ceilingSqFt = model.ceilings.reduce((s, c) => s + c.areaSqFt, 0);

  if (model.rooms.length) {
    model.destination = "rooms";
    if (model.sheetSize === "4x10") {
      model.sheetSize = "4x8";
      model.message = `Imported ${model.name} into the quick calculator. 4×10 sheets aren't on that tab, so the sheet size is 4×8. Switch a condition's board size on Plan takeoff if you need 4×10.`;
    } else {
      model.message = `Imported ${model.name}: ${model.rooms.length} ${model.rooms.length === 1 ? "room" : "rooms"} into the quick calculator.`;
    }
  } else if (model.walls.length || model.ceilings.length) {
    model.destination = "walls";
    model.message =
      `Imported ${model.name}: ${trim(model.exteriorLF)} ft at 1 side, ${trim(model.interiorLF)} ft at 2 sides, ` +
      `${trim(model.ceilingSqFt)} sq ft of ceiling.`;
  } else {
    throw new Error("This takeoff has no rooms or walls to measure.");
  }
  return model;
}

/**
 * Read a downloaded JSON file.
 * Throws a short message the UI can show when the file is the wrong schema,
 * a newer version, or not a plan at all.
 */
export function readInterchange(input) {
  let raw;
  try {
    raw = typeof input === "string" ? JSON.parse(input) : input;
  } catch {
    throw new Error("This file is not JSON.");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("This file is not a drywall takeoff or a floor plan.");
  }
  if (raw.schema === BUILDING_TYPE_SCHEMA) {
    throw new Error("This file is a building type for the City Planner. In the Home Design Planner, use Export JSON to get the floor plan.");
  }
  if (raw.schema === SITE_SUMMARY_SCHEMA) {
    throw new Error("This file is a site summary for the Infrastructure Estimator, not a drywall takeoff.");
  }
  if (raw.schema === TAKEOFF_SCHEMA) return parseTakeoff(raw);
  if (raw.schema === FLOOR_PLAN_SCHEMA) {
    checkVersion(raw, FLOOR_PLAN_VERSION);
    return floorPlanToModel(raw);
  }
  if (typeof raw.schema === "string" && raw.schema) {
    throw new Error(`This file uses ${raw.schema}, which this app does not read.`);
  }
  if (looksLikeFloorPlan(raw)) return floorPlanToModel(raw);
  if (looksLikeTakeoffProject(raw)) {
    throw new Error("This is a plan-takeoff project file. Use Import project to open it.");
  }
  throw new Error("This file is not a drywall takeoff or a Home Design Planner floor plan.");
}

function wallRecord(room, waste, sheetSize) {
  const lengthFt = 2 * (room.length + room.width);
  const deduct = Math.min(lengthFt * room.height, room.doors * DOOR_SQFT + room.windows * WINDOW_SQFT);
  return {
    name: room.name,
    lengthFt: round(lengthFt),
    heightFt: round(room.height),
    sides: 1,
    layers: 1,
    boardSize: sheetSize,
    boardType: "Regular",
    waste,
    deductSqFt: round(deduct),
  };
}

/**
 * Takeoff file for the quick calculator. Rooms are the round-trip source.
 * Walls are the same perimeters (one face each) so another tool can read lengths
 * without knowing about rectangular rooms. quantities is a snapshot; readers recompute.
 */
export function drywallTakeoffFile({ name, sheetSize, wastePercent, rooms, prices, quantities }) {
  const waste = wasteOf(wastePercent);
  const sheet = sheetSizeOf(sheetSize, "4x8");
  const height = { height: DEFAULT_CEILING_HEIGHT_FT, assumed: true };
  const cleanRooms = (Array.isArray(rooms) ? rooms : [])
    .map((r, i) => parseQuickRoom({
      name: r.name,
      lengthFt: r.length,
      widthFt: r.width,
      heightFt: r.height,
      doors: r.doors,
      windows: r.windows,
    }, height.height, i))
    .filter(Boolean);
  const file = {
    schema: TAKEOFF_SCHEMA,
    version: TAKEOFF_VERSION,
    source: "drywall-estimator",
    name: cleanName(name, "Drywall takeoff"),
    note: "Rule-of-thumb quantities, not a bid.",
    sheetSize: sheet,
    wastePercent: waste,
    ceilingHeightFt: cleanRooms[0]?.height ?? DEFAULT_CEILING_HEIGHT_FT,
    rooms: cleanRooms.map((r) => ({
      name: r.name,
      lengthFt: round(r.length),
      widthFt: round(r.width),
      heightFt: round(r.height),
      doors: r.doors,
      windows: r.windows,
    })),
    walls: cleanRooms.map((r) => wallRecord(r, waste, sheet)),
    ceilings: cleanRooms.map((r) => ({
      name: `${r.name} ceiling`,
      areaSqFt: round(r.length * r.width),
      layers: 1,
      boardSize: sheet,
      boardType: "Regular",
      waste,
      deductSqFt: 0,
    })),
  };
  if (prices && typeof prices === "object") {
    const cleaned = cleanPrices({
      sheet: prices.sheet,
      mudBox: prices.mudBox,
      tapeRoll: prices.tapeRoll,
      screwsPound: prices.screwsPound,
    });
    if (cleaned) file.prices = cleaned;
  }
  if (quantities && typeof quantities === "object") {
    file.quantities = {
      note: "Recomputed on import. Rule of thumb, not a bid.",
      netSqFt: round(cleanNumber(quantities.netSqFt, 0), 2),
      sheets: Math.max(0, Math.round(cleanNumber(quantities.sheets, 0))),
      mudBoxes: Math.max(0, Math.round(cleanNumber(quantities.mudBoxes, 0))),
      tapeRolls: Math.max(0, Math.round(cleanNumber(quantities.tapeRolls, 0))),
      screwPounds: Math.max(0, Math.round(cleanNumber(quantities.screwPounds, 0))),
    };
  }
  return file;
}

/** Takeoff file from plan-takeoff rows (computeTakeoff). Gross area is kept so deductions round-trip. */
export function takeoffFileFromRows({ name, wastePercent, prices, factors }, takeoff) {
  const rows = takeoff?.rows || [];
  const wasteValues = rows.map((r) => r.condition?.waste).filter((w) => Number.isFinite(Number(w)));
  const waste = wasteOf(wastePercent ?? wasteValues[0]);
  const walls = [];
  const ceilings = [];
  for (const row of rows) {
    const c = row.condition || {};
    if (c.type === "linear" && row.lf > 0) {
      walls.push({
        name: cleanName(c.name, "Wall"),
        lengthFt: round(row.lf),
        heightFt: round(clamp(cleanNumber(c.height, DEFAULT_CEILING_HEIGHT_FT), 6, 30)),
        sides: sidesOf(c.sides),
        layers: layersOf(c.layers),
        boardSize: sheetSizeOf(c.boardSize, "4x12"),
        boardType: boardTypeOf(c.boardType),
        waste: wasteOf(c.waste),
        deductSqFt: round(clamp(cleanNumber(c.deductSqFt, 0), 0, 1e7)),
      });
    } else if (c.type === "area" && (row.grossFaceSf > 0 || row.sf > 0)) {
      const gross = row.grossFaceSf > 0 ? row.grossFaceSf : row.sf;
      ceilings.push({
        name: cleanName(c.name, "Ceiling"),
        areaSqFt: round(gross),
        layers: layersOf(c.layers),
        boardSize: sheetSizeOf(c.boardSize, "4x8"),
        boardType: boardTypeOf(c.boardType),
        waste: wasteOf(c.waste),
        deductSqFt: round(clamp(cleanNumber(c.deductSqFt, 0), 0, 1e7)),
      });
    }
  }
  const file = {
    schema: TAKEOFF_SCHEMA,
    version: TAKEOFF_VERSION,
    source: "drywall-estimator",
    name: cleanName(name, "Drywall takeoff"),
    note: "Rule-of-thumb quantities, not a bid.",
    sheetSize: sheetSizeOf(walls[0]?.boardSize || ceilings[0]?.boardSize, "4x8"),
    wastePercent: waste,
    ceilingHeightFt: walls[0]?.heightFt ?? DEFAULT_CEILING_HEIGHT_FT,
    walls,
    ceilings,
  };
  const cleanedPrices = cleanPrices(prices);
  if (cleanedPrices) file.prices = cleanedPrices;
  const cleanedFactors = cleanFactors(factors);
  if (cleanedFactors) file.factors = cleanedFactors;
  return file;
}

/** Condition drafts the plan takeoff can drop in (ids are assigned by the UI). */
export function conditionsFromModel(model) {
  const out = [];
  for (const wall of model.walls || []) {
    if (!(wall.lengthFt > 0)) continue;
    out.push({
      type: "linear",
      name: wall.name,
      height: wall.heightFt,
      sides: wall.sides,
      layers: wall.layers || 1,
      boardSize: wall.boardSize || model.sheetSize || "4x8",
      boardType: wall.boardType || "Regular",
      waste: wall.waste ?? model.wastePercent ?? 10,
      manualQty: wall.lengthFt,
      deductSqFt: wall.deductSqFt || 0,
      unitCost: 0,
      costUnit: "sheet",
    });
  }
  for (const ceil of model.ceilings || []) {
    if (!(ceil.areaSqFt > 0)) continue;
    out.push({
      type: "area",
      name: ceil.name,
      height: 0,
      sides: 1,
      layers: ceil.layers || 1,
      boardSize: ceil.boardSize || model.sheetSize || "4x8",
      boardType: ceil.boardType || "Regular",
      waste: ceil.waste ?? model.wastePercent ?? 10,
      manualQty: ceil.areaSqFt,
      deductSqFt: ceil.deductSqFt || 0,
      unitCost: 0,
      costUnit: "sheet",
    });
  }
  return out;
}

function csvCell(value) {
  const s = String(value ?? "");
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function csvRow(cols) {
  return cols.map(csvCell).join(",");
}

function n1(value, digits = 1) {
  if (!Number.isFinite(value)) return "";
  return String(Math.round(value * 10 ** digits) / 10 ** digits);
}

/** Shopping list for the quick calculator. */
export function materialsCsv(result) {
  const lines = [csvRow(["Item", "Quantity", "Unit", "Notes"])];
  if (!result || !result.completeCount) {
    lines.push(csvRow(["Sheets", "0", "sheets", "No complete rooms yet."]));
    lines.push("Rule-of-thumb estimate, not a bid.");
    return lines.join("\n");
  }
  const sheet = result.sheet?.short || "4x8";
  lines.push(csvRow([
    `Sheets (${sheet})`,
    String(result.sheets),
    "sheets",
    `Net ${n1(result.netSqFt)} sq ft plus ${n1(result.wastePercent, 0)}% waste`,
  ]));
  lines.push(csvRow([
    "Joint compound",
    String(result.mudBoxes),
    "boxes",
    `${n1(result.mudGallons)} gal, packed in 4.5 gal boxes`,
  ]));
  lines.push(csvRow([
    "Tape",
    String(result.tapeRolls),
    "rolls",
    `${n1(result.tapeFeet, 0)} ft, in 250 ft rolls`,
  ]));
  lines.push(csvRow([
    "Screws",
    String(result.screwPounds),
    "lb",
    `about ${n1(result.screwCount, 0)} screws, 90 per lb`,
  ]));
  lines.push(csvRow(["Walls", n1(result.wallSqFt), "sq ft", ""]));
  lines.push(csvRow(["Ceilings", n1(result.ceilingSqFt), "sq ft", ""]));
  lines.push(csvRow(["Openings deducted", n1(result.deductedSqFt), "sq ft", "3x7 ft doors, 3x5 ft windows"]));
  if (result.hasAnyPrice && result.cost != null) {
    lines.push(csvRow(["Rough material cost", n1(result.cost, 2), "USD", ""]));
  }
  lines.push("Rule-of-thumb estimate, not a bid.");
  return lines.join("\n");
}

function trim(value) {
  if (!Number.isFinite(value)) return "0";
  return String(round(value, 2));
}
