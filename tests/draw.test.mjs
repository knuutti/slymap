import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, sanitize } from '../js/draw/model.js';
import { runCommand, parseCoordinates, definition, redefine, COMMANDS } from '../js/draw/commands.js';
import { encodeDrawing, decodeDrawing, fingerprint } from '../js/draw/share.js';

function memoryStorage() {
  const data = new Map();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
}
function setup(...lines) {
  const store = createStore();
  store.load('sly2/test', 1);
  lines.forEach((line) => runCommand(store, line));
  return store;
}
const fails = (store, line, pattern) => {
  const before = JSON.stringify(store.state);
  assert.throws(() => runCommand(store, line), pattern, line);
  assert.equal(JSON.stringify(store.state), before, `${line} changed something`);
};

test('coordinates in the forms people paste', () => {
  assert.deepEqual(parseCoordinates('100, 200'), { x: 100, y: 200 });
  assert.deepEqual(parseCoordinates('-4293.5 -3933 250'), { x: -4293.5, y: -3933, z: 250 });
  assert.deepEqual(parseCoordinates('X: 12 ; Y: -7'), { x: 12, y: -7 });
  assert.deepEqual(parseCoordinates('[1\t2\t3]'), { x: 1, y: 2, z: 3 });
  assert.equal(parseCoordinates('100'), null);
  assert.equal(parseCoordinates('1 2 3 4'), null);
  assert.equal(parseCoordinates('100 - 200'), null);
});

test('points: names, moving, free text names', () => {
  const store = setup('(1, 2)', '3, 4', 'Lamp 13: -4293, -3933, 250', 'A = (10, 20)');
  assert.deepEqual(store.state.objects.map(({ name }) => name), ['A', 'B', 'Lamp 13']);
  assert.deepEqual(store.byName('A').pts, [{ x: 10, y: 20 }]);
  assert.equal(store.byName('Lamp 13').pts[0].z, 250);
});

test('shapes follow the points they are attached to', () => {
  const store = setup('A = (0, 0)', 'B = (3, 4)', 'c = Circle(A, B)', 'd = Circle(A, 5000)', 'l = Line(A, B)');
  assert.equal(store.measure(store.byName('c')).radius, 5);
  runCommand(store, 'B = (6, 8)');
  assert.equal(store.measure(store.byName('c')).radius, 10);
  assert.equal(store.measure(store.byName('l')).length, 10);
  runCommand(store, 'd = Circle(A, 4000)');
  assert.equal(store.byName('d').r, 4000);
  runCommand(store, 'Delete(B)');
  assert.deepEqual(store.byName('l').pts[1], { x: 6, y: 8 });
});

test('expressions and results', () => {
  const store = setup('A = (0, 0, 0)', 'B = (30, 40, 120)', 'C = A + (10, -5)', 'M = Midpoint(A, B)',
    'Circle(A, Distance(A, B) * 2)', 'Box(A, 400, 200)', 'N = -2 * (1, 2)');
  assert.deepEqual(store.byName('C').pts[0], { x: 10, y: -5, z: 0 });
  assert.deepEqual(store.byName('M').pts[0], { x: 15, y: 20, z: 60 });
  assert.equal(store.byName('c1').r, 100);
  assert.deepEqual(store.byName('b1').pts, [{ x: -200, y: -100 }, { x: 200, y: 100 }]);
  assert.deepEqual(store.byName('N').pts[0], { x: -2, y: -4 });
  assert.equal(runCommand(store, 'Distance(A, B)'), 'Distance: 50 (3D: 130)');
  assert.equal(runCommand(store, '2 + 3 * 2^2'), '= 14');
  assert.equal(runCommand(store, 'Length(c1)'), 'Length: 628');
});

test('errors are readable and change nothing', () => {
  const store = setup('A = (0, 0)', 'Line(A, (5, 5))');
  fails(store, 'Circle(Q, 5)', /Nothing is named "Q"/);
  fails(store, 'Circle(A, -5)', /more than 0/);
  fails(store, 'Circle(A, A)', /same place/);
  fails(store, 'Circle(A, 5', /closing \)/);
  fails(store, 'Banana(A)', /no command "Banana"/);
  fails(store, 'constructor(A)', /no command/);
  fails(store, 'Polygon(A, A)', /Use Polygon/);
  fails(store, 'A = Circle((1, 1), 5)', /another kind/);
  fails(store, 'l1 + 2', /number/);
  fails(store, 'x1 = 5', /Only points/);
  fails(store, '(1, 2, 3, 4)', /X and Y/);
  fails(store, '(1e300, 2)', /too large/);
  fails(store, '1 / 0', /number/);
  fails(store, '@', /Can't read/);
  fails(store, 'SetColor(A, constructor)', /Colors:/);
});

test('actions', () => {
  const store = setup('A = (0, 0)', 'SetColor(A, red)', 'Rename(A, "My spot")', 'Circle("My spot", 50)', 'Hide("My spot")');
  const spot = store.byName('My spot');
  assert.equal(spot.color, '#ff5c5c');
  assert.equal(spot.visible, false);
  assert.equal(definition(store, store.byName('c1')), 'Circle("My spot", 50)');
  runCommand(store, 'SetColor(c1, #f80)');
  assert.equal(store.byName('c1').color, '#ff8800');
});

test('every example in the help works', () => {
  COMMANDS.forEach(({ example }) => runCommand(setup('A = (0, 0)', 'B = (100, 0)'), example));
});

test('a definition makes the same drawing again', () => {
  const store = setup('A = (1.5, 2, -3)', 'Route(A, (5, 6), (7, 8))', 'Polygon(A, (0, 1), (2, 2))', 'Circle(A, 12.5)',
    'Circle((0, 0), A)', 'Box(A, (9, 9))', 'Text("say \\"hi\\"", A)');
  store.state.objects.slice().forEach((object) => {
    const before = JSON.stringify(store.get(object.id));
    redefine(store, object, definition(store, object));
    assert.deepEqual(store.get(object.id), JSON.parse(before));
  });
});

test('what is inside', () => {
  const store = setup('Circle((0, 0), 10)', 'Polygon((0, 0), (10, 0), (0, 10))', 'Box((0, 0), (-5, 8))');
  const inside = (name, x, y) => store.contains(store.byName(name), { x, y });
  assert.deepEqual([inside('c1', 6, 8), inside('c1', 8, 8)], [true, false]);
  assert.deepEqual([inside('p1', 2, 2), inside('p1', 8, 8)], [true, false]);
  assert.deepEqual([inside('b1', -2, 2), inside('b1', 2, 2)], [true, false]);
});

test('undo, redo and joined edits', () => {
  const store = setup('A = (0, 0)');
  const { id } = store.byName('A');
  store.update(id, { color: '#111111' }, 'color');
  store.update(id, { color: '#222222' }, 'color');
  store.undo();
  assert.equal(store.get(id).color, '#ff5c5c');
  store.redo();
  assert.equal(store.get(id).color, '#222222');
  store.begin();
  store.drag(() => { store.get(id).pts[0].x = 5; });
  store.drag(() => { store.get(id).pts[0].x = 9; });
  store.commit();
  store.undo();
  assert.equal(store.get(id).pts[0].x, 0);
  store.undo();
  store.undo();
  assert.equal(store.state.objects.length, 0);
  assert.equal(store.canUndo(), false);
});

test('removing a layer is one undo step', () => {
  const store = setup('A = (0, 0)');
  const layer = store.addLayer('Route B');
  runCommand(store, 'B = (1, 1)');
  runCommand(store, 'Line(A, B)');
  store.removeLayer(layer.id);
  assert.deepEqual(store.state.objects.map(({ name }) => name), ['A']);
  store.undo();
  assert.equal(store.state.objects.length, 3);
  assert.equal(store.state.layers.length, 2);
  store.undo();
  assert.equal(store.state.objects.length, 2);
});

test('saved per map', () => {
  const storage = memoryStorage();
  const store = createStore(storage);
  store.load('sly2/a');
  runCommand(store, 'A = (1, 2)');
  store.load('sly2/b');
  assert.equal(store.state.objects.length, 0);
  store.load('sly2/a');
  assert.equal(store.byName('A').pts[0].y, 2);
  store.remove(store.byName('A').id);
  assert.equal(storage.getItem('slymap.drawings.sly2/a'), null);
  storage.setItem('slymap.drawings.sly2/a', '{broken');
  const warn = console.warn;
  console.warn = () => {};
  store.load('sly2/a');
  console.warn = warn;
  assert.equal(store.state.objects.length, 0);
});

test('share links: round trip, added once, next to own drawings', async () => {
  const from = setup('A = (1, 2, 3)', 'c = Circle(A, 5000)', 'SetColor(c, blue)', 'Text("äö <b>", A)');
  const link = await encodeDrawing(from.state);
  assert.match(link, /^[\w-]+$/);
  const to = setup('A = (9, 9)');
  assert.equal(to.merge(await decodeDrawing(link), fingerprint(link)), true);
  assert.equal(to.merge(await decodeDrawing(link), fingerprint(link)), false);
  assert.equal(to.state.objects.length, 4);
  assert.equal(to.state.layers.length, 2);
  const circle = to.byName('c');
  assert.equal(to.get(circle.pts[0].ref).name, 'A (2)');
  assert.equal(circle.color, '#4da3ff');
  await assert.rejects(decodeDrawing(link.slice(0, 20)), /broken/);
  await assert.rejects(decodeDrawing('%%%'), /broken/);
});

test('data from others is cleaned', () => {
  const clean = sanitize({
    layers: [{ id: 1, name: 5 }, null],
    objects: [
      { id: 2, type: 'point', pts: [{ x: 1, y: 1 }], color: 'red" onload="x', icon: 'nope', size: 1e9, extra: 1 },
      { id: 2, type: 'point', pts: [{ x: 1, y: 1 }] },
      { id: 3, type: 'circle', pts: [{ ref: 2 }], r: -5 },
      { id: 4, type: 'line', pts: [{ ref: 2 }, { ref: 99 }] },
      { id: 5, type: 'constructor', pts: [] },
      { id: 6, type: 'point', pts: [{ x: 'a', y: null }] },
      { id: 7, type: 'circle', pts: [{ ref: 6 }], r: 5 },
      { id: 8, type: 'circle', pts: [{ ref: 2 }], r: 5, layer: 77 },
    ],
  });
  assert.deepEqual(clean.objects.map(({ id }) => id), [2, 8]);
  assert.equal(clean.objects[0].color, '#ff5c5c');
  assert.equal(clean.objects[0].icon, 'dot');
  assert.equal(clean.objects[0].size, 48);
  assert.equal('extra' in clean.objects[0], false);
  assert.equal(clean.objects[1].layer, 1);
  assert.throws(() => sanitize([]), /not a SlyMap drawing/);
});
