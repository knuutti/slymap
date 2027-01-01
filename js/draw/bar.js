/* The drawing toolbar at the map's left, and the bar at its top that holds
 * the chosen tool's or the selected drawing's options. */

import { TYPES } from './model.js';
import { isOpenEnded } from './tools.js';
import {
  el, icon, iconButton, labelled, colorField, iconField, positionField, radiusField, textField,
} from './fields.js';

export const TOOLS = [
  { id: 'move', key: 'V', title: 'Move and select' },
  { id: 'point', key: 'P', title: 'Point or marker' },
  { id: 'line', key: 'L', title: 'Line: distance between two points' },
  { id: 'route', key: 'R', title: 'Route: path through many points' },
  { id: 'polygon', key: 'G', title: 'Polygon' },
  { id: 'rect', key: 'B', title: 'Box' },
  { id: 'circle', key: 'C', title: 'Circle' },
  { id: 'text', key: 'T', title: 'Text' },
];

const HINTS = {
  point: ['Click to add a point'],
  text: ['Click where the text goes'],
  line: ['Click the start', 'Click the end'],
  rect: ['Click a corner', 'Click the opposite corner'],
  circle: ['Click the center', 'Click the edge, or type the radius'],
  route: ['Click the start', 'Click the next point', 'Click the next point; click it again to finish'],
  polygon: ['Click the first corner', 'Click the next corner', 'Click the next corner', 'Click the first corner to finish'],
};

const ToolbarControl = L.Control.extend({
  options: { position: 'topleft' },
  onAdd() {
    return this.options.element;
  },
});

export function createToolbar(map, store, tools, { onTogglePanel }) {
  const toolButtons = TOOLS.map(({ id, key, title }) => {
    const button = iconButton(id, `${title} (${key})`, () => tools.setTool(tools.tool === id ? 'move' : id));
    return { id, button };
  });
  const snap = iconButton('snap', 'Snap to objects and points (hold Alt to skip)', () => tools.setSnapping(!tools.snapping));
  const undo = iconButton('undo', 'Undo (Ctrl+Z)', () => store.undo());
  const redo = iconButton('redo', 'Redo (Ctrl+Y)', () => store.redo());
  const panel = iconButton('panel', 'Drawings: list, command line, sharing', onTogglePanel);
  const element = el('div', { className: 'draw-toolbar', role: 'toolbar', ariaLabel: 'Drawing tools' },
    ...toolButtons.map(({ button }) => button), el('hr'), snap, undo, redo, el('hr'), panel);
  L.DomEvent.disableClickPropagation(element);
  L.DomEvent.disableScrollPropagation(element);
  new ToolbarControl({ element }).addTo(map);

  return {
    update(panelOpen) {
      toolButtons.forEach(({ id, button }) => button.setAttribute('aria-pressed', String(tools.tool === id)));
      snap.setAttribute('aria-pressed', String(tools.snapping));
      panel.setAttribute('aria-pressed', String(panelOpen));
      undo.disabled = !store.canUndo();
      redo.disabled = !store.canRedo();
    },
    setVisible(visible) {
      element.hidden = !visible;
    },
  };
}

/* countInside(object) returns how many visible map objects an area holds, or
 * null when none are shown; offset() is how far a duplicate is moved. */
export function createBar(map, store, tools, { onMore, countInside, offset }) {
  const root = el('div', { className: 'draw-bar', hidden: true });
  map.getContainer().append(root);
  root.classList.add('leaflet-control');
  L.DomEvent.disableClickPropagation(root);
  L.DomEvent.disableScrollPropagation(root);
  let shownFor = null;   // what the bar was built for
  let fields = [];
  let refresh = () => {};
  let message = null;
  let messageTimer = 0;

  function buildTool() {
    const type = tools.tool;
    const target = { set: (patch) => store.setDefaults(type, patch) };
    const hint = el('span', { className: 'draw-hint' });
    const finish = el('button', { type: 'button', className: 'draw-text-button', textContent: 'Finish', onclick: () => tools.finish() });
    const repeat = el('input', { type: 'checkbox', onchange: () => tools.setRepeat(repeat.checked) });
    const color = colorField(target);
    const icons = type === 'point' ? iconField(target) : null;
    fields = [color, icons].filter(Boolean);

    let radius = null;
    if (type === 'circle') {
      radius = el('input', {
        className: 'draw-number', inputMode: 'decimal', placeholder: 'any', autocomplete: 'off',
        title: 'With a radius, one click on the center places the circle',
        oninput: () => tools.setRadius(Number(radius.value.replace(',', '.'))),
        onkeydown: (event) => {
          if (event.key === 'Enter') {
            tools.applyRadius();
          }
        },
      });
      radius.value = tools.radius ?? '';
    }
    root.replaceChildren(...[
      el('span', { className: 'draw-bar-icon', innerHTML: icon(type) }),
      hint,
      radius && labelled('Radius', { element: radius }).element,
      icons?.element,
      color.element,
      isOpenEnded(type) ? finish : null,
      el('label', { className: 'draw-repeat', title: 'Stay in this tool after each drawing' }, repeat, 'Keep drawing'),
      iconButton('close', 'Stop drawing (Esc)', () => tools.setTool('move')),
    ].filter(Boolean));

    refresh = () => {
      const steps = HINTS[type];
      hint.textContent = type === 'circle' && !tools.placed && tools.radius
        ? 'Click the center' : steps[Math.min(tools.placed, steps.length - 1)];
      repeat.checked = tools.repeat;
      finish.disabled = tools.placed < TYPES[type].min;
      const defaults = store.defaultsFor(type);
      fields.forEach((field) => field.update(defaults));
    };
  }

  function buildSelection(object) {
    const { id, type } = object;
    const target = { set: (patch, key) => store.update(id, patch, key) };
    const name = el('strong');
    const value = {
      point: positionField, circle: radiusField, text: textField,
    }[type]?.(store, id) ?? null;
    const info = el('span', { className: 'draw-hint' });
    const color = colorField(target);
    fields = [value, color].filter(Boolean);
    root.replaceChildren(...[
      el('span', { className: 'draw-bar-icon', innerHTML: icon(type) }),
      type === 'text' ? null : name,
      value && (type === 'circle' ? labelled('Radius', value).element : value.element),
      info,
      color.element,
      iconButton('copy', 'Duplicate', () => store.duplicate(id, offset())),
      iconButton('trash', 'Delete (Del)', () => store.remove(id)),
      iconButton('more', 'All properties', onMore),
    ].filter(Boolean));
    refresh = () => {
      const current = store.get(id);
      name.textContent = current.name;
      const inside = countInside(current);
      info.textContent = [
        ['line', 'route', 'rect', 'polygon'].includes(type) && store.value(current),
        inside !== null && `${inside} object${inside === 1 ? '' : 's'} inside`,
        current.locked && 'locked',
      ].filter(Boolean).join(' · ');
      fields.forEach((field) => field.update(current));
    };
  }

  function update() {
    const selected = tools.tool === 'move' ? store.get(store.selected) : null;
    const wanted = message ? `message:${message}` : tools.tool !== 'move' ? `tool:${tools.tool}`
      : selected ? `object:${selected.id}:${selected.type}` : null;
    if (wanted !== shownFor) {
      shownFor = wanted;
      refresh = () => {};
      root.hidden = !wanted;
      if (message) {
        root.replaceChildren(el('span', { className: 'draw-hint', role: 'status', textContent: message }));
      } else if (selected) {
        buildSelection(selected);
      } else if (wanted) {
        buildTool();
      }
    }
    refresh();
  }

  return {
    update,
    /* Shows a text in the bar for a few seconds. */
    message(text) {
      message = text;
      clearTimeout(messageTimer);
      messageTimer = setTimeout(() => {
        message = null;
        update();
      }, 3500);
      update();
    },
    /* Ready to type a text drawing's text over the placeholder. */
    focusText() {
      const input = root.querySelector('.draw-text-input');
      input?.focus();
      input?.select();
    },
    focusRadius() {
      root.querySelector('.draw-number')?.focus({ preventScroll: true });
    },
  };
}
