/* The command line of the Drawings panel: a small subset of GeoGebra's
 * input syntax. No DOM here.
 *
 *   (100, 200)   A = (100, 200, 50)   Lamp 13: -4293, -3933, 250
 *   c = Circle(A, 5000)   Route(A, B, (0, 0))   Distance(A, B) */

import { plain, distance, distance3d, isColor } from './model.js';

/* for the in-app help and suggestions */
export const COMMANDS = [
  { syntax: '(x, y)', insert: '(', example: '(100, 200)', help: 'Point. A third number is the height (Z). Plain "100, 200" works too.' },
  { syntax: 'A = (x, y)', insert: 'A = (', example: 'A = (100, 200)', help: 'Named point; moves A if it exists.' },
  { syntax: 'Circle(point, radius)', insert: 'Circle(', example: 'Circle(A, 5000)', help: 'Circle around a point.' },
  { syntax: 'Circle(point, point)', insert: 'Circle(', example: 'Circle(A, B)', help: 'Circle around the first point, through the second.' },
  { syntax: 'Line(point, point)', insert: 'Line(', example: 'Line(A, B)', help: 'Line with its length. Segment works too.' },
  { syntax: 'Route(point, point, …)', insert: 'Route(', example: 'Route(A, B, (0, 0))', help: 'Path through the points, with its total length.' },
  { syntax: 'Polygon(point, point, point, …)', insert: 'Polygon(', example: 'Polygon(A, B, (0, 0))', help: 'Area.' },
  { syntax: 'Box(corner, corner)', insert: 'Box(', example: 'Box(A, B)', help: 'Box between two opposite corners.' },
  { syntax: 'Box(center, width, height)', insert: 'Box(', example: 'Box(A, 400, 250)', help: 'Box around a point; width is along X, height along Y.' },
  { syntax: 'Text("text", point)', insert: 'Text("', example: 'Text("Jump here", A)', help: 'Text on the map.' },
  { syntax: 'Distance(point, point)', insert: 'Distance(', example: 'Distance(A, B)', help: 'Shows the distance, also in 3D when both have a height.' },
  { syntax: 'Midpoint(point, point)', insert: 'Midpoint(', example: 'Midpoint(A, B)', help: 'Point halfway between.' },
  { syntax: 'SetColor(name, color)', insert: 'SetColor(', example: 'SetColor(A, red)', help: 'A color name or "#ff8800".' },
  { syntax: 'Rename(name, "new name")', insert: 'Rename(', example: 'Rename(A, "Lamp 13")', help: 'Names with spaces need quotes: Circle("Lamp 13", 5000).' },
  { syntax: 'Show(name) / Hide(name)', insert: 'Hide(', example: 'Hide(A)', help: 'Turns a drawing on or off.' },
  { syntax: 'Delete(name)', insert: 'Delete(', example: 'Delete(A)', help: 'Removes a drawing.' },
];

export const COLORS = {
  red: '#ff5c5c', orange: '#ff9f43', yellow: '#ffd93d', green: '#3ddc84', cyan: '#42d4f4',
  blue: '#4da3ff', purple: '#c77dff', pink: '#ff7ab8', white: '#ffffff', black: '#000000',
  gray: '#a0a0a0', grey: '#a0a0a0',
};

/* ------------------------------------------------- pasted coordinates */

const NUMBER = '([-+]?\\d+(?:\\.\\d+)?)';
const axis = (name) => `(?:${name}\\s*[:=]\\s*)?${NUMBER}`;
const SEPARATOR = '\\s*[,;\\s]\\s*';
const COORDINATES = new RegExp(
  `^[(\\[{]?\\s*${axis('x')}${SEPARATOR}${axis('y')}(?:${SEPARATOR}${axis('z')})?\\s*[)\\]}]?$`, 'i');

/* "100, 200", "X: 100 ; Y: 200", "[1 2 3]" ... -> { x, y, z? } or null */
export function parseCoordinates(text) {
  const match = text.trim().match(COORDINATES);
  if (!match) {
    return null;
  }
  const [x, y, z] = match.slice(1).map(Number);
  return { x, y, ...(match[3] === undefined ? {} : { z }) };
}

/* -------------------------------------------------------------- parsing */

const TOKEN = /\s*(?:(\d+(?:\.\d*)?(?:e[-+]?\d+)?|\.\d+)|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(#[0-9a-f]+)|([\p{L}_][\p{L}\p{N}_]*)|([-+*/^(),]))/iuy;

function tokenize(text) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.trimEnd().length) {
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(text);
    if (!match) {
      throw new Error(`Can't read "${text.slice(at).trim()}".`);
    }
    const [, num, double, single, hex, word, symbol] = match;
    if (num !== undefined) tokens.push({ kind: 'number', value: Number(num) });
    else if (double !== undefined || single !== undefined) {
      tokens.push({ kind: 'string', value: (double ?? single).replace(/\\(.)/g, '$1') });
    } else if (hex) tokens.push({ kind: 'string', value: hex });
    else if (word) tokens.push({ kind: 'word', value: word });
    else tokens.push({ kind: symbol });
  }
  return tokens;
}

/* Values: { num }, { pt: {x, y, z?}, ref? }, { str }, { word }, { object },
 * { spec } (a drawing to make) and { run, message } (an action). */
function evaluate(text, store) {
  const tokens = tokenize(text);
  let position = 0;
  const peek = () => tokens[position]?.kind;
  const next = () => tokens[position++];
  const expect = (kind) => {
    if (peek() !== kind) {
      throw new Error(kind === ')' ? 'A closing ) is missing.' : `Expected ${kind}`);
    }
    return next();
  };

  const objectValue = (object) => object.type === 'point'
    ? { pt: { ...object.pts[0] }, ref: object.id, object } : { object };
  const named = (name) => {
    const object = store.byName(name);
    return object && objectValue(object);
  };

  function list() {
    const items = [];
    if (peek() !== ')') {
      items.push(sum());
      while (peek() === ',') {
        next();
        items.push(sum());
      }
    }
    expect(')');
    return items;
  }

  function primary() {
    const token = next();
    switch (token?.kind) {
      case 'number': return { num: token.value };
      case '-': return combine('*', { num: -1 }, power());
      case '+': return power();
      case 'string': return { ...named(token.value), str: token.value };
      case 'word': {
        if (peek() === '(') {
          next();
          return call(token.value, list(), store);
        }
        return named(token.value) ?? { word: token.value };
      }
      case '(': {
        const items = list();
        if (items.length === 1) {
          return items[0];
        }
        if (items.length < 2 || items.length > 3) {
          throw new Error('A point needs X and Y, for example (100, 200).');
        }
        const [x, y, z] = items.map(toNumber);
        return { pt: { x, y, ...(items.length === 3 ? { z } : {}) } };
      }
      default: throw new Error(token ? `Unexpected "${token.kind}".` : 'The command is not complete.');
    }
  }
  function power() {
    const base = primary();
    if (peek() === '^') {
      next();
      return { num: toNumber(base) ** toNumber(power()) };
    }
    return base;
  }
  function product() {
    let value = power();
    while (peek() === '*' || peek() === '/') {
      value = combine(next().kind, value, power());
    }
    return value;
  }
  function sum() {
    let value = product();
    while (peek() === '+' || peek() === '-') {
      value = combine(next().kind, value, product());
    }
    return value;
  }

  const value = sum();
  if (position < tokens.length) {
    const rest = tokens[position];
    throw new Error(`Unexpected "${rest.value ?? rest.kind}".`);
  }
  return value;
}

function unknown(value) {
  if (value.word !== undefined || value.str !== undefined) {
    return new Error(`Nothing is named "${value.word ?? value.str}".`);
  }
  return null;
}

function toNumber(value) {
  if (!Number.isFinite(value?.num)) {
    throw unknown(value ?? {}) ?? new Error('Expected a number.');
  }
  return value.num;
}

function toPoint(value) {
  if (!value?.pt) {
    throw unknown(value ?? {}) ?? new Error('Expected a point, such as A or (100, 200).');
  }
  return value.pt;
}

/* keeps the drawing attached to a named point */
const toRef = (value) => {
  const pt = toPoint(value);
  return value.ref ? { ref: value.ref } : pt;
};

function toObject(value) {
  if (!value?.object) {
    throw unknown(value ?? {}) ?? new Error('Expected the name of a drawing.');
  }
  return value.object;
}

const axes = (...points) => points.every((pt) => 'z' in pt) ? ['x', 'y', 'z'] : ['x', 'y'];
const mapAxes = (names, fn) => ({ pt: Object.fromEntries(names.map((name) => [name, fn(name)])) });

function combine(operator, a, b) {
  if (a.pt && b.pt && (operator === '+' || operator === '-')) {
    const sign = operator === '+' ? 1 : -1;
    // (10, 0) added to a point with a height keeps the height
    return mapAxes(axes(a.pt), (name) => a.pt[name] + sign * (b.pt[name] ?? 0));
  }
  if (operator === '*' && a.pt) {
    return combine('*', b, a);
  }
  if (b.pt && operator === '*') {
    return mapAxes(axes(b.pt), (name) => toNumber(a) * b.pt[name]);
  }
  if (a.pt && operator === '/') {
    return mapAxes(axes(a.pt), (name) => a.pt[name] / toNumber(b));
  }
  const [x, y] = [toNumber(a), toNumber(b)];
  return { num: { '+': x + y, '-': x - y, '*': x * y, '/': x / y }[operator] };
}

/* ------------------------------------------------------------- commands */

function count(args, min, max, syntax) {
  if (args.length < min || args.length > max) {
    throw new Error(`Use ${syntax}.`);
  }
}

const shape = (type, min, max, syntax) => (args) => {
  count(args, min, max, syntax);
  return { spec: { type, pts: args.map(toRef) } };
};

const visibility = (visible) => (args, store) => {
  count(args, 1, 1, visible ? 'Show(name)' : 'Hide(name)');
  const { id } = toObject(args[0]);
  return { run: () => store.update(id, { visible }) };
};

const line = shape('line', 2, 2, 'Line(point, point)');
const route = shape('route', 2, Infinity, 'Route(point, point, …)');

function box(args) {
  count(args, 2, 3, 'Box(corner, corner) or Box(center, width, height)');
  if (args.length === 2) {
    return { spec: { type: 'rect', pts: args.map(toRef) } };
  }
  const center = toPoint(args[0]);
  const [width, height] = [toNumber(args[1]), toNumber(args[2])].map(Math.abs);
  return {
    spec: {
      type: 'rect',
      pts: [-0.5, 0.5].map((side) => ({ x: center.x + side * width, y: center.y + side * height })),
    },
  };
}

const FUNCTIONS = {
  point: (args) => {
    count(args, 1, 3, 'Point(x, y)');
    if (args.length === 1) {
      return { pt: { ...toPoint(args[0]) } };
    }
    const [x, y, z] = args.map(toNumber);
    return { pt: { x, y, ...(args.length === 3 ? { z } : {}) } };
  },
  circle: (args) => {
    count(args, 2, 2, 'Circle(point, radius) or Circle(point, point)');
    const center = toRef(args[0]);
    if (args[1].pt) {
      if (!(distance(toPoint(args[0]), args[1].pt) > 0)) {
        throw new Error('The two points of a circle can\'t be in the same place.');
      }
      return { spec: { type: 'circle', pts: [center, toRef(args[1])] } };
    }
    const r = toNumber(args[1]);
    if (!(r > 0)) {
      throw new Error('The radius has to be more than 0.');
    }
    return { spec: { type: 'circle', pts: [center], r } };
  },
  line,
  segment: line,
  route,
  polyline: route,
  path: route,
  polygon: shape('polygon', 3, Infinity, 'Polygon(point, point, point, …)'),
  box,
  rectangle: box,
  text: (args) => {
    count(args, 2, 2, 'Text("text", point)');
    return { spec: { type: 'text', text: String(args[0].str ?? args[0].word ?? plain(toNumber(args[0]))) || 'Text', pts: [toRef(args[1])] } };
  },
  distance: (args, store) => {
    count(args, 2, 2, 'Distance(point, point)');
    const [a, b] = args.map(toPoint);
    const space = distance3d(a, b);
    return {
      num: distance(a, b),
      message: `Distance: ${store.format(distance(a, b))}${space === null ? '' : ` (3D: ${store.format(space)})`}`,
    };
  },
  length: (args) => {
    count(args, 1, 1, 'Length(name)');
    return { object: toObject(args[0]), length: true };
  },
  midpoint: (args) => {
    count(args, 2, 2, 'Midpoint(point, point)');
    const [a, b] = args.map(toPoint);
    return mapAxes(axes(a, b), (name) => (a[name] + b[name]) / 2);
  },
  x: (args) => ({ num: toPoint(args[0]).x }),
  y: (args) => ({ num: toPoint(args[0]).y }),
  z: (args) => ({ num: toPoint(args[0]).z ?? 0 }),
  sqrt: (args) => ({ num: Math.sqrt(toNumber(args[0])) }),
  abs: (args) => ({ num: Math.abs(toNumber(args[0])) }),
  setcolor: (args, store) => {
    count(args, 2, 2, 'SetColor(name, color)');
    const { id } = toObject(args[0]);
    const name = String(args[1].str ?? args[1].word ?? '').toLowerCase();
    const color = Object.hasOwn(COLORS, name) ? COLORS[name] : name.replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3');
    if (!isColor(color)) {
      throw new Error(`Colors: ${Object.keys(COLORS).filter((key) => key !== 'grey').join(', ')} or "#ff8800".`);
    }
    return { run: () => store.update(id, { color }) };
  },
  rename: (args, store) => {
    count(args, 2, 2, 'Rename(name, "new name")');
    const { id } = toObject(args[0]);
    const name = args[1].str ?? args[1].word ?? args[1].object?.name;
    if (!name?.trim()) {
      throw new Error('Use Rename(name, "new name").');
    }
    return { run: () => store.rename(id, name) };
  },
  show: visibility(true),
  hide: visibility(false),
  delete: (args, store) => {
    const ids = args.map((arg) => toObject(arg).id);
    count(args, 1, Infinity, 'Delete(name)');
    return { run: () => store.remove(ids) };
  },
};

function call(name, args, store) {
  const key = name.toLowerCase();
  if (!Object.hasOwn(FUNCTIONS, key)) {
    throw new Error(`There is no command "${name}".`);
  }
  const value = FUNCTIONS[key](args, store);
  if (value.length === true) {
    const size = store.measure(value.object);
    const num = size.length ?? size.perimeter ?? 2 * Math.PI * size.radius;
    return { num: toNumber({ num }), message: `Length: ${store.format(num)}` };
  }
  return value;
}

/* What a value draws, or null. */
function toSpec(value) {
  if (value.spec) {
    return value.spec;
  }
  return value.pt ? { type: 'point', pts: [{ ...value.pt }] } : null;
}

function checkSize(spec) {
  const ok = spec.pts.every((pt) => pt.ref || ['x', 'y', 'z'].every((name) => !(name in pt) || Math.abs(pt[name]) <= 1e9));
  if (!ok || spec.r > 1e9) {
    throw new Error('That number is too large.');
  }
}

/* Gives an existing drawing a new definition; its style stays. */
export function redefine(store, object, text) {
  const coordinates = parseCoordinates(text);
  const spec = toSpec(coordinates ? { pt: coordinates } : evaluate(text, store));
  if (!spec) {
    throw new Error('Expected a point or a shape.');
  }
  checkSize(spec);
  if (object.type !== spec.type) {
    throw new Error(`"${object.name}" is already used by another kind of drawing.`);
  }
  store.edit(() => {
    const target = store.get(object.id);
    delete target.r;
    Object.assign(target, spec);
    store.selected = object.id;
  });
}

/* Runs one line. Returns a message to show, or ''. Throws an Error with a
 * readable message when it can't be done; nothing is changed then. */
export function runCommand(store, input) {
  const text = input.trim();
  const coordinates = parseCoordinates(text);
  if (coordinates) {
    const spec = toSpec({ pt: coordinates });
    checkSize(spec);
    store.add(spec);
    return '';
  }

  const assignment = text.match(/^(?:"([^"]+)"|([^=:()",]+?))\s*[=:]\s*(.+)$/);
  const name = assignment && (assignment[1] ?? assignment[2]).trim();
  const body = assignment ? assignment[3] : text;
  const existing = name && store.byName(name);
  if (existing && existing.name === name) {
    redefine(store, existing, body);
    return '';
  }
  const pasted = name && parseCoordinates(body);
  const value = pasted ? { pt: pasted } : evaluate(body, store);

  if (value.run) {
    if (name) {
      throw new Error('This command has no result to name.');
    }
    value.run();
    return '';
  }
  if (!name && value.object) {
    store.select(value.object.id);
    return '';
  }
  const spec = toSpec(value);
  if (spec) {
    checkSize(spec);
    store.add({ ...spec, ...(name ? { name } : {}) });
    return '';
  }
  if (value.num !== undefined && !name) {
    toNumber(value);
    return value.message ?? `= ${plain(value.num)}`;
  }
  throw unknown(value) ?? new Error('Only points and shapes can be named.');
}

/* A drawing as the command that makes it. */
export function definition(store, object) {
  const quote = (value) => `"${value.replace(/["\\]/g, '\\$&')}"`;
  const point = (pt) => {
    if (pt.ref) {
      const { name } = store.get(pt.ref);
      return /^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) ? name : quote(name);
    }
    return `(${['x', 'y', 'z'].filter((key) => key in pt).map((key) => plain(pt[key])).join(', ')})`;
  };
  const pts = object.pts.map(point);
  switch (object.type) {
    case 'point': return pts[0];
    case 'circle': return `Circle(${pts[0]}, ${pts[1] ?? plain(object.r)})`;
    case 'text': return `Text(${quote(object.text)}, ${pts[0]})`;
    case 'rect': return `Box(${pts.join(', ')})`;
    default: return `${object.type[0].toUpperCase()}${object.type.slice(1)}(${pts.join(', ')})`;
  }
}
