import {
  DEFAULT_WASTE_PERCENT,
  estimate,
  formatMoney,
  formatNumber,
  summaryText,
  validateRoom,
} from "./calc.js";
import { drywallTakeoffFile, materialsCsv, readInterchange } from "./interchange.js";
import { applyWallTotals } from "./plan-pdf.js";

const STORAGE_KEY = "drywall-estimator:v1";

const roomsEl = document.querySelector("#rooms");
const resultsBody = document.querySelector("#results-body");
const addRoomBtn = document.querySelector("#add-room");
const wasteInput = document.querySelector("#waste");
const wasteField = document.querySelector("#waste-field");
const sheet4x8 = document.querySelector("#sheet-4x8");
const sheet4x12 = document.querySelector("#sheet-4x12");
const priceSheet = document.querySelector("#price-sheet");
const priceMud = document.querySelector("#price-mud");
const priceTape = document.querySelector("#price-tape");
const priceScrews = document.querySelector("#price-screws");
const pricesDetails = document.querySelector("#prices");
const wallExterior = document.querySelector("#wall-exterior");
const wallInterior = document.querySelector("#wall-interior");
const wallHeight = document.querySelector("#wall-height");
const wallHeightField = document.querySelector("#wall-height-field");

let state = loadState();

function newRoom(index) {
  return {
    id: crypto.randomUUID ? crypto.randomUUID() : `room-${Date.now()}-${index}`,
    name: `Room ${index + 1}`,
    length: "",
    width: "",
    height: "8",
    doors: "0",
    windows: "0",
  };
}

function defaultState() {
  return {
    rooms: [newRoom(0)],
    sheetSize: "4x8",
    wastePercent: String(DEFAULT_WASTE_PERCENT),
    prices: { sheet: "", mudBox: "", tapeRoll: "", screwsPound: "" },
    walls: { exteriorFeet: "", interiorFeet: "", height: "8" },
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.rooms) || parsed.rooms.length === 0) {
      return defaultState();
    }
    return {
      rooms: parsed.rooms.map((room, i) => ({
        id: room.id || newRoom(i).id,
        name: room.name || `Room ${i + 1}`,
        length: room.length ?? "",
        width: room.width ?? "",
        height: room.height ?? "8",
        doors: room.doors ?? "0",
        windows: room.windows ?? "0",
      })),
      sheetSize: parsed.sheetSize === "4x12" ? "4x12" : "4x8",
      wastePercent:
        parsed.wastePercent === undefined || parsed.wastePercent === null
          ? String(DEFAULT_WASTE_PERCENT)
          : String(parsed.wastePercent),
      prices: {
        sheet: parsed.prices?.sheet ?? "",
        mudBox: parsed.prices?.mudBox ?? "",
        tapeRoll: parsed.prices?.tapeRoll ?? "",
        screwsPound: parsed.prices?.screwsPound ?? "",
      },
      walls: {
        exteriorFeet: parsed.walls?.exteriorFeet ?? "",
        interiorFeet: parsed.walls?.interiorFeet ?? "",
        height: parsed.walls?.height ?? "8",
      },
    };
  } catch {
    return defaultState();
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore private-mode quota errors.
  }
}

function resultFromState() {
  return estimate({
    rooms: state.rooms,
    sheetSize: state.sheetSize,
    wastePercent: state.wastePercent,
    prices: state.prices,
    walls: {
      exteriorFeet: state.walls.exteriorFeet,
      interiorFeet: state.walls.interiorFeet,
      height: state.walls.height,
    },
  });
}

function fieldErrorMessage(errors, key) {
  if (errors.includes(key)) {
    if (key === "height") return "Enter a ceiling height greater than 0.";
    return "Enter a number greater than 0.";
  }
  if (errors.includes(`${key}-range`)) {
    if (key === "height") return "Height should be between 6 and 30 ft.";
    return "That dimension looks too large. Double-check it.";
  }
  if (errors.includes(key === "doors" ? "doors" : key)) {
    return "Use a whole number of 0 or more.";
  }
  return "";
}

function renderRooms() {
  roomsEl.innerHTML = "";
  state.rooms.forEach((room, index) => {
    const errors = validateRoom(room);
    const article = document.createElement("article");
    article.className = "room";
    article.dataset.id = room.id;
    article.innerHTML = `
      <div class="room-top">
        <label class="visually-hidden" for="name-${room.id}">Room name</label>
        <input class="room-name" id="name-${room.id}" data-field="name" value="${escapeAttr(room.name)}" maxlength="60">
        <button type="button" class="btn-ghost" data-remove="${room.id}" ${state.rooms.length === 1 ? "disabled" : ""} aria-label="Remove ${escapeAttr(room.name)}">Remove</button>
      </div>
      <div class="grid-3">
        ${dimField(room, "length", "Length", "ft", errors)}
        ${dimField(room, "width", "Width", "ft", errors)}
        ${dimField(room, "height", "Height", "ft", errors)}
      </div>
      <div class="grid-2">
        ${dimField(room, "doors", "Doors", "", errors, "numeric")}
        ${dimField(room, "windows", "Windows", "", errors, "numeric")}
      </div>
    `;
    const over = errors.length === 0 || !errors.some((e) => ["length", "width", "height"].includes(e));
    const openingSqFt = (Number(room.doors) || 0) * 21 + (Number(room.windows) || 0) * 15;
    const wallSqFt = (Number(room.length) > 0 && Number(room.width) > 0 && Number(room.height) > 0)
      ? 2 * (Number(room.length) + Number(room.width)) * Number(room.height)
      : 0;
    if (over && wallSqFt && openingSqFt > wallSqFt) {
      const warn = document.createElement("p");
      warn.className = "warn";
      warn.textContent = "Door and window area is larger than the walls. I'll only deduct the wall area.";
      article.append(warn);
    }
    roomsEl.append(article);
  });
}

function dimField(room, key, label, suffix, errors, mode = "decimal") {
  const invalid = errors.includes(key) || errors.includes(`${key}-range`);
  const message = fieldErrorMessage(errors, key);
  const showError = invalid && String(room[key]).trim() !== "" && !(key === "height" && room.height === "");
  // For required dimensions, show the error after the user has typed something, or if it's a range problem.
  const shouldMark =
    (["length", "width", "height"].includes(key) && String(room[key]).trim() !== "" && invalid) ||
    (["doors", "windows"].includes(key) && String(room[key]).trim() !== "" && invalid);
  return `
    <div class="field ${shouldMark ? "invalid" : ""}">
      <label for="${key}-${room.id}">${label}</label>
      <div class="field-control">
        <input id="${key}-${room.id}" data-field="${key}" type="number" inputmode="${mode}" min="0" step="${mode === "numeric" ? "1" : "0.01"}" value="${escapeAttr(room[key])}">
        ${suffix ? `<span class="suffix">${suffix}</span>` : ""}
      </div>
      ${shouldMark && message ? `<p class="warn">${message}</p>` : ""}
    </div>
  `;
}

function escapeAttr(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function renderMaterials() {
  sheet4x8.setAttribute("aria-pressed", String(state.sheetSize === "4x8"));
  sheet4x12.setAttribute("aria-pressed", String(state.sheetSize === "4x12"));
  if (document.activeElement !== wasteInput) {
    wasteInput.value = state.wastePercent;
  }
  const wasteInvalid = state.wastePercent !== "" && (Number(state.wastePercent) < 0 || Number(state.wastePercent) > 50 || Number.isNaN(Number(state.wastePercent)));
  wasteField.classList.toggle("invalid", wasteInvalid);
  document.querySelectorAll(".chips button").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.waste === String(state.wastePercent)));
  });
  if (document.activeElement !== priceSheet) priceSheet.value = state.prices.sheet;
  if (document.activeElement !== priceMud) priceMud.value = state.prices.mudBox;
  if (document.activeElement !== priceTape) priceTape.value = state.prices.tapeRoll;
  if (document.activeElement !== priceScrews) priceScrews.value = state.prices.screwsPound;
  if (state.prices.sheet || state.prices.mudBox || state.prices.tapeRoll || state.prices.screwsPound) {
    pricesDetails.open = true;
  }
}

function renderResults() {
  const result = resultFromState();
  if (result.completeCount === 0) {
    resultsBody.innerHTML = `<p class="empty">Add a room with length, width, and height, or wall lengths from a plan, to see a takeoff.</p>`;
    return;
  }

  const costBlock = result.hasAnyPrice
    ? `<div class="cost"><span class="label">Rough material cost</span><span class="amount">${formatMoney(result.cost)}</span></div>`
    : "";

  const roomRows = result.rooms
    .filter((r) => r.complete)
    .map((r) => `
      <tr>
        <td>${escapeAttr(r.name)}</td>
        <td>${formatNumber(r.wallSqFt, 1)}</td>
        <td>${formatNumber(r.ceilingSqFt, 1)}</td>
        <td>${formatNumber(r.netSqFt, 1)}</td>
      </tr>
    `)
    .join("");

  resultsBody.innerHTML = `
    <div class="hero">
      <div class="hero-value">${formatNumber(result.sheets)}</div>
      <div class="hero-label">
        <strong>${result.sheet.short.replace('x', ' × ')} sheets</strong>
        ${formatNumber(result.areaWithWaste, 1)} sq ft with waste
      </div>
    </div>
    <ul class="stats">
      <li><span class="k">Walls</span><span class="v">${formatNumber(result.wallSqFt, 1)} sq ft</span></li>
      ${result.measuredWalls?.wallSqFt > 0 ? `<li><span class="k">From plan</span><span class="v">${formatNumber(result.measuredWalls.exteriorFeet, 1)} ft exterior, ${formatNumber(result.measuredWalls.interiorFeet, 1)} ft interior</span></li>` : ""}
      <li><span class="k">Ceilings</span><span class="v">${formatNumber(result.ceilingSqFt, 1)} sq ft</span></li>
      <li><span class="k">Openings deducted</span><span class="v">${formatNumber(result.deductedSqFt, 1)} sq ft</span></li>
      <li><span class="k">Net area</span><span class="v">${formatNumber(result.netSqFt, 1)} sq ft</span></li>
      <li><span class="k">Waste (${trim(result.wastePercent)}%)</span><span class="v">${formatNumber(result.wasteSqFt, 1)} sq ft</span></li>
    </ul>
    <div class="materials-list">
      <div class="mat">
        <div>
          <div class="qty">${trim(result.mudGallons)} gal</div>
        </div>
        <div class="sub">Joint compound<br>${result.mudBoxes} ${result.mudBoxes === 1 ? "box" : "boxes"} at 4.5 gal</div>
      </div>
      <div class="mat">
        <div>
          <div class="qty">${formatNumber(result.tapeRolls)} ${result.tapeRolls === 1 ? "roll" : "rolls"}</div>
        </div>
        <div class="sub">Tape<br>about ${formatNumber(result.tapeFeet)} ft in 250 ft rolls</div>
      </div>
      <div class="mat">
        <div>
          <div class="qty">${formatNumber(result.screwPounds)} lb</div>
        </div>
        <div class="sub">Screws<br>about ${formatNumber(result.screwCount)} screws</div>
      </div>
    </div>
    ${costBlock}
    ${roomRows ? `<details class="room-break">
      <summary>Per room</summary>
      <table>
        <thead>
          <tr><th>Room</th><th>Walls</th><th>Ceiling</th><th>Net</th></tr>
        </thead>
        <tbody>${roomRows}</tbody>
      </table>
    </details>` : ""}
    ${result.openingsExceeded ? `<p class="warn" style="color:#f3c1b8">At least one room had more opening area than wall area. Those openings were capped at the wall area.</p>` : ""}
  `;
}

function trim(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return String(Math.round(n * 100) / 100);
}

function renderWalls() {
  if (!wallExterior) return;
  if (document.activeElement !== wallExterior) wallExterior.value = state.walls.exteriorFeet;
  if (document.activeElement !== wallInterior) wallInterior.value = state.walls.interiorFeet;
  if (document.activeElement !== wallHeight) wallHeight.value = state.walls.height;
  const lengths = String(state.walls.exteriorFeet).trim() !== "" || String(state.walls.interiorFeet).trim() !== "";
  const height = Number(state.walls.height);
  wallHeightField.classList.toggle("invalid", lengths && !(height > 0));
}

function render() {
  renderRooms();
  renderMaterials();
  renderWalls();
  renderResults();
  saveState();
}

function bindWall(input, key) {
  input.addEventListener("input", () => {
    state.walls[key] = input.value;
    renderResults();
    saveState();
    const lengths = String(state.walls.exteriorFeet).trim() !== "" || String(state.walls.interiorFeet).trim() !== "";
    const height = Number(state.walls.height);
    wallHeightField.classList.toggle("invalid", lengths && !(height > 0));
  });
}
bindWall(wallExterior, "exteriorFeet");
bindWall(wallInterior, "interiorFeet");
bindWall(wallHeight, "height");

document.addEventListener("drywall-apply-walls", (event) => {
  const detail = event.detail || {};
  const next = applyWallTotals(
    {
      rooms: state.rooms,
      sheetSize: state.sheetSize,
      wastePercent: state.wastePercent,
      prices: state.prices,
    },
    { exteriorFeet: detail.exteriorFeet, interiorFeet: detail.interiorFeet },
    detail.height
  );
  state.walls = {
    exteriorFeet: trim(next.walls.exteriorFeet),
    interiorFeet: trim(next.walls.interiorFeet),
    height: trim(next.walls.height),
  };
  render();
  const skipped = Number(detail.unscaled) || 0;
  const skipNote = skipped
    ? ` ${skipped} ${skipped === 1 ? "run had" : "runs had"} no scale and ${skipped === 1 ? "was" : "were"} left out.`
    : "";
  setQuickNote(
    `Plan lengths are in the wall fields: ${state.walls.exteriorFeet} ft exterior, ${state.walls.interiorFeet} ft interior, ${state.walls.height} ft high.${skipNote}`,
    false
  );
  document.dispatchEvent(new CustomEvent("drywall-show-tab", { detail: "quick" }));
});

roomsEl.addEventListener("input", (event) => {
  const input = event.target.closest("[data-field]");
  if (!input) return;
  const roomEl = input.closest(".room");
  const room = state.rooms.find((r) => r.id === roomEl.dataset.id);
  if (!room) return;
  room[input.dataset.field] = input.value;
  renderMaterials();
  renderResults();
  saveState();
  if (input.dataset.field !== "name") {
    const errors = validateRoom(room);
    const fieldWrap = input.closest(".field");
    if (fieldWrap) {
      const invalid = errors.includes(input.dataset.field) || errors.includes(`${input.dataset.field}-range`);
      const shouldMark = String(room[input.dataset.field]).trim() !== "" && invalid;
      fieldWrap.classList.toggle("invalid", shouldMark);
    }
  }
});

roomsEl.addEventListener("change", (event) => {
  if (event.target.dataset.field) render();
});

roomsEl.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-remove]");
  if (!btn || btn.disabled) return;
  if (state.rooms.length === 1) return;
  state.rooms = state.rooms.filter((r) => r.id !== btn.dataset.remove);
  render();
});

addRoomBtn.addEventListener("click", () => {
  state.rooms.push(newRoom(state.rooms.length));
  render();
  const names = roomsEl.querySelectorAll(".room-name");
  names[names.length - 1]?.focus();
});

sheet4x8.addEventListener("click", () => {
  state.sheetSize = "4x8";
  render();
});
sheet4x12.addEventListener("click", () => {
  state.sheetSize = "4x12";
  render();
});

wasteInput.addEventListener("input", () => {
  state.wastePercent = wasteInput.value;
  renderMaterials();
  renderResults();
  saveState();
});

document.querySelectorAll(".chips button").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.wastePercent = btn.dataset.waste;
    render();
  });
});

function bindPrice(input, key) {
  input.addEventListener("input", () => {
    state.prices[key] = input.value;
    renderResults();
    saveState();
  });
}
bindPrice(priceSheet, "sheet");
bindPrice(priceMud, "mudBox");
bindPrice(priceTape, "tapeRoll");
bindPrice(priceScrews, "screwsPound");

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function setQuickNote(text, isError) {
  const el = document.querySelector("#quick-note");
  if (!el) return;
  el.textContent = text || "";
  el.hidden = !text;
  el.classList.toggle("warn", Boolean(isError));
}

function roomsLookEmpty() {
  return state.rooms.every((room) => String(room.length).trim() === "" && String(room.width).trim() === "");
}

function applyRooms(model) {
  state.rooms = model.rooms.map((room, i) => ({
    id: crypto.randomUUID ? crypto.randomUUID() : `room-${Date.now()}-${i}`,
    name: room.name,
    length: String(room.length),
    width: String(room.width),
    height: String(room.height),
    doors: String(room.doors),
    windows: String(room.windows),
  }));
  if (!state.rooms.length) state.rooms = [newRoom(0)];
  state.sheetSize = model.sheetSize === "4x12" ? "4x12" : "4x8";
  state.wastePercent = String(model.wastePercent);
  if (model.prices) {
    const text = (value) => (value ? String(value) : "");
    state.prices = {
      sheet: text(model.prices.sheet),
      mudBox: text(model.prices.mudBox),
      tapeRoll: text(model.prices.tapeRoll),
      screwsPound: text(model.prices.screwsPound),
    };
  }
  render();
  setQuickNote(model.message, false);
  document.dispatchEvent(new CustomEvent("drywall-show-tab", { detail: "quick" }));
}

function readSuiteFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const model = readInterchange(String(reader.result));
      if (model.destination === "rooms") {
        if (!roomsLookEmpty() && !confirm("Replace the rooms in the quick calculator with this takeoff?")) {
          setQuickNote("Import cancelled.", true);
          return;
        }
        applyRooms(model);
        return;
      }
      document.dispatchEvent(new CustomEvent("drywall-import-walls", { detail: model }));
    } catch (err) {
      setQuickNote(err.message, true);
      document.dispatchEvent(new CustomEvent("drywall-status", { detail: err.message }));
    }
  };
  reader.readAsText(file);
}

document.querySelector("#suite-file").addEventListener("change", (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (file) readSuiteFile(file);
});

document.querySelector("#results").addEventListener("click", async (event) => {
  if (event.target.id === "print-summary") {
    window.print();
    return;
  }
  if (event.target.id === "quick-csv") {
    download("drywall-materials.csv", materialsCsv(resultFromState()), "text/csv");
    return;
  }
  if (event.target.id === "quick-takeoff") {
    const result = resultFromState();
    const file = drywallTakeoffFile({
      name: "Drywall takeoff",
      sheetSize: state.sheetSize,
      wastePercent: state.wastePercent,
      rooms: state.rooms,
      prices: state.prices,
      quantities: result,
    });
    download("drywall-takeoff.json", JSON.stringify(file, null, 2), "application/json");
    return;
  }
  if (event.target.id === "quick-import-btn") {
    document.querySelector("#suite-file").click();
    return;
  }
  if (event.target.id !== "copy-summary") return;
  const text = summaryText(resultFromState());
  try {
    await navigator.clipboard.writeText(text);
    event.target.textContent = "Copied";
    setTimeout(() => {
      event.target.textContent = "Copy summary";
    }, 1600);
  } catch {
    event.target.textContent = "Copy failed";
    setTimeout(() => {
      event.target.textContent = "Copy summary";
    }, 1600);
  }
});

render();
