/* Drawings of one map: state, undo, saving, validation and measurements.
 * No DOM or Leaflet here. See docs/drawing-tools.md for the data model. */

export const TYPES = {
  point: { label: 'Point', prefix: '', min: 1, max: 1 },
  line: { label: 'Line', prefix: 'l', min: 2, max: 2 },
  route: { label: 'Route', prefix: 'r', min: 2, max: Infinity },
  polygon: { label: 'Polygon', prefix: 'p', min: 3, max: Infinity },
  rect: { label: 'Box', prefix: 'b', min: 2, max: 2 },
  circle: { label: 'Circle', prefix: 'c', min: 1, max: 2 },
  text: { label: 'Text', prefix: 't', min: 1, max: 1 },
};

export const ICON_NAMES = ['dot', 'ring', 'square', 'diamond', 'triangle', 'star', 'cross', 'flag', 'pin',
  'sly', 'bentley', 'murray', 'bottle', 'treasure', 'safe'];
export const LABELS = ['none', 'name', 'value', 'both'];
export const DASHES = ['solid', 'dashed', 'dotted'];

const STYLE = {
  point: { color: '#ff5c5c', label: 'name', icon: 'dot', size: 14 },
  line: { color: '#4da3ff', label: 'value', width: 3, dash: 'solid', arrow: false },
  route: { color: '#3ddc84', label: 'value', width: 4, dash: 'solid', arrow: true },
  polygon: { color: '#c77dff', label: 'none', width: 2, dash: 'solid', fill: 0.2 },
  rect: { color: '#c77dff', label: 'none', width: 2, dash: 'solid', fill: 0.2 },
  circle: { color: '#ff9f43', label: 'value', width: 2, dash: 'solid', fill: 0.1 },
  text: { color: '#ffffff', size: 16 },
};
export const styleDefaults = (type) => ({ ...STYLE[type] });

const MAX_OBJECTS = 3000;
const MAX_POINTS = 5000;
const MAX_UNDO = 100;
const STORAGE_PREFIX = 'slymap.drawings.';
const DEFAULTS_KEY = 'slymap.drawDefaults';

/* ------------------------------------------------------------- geometry */

export const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

/* 3D distance, or null unless both ends have a height */
export const distance3d = (a, b) => Number.isFinite(a.z) && Number.isFinite(b.z)
  ? Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) : null;

export const rectCorners = ([a, b]) =>
  [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }];

function insidePolygon(points, { x, y }) {
  let inside = false;
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  });
  return inside;
}

/* Measurements of a drawing whose points are resolved to coordinates. */
export function measure(type, pts, r) {
  if (type === 'circle') {
    return { radius: r ?? (pts[1] ? distance(pts[0], pts[1]) : 0) };
  }
  if (type === 'line' || type === 'route') {
    const segments = pts.slice(1).map((p, i) => distance(pts[i], p));
    const segments3d = pts.slice(1).map((p, i) => distance3d(pts[i], p));
    const sum = (values) => values.reduce((total, value) => total + value, 0);
    return { segments, length: sum(segments), length3d: segments3d.includes(null) ? null : sum(segments3d) };
  }
  if (type === 'polygon' || type === 'rect') {
    const ring = type === 'rect' ? rectCorners(pts) : pts;
    let twice = 0;
    let perimeter = 0;
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      twice += a.x * b.y - b.x * a.y;
      perimeter += distance(a, b);
    });
    return { area: Math.abs(twice) / 2, perimeter };
  }
  return {};
}

/* Whether p is inside a circle, polygon or box. */
export function contains(type, pts, r, p) {
  if (type === 'circle') {
    return distance(pts[0], p) <= measure(type, pts, r).radius;
  }
  return insidePolygon(type === 'rect' ? rectCorners(pts) : pts, p);
}

/* up to 3 decimals, without trailing zeros */
export const plain = (value) => String(Number(value.toFixed(3)) || 0);

/* ----------------------------------------------------------- validation */

const number = (value, min, max, fallback) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
const oneOf = (value, options, fallback) => options.includes(value) ? value : fallback;
const text = (value, length) => typeof value === 'string' ? value.slice(0, length) : '';
export const isColor = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const COORD_LIMIT = 1e9;
const isCoord = (value) => Number.isFinite(value) && Math.abs(value) <= COORD_LIMIT;

function cleanStyle(type, raw) {
  const base = STYLE[type];
  const style = { color: isColor(raw.color) ? raw.color.toLowerCase() : base.color };
  if ('label' in base) style.label = oneOf(raw.label, LABELS, base.label);
  if ('icon' in base) style.icon = oneOf(raw.icon, ICON_NAMES, base.icon);
  if ('size' in base) style.size = number(raw.size, 8, 48, base.size);
  if ('width' in base) style.width = number(raw.width, 1, 12, base.width);
  if ('dash' in base) style.dash = oneOf(raw.dash, DASHES, base.dash);
  if ('arrow' in base) style.arrow = typeof raw.arrow === 'boolean' ? raw.arrow : base.arrow;
  if ('fill' in base) style.fill = number(raw.fill, 0, 1, base.fill);
  return style;
}

function emptyState() {
  return { v: 1, nextId: 2, active: 1, layers: [{ id: 1, name: 'Layer 1', visible: true, open: true }], objects: [] };
}

/* Saved data, files and links -> a valid state; whatever is broken is left
 * out. Throws when it isn't drawing data at all. */
export function sanitize(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.objects)) {
    throw new Error('This is not a SlyMap drawing.');
  }
  const isId = (id) => Number.isSafeInteger(id) && id > 0 && id < 1e12;
  const used = new Set();
  const fresh = (id) => isId(id) && !used.has(id) && used.add(id);

  const layers = (Array.isArray(raw.layers) ? raw.layers : []).slice(0, 200)
    .filter((layer) => layer && fresh(layer.id))
    .map((layer) => ({
      id: layer.id,
      name: text(layer.name, 80) || 'Layer',
      visible: layer.visible !== false,
      open: layer.open !== false,
      ...(typeof layer.source === 'string' ? { source: layer.source.slice(0, 80) } : {}),
    }));
  const candidates = raw.objects.slice(0, MAX_OBJECTS)
    .filter((object) => object && Object.hasOwn(TYPES, object.type) && Array.isArray(object.pts) && fresh(object.id));
  if (!layers.length) {
    let id = 1;
    while (used.has(id)) id++;
    used.add(id);
    layers.push({ id, name: 'Layer 1', visible: true, open: true });
  }
  const pointIds = new Set(candidates
    .filter(({ type, pts }) => type === 'point' && isCoord(pts[0]?.x) && isCoord(pts[0]?.y)).map(({ id }) => id));
  const names = new Set();

  const objects = candidates.map((object) => {
    const { type } = object;
    const { min, max } = TYPES[type];
    const pts = object.pts.slice(0, Math.min(max, MAX_POINTS)).map((pt) => {
      if (type !== 'point' && pointIds.has(pt?.ref)) {
        return { ref: pt.ref };
      }
      return isCoord(pt?.x) && isCoord(pt?.y)
        ? { x: pt.x, y: pt.y, ...(isCoord(pt.z) ? { z: pt.z } : {}) } : null;
    });
    if (pts.length < min || pts.includes(null)) {
      return null;
    }
    const clean = {
      id: object.id,
      type,
      name: text(object.name, 80).trim() || `${TYPES[type].label} ${object.id}`,
      layer: layers.some(({ id }) => id === object.layer) ? object.layer : layers[0].id,
      visible: object.visible !== false,
      locked: object.locked === true,
      note: text(object.note, 2000),
      pts,
      ...cleanStyle(type, object),
    };
    if (type === 'circle' && pts.length === 1) {
      if (!(object.r > 0 && object.r <= COORD_LIMIT)) {
        return null;
      }
      clean.r = object.r;
    }
    if (type === 'text') {
      clean.text = text(object.text, 500) || 'Text';
    }
    clean.name = uniqueName(clean.name, names);
    names.add(clean.name);
    return clean;
  }).filter(Boolean);

  return {
    v: 1,
    nextId: Math.max(0, ...used) + 1,
    active: layers.some(({ id }) => id === raw.active) ? raw.active : layers[0].id,
    layers,
    objects,
  };
}

function uniqueName(name, taken) {
  let result = name;
  for (let i = 2; taken.has(result); i++) {
    result = `${name} (${i})`;
  }
  return result;
}

/* ---------------------------------------------------------------- store */

export function createStore(storage = null) {
  let key = null;
  let precision = 1;     // rounding of measured values: 1 / precision units
  let undo = [];
  let redo = [];
  let lastEdit = null;   // { key, time } of an edit that later ones join
  let editing = false;
  let gesture = null;    // state before a drag
  let saveFailed = false;
  const listeners = new Set();
  let defaults = {};
  try {
    defaults = JSON.parse(storage?.getItem(DEFAULTS_KEY)) ?? {};
  } catch {
    // none saved, or not readable
  }

  const emit = () => listeners.forEach((listener) => listener());
  const snapshot = () => JSON.stringify(store.state);

  function save() {
    if (!key || !storage) {
      return;
    }
    try {
      if (store.state.objects.length || store.state.layers.length > 1) {
        storage.setItem(STORAGE_PREFIX + key, snapshot());
      } else {
        storage.removeItem(STORAGE_PREFIX + key);
      }
      saveFailed = false;
    } catch {
      if (!saveFailed) {
        saveFailed = true;
        store.onSaveError?.();
      }
    }
  }

  function restore(json) {
    store.state = JSON.parse(json);
    if (!store.get(store.selected)) {
      store.selected = null;
    }
    lastEdit = null;
    save();
    emit();
  }

  const store = {
    state: emptyState(),
    selected: null,       // id of the selected drawing; not saved
    onSaveError: null,

    subscribe(listener) {
      listeners.add(listener);
    },

    /* Switches to a map's drawings. */
    load(mapKey, roundTo = 1) {
      key = mapKey;
      precision = roundTo;
      undo = [];
      redo = [];
      lastEdit = null;
      gesture = null;
      store.selected = null;
      store.state = emptyState();
      try {
        const saved = storage?.getItem(STORAGE_PREFIX + key);
        if (saved) {
          store.state = sanitize(JSON.parse(saved));
        }
      } catch (error) {
        console.warn('Could not read the saved drawings', error);
      }
      emit();
    },

    get: (id) => store.state.objects.find((object) => object.id === id) ?? null,
    layer: (id) => store.state.layers.find((layer) => layer.id === id) ?? null,
    isVisible: (object) => object.visible && store.layer(object.layer).visible,

    /* exact name first, then ignoring case */
    byName(name) {
      const { objects } = store.state;
      return objects.find((object) => object.name === name) ??
        objects.find((object) => object.name.toLowerCase() === name.toLowerCase()) ?? null;
    },

    select(id) {
      if (store.selected !== id) {
        store.selected = id;
        emit();
      }
    },

    /* --- changes --- */

    /* One undo step. Edits with the same key in quick succession (typing,
     * dragging a slider) become one step. */
    edit(change, editKey = null) {
      if (editing) {
        return change(store.state);   // part of the edit that is going on
      }
      const before = snapshot();
      const now = Date.now();
      const joined = editKey && lastEdit?.key === editKey && now - lastEdit.time < 1500;
      editing = true;
      let result;
      try {
        result = change(store.state);
      } finally {
        editing = false;
      }
      if (snapshot() !== before) {
        if (!joined) {
          undo.push(before);
          undo.splice(0, undo.length - MAX_UNDO);
        }
        redo = [];
        lastEdit = editKey ? { key: editKey, time: now } : null;
        save();
      }
      emit();
      return result;
    },

    /* View state such as an opened layer: saved, but not an undo step. */
    adjust(change) {
      change(store.state);
      save();
      emit();
    },

    /* A drag: begin(), any number of drag()s, then commit() or rollback(). */
    begin() {
      gesture = snapshot();
    },
    drag(change) {
      change(store.state);
      emit();
    },
    commit() {
      if (gesture && gesture !== snapshot()) {
        undo.push(gesture);
        undo.splice(0, undo.length - MAX_UNDO);
        redo = [];
        save();
      }
      gesture = null;
      lastEdit = null;
      emit();
    },
    rollback() {
      if (gesture) {
        const before = gesture;
        gesture = null;
        restore(before);
      }
    },

    canUndo: () => undo.length > 0,
    canRedo: () => redo.length > 0,
    undo() {
      if (undo.length && !gesture) {
        redo.push(snapshot());
        restore(undo.pop());
      }
    },
    redo() {
      if (redo.length && !gesture) {
        undo.push(snapshot());
        restore(redo.pop());
      }
    },

    /* --- objects --- */

    /* The style new drawings of a type get, remembered between visits. */
    defaultsFor: (type) => cleanStyle(type, defaults[type] ?? {}),
    setDefaults(type, patch) {
      defaults = { ...defaults, [type]: { ...defaults[type], ...patch } };
      try {
        storage?.setItem(DEFAULTS_KEY, JSON.stringify(defaults));
      } catch {
        // the style just isn't remembered
      }
      emit();
    },

    nextName(type) {
      const taken = new Set(store.state.objects.map(({ name }) => name.toLowerCase()));
      for (let i = 0; ; i++) {
        const name = type === 'point'
          ? String.fromCharCode(65 + i % 26) + (Math.floor(i / 26) || '')
          : TYPES[type].prefix + (i + 1);
        if (!taken.has(name.toLowerCase())) {
          return name;
        }
      }
    },

    freeName(name, exceptId = null) {
      return uniqueName(name.trim().slice(0, 80),
        new Set(store.state.objects.filter(({ id }) => id !== exceptId).map((object) => object.name)));
    },

    /* spec: { type, pts, r?, text?, name?, and any style }; selects it */
    add(spec) {
      return store.edit((state) => {
        if (state.objects.length >= MAX_OBJECTS) {
          throw new Error(`A map can have at most ${MAX_OBJECTS} drawings.`);
        }
        const layer = store.layer(state.active);
        layer.visible = true;   // drawing into a hidden layer would look broken
        layer.open = true;
        const object = {
          visible: true, locked: false, note: '',
          ...store.defaultsFor(spec.type),
          ...spec,
          id: state.nextId++,
          layer: layer.id,
          name: spec.name ? store.freeName(spec.name) : store.nextName(spec.type),
        };
        state.objects.push(object);
        store.selected = object.id;
        return object;
      });
    },

    update(id, patch, editKey = null) {
      store.edit(() => {
        const object = store.get(id);
        if (object) {
          Object.assign(object, patch);
        }
      }, editKey && `${id}:${editKey}`);
    },

    rename(id, name) {
      if (name.trim()) {
        store.update(id, { name: store.freeName(name, id) });
      }
    },

    /* Drawings that used a removed point keep its position. */
    remove(ids) {
      const gone = new Set([ids].flat());
      store.edit((state) => {
        state.objects.forEach((object) => {
          if (!gone.has(object.id)) {
            object.pts = object.pts.map((pt) => gone.has(pt.ref) ? { ...store.resolve(pt) } : pt);
          }
        });
        state.objects = state.objects.filter(({ id }) => !gone.has(id));
        if (gone.has(store.selected)) {
          store.selected = null;
        }
      });
    },

    /* A copy next to the original, no longer attached to its points. */
    duplicate(id, offset) {
      const { id: _, layer, name, ...rest } = store.get(id);
      const pts = rest.pts.map((pt) => {
        const at = store.resolve(pt);
        return { ...at, x: at.x + offset.x, y: at.y + offset.y };
      });
      return store.add({ ...structuredClone(rest), pts, locked: false });
    },

    /* --- layers --- */

    addLayer(name) {
      return store.edit((state) => {
        const layer = {
          id: state.nextId++, name: name ?? `Layer ${state.layers.length + 1}`, visible: true, open: true,
        };
        state.layers.push(layer);
        state.active = layer.id;
        return layer;
      });
    },

    removeLayer(id) {
      store.edit((state) => {
        store.remove(state.objects.filter((object) => object.layer === id).map((object) => object.id));
        state.layers = state.layers.filter((layer) => layer.id !== id);
        if (!state.layers.length) {
          state.layers.push({ id: state.nextId++, name: 'Layer 1', visible: true, open: true });
        }
        if (!store.layer(state.active)) {
          state.active = state.layers[0].id;
        }
      });
    },

    clear() {
      store.edit((state) => {
        Object.assign(state, emptyState(), { nextId: state.nextId + 1, active: state.nextId });
        state.layers[0].id = state.active;
        store.selected = null;
      });
    },

    /* Adds another set of drawings as new layers. With a source (the share
     * link it came from) the same set isn't added twice: returns false. */
    merge(raw, source = null) {
      const added = sanitize(raw);
      if (source && store.state.layers.some((layer) => layer.source === source)) {
        return false;
      }
      if (!added.objects.length) {
        throw new Error('There are no drawings in it.');
      }
      store.edit((state) => {
        if (state.objects.length + added.objects.length > MAX_OBJECTS) {
          throw new Error(`A map can have at most ${MAX_OBJECTS} drawings.`);
        }
        if (!state.objects.length && state.layers.length === 1) {
          state.layers = [];   // nothing here yet: no empty "Layer 1" on top
        }
        const ids = new Map([...added.layers, ...added.objects].map(({ id }) => [id, state.nextId++]));
        added.layers.forEach((layer) => {
          const { source: _, ...rest } = layer;
          state.layers.push({ ...rest, id: ids.get(layer.id), ...(source ? { source } : {}) });
        });
        added.objects.forEach((object) => {
          const name = store.freeName(object.name);
          state.objects.push({
            ...object,
            id: ids.get(object.id),
            layer: ids.get(object.layer),
            name,
            pts: object.pts.map((pt) => pt.ref ? { ref: ids.get(pt.ref) } : pt),
          });
        });
        state.active = ids.get(added.active);
      });
      return true;
    },

    /* --- reading --- */

    resolve: (pt) => pt.ref ? store.get(pt.ref).pts[0] : pt,
    points: (object) => object.pts.map(store.resolve),
    measure: (object) => measure(object.type, store.points(object), object.r),
    contains: (object, p) => contains(object.type, store.points(object), object.r, p),

    /* to the map's precision (about a pixel) */
    round: (value) => Math.round(value * precision) / precision,

    /* a measured value as text */
    format: (value) => plain(store.round(value)),

    /* What a drawing measures, in short: shown as its label and in the list. */
    value(object) {
      const { format } = store;
      const size = store.measure(object);
      const pts = store.points(object);
      switch (object.type) {
        case 'point': return `(${['x', 'y', 'z'].filter((axis) => axis in pts[0]).map((axis) => plain(pts[0][axis])).join(', ')})`;
        case 'circle': return `r ${object.r ? plain(object.r) : format(size.radius)}`;
        case 'rect': return `${format(Math.abs(pts[1].x - pts[0].x))} × ${format(Math.abs(pts[1].y - pts[0].y))}`;
        case 'polygon': return `area ${format(size.area)}`;
        case 'text': return object.text;
        default: return format(size.length);
      }
    },

    label(object) {
      const mode = object.label;
      if (object.type === 'text' || !mode || mode === 'none') {
        return '';
      }
      return [mode !== 'value' && object.name, mode !== 'name' && store.value(object)].filter(Boolean).join(': ');
    },
  };
  return store;
}
