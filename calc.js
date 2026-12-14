/**
 * Drywall material takeoff math.
 * These are common field rules of thumb, not a bid.
 */

export const DOOR_SQFT = 21; // 3 x 7 ft
export const WINDOW_SQFT = 15; // 3 x 5 ft
export const MUD_GALLONS_PER_SQFT = 0.01; // 1 gallon per 100 sq ft, all coats
export const MUD_BOX_GALLONS = 4.5;
export const TAPE_FEET_PER_SQFT = 0.375; // 375 ft per 1,000 sq ft
export const TAPE_ROLL_FEET = 250;
export const SCREWS_PER_4X8 = 40;
export const SHEET_4X8_SQFT = 32;
export const SCREWS_PER_SQFT = SCREWS_PER_4X8 / SHEET_4X8_SQFT;
export const SCREWS_PER_POUND = 90;
export const DEFAULT_WASTE_PERCENT = 10;

export const SHEET_SIZES = {
  "4x8": { id: "4x8", area: 32, label: "4 × 8 ft", short: "4x8" },
  "4x12": { id: "4x12", area: 48, label: "4 × 12 ft", short: "4x12" },
};

function num(value) {
  if (value === "" || value === null || value === undefined) return NaN;
  const n = typeof value === "number" ? value : Number(String(value).replace(/,/g, ""));
  return Number.isFinite(n) ? n : NaN;
}

function count(value) {
  const n = num(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

export function validateRoom(room) {
  const errors = [];
  const length = num(room.length);
  const width = num(room.width);
  const height = num(room.height);
  const doors = num(room.doors);
  const windows = num(room.windows);

  if (!Number.isFinite(length) || length <= 0) errors.push("length");
  else if (length > 200) errors.push("length-range");

  if (!Number.isFinite(width) || width <= 0) errors.push("width");
  else if (width > 200) errors.push("width-range");

  if (!Number.isFinite(height) || height <= 0) errors.push("height");
  else if (height < 6 || height > 30) errors.push("height-range");

  if (Number.isFinite(doors) && (doors < 0 || doors > 50 || !Number.isInteger(doors))) {
    errors.push("doors");
  }
  if (Number.isFinite(windows) && (windows < 0 || windows > 80 || !Number.isInteger(windows))) {
    errors.push("windows");
  }

  return errors;
}

export function roomTakeoff(room) {
  const length = num(room.length);
  const width = num(room.width);
  const height = num(room.height);
  const doors = count(room.doors);
  const windows = count(room.windows);
  const errors = validateRoom(room);
  const complete = errors.filter((e) => !e.endsWith("-range") && e !== "doors" && e !== "windows").length === 0
    && Number.isFinite(length) && length > 0
    && Number.isFinite(width) && width > 0
    && Number.isFinite(height) && height > 0;

  if (!complete) {
    return {
      complete: false,
      errors,
      length,
      width,
      height,
      doors,
      windows,
      wallSqFt: 0,
      ceilingSqFt: 0,
      openingSqFt: 0,
      deductedSqFt: 0,
      openingsExceeded: false,
      netWallSqFt: 0,
      netSqFt: 0,
    };
  }

  const wallSqFt = 2 * (length + width) * height;
  const ceilingSqFt = length * width;
  const openingSqFt = doors * DOOR_SQFT + windows * WINDOW_SQFT;
  const deductedSqFt = Math.min(openingSqFt, wallSqFt);
  const openingsExceeded = openingSqFt > wallSqFt + 0.0001;
  const netWallSqFt = Math.max(0, wallSqFt - deductedSqFt);
  const netSqFt = netWallSqFt + ceilingSqFt;

  return {
    complete: true,
    errors,
    length,
    width,
    height,
    doors,
    windows,
    wallSqFt,
    ceilingSqFt,
    openingSqFt,
    deductedSqFt,
    openingsExceeded,
    netWallSqFt,
    netSqFt,
  };
}

function ceilTo(value, step = 1) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.ceil(value / step - 1e-10) * step;
}

/**
 * Wall lengths measured on a plan.
 * Exterior is one face of board. Interior is a partition, boarded on both faces.
 * No ceiling is added here.
 */
export function measuredWallArea(walls) {
  if (!walls || typeof walls !== "object") {
    return { exteriorFeet: 0, interiorFeet: 0, height: 0, wallSqFt: 0 };
  }
  const exteriorFeet = Math.max(0, num(walls.exteriorFeet) || 0);
  const interiorFeet = Math.max(0, num(walls.interiorFeet) || 0);
  const height = num(walls.height);
  const h = Number.isFinite(height) && height > 0 ? height : 0;
  const wallSqFt = h > 0 ? (exteriorFeet + interiorFeet * 2) * h : 0;
  return { exteriorFeet, interiorFeet, height: h, wallSqFt };
}

export function estimate(input) {
  const rooms = Array.isArray(input.rooms) ? input.rooms : [];
  const sheet = SHEET_SIZES[input.sheetSize] || SHEET_SIZES["4x8"];
  let wastePercent = num(input.wastePercent);
  if (!Number.isFinite(wastePercent)) wastePercent = DEFAULT_WASTE_PERCENT;
  wastePercent = Math.min(50, Math.max(0, wastePercent));

  const prices = {
    sheet: Math.max(0, num(input.prices?.sheet) || 0),
    mudBox: Math.max(0, num(input.prices?.mudBox) || 0),
    tapeRoll: Math.max(0, num(input.prices?.tapeRoll) || 0),
    screwsPound: Math.max(0, num(input.prices?.screwsPound) || 0),
  };

  const roomResults = rooms.map((room, i) => ({
    index: i,
    name: (room.name && String(room.name).trim()) || `Room ${i + 1}`,
    ...roomTakeoff(room),
  }));

  const completeRooms = roomResults.filter((r) => r.complete);
  const measuredWalls = measuredWallArea(input.walls);
  let wallSqFt = completeRooms.reduce((s, r) => s + r.wallSqFt, 0);
  const ceilingSqFt = completeRooms.reduce((s, r) => s + r.ceilingSqFt, 0);
  const deductedSqFt = completeRooms.reduce((s, r) => s + r.deductedSqFt, 0);
  let netSqFt = completeRooms.reduce((s, r) => s + r.netSqFt, 0);
  const openingsExceeded = completeRooms.some((r) => r.openingsExceeded);
  wallSqFt += measuredWalls.wallSqFt;
  netSqFt += measuredWalls.wallSqFt;

  const wasteSqFt = netSqFt * (wastePercent / 100);
  const areaWithWaste = netSqFt + wasteSqFt;
  const sheets = areaWithWaste > 0 ? Math.ceil(areaWithWaste / sheet.area - 1e-10) : 0;
  const mudGallonsRaw = netSqFt * MUD_GALLONS_PER_SQFT;
  const mudGallons = ceilTo(mudGallonsRaw, 0.5);
  const mudBoxes = mudGallonsRaw > 0 ? Math.ceil(mudGallonsRaw / MUD_BOX_GALLONS - 1e-10) : 0;
  const tapeFeetRaw = netSqFt * TAPE_FEET_PER_SQFT;
  const tapeFeet = Math.ceil(tapeFeetRaw - 1e-10) || 0;
  const tapeRolls = tapeFeetRaw > 0 ? Math.ceil(tapeFeetRaw / TAPE_ROLL_FEET - 1e-10) : 0;
  const screwCount = Math.ceil(areaWithWaste * SCREWS_PER_SQFT - 1e-10) || 0;
  const screwPoundsRaw = screwCount / SCREWS_PER_POUND;
  const screwPounds = screwCount > 0 ? Math.ceil(screwPoundsRaw - 1e-10) : 0;

  const hasAnyPrice = prices.sheet > 0 || prices.mudBox > 0 || prices.tapeRoll > 0 || prices.screwsPound > 0;
  const cost = hasAnyPrice
    ? sheets * prices.sheet +
      mudBoxes * prices.mudBox +
      tapeRolls * prices.tapeRoll +
      screwPounds * prices.screwsPound
    : null;

  const wasteErrors = [];
  const wp = num(input.wastePercent);
  if (input.wastePercent !== "" && input.wastePercent !== undefined && input.wastePercent !== null) {
    if (!Number.isFinite(wp) || wp < 0 || wp > 50) wasteErrors.push("waste");
  }

  return {
    rooms: roomResults,
    completeCount: completeRooms.length + (measuredWalls.wallSqFt > 0 ? 1 : 0),
    measuredWalls,
    sheet,
    wastePercent,
    wasteErrors,
    wallSqFt,
    ceilingSqFt,
    deductedSqFt,
    netSqFt,
    wasteSqFt,
    areaWithWaste,
    openingsExceeded,
    sheets,
    mudGallonsRaw,
    mudGallons,
    mudBoxes,
    tapeFeetRaw,
    tapeFeet,
    tapeRolls,
    screwCount,
    screwPounds,
    prices,
    hasAnyPrice,
    cost,
  };
}

export function formatNumber(value, digits = 0) {
  if (!Number.isFinite(value)) return "-";
  return value.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatMoney(value) {
  if (!Number.isFinite(value)) return "";
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

export function summaryText(result, generatedAt) {
  const lines = [];
  const date = generatedAt || new Date();
  const dateLabel = date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  lines.push(`Drywall takeoff - ${dateLabel}`);
  lines.push("");

  const complete = result.rooms.filter((r) => r.complete);
  const measured = result.measuredWalls;
  const hasMeasured = measured && measured.wallSqFt > 0;
  if (complete.length === 0 && !hasMeasured) {
    lines.push("No complete rooms yet.");
    return lines.join("\n");
  }

  for (const room of complete) {
    const bits = [`${room.name}: ${trimNum(room.length)} × ${trimNum(room.width)} × ${trimNum(room.height)} ft`];
    const openings = [];
    if (room.doors) openings.push(`${room.doors} ${room.doors === 1 ? "door" : "doors"}`);
    if (room.windows) openings.push(`${room.windows} ${room.windows === 1 ? "window" : "windows"}`);
    if (openings.length) bits.push(openings.join(", "));
    lines.push(bits.join(", "));
    if (room.openingsExceeded) {
      lines.push(`  Note: door and window area was larger than the walls, so I only deducted the wall area.`);
    }
  }

  if (hasMeasured) {
    lines.push(
      `Plan walls: ${trimNum(measured.exteriorFeet)} ft exterior (1 side), ${trimNum(measured.interiorFeet)} ft interior (2 sides), ${trimNum(measured.height)} ft high`
    );
  }

  lines.push("");
  lines.push(`Walls: ${formatNumber(result.wallSqFt, 1)} sq ft`);
  lines.push(`Ceilings: ${formatNumber(result.ceilingSqFt, 1)} sq ft`);
  lines.push(`Openings deducted: ${formatNumber(result.deductedSqFt, 1)} sq ft (3×7 ft doors, 3×5 ft windows)`);
  lines.push(`Net area: ${formatNumber(result.netSqFt, 1)} sq ft`);
  lines.push(`Waste (${trimNum(result.wastePercent)}%): ${formatNumber(result.wasteSqFt, 1)} sq ft`);
  lines.push(`Area with waste: ${formatNumber(result.areaWithWaste, 1)} sq ft`);
  lines.push("");
  lines.push(`Sheets (${result.sheet.short}): ${formatNumber(result.sheets)}`);
  lines.push(`Joint compound: ${trimNum(result.mudGallons)} gal (${result.mudBoxes} ${result.mudBoxes === 1 ? "box" : "boxes"} at ${MUD_BOX_GALLONS} gal)`);
  lines.push(`Tape: ${formatNumber(result.tapeRolls)} ${result.tapeRolls === 1 ? "roll" : "rolls"} (250 ft rolls, about ${formatNumber(result.tapeFeet)} ft)`);
  lines.push(`Screws: ${formatNumber(result.screwPounds)} lb (about ${formatNumber(result.screwCount)} screws)`);
  if (result.hasAnyPrice && result.cost !== null) {
    lines.push("");
    lines.push(`Rough material cost: ${formatMoney(result.cost)}`);
  }
  lines.push("");
  lines.push("These are rule-of-thumb estimates, not a bid. Check conditions on site.");
  return lines.join("\n");
}

function trimNum(value) {
  if (!Number.isFinite(value)) return "";
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}
