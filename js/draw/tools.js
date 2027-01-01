/* Mouse, pen and touch on the map: drawing with the chosen tool, and picking
 * and dragging drawings. Listens on the map container before Leaflet does, so
 * a drag of a drawing doesn't pan the map and a click with a tool doesn't
 * open an object's popup. Anything that doesn't hit a drawing goes through. */

import { rectCorners, distance } from './model.js';
import { middle, ATTACHED_TEXT_OFFSET } from './view.js';

const MOVE_LIMIT = 5;         // px; more is a drag, not a click
const MOVE_LIMIT_TOUCH = 12;
const GRAB = { mouse: { point: 11, edge: 7 }, touch: { point: 22, edge: 16 } };
const SNAP_RADIUS = 14;
const REPEAT_KEY = 'slymap.drawRepeat';

/* clicks that complete a drawing; routes and polygons take any number */
const CLICKS = { point: 1, text: 1, line: 2, rect: 2, circle: 2 };
export const isOpenEnded = (tool) => tool === 'route' || tool === 'polygon';

function segmentDistance(p, a, b) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/* getMapObjects() returns the visible map objects as { x, y, z? }.
 * onChange() is called when the tool, draft or cursor changed;
 * onMade(object) after a drawing was made; onMessage(text) on a problem. */
export function createTools(map, store, { getMapObjects, onChange, onMade, onMessage }) {
  const container = map.getContainer();
  let projection = null;
  let tool = 'move';
  let pts = [];             // points placed so far
  let cursor = null;        // where the next click would land
  let snapTo = null;        // ring around a snap target
  let press = null;         // pointer that is down
  let pointers = new Set();
  let swallowClick = false;
  let lastPlaced = 0;
  let snapping = true;
  let radius = null;        // typed circle radius
  let repeat = { point: true };
  try {
    repeat = JSON.parse(localStorage.getItem(REPEAT_KEY)) ?? repeat;
  } catch {
    // not remembered
  }

  const active = () => projection && !document.body.classList.contains('browsing');
  const toPixel = (pt) => map.latLngToContainerPoint(projection.toLatLng([pt.x, pt.y]));
  const toGame = (pixel) => {
    const [x, y] = projection.toGame(map.containerPointToLatLng(pixel));
    return { x, y };
  };
  const pixelOf = (event) => map.mouseEventToContainerPoint(event);
  const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  /* --- hit testing --- */

  function handlesOf(object) {
    if (!object || object.locked || object.type === 'point' || object.type === 'text') {
      return [];
    }
    const points = store.points(object);
    if (object.type === 'circle') {
      const r = store.measure(object).radius;
      return object.pts.length === 2
        ? [{ kind: 'vertex', index: 1, at: points[1] }]
        : [[1, 0], [-1, 0], [0, 1], [0, -1]]
          .map(([dx, dy]) => ({ kind: 'radius', at: { x: points[0].x + dx * r, y: points[0].y + dy * r } }));
    }
    const vertices = points.map((at, index) => ({ kind: 'vertex', index, at }));
    if (!isOpenEnded(object.type)) {
      return vertices;
    }
    const closing = object.type === 'polygon' ? 0 : 1;
    const inserts = points.slice(0, points.length - closing).map((at, index) =>
      ({ kind: 'insert', index: index + 1, at: middle(at, points[(index + 1) % points.length]) }))
      // no room between close vertices
      .filter(({ index, at }) => near(toPixel(at), toPixel(points[index - 1])) > 18);
    return [...inserts, ...vertices];
  }

  function outlineDistance(object, pixel) {
    const points = store.points(object);
    if (object.type === 'circle') {
      const r = projection.toMapLength(store.measure(object).radius) * map.getZoomScale(map.getZoom(), 0);
      return Math.abs(near(pixel, toPixel(points[0])) - r);
    }
    const line = (object.type === 'rect' ? rectCorners(points) : points).map(toPixel);
    const closed = object.type === 'rect' || object.type === 'polygon';
    return Math.min(...line.slice(closed ? 0 : 1).map((p, i) =>
      segmentDistance(pixel, p, closed ? line[(i + 1) % line.length] : line[i])));
  }

  function textHit(object, pixel, reach) {
    const at = toPixel(store.points(object)[0]);
    const lines = object.text.split('\n');
    const halfWidth = Math.max(...lines.map((line) => line.length)) * object.size * 0.3 + reach / 2;
    const halfHeight = lines.length * object.size * 0.7 + reach / 2;
    const middleY = at.y + (object.pts[0].ref ? ATTACHED_TEXT_OFFSET + halfHeight : 0);
    return Math.abs(pixel.x - at.x) <= halfWidth && Math.abs(pixel.y - middleY) <= halfHeight;
  }

  /* What is under the pointer: { part, object, index? } or null. */
  function hitTest(pixel, pointerType) {
    const reach = GRAB[pointerType === 'mouse' ? 'mouse' : 'touch'];
    const selected = store.get(store.selected);
    if (selected && store.isVisible(selected)) {
      const hits = handlesOf(selected)
        .map((handle) => ({ ...handle, off: near(pixel, toPixel(handle.at)) }))
        .filter(({ off }) => off <= reach.point)
        .sort((a, b) => a.off - b.off || (a.kind === 'insert') - (b.kind === 'insert'));
      if (hits.length) {
        return { part: hits[0].kind, object: selected, index: hits[0].index };
      }
    }
    // the selected one first, then from the top down
    const objects = store.state.objects.filter(store.isVisible).reverse()
      .sort((a, b) => (b === selected) - (a === selected));
    const closest = (candidates, limit) => candidates
      .filter(({ off }) => off <= limit).sort((a, b) => a.off - b.off)[0];

    const point = closest(objects.filter(({ type }) => type === 'point').map((object) => {
      const at = toPixel(object.pts[0]);
      // flags and pins stand on their position
      const tall = ['flag', 'pin'].includes(object.icon) ? object.size * 0.85 : 0;
      return { part: 'body', object, off: near(pixel, { x: at.x, y: at.y - tall }) - Math.max(0, object.size / 2 - 6) };
    }), reach.point);
    if (point) {
      return point;
    }
    const textObject = objects.find((object) => object.type === 'text' && textHit(object, pixel, reach.point));
    if (textObject) {
      return { part: 'body', object: textObject };
    }
    const shapes = objects.filter(({ type }) => type !== 'point' && type !== 'text');
    const center = closest(shapes.filter(({ type }) => type === 'circle').map((object) =>
      ({ part: 'vertex', index: 0, object, off: near(pixel, toPixel(store.points(object)[0])) })), reach.point);
    if (center) {
      return center;
    }
    const edge = closest(shapes.map((object) =>
      ({ part: 'body', object, off: outlineDistance(object, pixel) - object.width / 2 })), reach.edge);
    if (edge) {
      return edge;
    }
    if (selected && shapes.includes(selected) && isArea(selected) &&
      store.contains(selected, toGame(pixel)) && !fillsView(selected)) {
      return { part: 'inside', object: selected };
    }
    return null;
  }

  /* Zoomed in so far that only the inside shows: a drag should pan the map. */
  function fillsView(object) {
    const { x, y } = map.getSize();
    return [[0, 0], [x, 0], [0, y], [x, y]].every((corner) => store.contains(object, toGame(L.point(corner))));
  }

  const isArea = ({ type }) => ['circle', 'polygon', 'rect'].includes(type);

  /* --- snapping --- */

  /* The position for a click or drag at a pixel. `attach` allows referring to
   * an existing point; `except` is the drawing being dragged. */
  function locate(pixel, event, { attach = false, except = null } = {}) {
    const free = toGame(pixel);
    if (event.altKey || !snapping) {
      return { pt: free, snapped: null };
    }
    const nearest = (candidates) => {
      let best = null;
      let bestDistance = SNAP_RADIUS;
      candidates.forEach((candidate) => {
        const off = near(pixel, toPixel(candidate.at));
        if (off < bestDistance) {
          best = candidate;
          bestDistance = off;
        }
      });
      return best;
    };
    const visible = store.state.objects.filter((object) => object !== except && store.isVisible(object));
    const coordinates = ({ x, y, z }) => ({ x, y, ...(Number.isFinite(z) ? { z } : {}) });
    const point = nearest(visible.filter(({ type }) => type === 'point')
      .map((object) => ({ at: object.pts[0], id: object.id })));
    if (point) {
      return { pt: attach ? { ref: point.id } : coordinates(point.at), snapped: point.at };
    }
    const other = nearest([
      ...visible.filter(({ type }) => type !== 'point' && type !== 'text')
        .flatMap((object) => store.points(object).filter((at, i) => object.pts[i].ref !== except?.id).map((at) => ({ at }))),
      ...getMapObjects().map((at) => ({ at })),
    ]);
    return other ? { pt: coordinates(other.at), snapped: other.at } : { pt: free, snapped: null };
  }

  /* --- drawing --- */

  function setTool(name) {
    tool = projection ? name : 'move';
    pts = [];
    cursor = null;
    snapTo = null;
    if (tool !== 'move') {
      store.select(null);
      map.closePopup();
    }
    container.classList.toggle('draw-tool', tool !== 'move');
    container.classList.remove('draw-hover');
    onChange();
  }

  function make(spec) {
    try {
      const object = store.add(spec);
      if (repeat[tool]) {
        pts = [];
      } else {
        setTool('move');
        store.select(object.id);
      }
      onMade(object);
    } catch (error) {
      onMessage(error.message);
    }
    onChange();
  }

  const place = (pixel, event) => {
    lastPlaced = Date.now();
    const previous = pts.at(-1);
    if (isOpenEnded(tool) && previous) {
      const onPoint = (pt) => near(pixel, toPixel(store.resolve(pt))) <= 10;
      // clicking the last point again (or double-clicking) ends it
      if (onPoint(previous) || (tool === 'polygon' && pts.length > 2 && onPoint(pts[0]))) {
        finish();
        return;
      }
    }
    // text and points stand on their own; only shapes attach to points
    const { pt } = locate(pixel, event, { attach: tool !== 'point' });
    if (tool === 'circle') {
      if (!pts.length) {
        pts = [pt];
        if (radius > 0) {
          make({ type: 'circle', pts, r: radius });
        }
      } else {
        const r = store.round(distance(store.resolve(pts[0]), store.resolve(pt)));
        if (r > 0) {
          make(pt.ref ? { type: 'circle', pts: [pts[0], pt] } : { type: 'circle', pts, r });
        }
      }
    } else {
      if (previous && distance(store.resolve(previous), store.resolve(pt)) === 0) {
        return;
      }
      pts = [...pts, pt];
      if (pts.length === CLICKS[tool]) {
        make({ type: tool, pts, ...(tool === 'text' ? { text: 'Text' } : {}) });
      }
    }
    onChange();
  };

  /* Ends a route or polygon with the points so far. */
  function finish() {
    if (isOpenEnded(tool)) {
      if (pts.length >= (tool === 'polygon' ? 3 : 2)) {
        make({ type: tool, pts });
      } else {
        onMessage(tool === 'polygon' ? 'A polygon needs at least 3 points.' : 'A route needs at least 2 points.');
      }
    }
  }

  function draft() {
    if (tool === 'move' || !pts.length) {
      return null;
    }
    const style = { ...store.defaultsFor(tool), label: 'value', visible: true, name: '' };
    const all = cursor ? [...pts, cursor] : pts;
    if (tool === 'circle') {
      const r = cursor ? distance(store.resolve(pts[0]), store.resolve(cursor)) : 0;
      return { ...style, type: 'circle', pts, r: store.round(r) || 1e-6 };
    }
    // a polygon is a line until it has three corners
    const type = all.length < 2 ? 'point' : tool === 'polygon' && all.length < 3 ? 'line' : tool;
    return { ...store.defaultsFor(type), ...style, arrow: false, type, pts: all };
  }

  /* --- dragging --- */

  /* A function that moves what was hit to where the pointer is. */
  function dragger(hit, startPixel) {
    const { object, part } = hit;
    const start = toGame(startPixel);
    const live = () => store.get(object.id);

    if (part === 'radius') {
      return (pixel) => {
        const r = store.round(distance(store.resolve(live().pts[0]), toGame(pixel)));
        if (r > 0) {
          live().r = r;
        }
      };
    }
    if (part === 'insert') {
      live().pts.splice(hit.index, 0, { ...start });
    }
    // one position: a point, a vertex, a circle's centre
    if (part === 'vertex' || part === 'insert' || object.type === 'point') {
      const index = hit.index ?? 0;
      const ref = live().pts[index].ref;
      const owner = () => ref ? store.get(ref) : live();
      if (owner().locked) {
        return null;
      }
      const at = { ...owner().pts[ref ? 0 : index] };
      const grabbed = toPixel(at);
      return (pixel, event) => {
        const target = L.point(pixel.x - startPixel.x + grabbed.x, pixel.y - startPixel.y + grabbed.y);
        const { pt, snapped } = locate(target, event, { except: owner() });
        snapTo = snapped;
        owner().pts[ref ? 0 : index] = { ...('z' in at ? { z: at.z } : {}), ...pt };
      };
    }
    // the whole shape, with the points it is attached to
    const moves = object.pts.map((pt, index) => pt.ref
      ? { target: () => store.get(pt.ref).pts, index: 0, locked: store.get(pt.ref).locked, at: { ...store.resolve(pt) } }
      : { target: () => live().pts, index, at: { ...pt } });
    if (moves.some(({ locked }) => locked)) {
      return null;
    }
    return (pixel) => {
      const now = toGame(pixel);
      moves.forEach(({ target, index, at }) => {
        target()[index] = { ...at, x: store.round(at.x + now.x - start.x), y: store.round(at.y + now.y - start.y) };
      });
    };
  }

  /* --- pointer events --- */

  const onMap = (event) => event.target instanceof Element && container.contains(event.target) &&
    !event.target.closest('.leaflet-control, .leaflet-popup');

  function endPress() {
    if (press?.hit) {
      map.dragging.enable();
    }
    container.classList.remove('draw-dragging');
    press = null;
    snapTo = null;
  }

  function onDown(event) {
    swallowClick = false;
    if (!active() || !onMap(event)) {
      return;
    }
    pointers.add(event.pointerId);
    if (pointers.size > 1) {
      // a second finger: pinch zoom
      if (press?.drag) {
        store.rollback();
      }
      endPress();
      return;
    }
    if (event.button !== 0 || event.shiftKey) {
      return;   // shift-drag zooms to a box
    }
    const pixel = pixelOf(event);
    const hit = pts.length ? null : hitTest(pixel, event.pointerType);
    press = { id: event.pointerId, pixel, hit: hit?.object.locked ? null : hit, clicked: hit, drag: null };
    if (press.hit) {
      map.dragging.disable();
    }
  }

  function onMove(event) {
    if (!active()) {
      return;
    }
    const pixel = pixelOf(event);
    if (press && event.pointerId === press.id) {
      const limit = event.pointerType === 'mouse' ? MOVE_LIMIT : MOVE_LIMIT_TOUCH;
      if (!press.moved && near(pixel, press.pixel) > limit) {
        press.moved = true;
        if (press.hit) {
          store.begin();
          store.selected = press.hit.object.id;
          press.drag = dragger(press.hit, press.pixel);
          container.classList.add('draw-dragging');
          if (!press.drag) {
            onMessage('It is attached to a locked point.');
          }
        }
      }
      if (press.drag) {
        store.drag(() => press.drag(pixel, event));
      }
      return;
    }
    if (!onMap(event) || event.buttons) {
      return;
    }
    if (tool === 'move') {
      container.classList.toggle('draw-hover', Boolean(hitTest(pixel, event.pointerType)));
    } else if (event.pointerType === 'mouse') {
      const { pt, snapped } = locate(pixel, event, { attach: true });
      cursor = pt;
      snapTo = snapped;
      onChange();
    }
  }

  function onUp(event) {
    pointers.delete(event.pointerId);
    if (!press || event.pointerId !== press.id) {
      return;
    }
    const { moved, hit, clicked, pixel } = press;
    endPress();
    if (moved) {
      if (hit) {
        store.commit();
        swallowClick = true;
      }
    } else if (tool !== 'move') {
      swallowClick = true;
      place(pixel, event);
    } else if (clicked && clicked.part !== 'inside') {
      swallowClick = true;
      lastPlaced = Date.now();
      map.closePopup();
      store.select(clicked.object.id);
    }
    onChange();
  }

  function onCancel(event) {
    pointers.delete(event.pointerId);
    if (press?.id === event.pointerId) {
      if (press.drag) {
        store.rollback();
      }
      endPress();
      onChange();
    }
  }

  const stop = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  container.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onCancel, true);
  window.addEventListener('blur', () => pointers.clear());
  container.addEventListener('pointerleave', () => {
    if (cursor && !press) {
      cursor = null;
      snapTo = null;
      onChange();
    }
  });
  container.addEventListener('click', (event) => {
    if (active() && onMap(event) && (swallowClick || tool !== 'move')) {
      stop(event);
    }
    swallowClick = false;
  }, true);
  container.addEventListener('dblclick', (event) => {
    // the second click of a double click may have ended the drawing
    if (active() && onMap(event) && (tool !== 'move' || Date.now() - lastPlaced < 600)) {
      stop(event);
    }
  }, true);
  // right click (or a long press) on a vertex removes it
  container.addEventListener('contextmenu', (event) => {
    if (!active() || !onMap(event)) {
      return;
    }
    if (tool !== 'move' && pts.length) {
      stop(event);
      removeLast();
      return;
    }
    const hit = hitTest(pixelOf(event), event.pointerType || 'mouse');
    if (hit?.part === 'vertex' && isOpenEnded(hit.object.type)) {
      stop(event);
      endPress();
      removeVertex(hit.object, hit.index);
    }
  }, true);
  // a click on the map that hit no object or drawing: pick the smallest shape around it
  map.on('click', (event) => {
    if (!active() || tool !== 'move') {
      return;
    }
    const at = toGame(event.containerPoint);
    const size = (object) => {
      const { radius: r, area } = store.measure(object);
      return area ?? Math.PI * r * r;
    };
    const around = store.state.objects
      .filter((object) => store.isVisible(object) && isArea(object) && store.contains(object, at))
      .sort((a, b) => size(a) - size(b));
    store.select(around[0]?.id ?? null);
  });

  function removeLast() {
    pts = pts.slice(0, -1);
    onChange();
  }

  function removeVertex(object, index) {
    if (object.pts.length <= (object.type === 'polygon' ? 3 : 2)) {
      onMessage(`A ${object.type} needs at least ${object.type === 'polygon' ? 3 : 2} points.`);
      return;
    }
    store.update(object.id, { pts: object.pts.filter((_, i) => i !== index) });
  }

  return {
    get tool() { return tool; },
    get placed() { return pts.length; },
    get snapping() { return snapping; },
    get radius() { return radius; },
    get repeat() { return Boolean(repeat[tool]); },
    setTool,
    finish,
    removeLast,

    setSnapping(on) {
      snapping = on;
      onChange();
    },
    setRepeat(on) {
      repeat = { ...repeat, [tool]: on };
      try {
        localStorage.setItem(REPEAT_KEY, JSON.stringify(repeat));
      } catch {
        // not remembered
      }
      onChange();
    },
    /* Typed radius: completes a circle that has its centre, otherwise it is
     * used for the next ones. */
    setRadius(value) {
      radius = value > 0 && value <= 1e9 ? value : null;
      onChange();
    },
    applyRadius() {
      if (tool === 'circle' && pts.length && radius) {
        make({ type: 'circle', pts, r: radius });
      }
    },

    /* Esc: a step back each time. Returns false when there was nothing to do. */
    escape() {
      if (press?.drag) {
        store.rollback();
        endPress();
        swallowClick = true;
      } else if (pts.length) {
        pts = [];
      } else if (tool !== 'move') {
        setTool('move');
      } else if (store.selected) {
        store.select(null);
      } else {
        return false;
      }
      onChange();
      return true;
    },

    setProjection(value) {
      endPress();
      pointers.clear();
      projection = value;
      radius = null;   // units differ between games
      setTool('move');
    },

    /* for view.render() */
    scene() {
      const selected = store.get(store.selected);
      return {
        draft: draft(),
        handles: tool === 'move' && selected && store.isVisible(selected)
          ? handlesOf(selected).map(({ at, kind }) => ({ at, kind })) : [],
        snap: snapTo && { x: snapTo.x, y: snapTo.y },
      };
    },
  };
}
