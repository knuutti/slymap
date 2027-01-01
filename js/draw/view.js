/* Draws the store's drawings as Leaflet layers above the map objects. The
 * layers take no input themselves; tools.js does the hit testing. */

import { rectCorners, measure } from './model.js';

const IMAGE_ICONS = {
  sly: 'icons/sly_sq.png', bentley: 'icons/bentley_sq.png', murray: 'icons/murray_sq.png',
  bottle: 'icons/bottle.png', treasure: 'icons/sly4_treasure.png', safe: 'icons/sly4_safe.png',
};
// in a 24 x 24 box, filled with the drawing's colour
const SHAPES = {
  dot: '<circle cx="12" cy="12" r="9"/>',
  ring: '<circle cx="12" cy="12" r="8" class="hollow"/><circle cx="12" cy="12" r="2"/>',
  square: '<rect x="4" y="4" width="16" height="16"/>',
  diamond: '<path d="M12 2l10 10-10 10L2 12z"/>',
  triangle: '<path d="M12 3l10 18H2z"/>',
  star: '<path d="M12 1.5l3.2 6.9 7.3.9-5.4 5.1 1.4 7.4L12 18.1l-6.5 3.7 1.4-7.4L1.5 9.3l7.3-.9z"/>',
  cross: '<path d="M5 2l7 7 7-7 3 3-7 7 7 7-3 3-7-7-7 7-3-3 7-7-7-7z"/>',
  flag: '<path d="M5 1h2.5v1.5H21l-4 5 4 5H7.5V23H5z"/>',
  pin: '<path d="M12 23C7 16 4 13 4 9a8 8 0 0 1 16 0c0 4-3 7-8 14z"/><circle cx="12" cy="9" r="3" class="hole"/>',
};
// the part of the icon that is on the position, when not the middle
const ANCHORS = { flag: [6 / 24, 1], pin: [0.5, 1] };
// icons with details need more room than a dot to be readable
const scaleOf = (icon) => icon in IMAGE_ICONS ? 1.9 : ['flag', 'pin'].includes(icon) ? 1.7 : ['star', 'triangle'].includes(icon) ? 1.3 : 1;

// px below its point that attached text starts at
export const ATTACHED_TEXT_OFFSET = 12;

export function iconHtml(icon, color) {
  return icon in IMAGE_ICONS
    ? `<img src="./${IMAGE_ICONS[icon]}" alt="" draggable="false">`
    : `<svg class="draw-icon" viewBox="0 0 24 24" aria-hidden="true" style="--c:${color}">${SHAPES[icon]}</svg>`;
}

const DASH = { solid: () => null, dashed: (w) => `${w * 3} ${w * 2.5}`, dotted: (w) => `0.1 ${w * 2.2}` };

export function createView(map, store) {
  map.createPane('drawShapes').style.zIndex = 450;   // above the objects (400)
  map.createPane('drawMarks').style.zIndex = 620;    // above map links (600), below popups (700)
  const renderer = L.svg({ pane: 'drawShapes', padding: 0.5 });
  const root = L.layerGroup().addTo(map);
  const drawn = new Map();    // id -> { signature, group }
  let projection = null;

  const toLatLng = (pt) => projection.toLatLng([pt.x, pt.y]);

  function mark(at, html, className, { size = null, anchor = [0.5, 0.5] } = {}) {
    return L.marker(toLatLng(at), {
      pane: 'drawMarks',
      interactive: false,
      keyboard: false,
      icon: L.divIcon({
        className: `draw-mark ${className}`,
        html,
        iconSize: size && [size, size],
        iconAnchor: size ? [size * anchor[0], size * anchor[1]] : [0, 0],
      }),
    });
  }

  function label(at, text, color, className = '') {
    const element = document.createElement('span');
    element.textContent = text;
    element.style.setProperty('--c', color);
    return mark(at, element, `draw-label ${className}`);
  }

  function arrow(from, to, color, width) {
    const [a, b] = [from, to].map((pt) => map.project(toLatLng(pt), 0));
    const angle = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
    const size = 10 + width * 3;
    return mark(to, `<svg viewBox="0 0 24 24" style="transform:rotate(${angle}deg);--c:${color}" class="draw-icon"><path d="M12 12L0 5v14z"/></svg>`,
      '', { size });
  }

  /* the topmost point of a circle on screen, for its label */
  function circleTop(center, r) {
    return [[r, 0], [-r, 0], [0, r], [0, -r]]
      .map(([dx, dy]) => ({ x: center.x + dx, y: center.y + dy }))
      .reduce((best, pt) => toLatLng(pt).lat > toLatLng(best).lat ? pt : best);
  }

  function build(object, pts, selected) {
    const group = L.layerGroup();
    const add = (layer) => group.addLayer(layer);
    const { type, color, width } = object;

    if (type === 'point') {
      const size = Math.round(object.size * scaleOf(object.icon));
      add(mark(pts[0], iconHtml(object.icon, color), `draw-point${selected ? ' selected' : ''}`,
        { size, anchor: ANCHORS[object.icon] }));
      const text = store.label(object);
      if (text) {
        add(label(pts[0], text, color, ANCHORS[object.icon] ? 'beside tall' : 'beside'));
      }
      return group;
    }
    if (type === 'text') {
      const element = document.createElement('span');
      element.textContent = object.text;
      element.style.color = color;
      element.style.fontSize = `${object.size}px`;
      if (object.pts[0].ref) {
        element.style.transform = `translate(-50%, ${ATTACHED_TEXT_OFFSET}px)`;
      }
      add(mark(pts[0], element, `draw-text${selected ? ' selected' : ''}`));
      return group;
    }

    const style = {
      renderer, interactive: false, color, weight: width, opacity: 1,
      dashArray: DASH[object.dash](width), fill: object.fill > 0, fillColor: color, fillOpacity: object.fill,
    };
    const size = measure(type, pts, object.r);
    const closed = type === 'polygon' || type === 'rect';
    const outline = type === 'rect' ? rectCorners(pts) : pts;
    const draw = (options) => {
      if (type === 'circle') {
        return L.circle(toLatLng(pts[0]), { ...options, radius: projection.toMapLength(size.radius) });
      }
      return closed ? L.polygon(outline.map(toLatLng), options) : L.polyline(outline.map(toLatLng), options);
    };
    if (selected) {
      add(draw({ ...style, color: '#ffffff', weight: width + 4, opacity: 0.45, dashArray: null, fill: false }));
    }
    add(draw({ ...style, ...(closed || type === 'circle' ? {} : { fill: false }) }));

    if (object.arrow && pts.length > 1) {
      add(arrow(pts.at(-2), pts.at(-1), color, width));
    }
    if (type === 'circle' && !object.pts[0].ref) {
      add(mark(pts[0], `<svg viewBox="0 0 24 24" class="draw-icon" style="--c:${color}"><path d="M10.5 3h3v7.5H21v3h-7.5V21h-3v-7.5H3v-3h7.5z"/></svg>`, '', { size: 16 }));
    }
    // each leg's length while the route is being looked at
    if (type === 'route' && selected && pts.length > 2) {
      size.segments.forEach((length, i) => add(label(middle(pts[i], pts[i + 1]), store.format(length), color, 'small')));
    }
    const text = store.label(object);
    if (text) {
      const at = {
        circle: () => circleTop(pts[0], size.radius),
        line: () => middle(pts[0], pts[1]),
        route: () => pts.at(-1),
      }[type]?.() ?? middleOf(outline);
      add(label(at, text, color, { route: 'beside', circle: 'above' }[type]));
    }
    return group;
  }

  /* Squares to drag on the selected drawing. */
  function buildHandles(handles) {
    const group = L.layerGroup();
    handles.forEach(({ at, kind }) => group.addLayer(mark(at, '', `draw-handle ${kind}`, { size: kind === 'insert' ? 8 : 10 })));
    return group;
  }

  function show(key, signature, make) {
    const old = drawn.get(key);
    if (old?.signature === signature) {
      return;
    }
    if (old) {
      root.removeLayer(old.group);
    }
    const group = make();
    root.addLayer(group);
    drawn.set(key, { signature, group });
  }

  return {
    setProjection(value) {
      projection = value;
      root.clearLayers();
      drawn.clear();
    },

    /* draft: the drawing being made, like a drawing in the store;
     * handles: [{ at, kind }]; snap: where a click would land, or null */
    render({ draft = null, handles = [], snap = null } = {}) {
      if (!projection) {
        return;
      }
      const keep = new Set();
      const put = (key, data, make) => {
        keep.add(key);
        show(key, JSON.stringify(data), make);
      };
      const objects = store.state.objects.filter(store.isVisible);
      // shapes in list order; a changed one has to keep its place below later ones
      let reorder = false;
      objects.forEach((object) => {
        const pts = store.points(object);
        const selected = object.id === store.selected;
        const before = drawn.get(object.id)?.group;
        put(object.id, [object, pts, selected], () => build(object, pts, selected));
        reorder ||= drawn.get(object.id).group !== before;
      });
      if (reorder) {
        objects.forEach(({ id }) => drawn.get(id).group.eachLayer((layer) => layer.bringToFront?.()));
      }
      if (draft) {
        put('draft', draft, () => build(draft, draft.pts.map(store.resolve), true));
      }
      if (handles.length) {
        put('handles', handles, () => buildHandles(handles));
      }
      if (snap) {
        put('snap', snap, () => mark(snap, '', 'draw-snap', { size: 22 }));
      }
      drawn.forEach(({ group }, key) => {
        if (!keep.has(key)) {
          root.removeLayer(group);
          drawn.delete(key);
        }
      });
    },
  };
}

export const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function middleOf(points) {
  const sum = points.reduce((total, pt) => ({ x: total.x + pt.x, y: total.y + pt.y }));
  return { x: sum.x / points.length, y: sum.y / points.length };
}
