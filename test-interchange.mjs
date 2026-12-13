import assert from "node:assert/strict";
import {
  DOOR_SQFT,
  WINDOW_SQFT,
  estimate,
} from "./calc.js";
import {
  TAKEOFF_SCHEMA,
  TAKEOFF_VERSION,
  FLOOR_PLAN_SCHEMA,
  classifyWalls,
  rectangleSize,
  collinearOverlap,
  readInterchange,
  drywallTakeoffFile,
  takeoffFileFromRows,
  conditionsFromModel,
  materialsCsv,
  cleanNumber,
} from "./interchange.js";
import * as T from "./takeoff-calc.js";

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
let checks = 0;
function check(fn) {
  fn();
  checks += 1;
}

const rect = (id, name, x0, y0, x1, y1) => ({
  id,
  name,
  points: [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ],
});

check(() => assert.equal(cleanNumber(true, 4), 4));
check(() => assert.equal(cleanNumber(null, 4), 4));
check(() => assert.equal(cleanNumber("12.5", 0), 12.5));
check(() => assert.equal(cleanNumber("nope", 0), 0));
check(() => assert.equal(cleanNumber(-3, 0), -3));

check(() => {
  const size = rectangleSize(rect("a", "A", 0, 0, 12, 10).points);
  close(size.length, 12);
  close(size.width, 10);
  assert.equal(rectangleSize([{ x: 0, y: 0 }, { x: 4, y: 1 }, { x: 0, y: 3 }]), null);
});

check(() => close(collinearOverlap({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 4, y: 0 }, { x: 12, y: 0 }), 6));
check(() => assert.equal(collinearOverlap({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 1 }, { x: 10, y: 1 }), 0));

// One rectangle is all exterior. Two rooms that share a wall split exterior and interior.
check(() => {
  const one = classifyWalls([rect("a", "A", 0, 0, 10, 12)]);
  close(one.exteriorLF, 44);
  close(one.interiorLF, 0);
  const two = classifyWalls([
    rect("a", "A", 0, 0, 10, 10),
    rect("b", "B", 10, 0, 20, 10),
  ]);
  close(two.exteriorLF, 60);
  close(two.interiorLF, 10);
  close(two.uniqueLF, 70);
});

// The Home Design Planner sample house: 30 x 26, six rooms, shared walls counted once.
check(() => {
  const rooms = [
    rect("living", "Living", 0, 0, 18, 14),
    rect("kitchen", "Kitchen", 18, 0, 30, 14),
    rect("bed1", "Bedroom 1", 0, 14, 13, 26),
    rect("bath", "Bath", 13, 14, 21, 22),
    rect("hall", "Hall", 13, 22, 21, 26),
    rect("bed2", "Bedroom 2", 21, 14, 30, 26),
  ];
  const walls = classifyWalls(rooms);
  close(walls.exteriorLF, 112);
  close(walls.interiorLF, 76);
  close(walls.uniqueLF, 188);
  const plan = {
    buildingName: "Sample house",
    rooms,
    openings: [
      { type: "door", roomId: "living", edge: 1, width: 3 },
      { type: "window", roomId: "living", edge: 0, width: 4 },
    ],
  };
  const model = readInterchange(plan);
  assert.equal(model.kind, "floor-plan");
  assert.equal(model.destination, "walls");
  assert.equal(model.heightAssumed, true);
  assert.equal(model.ceilingHeightFt, 8);
  close(model.exteriorLF, 112);
  close(model.interiorLF, 76);
  close(model.ceilingSqFt, 780);
  const exterior = model.walls.find((w) => w.name === "Exterior walls");
  const interior = model.walls.find((w) => w.name === "Interior walls");
  close(exterior.deductSqFt, 4 * 5);
  close(interior.deductSqFt, 3 * 7 * 2);
  assert.match(model.message, /wasn't in the file/);
  assert.match(model.message, /112/);
});

// A tagged floor plan uses the same reader, and a stated height is kept.
check(() => {
  const model = readInterchange({
    schema: FLOOR_PLAN_SCHEMA,
    version: 1,
    ceilingHeightFt: 9,
    rooms: [rect("a", "Office", 0, 0, 20, 15)],
    openings: [{ type: "window", roomId: "a", edge: 0, width: 6, height: 4 }],
  });
  assert.equal(model.heightAssumed, false);
  assert.equal(model.ceilingHeightFt, 9);
  close(model.walls[0].lengthFt, 70);
  close(model.walls[0].deductSqFt, 6 * 4);
  close(model.ceilingSqFt, 300);
});

// An L-shaped room is not a rectangle; its whole outline is exterior.
check(() => {
  const model = readInterchange({
    buildingName: "Ell",
    rooms: [{
      id: "l",
      name: "Ell",
      points: [
        { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 4 },
        { x: 4, y: 4 }, { x: 4, y: 10 }, { x: 0, y: 10 },
      ],
    }],
  });
  close(model.exteriorLF, 40);
  close(model.interiorLF, 0);
  close(model.ceilingSqFt, 64);
  assert.equal(model.walls.length, 1);
});

// Quick-calculator round trip. Wall lengths in the file do not replace the rooms.
check(() => {
  const file = drywallTakeoffFile({
    name: "Kitchen job",
    sheetSize: "4x12",
    wastePercent: 15,
    rooms: [
      { name: "Living", length: 16, width: 14, height: 9, doors: 2, windows: 3 },
      { name: "Bath", length: 8, width: 6, height: 8, doors: 1, windows: 1 },
    ],
    prices: { sheet: 14.5, mudBox: 18, tapeRoll: 4, screwsPound: 7 },
    quantities: { netSqFt: 1, sheets: 1, mudBoxes: 1, tapeRolls: 1, screwPounds: 1 },
  });
  assert.equal(file.schema, TAKEOFF_SCHEMA);
  assert.equal(file.version, TAKEOFF_VERSION);
  assert.equal(file.walls[0].sides, 1);
  close(file.walls[0].lengthFt, 2 * (16 + 14));
  file.walls[0].lengthFt = 1;
  file.quantities.sheets = 999;
  file.extra = { ignored: true };
  const model = readInterchange(file);
  assert.equal(model.destination, "rooms");
  assert.equal(model.rooms.length, 2);
  assert.equal(model.rooms[0].name, "Living");
  close(model.rooms[0].length, 16);
  assert.equal(model.rooms[0].doors, 2);
  assert.equal(model.sheetSize, "4x12");
  assert.equal(model.wastePercent, 15);
  close(model.prices.sheet, 14.5);
  const again = estimate({
    rooms: model.rooms,
    sheetSize: model.sheetSize,
    wastePercent: model.wastePercent,
    prices: model.prices,
  });
  const original = estimate({
    rooms: [
      { name: "Living", length: 16, width: 14, height: 9, doors: 2, windows: 3 },
      { name: "Bath", length: 8, width: 6, height: 8, doors: 1, windows: 1 },
    ],
    sheetSize: "4x12",
    wastePercent: 15,
    prices: { sheet: 14.5, mudBox: 18, tapeRoll: 4, screwsPound: 7 },
  });
  assert.equal(again.sheets, original.sheets);
  assert.equal(again.netSqFt, original.netSqFt);
  assert.equal(again.cost, original.cost);
  assert.notEqual(again.sheets, 999);
});

// Bad numbers are cleaned. A room with no size is dropped. Waste is clamped.
check(() => {
  const model = readInterchange({
    schema: TAKEOFF_SCHEMA,
    version: 1,
    wastePercent: 80,
    ceilingHeightFt: true,
    rooms: [
      { name: "  Ok  ", lengthFt: "12", widthFt: 10, heightFt: 8, doors: 1.9, windows: false },
      { name: "Gone", lengthFt: -5, widthFt: 10, heightFt: 8 },
      { name: "Blank", length: "", width: null, height: 8 },
    ],
  });
  assert.equal(model.rooms.length, 1);
  assert.equal(model.rooms[0].name, "Ok");
  close(model.rooms[0].length, 12);
  assert.equal(model.rooms[0].doors, 2);
  assert.equal(model.rooms[0].windows, 0);
  assert.equal(model.rooms[0].height, 8);
  assert.equal(model.wastePercent, 50);
});

// Plan-takeoff export round-trips length, both faces, and the opening deduction.
check(() => {
  const model = readInterchange({
    schema: FLOOR_PLAN_SCHEMA,
    version: 1,
    ceilingHeightFt: 8,
    sheetSize: "4x8",
    wastePercent: 10,
    rooms: [
      rect("a", "A", 0, 0, 10, 10),
      rect("b", "B", 10, 0, 20, 10),
    ],
    openings: [{ type: "door", roomId: "a", edge: 1, width: 3 }],
  });
  const drafts = conditionsFromModel(model);
  const project = {
    conditions: drafts.map((d, i) => ({ ...d, id: `c${i}` })),
    measurements: [],
    scales: {},
  };
  const tk = T.computeTakeoff(project);
  const exterior = tk.rows.find((r) => r.condition.name === "Exterior walls");
  const interior = tk.rows.find((r) => r.condition.name === "Interior walls");
  const ceiling = tk.rows.find((r) => r.condition.name === "Ceilings");
  close(exterior.lf, 60);
  close(exterior.faceSf, 60 * 8);
  close(interior.faceSf, 10 * 8 * 2 - 42);
  close(ceiling.grossFaceSf, 200);
  // Sheets round up on each condition, then add: 480, 118 and 200 sq ft at 10% waste.
  assert.equal(exterior.sheets, Math.ceil((480 * 1.1) / 32));
  assert.equal(interior.sheets, Math.ceil((118 * 1.1) / 32));
  assert.equal(ceiling.sheets, Math.ceil((200 * 1.1) / 32));
  assert.equal(tk.totals.sheets, exterior.sheets + interior.sheets + ceiling.sheets);
  const file = takeoffFileFromRows({ name: "Shared wall", wastePercent: 10 }, tk);
  const back = readInterchange(JSON.stringify(file));
  assert.equal(back.destination, "walls");
  const again = T.computeTakeoff({
    conditions: conditionsFromModel(back).map((d, i) => ({ ...d, id: `b${i}` })),
    measurements: [],
    scales: {},
  });
  assert.equal(again.totals.sheets, tk.totals.sheets);
  close(again.totals.mudGal, tk.totals.mudGal);
});

check(() => {
  const result = estimate({
    rooms: [{ name: "Living, south", length: 12, width: 10, height: 8, doors: 1, windows: 1 }],
    sheetSize: "4x8",
    wastePercent: 10,
    prices: { sheet: 10, mudBox: 0, tapeRoll: 0, screwsPound: 0 },
  });
  const csv = materialsCsv(result);
  assert.ok(csv.startsWith("Item,Quantity,Unit,Notes"));
  assert.ok(csv.includes(`Sheets (4x8),${result.sheets},sheets`));
  assert.ok(csv.includes("Joint compound"));
  assert.ok(csv.includes("Tape"));
  assert.ok(csv.includes("Screws"));
  assert.ok(csv.includes("Rough material cost"));
  assert.ok(csv.includes("not a bid"));
  assert.equal(result.openingSqFt ?? result.deductedSqFt, DOOR_SQFT + WINDOW_SQFT);
  const empty = materialsCsv(estimate({ rooms: [], sheetSize: "4x8", wastePercent: 10 }));
  assert.match(empty, /No complete rooms yet/);
});

function throws(fn, pattern) {
  assert.throws(fn, (err) => pattern.test(err.message));
}

check(() => throws(() => readInterchange("{"), /not JSON/));
check(() => throws(() => readInterchange({ schema: "urban-dev/building-type", version: 1, name: "Row" }), /City Planner/));
check(() => throws(() => readInterchange({ schema: "urban-dev/site-summary", version: 1 }), /Infrastructure Estimator/));
check(() => throws(() => readInterchange({ schema: "urban-dev/drywall-takeoff", rooms: [] }), /no version/));
check(() => throws(() => readInterchange({ schema: "urban-dev/drywall-takeoff", version: 1.5, rooms: [] }), /no version/));
check(() => throws(() => readInterchange({ schema: "urban-dev/drywall-takeoff", version: 2, rooms: [{ lengthFt: 1, widthFt: 1, heightFt: 8 }] }), /Update the app/));
check(() => throws(() => readInterchange({ schema: "urban-dev/floor-plan", version: 9, rooms: [] }), /Update the app/));
check(() => throws(() => readInterchange({ schema: "urban-dev/something-else", version: 1 }), /does not read/));
check(() => throws(() => readInterchange({ hello: true }), /not a drywall takeoff/));
check(() => throws(() => readInterchange({ conditions: [], measurements: [] }), /Import project/));
check(() => throws(() => readInterchange({ rooms: [{ points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }] }), /no rooms/));
check(() => throws(
  () => readInterchange({ schema: TAKEOFF_SCHEMA, version: 1, rooms: [{ lengthFt: 0, widthFt: 0 }], walls: [] }),
  /no rooms or walls/,
));

// A long name is cut at 60 characters. Unknown fields are ignored.
check(() => {
  const name = "N".repeat(80);
  const model = readInterchange({
    schema: TAKEOFF_SCHEMA,
    version: 1,
    name,
    futureField: { ok: true },
    walls: [{ name: "Hall", lengthFt: 40, heightFt: 100, sides: 2, deductSqFt: -4 }],
  });
  assert.equal(model.name.length, 60);
  assert.equal(model.destination, "walls");
  assert.equal(model.walls[0].heightFt, 30);
  assert.equal(model.walls[0].sides, 2);
  assert.equal(model.walls[0].deductSqFt, 0);
});

console.log(`interchange: ${checks} checks passed`);
