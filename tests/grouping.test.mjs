import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { groupings, objectKind } from '../js/grouping.js';

const kind = (name) => objectKind({ name });

test('the kind is the name without its numbering', () => {
  assert.equal(kind('Street lamp 12'), 'Street lamp');
  assert.equal(kind('Street lamp 1: despawns at 5000'), 'Street lamp');
  assert.equal(kind('Elephant 1 (lap)'), 'Elephant (lap)');
  assert.equal(kind('Atom (appears later)'), 'Atom (appears later)');
  assert.equal(kind('TriggerCPU02_002'), 'TriggerCPU');
  assert.equal(kind('Cat Patrol07a'), 'Cat Patrol');
  assert.equal(kind('CHECK15_'), 'CHECK');
  assert.equal(kind('Platform f5bf'), 'Platform');
  assert.equal(kind('Water tower'), 'Water tower');
  assert.equal(kind('Loads: Voice Crypts 1 and 2'), 'Loads: Voice Crypts 1 and 2');
  assert.equal(kind('Octavio jumps: photo spot 2 to 13'), 'Octavio jumps: photo spot 2 to 13');
  assert.equal(kind("Carmelita's route, part 3"), "Carmelita's route");
  assert.equal(kind('0x242cd'), '');
  assert.equal(objectKind({}), '');
});

test('kindBy takes the kind from a parameter, or the name without it', () => {
  const style = { kindBy: 'guard' };
  assert.equal(objectKind({ name: 'Any Grunt01 A', parameters: { guard: 'Lizard' } }, style), 'Lizard');
  assert.equal(objectKind({ name: 'Duck patrol', parameters: {} }, style), 'Duck patrol');
});

test('single objects go to Other, and no groups when there is nothing to split', () => {
  const items = (...kinds) => kinds.map((k) => ({ kind: k, job: '' }));
  const [{ by, groups }] = groupings(items('Lamp', 'Sign', 'lamp', 'Tower', 'Log', 'Log'));
  assert.equal(by, 'kind');
  assert.deepEqual(groups.map((g) => [g.label, g.items.length]), [['Lamp', 2], ['Log', 2], ['Other', 2]]);
  assert.deepEqual(groupings(items('Lamp', 'Lamp')), []);
  assert.deepEqual(groupings(items('Lamp', 'Sign')), []);
});

test('jobs come first when at least half of the objects have one', () => {
  const a = { kind: 'Lock', job: 'A' };
  const b = { kind: 'Lock', job: 'B' };
  const none = { kind: 'Door', job: '' };
  assert.deepEqual(groupings([a, b, none, none]).map((g) => g.by), ['job', 'kind']);
  assert.deepEqual(groupings([a, none, none]).map((g) => g.by), ['kind', 'job']);
});

test('fake floor objects of Contessa\'s Jail', () => {
  const { objects } = JSON.parse(readFileSync(new URL('../hson/sly2_prague1_gamedata.hson', import.meta.url)));
  const items = objects.filter((item) => item.type === 'Fake Floor Object')
    .map((item) => ({ kind: objectKind(item), job: '' }));
  assert.deepEqual(groupings(items)[0].groups.map((g) => [g.label, g.items.length]),
    [['Log', 3], ['Street lamp', 22], ['Wire with 1 light bulb', 4], ['Wire with 2 light bulbs', 5], ['Other', 2]]);
});
