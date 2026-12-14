import {
  SCALE_PRESETS, BOARD_SIZES, BOARD_TYPES, DEFAULT_FACTORS,
  feetPerUnitFromPreset, feetPerUnitFromCalibration, parseFeetInches, formatFeetInches,
  measureQuantity, defaultCondition, computeTakeoff, totalsCsv, feetPerUnitFor,
} from "./takeoff-calc.js";
import { conditionsFromModel, takeoffFileFromRows } from "./interchange.js";
import {
  PLAN_STORE_KEY, planFileKey, formatBytes, wallTotals, storedFileRecord, readPlanStore,
} from "./plan-pdf.js";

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
  if (name === "takeoff") {
    thumbPlanKey = null;
    if (pageSize.w && !fitted) fit();
    syncThumbs();
  }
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
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(KEY, JSON.stringify(project)); }
    catch (e) { status("Couldn't autosave: " + e.message); }
    try { persistPlanStore(); }
    catch (e) { status("Couldn't save measurements in this browser: " + e.message); }
  }, 150);
}

function persistPlanStore() {
  const store = readPlanStore(localStorage.getItem(PLAN_STORE_KEY));
  for (const plan of plans) {
    const pages = {};
    for (let page = 0; page < plan.pageCount; page++) {
      const scale = project.scales[`${plan.key}#${page}`];
      const runs = project.measurements.filter((m) => m.fileKey === plan.key && Number(m.page) === page && m.kind === "line" && (m.tag === "exterior" || m.tag === "interior"));
      if (!scale && !runs.length) continue;
      pages[page] = {
        feetPerUnit: scale?.feetPerUnit || null,
        preset: scale?.preset || "",
        label: scale?.label || "",
        runs: runs.map((m) => ({ tag: m.tag, points: m.points })),
      };
    }
    if (Object.keys(pages).length) store.files[plan.key] = storedFileRecord({ name: plan.name, size: plan.size, pages });
    else delete store.files[plan.key];
  }
  localStorage.setItem(PLAN_STORE_KEY, JSON.stringify(store));
}

function forgetStoredFile(key) {
  const store = readPlanStore(localStorage.getItem(PLAN_STORE_KEY));
  delete store.files[key];
  localStorage.setItem(PLAN_STORE_KEY, JSON.stringify(store));
}

/* ---------- Viewer ---------- */
const view = $("#tk-view"), stage = $("#tk-stage"), canvas = $("#tk-canvas"), svg = $("#tk-svg");
let plans = [];
let flat = [];
let cursor = 0;
let pageSize = { w: 0, h: 0 };
let zoom = 1, tx = 0, ty = 0, fitted = false, activeRender = null, renderTimer = null, viewGen = 0;
let tool = "select", draft = [], hover = null, selectedId = null, calibPts = [];
let wallTag = "exterior";
let thumbObserver = null;
let thumbPlanKey = null;
const thumbTasks = new WeakMap();
let pdfjsPromise = null;
const pdfQueue = new WeakMap();

function withPdf(pdf, fn) {
  const prev = pdfQueue.get(pdf) || Promise.resolve();
  const run = prev.then(fn, fn);
  pdfQueue.set(pdf, run.then(() => {}, () => {}));
  return run;
}

function status(msg) { $("#tk-status").textContent = msg; }
function current() { return flat[cursor] || null; }
function unitsPerInch() { return current()?.plan.kind === "image" ? Math.max(1, Number($("#tk-dpi").value) || 150) : 72; }
function rebuildFlat() {
  flat = [];
  for (const plan of plans) {
    for (let page = 0; page < plan.pageCount; page++) flat.push({ plan, page });
  }
  if (cursor > flat.length - 1) cursor = Math.max(0, flat.length - 1);
}
function releaseCanvas(target) {
  if (!target) return;
  target.width = 0;
  target.height = 0;
}
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import("./vendor/pdfjs/pdf.min.mjs").then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
      return pdfjs;
    });
  }
  return pdfjsPromise;
}
function isPlanFile(file) {
  if (!file) return false;
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name)
    || file.type.startsWith("image/") || /\.(png|jpe?g|gif|webp)$/i.test(file.name);
}
function wallHeight() {
  const n = Number($("#tk-wall-h")?.value);
  return Number.isFinite(n) && n > 0 ? n : 8;
}
function ensureWallCondition(tag) {
  const which = tag === "interior" ? "interior" : "exterior";
  const name = which === "interior" ? "Interior walls" : "Exterior walls";
  let c = project.conditions.find((x) => x.wallTag === which)
    || project.conditions.find((x) => x.type === "linear" && x.name === name);
  let created = false;
  if (!c) {
    c = defaultCondition("linear", project.conditions.length + 1);
    project.conditions.push(c);
    created = true;
  }
  Object.assign(c, { name, sides: which === "interior" ? 2 : 1, wallTag: which });
  if (created) c.color = which === "interior" ? "#1971c2" : "#8a3b1c";
  c.height = wallHeight();
  return c;
}
function adoptLegacy(plan) {
  if (project.planName && project.planName !== plan.name) return;
  for (const m of project.measurements) {
    if (m.fileKey) continue;
    m.fileKey = plan.key;
    const cond = project.conditions.find((c) => c.id === m.conditionId);
    if (!m.tag && (cond?.wallTag === "exterior" || cond?.wallTag === "interior")) m.tag = cond.wallTag;
  }
  for (const [key, value] of Object.entries(project.scales)) {
    if (/^\d+$/.test(key) && !project.scales[`${plan.key}#${key}`]) project.scales[`${plan.key}#${key}`] = value;
  }
}
function restorePlan(plan) {
  if (project.measurements.some((m) => m.fileKey === plan.key)) return;
  const rec = readPlanStore(localStorage.getItem(PLAN_STORE_KEY)).files[plan.key];
  if (!rec) return;
  for (const [page, info] of Object.entries(rec.pages || {})) {
    const pageNum = Number(page);
    if (!Number.isInteger(pageNum) || pageNum < 0 || pageNum >= plan.pageCount) continue;
    if (info.feetPerUnit > 0) {
      project.scales[`${plan.key}#${pageNum}`] = {
        preset: info.preset || "custom",
        label: info.label || "Saved scale",
        feetPerUnit: info.feetPerUnit,
      };
    }
    for (const run of info.runs || []) {
      const tag = run.tag === "interior" ? "interior" : "exterior";
      const c = ensureWallCondition(tag);
      project.measurements.push({
        id: uid(), conditionId: c.id, page: pageNum, fileKey: plan.key, kind: "line", tag, points: run.points,
      });
    }
  }
}

async function addPlans(fileList) {
  const incoming = [...fileList];
  const files = incoming.filter(isPlanFile);
  if (!files.length) {
    if (incoming.length) status("Drop PDF plans. Those files weren't PDFs or images.");
    return;
  }
  const wasEmpty = plans.length === 0;
  let added = 0;
  const failed = [];
  for (const file of files) {
    const key = planFileKey(file.name, file.size);
    const existing = plans.find((p) => p.key === key);
    if (existing) {
      if (files.length === 1) {
        const index = flat.findIndex((s) => s.plan === existing);
        if (index >= 0) await showPage(index);
      }
      continue;
    }
    try {
      status(`Reading ${file.name} (${formatBytes(file.size)})…`);
      const plan = { key, name: file.name, size: file.size, pageCount: 0, kind: "pdf", pdf: null, img: null, url: "" };
      if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
        const pdfjs = await loadPdfjs();
        const data = new Uint8Array(await file.arrayBuffer());
        const pdf = await pdfjs.getDocument({
          data,
          disableAutoFetch: true,
          disableStream: true,
          isEvalSupported: false,
          useSystemFonts: true,
          useWorkerFetch: false,
        }).promise;
        plan.pdf = pdf;
        plan.pageCount = pdf.numPages;
      } else {
        const url = URL.createObjectURL(file);
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error("Couldn't read that image")); img.src = url; });
        plan.kind = "image";
        plan.img = img;
        plan.url = url;
        plan.pageCount = 1;
      }
      plans.push(plan);
      rebuildFlat();
      adoptLegacy(plan);
      restorePlan(plan);
      added += 1;
      if (wasEmpty && added === 1) await showPage(flat.findIndex((s) => s.plan === plan));
    } catch (err) {
      console.warn(err);
      failed.push(err?.name === "PasswordException" ? `${file.name} (password)` : file.name);
    }
  }
  save();
  renderAll();
  if (added) {
    const noun = added === 1 ? "plan" : "plans";
    const skip = failed.length ? ` Skipped ${failed.join(", ")}.` : "";
    status(`Added ${added} ${noun}.${skip} Set the scale, pick Exterior or Interior, then draw. The files stay on this device.`);
  } else if (failed.length) {
    status(`Couldn't open ${failed.join(", ")}.`);
  } else {
    status("Those plans are already open.");
  }
}
function openFile(file) { return addPlans([file]); }

async function showPage(i) {
  if (!flat.length) return;
  const gen = ++viewGen;
  cursor = Math.max(0, Math.min(flat.length - 1, i));
  const slot = current();
  if (activeRender) { try { activeRender.cancel(); } catch {} activeRender = null; }
  releaseCanvas(canvas);
  draft = []; selectedId = null; calibPts = [];
  $("#tk-calib").hidden = true;
  project.planName = slot.plan.name;
  save();
  let w = 0, h = 0;
  if (slot.plan.kind === "pdf") {
    if (!slot.plan.sizes) slot.plan.sizes = [];
    if (!slot.plan.sizes[slot.page]) {
      await withPdf(slot.plan.pdf, async () => {
        const page = await slot.plan.pdf.getPage(slot.page + 1);
        const vp = page.getViewport({ scale: 1 });
        slot.plan.sizes[slot.page] = { w: vp.width, h: vp.height };
        try { page.cleanup(); } catch {}
      });
    }
    if (gen !== viewGen) return;
    w = slot.plan.sizes[slot.page].w;
    h = slot.plan.sizes[slot.page].h;
  } else {
    w = slot.plan.img.naturalWidth;
    h = slot.plan.img.naturalHeight;
  }
  if (gen !== viewGen) return;
  pageSize = { w, h };
  stage.style.width = w + "px";
  stage.style.height = h + "px";
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  $("#tk-dpi-wrap").hidden = slot.plan.kind !== "image";
  if (!$("#tab-takeoff").hidden) fit({ render: false }); else applyTransform();
  await renderMain(gen);
  if (gen !== viewGen) return;
  renderAll();
}

async function renderMain(gen = viewGen) {
  const slot = current();
  if (!slot || !pageSize.w || gen !== viewGen) return;
  if (activeRender) { try { activeRender.cancel(); } catch {} activeRender = null; }
  const dpr = window.devicePixelRatio || 1;
  let rs = Math.min(4, Math.max(0.5, zoom * dpr));
  const maxPx = 12e6;
  if (pageSize.w * pageSize.h * rs * rs > maxPx) rs = Math.sqrt(maxPx / (pageSize.w * pageSize.h));
  if (slot.plan.kind === "image") rs = Math.min(rs, 1);
  releaseCanvas(canvas);
  if (slot.plan.kind === "pdf") {
    await withPdf(slot.plan.pdf, async () => {
      if (gen !== viewGen) return;
      const page = await slot.plan.pdf.getPage(slot.page + 1);
      if (gen !== viewGen) { try { page.cleanup(); } catch {} return; }
      const vp = page.getViewport({ scale: rs });
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      const task = page.render({ canvasContext: canvas.getContext("2d"), viewport: vp });
      activeRender = task;
      try { await task.promise; }
      catch (err) { if (err?.name !== "RenderingCancelledException") console.warn(err); }
      finally {
        if (activeRender === task) activeRender = null;
        try { page.cleanup(); } catch {}
      }
    });
  } else {
    canvas.width = Math.max(1, Math.floor(pageSize.w * rs));
    canvas.height = Math.max(1, Math.floor(pageSize.h * rs));
    canvas.getContext("2d").drawImage(slot.plan.img, 0, 0, canvas.width, canvas.height);
  }
  if (gen !== viewGen) { releaseCanvas(canvas); return; }
  canvas.style.width = pageSize.w + "px";
  canvas.style.height = pageSize.h + "px";
}

function removePlan(plan) {
  if (!plan) return;
  const count = project.measurements.filter((m) => m.fileKey === plan.key).length;
  if (count && !confirm(`Remove ${plan.name}? Its ${count} ${count === 1 ? "measurement" : "measurements"} on this plan will be deleted.`)) return;
  if (plan.pdf) plan.pdf.destroy().catch(() => {});
  if (plan.url) URL.revokeObjectURL(plan.url);
  plans = plans.filter((p) => p !== plan);
  rebuildFlat();
  if (thumbPlanKey === plan.key) {
    releaseThumbs();
    thumbPlanKey = null;
    $("#tk-thumbs").replaceChildren();
  }
  forgetStoredFile(plan.key);
  const next = flat.length ? Math.min(cursor, flat.length - 1) : 0;
  mutate(() => {
    project.measurements = project.measurements.filter((m) => m.fileKey !== plan.key);
    for (const key of Object.keys(project.scales)) {
      if (String(key).startsWith(`${plan.key}#`)) delete project.scales[key];
    }
    if (!plans.length) project.planName = "";
  });
  if (flat.length) showPage(next);
  else {
    cursor = 0;
    pageSize = { w: 0, h: 0 };
    releaseCanvas(canvas);
    stage.style.width = "0px";
    stage.style.height = "0px";
    renderAll();
    status(`Removed ${plan.name}.`);
  }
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
  const gen = viewGen;
  renderTimer = setTimeout(() => renderMain(gen), 220);
}
function fit(options = {}) {
  if (!pageSize.w || !view.clientWidth) return;
  zoom = Math.min(view.clientWidth / pageSize.w, view.clientHeight / pageSize.h) * 0.96;
  tx = (view.clientWidth - pageSize.w * zoom) / 2;
  ty = (view.clientHeight - pageSize.h * zoom) / 2;
  fitted = true;
  applyTransform();
  renderOverlay();
  if (options.render === false) return;
  clearTimeout(renderTimer);
  const gen = viewGen;
  renderTimer = setTimeout(() => renderMain(gen), 50);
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
  const slot = current();
  if (!slot) return;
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
    mutate(() => project.measurements.push({ id: uid(), conditionId: c.id, page: slot.page, fileKey: slot.plan.key, kind: "count", points: [p] }));
    return;
  }
  // Ignore the second click of a double-click landing on the same spot.
  const last = draft[draft.length - 1];
  if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) * zoom < 3) {
    if (e.detail >= 2) finishDraft();
    return;
  }
  draft.push(p);
  if (e.detail >= 2 && draft.length >= (c.type === "area" ? 3 : 2)) { finishDraft(); return; }
  status(c.type === "linear" ? "Click to add points. Double-click or Enter to finish, Esc to cancel, Backspace to remove the last point." : "Click the corners. Double-click or Enter to close the area.");
  renderOverlay();
}
function finishDraft() {
  const c = activeCond();
  if (!c) return;
  const need = c.type === "area" ? 3 : 2;
  if (draft.length < need) { status(`Need at least ${need} points.`); return; }
  const slot = current();
  if (!slot) return;
  const pts = draft; draft = []; hover = null;
  const tag = c.wallTag === "exterior" || c.wallTag === "interior" ? c.wallTag : undefined;
  mutate(() => project.measurements.push({
    id: uid(), conditionId: c.id, page: slot.page, fileKey: slot.plan.key,
    kind: c.type === "area" ? "poly" : "line", points: pts, ...(tag ? { tag } : {}),
  }));
  const fpu = feetPerUnitFor(project.scales, project.measurements.at(-1));
  const q = measureQuantity(project.measurements.at(-1), fpu);
  status(fpu ? `${c.name}: added ${fmt(q, 1)} ${c.type === "area" ? "SF" : "LF"}.` : "Added, but this page has no scale yet, so it counts as 0 until you set one.");
}

function setTool(t) {
  tool = t; draft = []; hover = null; calibPts = []; $("#tk-calib").hidden = true;
  document.querySelectorAll(".tk-tool").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tool === t)));
  view.classList.toggle("drawing", t !== "select");
  if (t === "calibrate") status("Click two points a known distance apart (a dimension string works well).");
  if (t === "measure") {
    const c = activeCond();
    status(c ? `Drawing ${c.name}. Click to add points. Double-click or Enter to finish.` : "Add a condition first.");
  }
  renderOverlay();
}
document.querySelectorAll(".tk-tool").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool)));

/* ---------- Scale ---------- */
const scaleSel = $("#tk-scale");
function scaleKeyFor(slot) { return slot ? `${slot.plan.key}#${slot.page}` : ""; }
function currentScale() {
  const slot = current();
  return slot ? project.scales[scaleKeyFor(slot)] || null : null;
}
function renderScale() {
  const s = currentScale();
  scaleSel.innerHTML = `<option value="">Not set</option>` +
    (s && s.preset === "custom" ? `<option value="custom">${esc(s.label)}</option>` : "") +
    SCALE_PRESETS.map((p) => `<option value="${p.id}">${esc(p.label)}</option>`).join("");
  scaleSel.value = s ? s.preset : "";
}
scaleSel.addEventListener("change", () => {
  const slot = current();
  if (!slot) { status("Add a plan before setting the scale."); scaleSel.value = ""; return; }
  const p = SCALE_PRESETS.find((x) => x.id === scaleSel.value);
  const key = scaleKeyFor(slot);
  mutate(() => {
    if (!p) delete project.scales[key];
    else project.scales[key] = { preset: p.id, label: p.label, feetPerUnit: feetPerUnitFromPreset(p.inPerFt, unitsPerInch()) };
  });
  status(p ? `${slot.plan.name} page ${slot.page + 1} scale set to ${p.label}. Check it against a known dimension.` : "Scale cleared for this page.");
});
$("#tk-dpi").addEventListener("change", () => {
  const s = currentScale();
  const p = s && SCALE_PRESETS.find((x) => x.id === s.preset);
  if (p) mutate(() => { s.feetPerUnit = feetPerUnitFromPreset(p.inPerFt, unitsPerInch()); });
});
function applyCalibration() {
  const slot = current();
  if (!slot) return;
  const ft = parseFeetInches($("#tk-calib-len").value);
  const fpu = feetPerUnitFromCalibration(calibPts[0], calibPts[1], ft);
  if (!(fpu > 0)) { status("That length didn't read right. Try 12'6\" or 12.5."); return; }
  mutate(() => { project.scales[scaleKeyFor(slot)] = { preset: "custom", label: `Calibrated (${formatFeetInches(ft)})`, feetPerUnit: fpu }; });
  $("#tk-calib-len").value = "";
  setTool("select");
  status(`${slot.plan.name} page ${slot.page + 1} calibrated to ${formatFeetInches(ft)}.`);
}
$("#tk-calib-ok").addEventListener("click", applyCalibration);
$("#tk-calib-len").addEventListener("keydown", (e) => { if (e.key === "Enter") applyCalibration(); e.stopPropagation(); });
$("#tk-calib-cancel").addEventListener("click", () => setTool("select"));

/* ---------- Overlay drawing ---------- */
function onThisPage(m) {
  const slot = current();
  if (!slot || Number(m.page) !== slot.page) return false;
  if (m.fileKey) return m.fileKey === slot.plan.key;
  return plans[0] === slot.plan;
}
function renderOverlay() {
  const k = 1 / zoom, sw = 2.5 * k, fs = 12 * k;
  const fpu = currentScale()?.feetPerUnit;
  const byId = Object.fromEntries(project.conditions.map((c) => [c.id, c]));
  let out = "";
  for (const m of project.measurements) {
    if (!onThisPage(m)) continue;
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

/* ---------- Thumbnails (only the ones on screen keep a canvas) ---------- */
function releaseThumb(canvasEl) {
  if (!canvasEl) return;
  const task = thumbTasks.get(canvasEl);
  if (task) { try { task.cancel(); } catch {} thumbTasks.delete(canvasEl); }
  canvasEl.dataset.token = String((Number(canvasEl.dataset.token) || 0) + 1);
  releaseCanvas(canvasEl);
}
function releaseThumbs() {
  document.querySelectorAll("#tk-thumbs canvas").forEach(releaseThumb);
  if (thumbObserver) thumbObserver.disconnect();
}
async function renderThumb(plan, page, canvasEl) {
  if (!canvasEl || !plan) return;
  const token = (Number(canvasEl.dataset.token) || 0) + 1;
  canvasEl.dataset.token = String(token);
  const prev = thumbTasks.get(canvasEl);
  if (prev) { try { prev.cancel(); } catch {} thumbTasks.delete(canvasEl); }
  if (plan.kind !== "pdf") {
    const img = plan.img;
    if (!img) return;
    const scale = Math.min(80 / img.naturalWidth, 110 / img.naturalHeight);
    canvasEl.width = Math.max(1, Math.floor(img.naturalWidth * scale));
    canvasEl.height = Math.max(1, Math.floor(img.naturalHeight * scale));
    canvasEl.getContext("2d").drawImage(img, 0, 0, canvasEl.width, canvasEl.height);
    return;
  }
  await withPdf(plan.pdf, async () => {
    if (canvasEl.dataset.token !== String(token) || thumbPlanKey !== plan.key) return;
    const pdfPage = await plan.pdf.getPage(page + 1);
    if (canvasEl.dataset.token !== String(token) || thumbPlanKey !== plan.key) {
      try { pdfPage.cleanup(); } catch {}
      return;
    }
    const base = pdfPage.getViewport({ scale: 1 });
    let scale = 80 / base.width;
    if (base.height * scale > 110) scale = 110 / base.height;
    const vp = pdfPage.getViewport({ scale });
    canvasEl.width = Math.max(1, Math.floor(vp.width));
    canvasEl.height = Math.max(1, Math.floor(vp.height));
    const task = pdfPage.render({ canvasContext: canvasEl.getContext("2d"), viewport: vp });
    thumbTasks.set(canvasEl, task);
    try { await task.promise; }
    catch (err) { if (err?.name !== "RenderingCancelledException") console.warn(err); }
    finally {
      thumbTasks.delete(canvasEl);
      try { pdfPage.cleanup(); } catch {}
    }
  });
}
function observeThumbs() {
  if (thumbObserver) thumbObserver.disconnect();
  const root = $("#tk-thumbs");
  thumbObserver = new IntersectionObserver((entries) => {
    const slot = current();
    if (!slot) return;
    for (const entry of entries) {
      const canvasEl = entry.target.querySelector("canvas");
      const page = Number(entry.target.dataset.page);
      if (entry.isIntersecting) renderThumb(slot.plan, page, canvasEl);
      else releaseThumb(canvasEl);
    }
  }, { root, rootMargin: "120px", threshold: 0.01 });
  root.querySelectorAll(".tk-thumb").forEach((btn) => thumbObserver.observe(btn));
}
function syncThumbs() {
  const el = $("#tk-thumbs");
  const slot = current();
  if (!el) return;
  if (!slot) {
    releaseThumbs();
    el.replaceChildren();
    thumbPlanKey = null;
    return;
  }
  if (thumbPlanKey !== slot.plan.key) {
    releaseThumbs();
    el.replaceChildren();
    const frag = document.createDocumentFragment();
    for (let page = 0; page < slot.plan.pageCount; page++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tk-thumb";
      btn.dataset.page = String(page);
      btn.title = `Page ${page + 1}`;
      const thumb = document.createElement("canvas");
      thumb.width = 0;
      thumb.height = 0;
      const label = document.createElement("span");
      label.textContent = String(page + 1);
      btn.append(thumb, label);
      frag.append(btn);
    }
    el.append(frag);
    thumbPlanKey = slot.plan.key;
    observeThumbs();
  }
  el.querySelectorAll(".tk-thumb").forEach((btn) => {
    const on = Number(btn.dataset.page) === slot.page;
    btn.setAttribute("aria-current", on ? "true" : "false");
    if (on) btn.scrollIntoView({ inline: "nearest", block: "nearest" });
  });
}
function renderPlanList() {
  const el = $("#tk-plans");
  if (!el) return;
  const slot = current();
  el.hidden = plans.length === 0;
  el.innerHTML = plans.map((plan, i) => `
    <div class="tk-plan" ${slot && slot.plan === plan ? 'aria-current="true"' : ""}>
      <button type="button" class="tk-plan-open" data-open="${i}">
        <span class="tk-plan-name">${esc(plan.name)}</span>
        <span class="tk-plan-meta">${plan.pageCount} ${plan.pageCount === 1 ? "page" : "pages"} · ${formatBytes(plan.size)}</span>
      </button>
      <button type="button" class="tk-plan-x" data-remove="${i}" aria-label="Remove ${esc(plan.name)}">Remove</button>
    </div>`).join("");
  const empty = $("#tk-empty");
  if (empty) empty.hidden = plans.length > 0;
}
function collectRuns() {
  return project.measurements.filter((m) => m.kind === "line").map((m) => ({
    tag: m.tag || project.conditions.find((c) => c.id === m.conditionId)?.wallTag,
    points: m.points,
    feetPerUnit: feetPerUnitFor(project.scales, m),
  }));
}
function renderRunning() {
  const totals = wallTotals(collectRuns());
  const extra = totals.unscaled ? ` · ${totals.unscaled} unscaled` : "";
  $("#tk-running").textContent = `Exterior ${fmt(totals.exteriorFeet, 1)} ft · Interior ${fmt(totals.interiorFeet, 1)} ft${extra}`;
  const activeTag = activeCond()?.wallTag || "";
  document.querySelectorAll(".tk-wall").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.wall === activeTag));
  });
  return totals;
}

/* ---------- Toolbar + keys ---------- */
$("#tk-file").addEventListener("change", (e) => { const files = [...e.target.files]; e.target.value = ""; if (files.length) addPlans(files); });
$("#tk-plans").addEventListener("click", (e) => {
  const removeBtn = e.target.closest("[data-remove]");
  if (removeBtn) { removePlan(plans[Number(removeBtn.dataset.remove)]); return; }
  const openBtn = e.target.closest("[data-open]");
  if (!openBtn) return;
  const plan = plans[Number(openBtn.dataset.open)];
  const index = flat.findIndex((s) => s.plan === plan && s.page === 0);
  if (index >= 0) showPage(index);
});
$("#tk-thumbs").addEventListener("click", (e) => {
  const btn = e.target.closest(".tk-thumb");
  const slot = current();
  if (!btn || !slot) return;
  const index = flat.findIndex((s) => s.plan === slot.plan && s.page === Number(btn.dataset.page));
  if (index >= 0) showPage(index);
});
document.querySelectorAll("[data-wall]").forEach((btn) => {
  btn.addEventListener("click", () => {
    wallTag = btn.dataset.wall;
    mutate(() => { project.activeId = ensureWallCondition(wallTag).id; });
    setTool("measure");
  });
});
$("#tk-wall-h").addEventListener("change", () => {
  const h = wallHeight();
  if (!project.conditions.some((c) => c.wallTag)) return;
  mutate(() => { for (const c of project.conditions) if (c.wallTag) c.height = h; });
});
$("#tk-to-estimate").addEventListener("click", () => {
  const totals = wallTotals(collectRuns());
  if (!(totals.exteriorFeet > 0) && !(totals.interiorFeet > 0)) {
    status(totals.unscaled ? "Those runs have no scale yet. Set the scale, then add them to the estimate." : "Draw an exterior or interior wall first.");
    return;
  }
  document.dispatchEvent(new CustomEvent("drywall-apply-walls", {
    detail: {
      exteriorFeet: totals.exteriorFeet,
      interiorFeet: totals.interiorFeet,
      height: wallHeight(),
      unscaled: totals.unscaled,
    },
  }));
});
$("#tk-prev").addEventListener("click", () => showPage(cursor - 1));
$("#tk-next").addEventListener("click", () => showPage(cursor + 1));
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
  else if (e.key === "PageDown") showPage(cursor + 1);
  else if (e.key === "PageUp") showPage(cursor - 1);
});
window.addEventListener("resize", () => { if (fitted) fit(); });

let dragDepth = 0;
function hasFileDrag(e) { return [...(e.dataTransfer?.types || [])].includes("Files"); }
document.addEventListener("dragenter", (e) => {
  if (!hasFileDrag(e)) return;
  dragDepth += 1;
  $("#tab-takeoff").classList.add("tk-drag");
});
document.addEventListener("dragover", (e) => {
  if (!hasFileDrag(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
});
document.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $("#tab-takeoff").classList.remove("tk-drag");
});
document.addEventListener("drop", (e) => {
  if (!hasFileDrag(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $("#tab-takeoff").classList.remove("tk-drag");
  const files = [...e.dataTransfer.files];
  if (!files.length) return;
  if ($("#tab-takeoff").hidden) showTab("takeoff");
  addPlans(files);
});

function renderAll() {
  const slot = current();
  const filePos = slot ? plans.indexOf(slot.plan) + 1 : 0;
  $("#tk-pageinfo").textContent = slot
    ? `${slot.plan.name} · ${slot.page + 1} / ${slot.plan.pageCount} · file ${filePos} / ${plans.length}`
    : "No plan";
  $("#tk-prev").disabled = !slot || cursor === 0;
  $("#tk-next").disabled = !slot || cursor >= flat.length - 1;
  $("#tk-undo").disabled = !undoStack.length;
  $("#tk-redo").disabled = !redoStack.length;
  renderPlanList();
  syncThumbs();
  renderRunning();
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
try { indexedDB.deleteDatabase("drywall-estimator"); } catch {}
window.addEventListener("pagehide", () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(project));
    persistPlanStore();
  } catch {}
});
// For quick checks in dev tools.
window.__takeoff = { get project() { return project; }, openFile, addPlans, setTool, showPage };
