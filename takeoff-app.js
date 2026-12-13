import {
  SCALE_PRESETS, BOARD_SIZES, BOARD_TYPES, DEFAULT_FACTORS,
  feetPerUnitFromPreset, feetPerUnitFromCalibration, parseFeetInches, formatFeetInches,
  measureQuantity, defaultCondition, computeTakeoff, totalsCsv,
} from "./takeoff-calc.js";
import { conditionsFromModel, takeoffFileFromRows } from "./interchange.js";

const KEY = "drywall-estimator:takeoff:v1";
const TAB_KEY = "drywall-estimator:tab";
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (v, d = 0) => (Number.isFinite(v) ? v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : "-");
const money = (v) => v.toLocaleString("en-US", { style: "currency", currency: "USD" });
const uid = () => Math.random().toString(36).slice(2, 10);

/* ---------- Tabs ---------- */
function showTab(name) {
  document.querySelectorAll(".tabs [data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  $("#tab-takeoff").hidden = name !== "takeoff";
  $("#tab-quick").hidden = name !== "quick";
  try { localStorage.setItem(TAB_KEY, name); } catch {}
  if (name === "takeoff" && pageSize.w && !fitted) fit();
}
document.querySelectorAll(".tabs [data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

/* ---------- State ---------- */
function newProject() {
  const a = defaultCondition("linear", 1);
  return { version: 1, conditions: [a], activeId: a.id, measurements: [], scales: {}, factors: { ...DEFAULT_FACTORS }, prices: { mudBox: 0, tapeRoll: 0, screwLb: 0 }, planName: "" };
}
function loadProject() {
  try {
    const p = JSON.parse(localStorage.getItem(KEY));
    if (p && Array.isArray(p.conditions) && Array.isArray(p.measurements)) return normalize(p);
  } catch {}
  return newProject();
}
function normalize(p) {
  const base = newProject();
  const out = { ...base, ...p, factors: { ...DEFAULT_FACTORS, ...(p.factors || {}) }, prices: { ...base.prices, ...(p.prices || {}) }, scales: p.scales || {} };
  if (!out.conditions.length) out.conditions = base.conditions;
  if (!out.conditions.some((c) => c.id === out.activeId)) out.activeId = out.conditions[0].id;
  return out;
}
let project = loadProject();
let undoStack = [], redoStack = [];
const snap = () => JSON.stringify({ conditions: project.conditions, measurements: project.measurements, scales: project.scales, activeId: project.activeId });
function mutate(fn) {
  undoStack.push(snap());
  if (undoStack.length > 200) undoStack.shift();
  redoStack = [];
  fn();
  save();
  renderAll();
}
function restore(s) { Object.assign(project, JSON.parse(s)); selectedId = null; save(); renderAll(); }
function undo() { if (draft.length) { draft.pop(); renderOverlay(); return; } if (undoStack.length) { redoStack.push(snap()); restore(undoStack.pop()); } }
function redo() { if (redoStack.length) { undoStack.push(snap()); restore(redoStack.pop()); } }
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(project)); } catch (e) { status("Couldn't autosave: " + e.message); } }, 150);
}

/* ---------- Plan storage (IndexedDB) ---------- */
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("drywall-estimator", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("plans");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function storePlan(rec) {
  try { const db = await idb(); db.transaction("plans", "readwrite").objectStore("plans").put(rec, "current"); } catch {}
}
async function readPlan() {
  try {
    const db = await idb();
    return await new Promise((res) => { const r = db.transaction("plans").objectStore("plans").get("current"); r.onsuccess = () => res(r.result); r.onerror = () => res(null); });
  } catch { return null; }
}

/* ---------- Viewer ---------- */
const view = $("#tk-view"), stage = $("#tk-stage"), canvas = $("#tk-canvas"), svg = $("#tk-svg");
let doc = null; // { type: 'pdf', pdf } | { type: 'image', img }
let pageIndex = 0, pageCount = 0, pageSize = { w: 0, h: 0 };
let zoom = 1, tx = 0, ty = 0, fitted = false, renderTask = null, renderTimer = null;
let tool = "select", draft = [], hover = null, selectedId = null, calibPts = [];

function status(msg) { $("#tk-status").textContent = msg; }
function unitsPerInch() { return doc?.type === "image" ? Math.max(1, Number($("#tk-dpi").value) || 150) : 72; }

async function openFile(file, persist = true) {
  try {
    status(`Opening ${file.name}...`);
    if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
      const pdfjs = await import("./vendor/pdfjs/pdf.min.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
      const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
      doc = { type: "pdf", pdf };
      pageCount = pdf.numPages;
    } else {
      const url = URL.createObjectURL(file);
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error("Couldn't read that image")); img.src = url; });
      doc = { type: "image", img };
      pageCount = 1;
    }
    $("#tk-dpi-wrap").hidden = doc.type !== "image";
    if (persist) {
      if (project.planName && project.planName !== file.name && project.measurements.length) status(`Opened ${file.name}. Your existing measurements were made on ${project.planName}.`);
      project.planName = file.name; save();
      storePlan({ name: file.name, type: file.type, blob: file });
    }
    pageIndex = Math.min(project.lastPage || 0, pageCount - 1);
    fitted = false;
    await showPage(pageIndex);
    if (!persist || !project.measurements.length) status(`${file.name}: ${pageCount} page${pageCount > 1 ? "s" : ""}. Set the scale, pick a condition, then Draw.`);
  } catch (e) {
    console.warn(e);
    status("Couldn't open that file: " + e.message);
  }
}

async function showPage(i) {
  if (!doc) return;
  pageIndex = Math.max(0, Math.min(pageCount - 1, i));
  project.lastPage = pageIndex; save();
  draft = []; selectedId = null; calibPts = []; $("#tk-calib").hidden = true;
  if (doc.type === "pdf") {
    const page = await doc.pdf.getPage(pageIndex + 1);
    const vp = page.getViewport({ scale: 1 });
    pageSize = { w: vp.width, h: vp.height };
  } else {
    pageSize = { w: doc.img.naturalWidth, h: doc.img.naturalHeight };
  }
  stage.style.width = pageSize.w + "px";
  stage.style.height = pageSize.h + "px";
  svg.setAttribute("viewBox", `0 0 ${pageSize.w} ${pageSize.h}`);
  if (!$("#tab-takeoff").hidden) fit(); else applyTransform();
  await renderPage();
  renderAll();
}

async function renderPage() {
  if (!doc) return;
  const dpr = window.devicePixelRatio || 1;
  let rs = Math.min(4, Math.max(0.5, zoom * dpr));
  const maxPx = 24e6;
  if (pageSize.w * pageSize.h * rs * rs > maxPx) rs = Math.sqrt(maxPx / (pageSize.w * pageSize.h));
  const ctx = canvas.getContext("2d");
  if (doc.type === "pdf") {
    const page = await doc.pdf.getPage(pageIndex + 1);
    const vp = page.getViewport({ scale: rs });
    if (renderTask) { try { renderTask.cancel(); } catch {} }
    const off = document.createElement("canvas");
    off.width = Math.floor(vp.width); off.height = Math.floor(vp.height);
    renderTask = page.render({ canvasContext: off.getContext("2d"), viewport: vp });
    try { await renderTask.promise; } catch { return; }
    renderTask = null;
    canvas.width = off.width; canvas.height = off.height;
    ctx.drawImage(off, 0, 0);
  } else {
    rs = Math.min(rs, 1);
    canvas.width = Math.floor(pageSize.w * rs); canvas.height = Math.floor(pageSize.h * rs);
    ctx.drawImage(doc.img, 0, 0, canvas.width, canvas.height);
  }
  canvas.style.width = pageSize.w + "px";
  canvas.style.height = pageSize.h + "px";
}

function applyTransform() {
  stage.style.transform = `translate(${tx}px, ${ty}px) scale(${zoom})`;
}
function setZoom(z, cx, cy) {
  const nz = Math.min(40, Math.max(0.05, z));
  if (cx === undefined) { cx = view.clientWidth / 2; cy = view.clientHeight / 2; }
  tx = cx - (cx - tx) * (nz / zoom);
  ty = cy - (cy - ty) * (nz / zoom);
  zoom = nz;
  applyTransform();
  renderOverlay();
  clearTimeout(renderTimer);
  renderTimer = setTimeout(renderPage, 220);
}
function fit() {
  if (!pageSize.w || !view.clientWidth) return;
  zoom = Math.min(view.clientWidth / pageSize.w, view.clientHeight / pageSize.h) * 0.96;
  tx = (view.clientWidth - pageSize.w * zoom) / 2;
  ty = (view.clientHeight - pageSize.h * zoom) / 2;
  fitted = true;
  applyTransform();
  renderOverlay();
  clearTimeout(renderTimer);
  renderTimer = setTimeout(renderPage, 50);
}
function toPage(e) {
  const r = view.getBoundingClientRect();
  return [(e.clientX - r.left - tx) / zoom, (e.clientY - r.top - ty) / zoom];
}

/* ---------- Pointer handling: drag pans, click acts ---------- */
const pointers = new Map();
let drag = null, pinch = null;
view.addEventListener("pointerdown", (e) => {
  view.focus({ preventScroll: true });
  view.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: zoom };
    drag = null;
    return;
  }
  const handle = e.target.closest?.(".handle");
  drag = { x: e.clientX, y: e.clientY, tx, ty, moved: false, target: e.target, handle: handle ? { id: handle.dataset.id, i: Number(handle.dataset.i) } : null, before: handle ? snap() : null };
});
view.addEventListener("pointermove", (e) => {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const r = view.getBoundingClientRect();
    setZoom(pinch.z * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d), (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
    return;
  }
  if (drag) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) > 4) drag.moved = true;
    if (drag.moved) {
      if (drag.handle) {
        const m = project.measurements.find((x) => x.id === drag.handle.id);
        if (m) { m.points[drag.handle.i] = toPage(e); renderOverlay(); }
      } else {
        tx = drag.tx + dx; ty = drag.ty + dy; applyTransform();
      }
    }
  }
  if ((tool === "measure" && draft.length) || (tool === "calibrate" && calibPts.length === 1)) { hover = toPage(e); renderOverlay(); }
});
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (pinch) { if (pointers.size < 2) pinch = null; drag = null; return; }
  if (!drag) return;
  const d = drag; drag = null;
  if (d.handle && d.moved) {
    undoStack.push(d.before); redoStack = []; save(); renderAll(); return;
  }
  if (!d.moved && e.type === "pointerup" && e.button === 0) click(e, d.target);
}
view.addEventListener("pointerup", endPointer);
view.addEventListener("pointercancel", endPointer);
view.addEventListener("wheel", (e) => {
  e.preventDefault();
  const r = view.getBoundingClientRect();
  setZoom(zoom * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
}, { passive: false });
view.addEventListener("dblclick", (e) => { if (tool === "measure" && draft.length) { e.preventDefault(); finishDraft(); } });

function activeCond() { return project.conditions.find((c) => c.id === project.activeId); }

function click(e, target) {
  if (!doc) return;
  const p = toPage(e);
  if (tool === "select") {
    const el = target.closest?.("[data-mid]");
    selectedId = el ? el.dataset.mid : null;
    if (el) {
      const m = project.measurements.find((x) => x.id === selectedId);
      if (m && m.conditionId !== project.activeId) { project.activeId = m.conditionId; renderConditions(); }
    }
    renderOverlay();
    return;
  }
  if (tool === "calibrate") {
    calibPts.push(p);
    if (calibPts.length === 2) { $("#tk-calib").hidden = false; $("#tk-calib-len").focus(); status("Type the real length between the two points, like 12'6\" or 25."); }
    else status("Click the second point.");
    renderOverlay();
    return;
  }
  const c = activeCond();
  if (!c) { status("Add a condition first."); return; }
  if (c.type === "count") {
    mutate(() => project.measurements.push({ id: uid(), conditionId: c.id, page: pageIndex, kind: "count", points: [p] }));
    return;
  }
  // Ignore the second click of a double-click landing on the same spot.
  const last = draft[draft.length - 1];
  if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) * zoom < 3) return;
  draft.push(p);
  status(c.type === "linear" ? "Click to add points. Double-click or Enter to finish, Esc to cancel, Backspace to remove the last point." : "Click the corners. Double-click or Enter to close the area.");
  renderOverlay();
}
function finishDraft() {
  const c = activeCond();
  if (!c) return;
  const need = c.type === "area" ? 3 : 2;
  if (draft.length < need) { status(`Need at least ${need} points.`); return; }
  const pts = draft; draft = []; hover = null;
  mutate(() => project.measurements.push({ id: uid(), conditionId: c.id, page: pageIndex, kind: c.type === "area" ? "poly" : "line", points: pts }));
  const q = measureQuantity(project.measurements.at(-1), project.scales[pageIndex]?.feetPerUnit);
  status(project.scales[pageIndex] ? `${c.name}: added ${fmt(q, 1)} ${c.type === "area" ? "SF" : "LF"}.` : "Added, but this page has no scale yet, so it counts as 0 until you set one.");
}

function setTool(t) {
  tool = t; draft = []; hover = null; calibPts = []; $("#tk-calib").hidden = true;
  document.querySelectorAll(".tk-tool").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tool === t)));
  view.classList.toggle("drawing", t !== "select");
  if (t === "calibrate") status("Click two points a known distance apart (a dimension string works well).");
  if (t === "measure") { const c = activeCond(); status(c ? `Drawing ${c.name} (${c.type}).` : "Add a condition first."); }
  renderOverlay();
}
document.querySelectorAll(".tk-tool").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool)));

/* ---------- Scale ---------- */
const scaleSel = $("#tk-scale");
function renderScale() {
  const s = project.scales[pageIndex];
  scaleSel.innerHTML = `<option value="">Not set</option>` +
    (s && s.preset === "custom" ? `<option value="custom">${esc(s.label)}</option>` : "") +
    SCALE_PRESETS.map((p) => `<option value="${p.id}">${esc(p.label)}</option>`).join("");
  scaleSel.value = s ? s.preset : "";
}
scaleSel.addEventListener("change", () => {
  const p = SCALE_PRESETS.find((x) => x.id === scaleSel.value);
  mutate(() => {
    if (!p) delete project.scales[pageIndex];
    else project.scales[pageIndex] = { preset: p.id, label: p.label, feetPerUnit: feetPerUnitFromPreset(p.inPerFt, unitsPerInch()) };
  });
  status(p ? `Page ${pageIndex + 1} scale set to ${p.label}. Tip: check it against a known dimension.` : "Scale cleared for this page.");
});
$("#tk-dpi").addEventListener("change", () => {
  const s = project.scales[pageIndex], p = s && SCALE_PRESETS.find((x) => x.id === s.preset);
  if (p) mutate(() => { s.feetPerUnit = feetPerUnitFromPreset(p.inPerFt, unitsPerInch()); });
});
function applyCalibration() {
  const ft = parseFeetInches($("#tk-calib-len").value);
  const fpu = feetPerUnitFromCalibration(calibPts[0], calibPts[1], ft);
  if (!(fpu > 0)) { status("That length didn't read right. Try 12'6\" or 12.5."); return; }
  mutate(() => { project.scales[pageIndex] = { preset: "custom", label: `Calibrated (${formatFeetInches(ft)})`, feetPerUnit: fpu }; });
  $("#tk-calib-len").value = "";
  setTool("select");
  status(`Page ${pageIndex + 1} calibrated to ${formatFeetInches(ft)}.`);
}
$("#tk-calib-ok").addEventListener("click", applyCalibration);
$("#tk-calib-len").addEventListener("keydown", (e) => { if (e.key === "Enter") applyCalibration(); e.stopPropagation(); });
$("#tk-calib-cancel").addEventListener("click", () => setTool("select"));

/* ---------- Overlay drawing ---------- */
function renderOverlay() {
  const k = 1 / zoom, sw = 2.5 * k, fs = 12 * k;
  const fpu = project.scales[pageIndex]?.feetPerUnit;
  const byId = Object.fromEntries(project.conditions.map((c) => [c.id, c]));
  let out = "";
  for (const m of project.measurements) {
    if (m.page !== pageIndex) continue;
    const c = byId[m.conditionId]; if (!c) continue;
    const sel = m.id === selectedId ? " sel" : "";
    const pts = m.points.map((p) => p.join(",")).join(" ");
    if (m.kind === "count") {
      const [x, y] = m.points[0];
      out += `<g class="m${sel}" data-mid="${m.id}"><circle cx="${x}" cy="${y}" r="${7 * k}" fill="${c.color}" fill-opacity="0.75" stroke="#fff" stroke-width="${1.5 * k}"/></g>`;
    } else {
      const q = measureQuantity(m, fpu);
      const label = fpu ? (m.kind === "poly" ? `${fmt(q, 0)} SF` : `${fmt(q, 1)} LF`) : "no scale";
      const [lx, ly] = m.kind === "poly" ? centroid(m.points) : m.points[Math.floor((m.points.length - 1) / 2)];
      out += m.kind === "poly"
        ? `<g class="m${sel}" data-mid="${m.id}"><polygon points="${pts}" fill="${c.color}" fill-opacity="0.25" stroke="${c.color}" stroke-width="${sw}"/>`
        : `<g class="m${sel}" data-mid="${m.id}"><polyline points="${pts}" fill="none" stroke="${c.color}" stroke-width="${sw * 1.6}" stroke-linejoin="round" stroke-linecap="round" stroke-opacity="0.85"/>`;
      out += `<text x="${lx}" y="${ly}" font-size="${fs}" fill="#111" stroke="#fff" stroke-width="${3 * k}" paint-order="stroke" text-anchor="middle">${label}</text></g>`;
    }
    if (sel) m.points.forEach((p, i) => { out += `<rect class="handle" data-id="${m.id}" data-i="${i}" x="${p[0] - 5 * k}" y="${p[1] - 5 * k}" width="${10 * k}" height="${10 * k}" fill="#fff" stroke="#111" stroke-width="${1.2 * k}"/>`; });
  }
  const c = activeCond();
  if (draft.length && c) {
    const pts = [...draft, ...(hover ? [hover] : [])].map((p) => p.join(",")).join(" ");
    out += c.type === "area"
      ? `<polygon points="${pts}" fill="${c.color}" fill-opacity="0.15" stroke="${c.color}" stroke-dasharray="${6 * k}" stroke-width="${sw}"/>`
      : `<polyline points="${pts}" fill="none" stroke="${c.color}" stroke-dasharray="${6 * k}" stroke-width="${sw * 1.6}"/>`;
    if (fpu) {
      const live = measureQuantity({ kind: c.type === "area" ? "poly" : "line", points: [...draft, ...(hover ? [hover] : [])] }, fpu);
      const p = hover || draft.at(-1);
      out += `<text x="${p[0] + 10 * k}" y="${p[1] - 10 * k}" font-size="${fs}" fill="#111" stroke="#fff" stroke-width="${3 * k}" paint-order="stroke">${c.type === "area" ? fmt(live, 0) + " SF" : formatFeetInches(live)}</text>`;
    }
  }
  if (calibPts.length) {
    const pts = [...calibPts, ...(calibPts.length === 1 && hover ? [hover] : [])];
    out += `<polyline points="${pts.map((p) => p.join(",")).join(" ")}" fill="none" stroke="#e03131" stroke-width="${sw}"/>`;
    pts.forEach((p) => { out += `<circle cx="${p[0]}" cy="${p[1]}" r="${4 * k}" fill="#e03131"/>`; });
  }
  svg.innerHTML = out;
}
function centroid(pts) {
  const n = pts.length;
  return [pts.reduce((s, p) => s + p[0], 0) / n, pts.reduce((s, p) => s + p[1], 0) / n];
}

/* ---------- Conditions panel ---------- */
function renderConditions() {
  const tk = computeTakeoff(project);
  $("#tk-conds").innerHTML = tk.rows.map((r) => {
    const c = r.condition;
    const q = c.type === "linear" ? `${fmt(r.lf, 1)} LF` : c.type === "area" ? `${fmt(r.sf, 0)} SF` : `${r.ea} EA`;
    return `<li data-cid="${c.id}" aria-current="${c.id === project.activeId}"><span class="tk-swatch" style="background:${esc(c.color)}"></span>${esc(c.name)}<span class="tk-q">${q}</span></li>`;
  }).join("");
  const c = activeCond();
  if (!c) { $("#tk-edit").innerHTML = ""; return; }
  const opt = (vals, cur) => vals.map((v) => `<option ${String(v) === String(cur) ? "selected" : ""}>${esc(v)}</option>`).join("");
  const drywall = c.type !== "count";
  const drawn = project.measurements.some((m) => m.conditionId === c.id);
  const typedQty = !drawn && (c.type === "linear" || c.type === "area");
  $("#tk-edit").innerHTML = `
    <label for="ce-name">Name</label><input id="ce-name" data-f="name" value="${esc(c.name)}">
    <label for="ce-color">Color</label><input id="ce-color" data-f="color" type="color" value="${esc(c.color)}">
    <label for="ce-type">Type</label><select id="ce-type" data-f="type">${["linear", "area", "count"].map((t) => `<option value="${t}" ${t === c.type ? "selected" : ""}>${t}</option>`).join("")}</select>
    ${typedQty ? `<label for="ce-qty">${c.type === "linear" ? "Length (ft)" : "Area (sq ft)"}</label><input id="ce-qty" data-f="manualQty" type="number" min="0" step="0.1" value="${c.manualQty ?? ""}">` : ""}
    ${c.type === "linear" ? `<label for="ce-h">Wall height (ft)</label><input id="ce-h" data-f="height" type="number" step="0.5" min="0" value="${c.height}">
    <label for="ce-sides">Sides</label><select id="ce-sides" data-f="sides">${opt([1, 2], c.sides)}</select>` : ""}
    ${Number(c.deductSqFt) > 0 ? `<label for="ce-deduct">Openings deducted (sq ft)</label><input id="ce-deduct" data-f="deductSqFt" type="number" min="0" step="0.1" value="${c.deductSqFt}">` : ""}
    ${drywall ? `<label for="ce-layers">Layers</label><select id="ce-layers" data-f="layers">${opt([1, 2, 3], c.layers)}</select>
    <label for="ce-board">Board</label><select id="ce-board" data-f="boardSize">${opt(Object.keys(BOARD_SIZES), c.boardSize)}</select>
    <label for="ce-btype">Board type</label><select id="ce-btype" data-f="boardType">${opt(BOARD_TYPES, c.boardType)}</select>
    <label for="ce-waste">Waste %</label><input id="ce-waste" data-f="waste" type="number" min="0" max="100" step="1" value="${c.waste}">` : ""}
    <label for="ce-cost">Unit cost $</label><input id="ce-cost" data-f="unitCost" type="number" min="0" step="0.01" value="${c.unitCost || ""}" placeholder="optional">
    <label for="ce-cu">Cost per</label><select id="ce-cu" data-f="costUnit">${(drywall ? ["sheet", "SF", "LF"] : ["EA"]).map((u) => `<option ${u === c.costUnit ? "selected" : ""}>${u}</option>`).join("")}</select>
    <button type="button" class="tk-btn full" id="ce-del">Delete condition</button>`;
}
$("#tk-conds").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-cid]");
  if (!li) return;
  project.activeId = li.dataset.cid; draft = []; save(); renderConditions(); renderOverlay();
  if (tool === "select") setTool("measure");
});
document.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => {
  const type = b.dataset.add;
  const n = project.conditions.filter((c) => c.type === type).length + 1;
  const c = defaultCondition(type, project.conditions.length + 1);
  c.name = type === "linear" ? `Wall ${n}` : type === "area" ? `Ceiling ${n}` : `Count ${n}`;
  mutate(() => { project.conditions.push(c); project.activeId = c.id; });
  $("#ce-name")?.select();
}));
$("#tk-edit").addEventListener("change", (e) => {
  const f = e.target.dataset.f, c = activeCond();
  if (!f || !c) return;
  let v = e.target.value;
  if (["height", "sides", "layers", "waste", "unitCost", "manualQty", "deductSqFt"].includes(f)) v = Number(v) || 0;
  mutate(() => {
    c[f] = v;
    if (f === "type") {
      if (project.measurements.some((m) => m.conditionId === c.id)) { c.type = JSON.parse(undoStack.at(-1)).conditions.find((x) => x.id === c.id).type; status("This condition already has measurements, so its type can't change. Make a new one."); return; }
      c.costUnit = v === "count" ? "EA" : "sheet";
      if (v === "linear") c.sides = 2;
    }
  });
});
$("#tk-edit").addEventListener("click", (e) => {
  if (e.target.id !== "ce-del") return;
  const c = activeCond();
  const n = project.measurements.filter((m) => m.conditionId === c.id).length;
  if (n && !confirm(`Delete "${c.name}" and its ${n} measurement${n > 1 ? "s" : ""}?`)) return;
  mutate(() => {
    project.conditions = project.conditions.filter((x) => x.id !== c.id);
    project.measurements = project.measurements.filter((m) => m.conditionId !== c.id);
    project.activeId = project.conditions[0]?.id || null;
  });
});

/* ---------- Totals ---------- */
function renderTotals() {
  const tk = computeTakeoff(project), t = tk.totals;
  const rows = tk.rows.map((r) => {
    const c = r.condition, d = c.type !== "count";
    return `<tr><td><span class="tk-swatch" style="display:inline-block;vertical-align:-2px;background:${esc(c.color)}"></span> ${esc(c.name)}${r.unscaled ? ` <span class="tk-warn" title="Some measurements are on pages with no scale">(${r.unscaled} unscaled)</span>` : ""}</td>
      <td>${d ? `${c.boardSize} ${esc(c.boardType)}${c.layers > 1 ? ` ×${c.layers}` : ""}` : "-"}</td>
      <td>${r.lf ? fmt(r.lf, 1) : "-"}</td><td>${r.sf ? fmt(r.sf, 0) : "-"}</td><td>${r.ea || "-"}</td>
      <td>${d ? fmt(r.sheets) : "-"}</td><td>${d ? fmt(r.mudGal, 1) : "-"}</td><td>${d ? fmt(r.tapeFt) : "-"}</td><td>${d ? fmt(r.screws) : "-"}</td><td>${r.cost ? money(r.cost) : "-"}</td></tr>`;
  }).join("");
  $("#tk-table").innerHTML = `<thead><tr><th>Condition</th><th>Board</th><th>LF</th><th>SF (face)</th><th>EA</th><th>Sheets</th><th>Mud gal</th><th>Tape ft</th><th>Screws</th><th>Cost</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td>Total</td><td></td><td>${fmt(t.lf, 1)}</td><td>${fmt(t.sf, 0)}</td><td>${t.ea}</td><td>${fmt(t.sheets)}</td><td>${fmt(t.mudGal, 1)}</td><td>${fmt(t.tapeFt)}</td><td>${fmt(t.screws)}</td><td>${money(t.cost)}</td></tr></tfoot>`;
  const bySheet = {};
  for (const r of tk.rows) if (r.sheets) { const k = `${r.condition.boardSize} ${r.condition.boardType}`; bySheet[k] = (bySheet[k] || 0) + r.sheets; }
  const f = project.factors;
  $("#tk-summary").innerHTML = [
    ...Object.entries(bySheet).map(([k, v]) => `<span>${esc(k)}: <b>${fmt(v)}</b> sheets</span>`),
    `<span>Mud: <b>${t.mudBoxes}</b> boxes (${f.mudBoxGal} gal) or <b>${t.mudBuckets}</b> buckets (${f.mudBucketGal} gal)</span>`,
    `<span>Tape: <b>${t.tapeRolls}</b> rolls (${f.tapeRollFt} ft)</span>`,
    `<span>Screws: <b>${t.screwLbs}</b> lb, <b>${t.screwBoxes}</b> box${t.screwBoxes === 1 ? "" : "es"} (${f.screwLbsPerBox} lb)</span>`,
    `<span>Total cost: <b>${money(t.totalCost)}</b></span>`,
  ].join("");
}
const FACTOR_FIELDS = [
  ["factors", "mudGalPerSqft", "Mud gal per SF"], ["factors", "mudBoxGal", "Gal per mud box"], ["factors", "mudBucketGal", "Gal per bucket"],
  ["factors", "tapeFtPerSqft", "Tape ft per SF"], ["factors", "tapeRollFt", "Ft per tape roll"], ["factors", "screwsPerSqft", "Screws per SF"],
  ["factors", "screwsPerLb", "Screws per lb"], ["factors", "screwLbsPerBox", "Lb per screw box"],
  ["prices", "mudBox", "Price per mud box $"], ["prices", "tapeRoll", "Price per tape roll $"], ["prices", "screwLb", "Price per lb screws $"],
];
function renderFactors() {
  $("#tk-factors").innerHTML = FACTOR_FIELDS.map(([g, k, l]) => `<label>${l}<input type="number" min="0" step="any" data-g="${g}" data-k="${k}" value="${project[g][k] ?? ""}"></label>`).join("") +
    `<button type="button" class="tk-btn" id="tk-reset-f">Reset factors</button>`;
}
$("#tk-factors").addEventListener("change", (e) => {
  const { g, k } = e.target.dataset;
  if (!g) return;
  const v = Number(e.target.value);
  project[g][k] = Number.isFinite(v) && v >= 0 ? v : 0;
  if (g === "factors" && !(project[g][k] > 0) && !["mudGalPerSqft", "tapeFtPerSqft", "screwsPerSqft"].includes(k)) project[g][k] = DEFAULT_FACTORS[k];
  save(); renderTotals(); renderFactors();
});
$("#tk-factors").addEventListener("click", (e) => { if (e.target.id === "tk-reset-f") { project.factors = { ...DEFAULT_FACTORS }; save(); renderFactors(); renderTotals(); } });

/* ---------- Export / import ---------- */
function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const baseName = () => (project.planName || "takeoff").replace(/\.[^.]+$/, "");
$("#tk-csv").addEventListener("click", () => download(`${baseName()}-totals.csv`, totalsCsv(computeTakeoff(project)), "text/csv"));
$("#tk-print").addEventListener("click", () => window.print());
$("#tk-takeoff").addEventListener("click", () => {
  const file = takeoffFileFromRows({
    name: baseName(),
    prices: project.prices,
    factors: project.factors,
  }, computeTakeoff(project));
  download(`${baseName()}.drywall-takeoff.json`, JSON.stringify(file, null, 2), "application/json");
});
$("#tk-floor").addEventListener("click", () => $("#suite-file").click());
function noteBoth(text, isError) {
  status(text);
  const note = document.querySelector("#quick-note");
  if (!note) return;
  note.textContent = text || "";
  note.hidden = !text;
  note.classList.toggle("warn", Boolean(isError));
}
document.addEventListener("drywall-show-tab", (event) => showTab(event.detail));
document.addEventListener("drywall-status", (event) => noteBoth(event.detail, true));
document.addEventListener("drywall-import-walls", (event) => {
  const model = event.detail;
  const drafts = conditionsFromModel(model);
  if (!drafts.length) {
    noteBoth(model.message || "Nothing to measure in that file.", true);
    return;
  }
  const dirty = project.measurements.length > 0 || project.conditions.some((c) => Number(c.manualQty) > 0);
  if (dirty && !confirm("Replace the current conditions with this import?")) {
    status("Import cancelled.");
    return;
  }
  mutate(() => {
    project.conditions = drafts.map((draft, i) => ({ ...defaultCondition(draft.type, i + 1), ...draft }));
    project.activeId = project.conditions[0].id;
    project.measurements = [];
    if (model.factors) project.factors = { ...DEFAULT_FACTORS, ...model.factors };
    if (model.prices) {
      if (model.prices.mudBox != null) project.prices.mudBox = model.prices.mudBox;
      if (model.prices.tapeRoll != null) project.prices.tapeRoll = model.prices.tapeRoll;
      const screw = model.prices.screwLb ?? model.prices.screwsPound;
      if (screw != null) project.prices.screwLb = screw;
    }
  });
  renderFactors();
  showTab("takeoff");
  noteBoth(model.message, false);
});
$("#tk-json").addEventListener("click", () => download(`${baseName()}-project.json`, JSON.stringify(project, null, 2), "application/json"));
$("#tk-import").addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  try {
    const p = JSON.parse(await f.text());
    if (!Array.isArray(p.conditions) || !Array.isArray(p.measurements)) throw new Error("not a takeoff project file");
    mutate(() => { project = normalize(p); });
    status(`Imported. ${p.planName ? `Open ${p.planName} to see the measurements on the plan.` : ""}`);
    renderFactors();
  } catch (err) { status("Couldn't import: " + err.message); }
});
$("#tk-new").addEventListener("click", () => {
  if (!confirm("Start a new project? This clears conditions and measurements (export first if you want to keep them).")) return;
  mutate(() => { project = newProject(); });
  renderFactors();
});

/* ---------- Toolbar + keys ---------- */
$("#tk-file").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) openFile(f); });
$("#tk-prev").addEventListener("click", () => showPage(pageIndex - 1));
$("#tk-next").addEventListener("click", () => showPage(pageIndex + 1));
$("#tk-zoomin").addEventListener("click", () => setZoom(zoom * 1.25));
$("#tk-zoomout").addEventListener("click", () => setZoom(zoom / 1.25));
$("#tk-fit").addEventListener("click", fit);
$("#tk-undo").addEventListener("click", undo);
$("#tk-redo").addEventListener("click", redo);
function deleteSelected() {
  if (!selectedId) return;
  const id = selectedId; selectedId = null;
  mutate(() => { project.measurements = project.measurements.filter((m) => m.id !== id); });
}
$("#tk-delete").addEventListener("click", deleteSelected);
document.addEventListener("keydown", (e) => {
  if ($("#tab-takeoff").hidden || e.target.matches("input, select, textarea")) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
  else if (e.key === "Enter" && draft.length) finishDraft();
  else if (e.key === "Escape") { draft = []; hover = null; calibPts = []; selectedId = null; $("#tk-calib").hidden = true; renderOverlay(); }
  else if (e.key === "Backspace" && draft.length) { e.preventDefault(); draft.pop(); renderOverlay(); }
  else if ((e.key === "Delete" || e.key === "Backspace") && selectedId) { e.preventDefault(); deleteSelected(); }
  else if (e.key === "v" || e.key === "V") setTool("select");
  else if (e.key === "d" || e.key === "D") setTool("measure");
  else if (e.key === "PageDown") showPage(pageIndex + 1);
  else if (e.key === "PageUp") showPage(pageIndex - 1);
});
window.addEventListener("resize", () => { if (!fitted) return; });

function renderAll() {
  $("#tk-pageinfo").textContent = doc ? `Page ${pageIndex + 1} / ${pageCount}` : "No plan";
  $("#tk-prev").disabled = !doc || pageIndex === 0;
  $("#tk-next").disabled = !doc || pageIndex >= pageCount - 1;
  $("#tk-undo").disabled = !undoStack.length;
  $("#tk-redo").disabled = !redoStack.length;
  renderScale();
  renderConditions();
  renderOverlay();
  renderTotals();
}

/* ---------- Boot ---------- */
let startTab = "takeoff";
try { startTab = localStorage.getItem(TAB_KEY) || "takeoff"; } catch {}
showTab(startTab === "quick" ? "quick" : "takeoff");
renderFactors();
renderAll();
readPlan().then((rec) => {
  if (rec?.blob) openFile(new File([rec.blob], rec.name, { type: rec.type }), false);
});
// For quick checks in dev tools.
window.__takeoff = { get project() { return project; }, openFile, setTool, showPage };
