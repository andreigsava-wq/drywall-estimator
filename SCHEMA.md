# Urban development toolkit: shared file formats

Four browser apps hand data to each other as small JSON files that you download and then load. Nothing is uploaded and nothing goes over the network.

```
Home Design Planner ──floor-plan.json──────────▶ Drywall Estimator
   rooms, doors, windows                         exterior and interior wall lengths, ceiling area
        │
        └──building-type.json──▶ City Planner ──site-summary.json──▶ Infrastructure Estimator
                                  zones, streets, units, jobs         streets and utilities, cost per DU and per acre
```

| App | Writes | Reads |
| --- | --- | --- |
| [Home Design Planner](https://andreigsava-wq.github.io/home-design-planner/) | `urban-dev/building-type` ("Export for City Planner"), and `floor-plan.json` ("Export JSON") | — |
| [Drywall Estimator](https://andreigsava-wq.github.io/drywall-estimator/) | `urban-dev/drywall-takeoff` ("Export takeoff") | `urban-dev/drywall-takeoff`, `urban-dev/floor-plan`, and the unlabeled `floor-plan.json` ("Import floor plan") |
| [City Planner](https://andreigsava-wq.github.io/city-planner/) | `urban-dev/site-summary` ("Export for Infrastructure Estimator") | `urban-dev/building-type` ("Import from Home Design Planner") |
| [Infrastructure Estimator](https://andreigsava-wq.github.io/infrastructure-estimator/) | — | `urban-dev/site-summary` ("Import from City Planner") |

Every number in these files comes from assumptions you can edit in the app that wrote it. None of it is a bid, a forecast, or market data. Drywall quantities are field rules of thumb.

The building-type and site-summary sections below match the copies in the other three repositories. This copy also describes the floor plan and the drywall takeoff, which those copies do not list yet.

## Rules that apply to every format

- `schema` (string, required) names the format. A file with another `schema` is refused with a message.
- `version` (integer, required) is the format version. A reader accepts every version from 1 up to the newest one it knows. A newer file is refused with "update the app" instead of being half-read. A missing or non-integer version is refused.
- Lengths are in feet, areas in square feet unless the name says acres, and money in US dollars with no currency symbol.
- Readers clean every number: a negative, blank, `null`, `true`/`false` or non-numeric value becomes 0 (or the field's default), and values are clamped to sane limits.
- Unknown extra fields are ignored, so a writer can add fields without breaking older readers. Removing or changing the meaning of a field needs a new version.

The Home Design Planner's **Export JSON** file is older than these rules: it has no `schema` field. The Drywall Estimator still reads it. A file that is tagged `urban-dev/floor-plan` follows the rules above.

## `urban-dev/building-type`, version 1

Written by the Home Design Planner from the current plan. Read by the City Planner, which turns it into the "Building" land use.

| Field | Type | Meaning |
| --- | --- | --- |
| `schema` | string | `"urban-dev/building-type"` |
| `version` | integer | `1` |
| `source` | string | `"home-design-planner"` |
| `name` | string | Building type name, up to 60 characters |
| `footprintSqFt` | number | Ground-floor footprint: the union of all rooms, overlaps counted once. Must be above 0 |
| `floors` | integer | Floors that repeat the same plan, 1 to 200 |
| `grossFloorAreaSqFt` | number | `footprintSqFt × floors` |
| `units` | integer | Dwelling units in one building, 0 to 5,000 |
| `estimatedCost` | number | Rough cost of one building: GFA × base $/SF × finish multiplier, plus contingency |
| `costBasis` | object | The EXAMPLE rate, finish level, multiplier and contingency % used, for reference |

Example:

```json
{
  "schema": "urban-dev/building-type",
  "version": 1,
  "source": "home-design-planner",
  "name": "Townhouse row",
  "footprintSqFt": 780,
  "floors": 3,
  "grossFloorAreaSqFt": 2340,
  "units": 4,
  "estimatedCost": 386100,
  "costBasis": { "note": "EXAMPLE assumptions, not market data", "baseRatePerSqFt": 150, "finish": "standard", "finishMultiplier": 1, "contingencyPercent": 10 }
}
```

How the City Planner uses it: buildings per acre = 43,560 × lot coverage ÷ `footprintSqFt` (lot coverage is set in the City Planner, EXAMPLE 35%). Then units = buildings × `units`, floor area = buildings × `grossFloorAreaSqFt`, cost = buildings × `estimatedCost`. Building counts can be fractional because this is a density estimate, not a lot layout.

The Drywall Estimator refuses this file. It does not contain wall lengths. Use the floor plan instead.

## `urban-dev/site-summary`, version 1

Written by the City Planner from the whole map. Read by the Infrastructure Estimator.

| Field | Type | Meaning |
| --- | --- | --- |
| `schema` | string | `"urban-dev/site-summary"` |
| `version` | integer | `1` |
| `source` | string | `"city-planner"` |
| `note` | string | Reminder that the numbers come from EXAMPLE assumptions |
| `grossAcres` | number | All land on the map, streets included |
| `netDevelopedAcres` | number | Land that is not street right-of-way, park or left empty |
| `parkAcres` | number | Park land |
| `streetLengthFt` | number | Approximate centreline length of streets |
| `streetRowWidthFt` | number | Street right-of-way width used |
| `intersections` | integer | Street squares where three or four streets meet |
| `dwellingUnits` | integer | Estimated homes |
| `population` | integer | Estimated residents |
| `jobs` | integer | Estimated jobs |
| `buildingFloorAreaSqFt` | number | Estimated floor area of all buildings |
| `buildingTypes` | array | One entry per building type placed on the map (empty if none), see below |

Each `buildingTypes` entry: `name`, `source`, `count` (buildings, can be fractional), `units` (dwelling units of that type), `footprintSqFt`, `floors`, `unitsPerBuilding`, `estimatedCost` (all buildings of that type).

How the Infrastructure Estimator uses it: street length becomes the street length and the water, sanitary sewer and storm drain lengths; `intersections`, `dwellingUnits` and `grossAcres` fill in their fields; line items are generated from the example unit costs. Cost per dwelling unit = total ÷ `dwellingUnits`, per acre = total ÷ `grossAcres`. Building types are listed with their building cost per DU next to the infrastructure cost per DU (infrastructure per DU ÷ (infrastructure per DU + building cost per DU)).

## `urban-dev/floor-plan`, version 1

A Home Design Planner plan: room outlines in feet, plus doors and windows on those walls. The planner's **Export JSON** writes this shape without a `schema` field (`floor-plan.json`). A tagged file uses the fields below. The Drywall Estimator reads both.

| Field | Type | Meaning |
| --- | --- | --- |
| `schema` | string | `"urban-dev/floor-plan"` when the file is tagged. Omitted on `floor-plan.json` |
| `version` | integer | `1` when tagged. The unlabeled file's `version` is the planner's own plan version and is not checked |
| `buildingName` | string | Plan name, up to 60 characters. `name` is accepted too |
| `ceilingHeightFt` | number | Wall height for every room. Also accepted as `wallHeightFt`, `ceilingHeight`, or `wallHeight`. Missing, blank, or not a number means 8 ft |
| `rooms` | array | Up to 500 rooms. Each has `name`, `id`, and `points` (`{x, y}` in feet, at least 3) |
| `openings` | array | Doors and windows. `type` is `"door"` or `"window"`, `roomId` and `edge` say which wall, `width` is feet |

There is no ceiling height in the planner today, so an imported plan starts at 8 ft until you change the wall height.

How the Drywall Estimator uses it:

- Wall length is the unique centreline. A segment with a room on both sides is interior and gets board on 2 sides. A segment with a room on one side is exterior and gets board on 1 side. A wall drawn twice counts once. This is the same split as the planner's wall totals.
- Ceiling area is the sum of the room areas. Overlapping rooms would be counted twice.
- An opening is deducted from the face it sits on: width × height × sides. Height is 7 ft for a door and 5 ft for a window when the file doesn't say. A door in an interior wall comes off both faces.
- Board area is face area after openings, then waste, then sheets. Mud and tape use the finished face. Screws use the board area with waste. The default waste is 10% and the default board is 4×8.

Example of the unlabeled file the planner writes (heights are not stored):

```json
{
  "version": 1,
  "buildingName": "Sample house",
  "rooms": [
    { "id": "living", "name": "Living", "points": [{ "x": 0, "y": 0 }, { "x": 18, "y": 0 }, { "x": 18, "y": 14 }, { "x": 0, "y": 14 }] }
  ],
  "openings": [
    { "id": "door-1", "type": "door", "roomId": "living", "edge": 1, "t": 0.5, "width": 3 }
  ]
}
```

## `urban-dev/drywall-takeoff`, version 1

Written by the Drywall Estimator from the quick calculator or from the plan takeoff. Read back by the same app.

| Field | Type | Meaning |
| --- | --- | --- |
| `schema` | string | `"urban-dev/drywall-takeoff"` |
| `version` | integer | `1` |
| `source` | string | `"drywall-estimator"` |
| `name` | string | Takeoff name, up to 60 characters |
| `note` | string | Reminder that the numbers are a rule of thumb, not a bid |
| `sheetSize` | string | `"4x8"`, `"4x10"`, or `"4x12"` |
| `wastePercent` | number | 0 to 50. Added before counting sheets |
| `ceilingHeightFt` | number | Default wall height, 6 to 30 |
| `rooms` | array | Rectangular rooms for the quick calculator. If this array has a measurable room, import uses it and ignores `walls` |
| `walls` | array | Wall runs. `lengthFt`, `heightFt`, `sides` (1 or 2), optional `layers` (1 to 3), `boardSize`, `boardType`, `waste`, `deductSqFt` |
| `ceilings` | array | Ceiling areas. `areaSqFt`, plus the same optional board fields as a wall |
| `prices` | object | Optional unit prices: `sheet`, `mudBox`, `tapeRoll`, `screwsPound` (quick calculator) or `screwLb` (plan takeoff) |
| `factors` | object | Optional coverage factors for the plan takeoff (mud, tape, screws). Omitted fields stay at the app defaults |
| `quantities` | object | Optional snapshot of sheets, mud, tape, and screws. Ignored on import; the app recomputes |

Each `rooms` entry: `name` (up to 60 characters), `lengthFt`, `widthFt`, `heightFt` (6 to 30), `doors` (0 to 50), `windows` (0 to 80). A room needs a length and a width above 0 or it is dropped.

On import, rooms open in the quick calculator (4×8 or 4×12). A takeoff that only has walls and ceilings opens on Plan takeoff, as conditions with a typed length or area. `deductSqFt` is opening area already removed from that face. `sides` 2 means both faces of a partition.

Quick-calculator rooms are also written out as walls: each room's perimeter is one run with `sides` 1, because entering every room already counts a shared wall once per room. Re-importing uses the rooms, not those walls, so the faces are not applied twice.

Example:

```json
{
  "schema": "urban-dev/drywall-takeoff",
  "version": 1,
  "source": "drywall-estimator",
  "name": "Drywall takeoff",
  "note": "Rule-of-thumb quantities, not a bid.",
  "sheetSize": "4x8",
  "wastePercent": 10,
  "ceilingHeightFt": 8,
  "rooms": [
    { "name": "Living", "lengthFt": 12, "widthFt": 10, "heightFt": 8, "doors": 1, "windows": 1 }
  ],
  "walls": [
    { "name": "Living", "lengthFt": 44, "heightFt": 8, "sides": 1, "layers": 1, "boardSize": "4x8", "boardType": "Regular", "waste": 10, "deductSqFt": 36 }
  ],
  "ceilings": [
    { "name": "Living ceiling", "areaSqFt": 120, "boardSize": "4x8", "waste": 10, "deductSqFt": 0 }
  ]
}
```

## Where the code is

- Writer, building type: `buildingType()` in `home-design-planner/plan.js`
- Reader, building type: `parseBuildingType()` and `applyBuildingType()` in `city-planner/city.js`
- Writer, site summary: `citySummary()` in `city-planner/city.js`
- Reader, site summary: `parseSiteSummary()` and `applySiteSummary()` in `infrastructure-estimator/cost.js`
- Reader, floor plan, and reader and writer, drywall takeoff: `readInterchange()`, `drywallTakeoffFile()`, and `takeoffFileFromRows()` in `drywall-estimator/interchange.js`
