# Drawing tools: spec and design

Replaces the Leaflet.draw toolbar (lines, circles, one marker type; no moving,
styling or saving) with a small GeoGebra-like construction tool.

## Who needs what

Collected from the SlyMap data (despawn, interaction and trigger radii) and
questions that came up in the Sly research notes.

| Use case | Example | Needs |
|---|---|---|
| Strat hunting: what is in range? | Sly 2 prison hub: only 6 street lamps can be loaded at once, so which are within 5000 of the camera when it comes from the west? | A circle with an exact radius that is dragged with the mouse, and a live count of the map objects inside |
| Strat hunting: range of one object | Penelope hears the bird call within 3000 units; a door can be used from 300 | Circle centred exactly on an object, radius typed in |
| Checking positions from memory / trainer / logs | `-4293, -3933, 250` copied from a tool, or a list of them | Point from typed or pasted coordinates, many at once, optional height (Z) |
| Comparing distances | Is A or B closer? 3D ranges vs. the flat map | Distance between points that follows when they move; flat and 3D |
| Route design | Order of bottles, one alternative per layer | Multi-point route with total and segment lengths, arrow, editable vertices, layers that can be switched |
| Marking areas | Trigger box, guard zone, out-of-bounds gap | Polygon and box, fill, area/size |
| Explaining a strat to others | Link in Discord | Point icons and colours, text, notes, share link, file export |
| Coming back later | Work over several evenings | Saved automatically per map, undo |

Left out for now: freehand drawing, intersections and other derived points,
heading/speed based times, drawings shown on several maps, live collaboration.

## How it works for the user

* **Toolbar** on the map: Move, Point, Line, Route, Polygon, Box, Circle, Text;
  snap, undo, redo. Each tool has a one-letter key.
* **Bar at the top of the map**: says what to click next and holds the tool's
  options (colour, icon, radius). With a drawing selected it holds that
  drawing's main value, colour, duplicate and delete.
* **Everything can be dragged at any time**: points, circle centres and
  outlines, vertices of the selected drawing, its radius handle. The inside of
  a shape only drags while it is selected, and clicks there still reach the map
  objects underneath.
* **Points are shared.** Clicking an existing point while drawing attaches the
  new shape to it, so moving the point moves the shape. Clicking elsewhere
  gives the shape its own vertex, so a long route doesn't fill the list with points.
* **Snapping** takes the exact position (and height) of a visible map object. Alt
  turns it off for a click or drag.
* **Circle**: click the centre, then click the edge or type the radius. With a
  radius typed in first, one click places the circle. Ending on an existing
  point makes a circle through that point.
* **Drawings panel**, separate from the object panel and opened from the
  sidebar's rail: share, save and open buttons, command line, layers with
  their drawings, and the selected drawing's properties.
* **Command line**: GeoGebra's syntax; see the in-app help (`?`).
* Map object popups have *Mark point* and *Draw circle*.

## Data model

Stored per map in `localStorage` (`slymap.drawings.<game>/<map>`), in game units,
so drawings survive a new calibration:

```
{ v: 1, nextId, active, layers: [{ id, name, visible, open, source? }],
  objects: [{ id, type, name, layer, visible, locked, color, label, note,
              pts: [{x, y, z?} | {ref: <point id>}], ...type's own fields }] }
```

Types: `point`, `line`, `route`, `polygon`, `rect`, `circle` (`r`, or a second
point), `text`. Only points can be referred to, so there are no cycles. Deleting
a point leaves its coordinates in the shapes that used it.

Share links put the same data, deflated, in `?draw=`. Files and links come from
others, so everything goes through `sanitize()` and is shown as text, never
as HTML. An opened link is added as a layer of its own; opening it again
doesn't add it twice.

## Code

| File | Job |
|---|---|
| `js/draw/model.js` | State, undo, saving, validation, measurements. No DOM |
| `js/draw/commands.js` | Command line parser. No DOM |
| `js/draw/share.js` | Share link encoding |
| `js/draw/view.js` | Draws the state as Leaflet layers, above the map objects |
| `js/draw/tools.js` | Mouse/touch: tools, hit testing, dragging, snapping |
| `js/draw/fields.js`, `bar.js`, `panel.js` | Inputs, toolbar + bar, Drawings panel |
| `js/draw.js` | Connects these to the map |

The drawn layers aren't interactive themselves: `tools.js` listens on the map
container before Leaflet and finds what was hit by distance. That is what lets
clicks inside a big circle through, and gives thin lines a wide grab area.

Tests: `npm test` (model, commands, share links).
