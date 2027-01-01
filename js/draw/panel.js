/* The Drawings panel between the sidebar and the map: command line, layers
 * with their drawings, and the selected drawing's properties. Separate from
 * the object panel, which is about the map's own objects. */

import { TYPES } from './model.js';
import { COMMANDS, runCommand, definition } from './commands.js';
import { iconHtml } from './view.js';
import {
  el, icon, iconButton, labelled, nameField, textField, positionField, radiusField, definitionField,
  colorField, iconField, labelField, dashField, rangeField, checkField, measurements,
} from './fields.js';

const PANEL_STATE_KEY = 'slymap.drawPanelOpen';
const NARROW_SCREEN = window.matchMedia('(max-width: 700px)');

/* insideList(object) returns [{ label, count }] of the visible map objects in
 * an area, or null when none are shown. */
export function createPanel(root, store, {
  onResize, onToggle, onZoomTo, onShare, onExport, onImport, insideList,
}) {
  let open = false;
  let editor = null;       // { key, update }

  /* --- header and menu --- */

  const file = el('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: () => {
    if (file.files[0]) {
      onImport(file.files[0]);
    }
    file.value = '';
  } });
  const menu = el('div', { className: 'draw-menu', hidden: true, role: 'menu' });
  const clearItem = el('button', { type: 'button', role: 'menuitem', textContent: 'Delete all drawings', onclick: () => store.clear() });
  const shareItem = el('button', { type: 'button', role: 'menuitem', textContent: 'Copy share link', onclick: () => onShare() });
  const exportItem = el('button', { type: 'button', role: 'menuitem', textContent: 'Save to a file', onclick: () => onExport() });
  menu.append(shareItem, exportItem,
    el('button', { type: 'button', role: 'menuitem', textContent: 'Open a file…', onclick: () => file.click() }), clearItem);
  const menuButton = iconButton('menu', 'Share, save and open', () => { menu.hidden = !menu.hidden; });
  document.addEventListener('click', (event) => {
    if (!menuButton.contains(event.target)) {
      menu.hidden = true;
    }
  });

  /* --- command line --- */

  const history = [];
  let historyAt = 0;
  const command = el('input', {
    className: 'search draw-command', type: 'text', placeholder: '(100, 200) or Circle(A, 5000)',
    ariaLabel: 'Command line', autocomplete: 'off', spellcheck: false, autocapitalize: 'off',
  });
  const output = el('p', { className: 'draw-output', role: 'status' });
  const suggestions = el('div', { className: 'draw-suggestions', hidden: true });
  const help = el('div', { className: 'draw-help', hidden: true },
    el('p', { textContent: 'Type a command and press Enter. Paste several lines to run them all, for example a list of coordinates. ↑ brings back earlier commands.' }),
    ...COMMANDS.map(({ syntax, example, help: text }) => el('button', {
      type: 'button', title: `Try: ${example}`, onclick: () => insert(example),
    }, el('code', { textContent: syntax }), el('span', { textContent: text }))));
  const helpButton = el('button', {
    type: 'button', className: 'draw-button', textContent: '?', title: 'Command help', ariaLabel: 'Command help',
    onclick: () => {
      help.hidden = !help.hidden;
      helpButton.setAttribute('aria-pressed', String(!help.hidden));
    },
  });

  function insert(text) {
    command.value = text;
    command.focus();
    suggestions.hidden = true;
  }

  function say(text, isError = false) {
    output.textContent = text;
    output.classList.toggle('error', isError);
  }

  function suggest() {
    const word = command.value.trim().match(/(?:^|[=:(,]\s*)([a-z]+)$/i)?.[1].toLowerCase();
    const found = word ? COMMANDS.filter(({ insert: start }) => /^[A-Z]\w+\(/.test(start) && start.toLowerCase().startsWith(word)) : [];
    suggestions.hidden = !found.length;
    suggestions.replaceChildren(...found.map(({ syntax, insert: start }) => el('button', {
      type: 'button', textContent: syntax,
      // before the input loses focus
      onpointerdown: (event) => {
        event.preventDefault();
        command.value = command.value.trimEnd().slice(0, -word.length) + start;
        suggestions.hidden = true;
        command.focus();
      },
    })));
  }

  function run(text) {
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const failed = [];
    let result = '';
    lines.forEach((line) => {
      try {
        result = runCommand(store, line);
      } catch (error) {
        failed.push({ line, error });
      }
    });
    if (lines.length > 1) {
      say(failed.length
        ? `${lines.length - failed.length} of ${lines.length} lines done. "${failed[0].line.slice(0, 60)}": ${failed[0].error.message}`
        : `${lines.length} lines done.`, failed.length > 0);
    } else {
      say(failed[0]?.error.message ?? result, failed.length > 0);
    }
    return !failed.length;
  }

  command.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const text = command.value.trim();
      suggestions.hidden = true;
      if (!text) {
        return;
      }
      if (history.at(-1) !== text) {
        history.push(text);
      }
      historyAt = history.length;
      if (run(text)) {
        command.value = '';
      }
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      historyAt = Math.max(0, Math.min(history.length, historyAt + (event.key === 'ArrowUp' ? -1 : 1)));
      command.value = history[historyAt] ?? '';
      suggestions.hidden = true;
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      if (suggestions.hidden) {
        command.blur();
      }
      suggestions.hidden = true;
    }
  });
  command.addEventListener('input', () => {
    say('');
    suggest();
  });
  command.addEventListener('blur', () => { suggestions.hidden = true; });
  command.addEventListener('paste', (event) => {
    const text = event.clipboardData.getData('text');
    if (/\S[\r\n]+\s*\S/.test(text)) {
      event.preventDefault();
      run(text);
    }
  });

  /* --- layers --- */

  const list = el('div', { className: 'draw-list' });

  function renameLayer(layer, title) {
    const input = el('input', { className: 'search', value: layer.name, maxLength: 80, ariaLabel: 'Layer name' });
    let done = false;
    const finish = (keep) => {
      if (!done) {
        done = true;
        const name = input.value.trim();
        if (keep && name && name !== layer.name) {
          store.edit(() => { store.layer(layer.id).name = name; });
        } else {
          renderList();
        }
      }
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.stopPropagation();
        finish(event.key === 'Enter');
      }
    });
    title.replaceWith(input);
    input.focus();
    input.select();
  }

  /* The coloured mark in front of a row turns it on and off. */
  function toggle(visible, name, html, onclick) {
    return el('button', {
      type: 'button', className: `draw-toggle${visible ? ' on' : ''}`, innerHTML: html, onclick,
      title: visible ? 'Hide' : 'Show', ariaLabel: `Show ${name}`, ariaPressed: String(visible),
    });
  }

  function layerRow(layer, objects) {
    const active = layer.id === store.state.active;
    const title = el('button', {
      type: 'button', className: 'draw-layer-name', textContent: layer.name,
      title: active ? 'New drawings go here' : 'Draw in this layer',
      onclick: () => store.adjust((state) => { state.active = layer.id; }),
    });
    const expand = iconButton('expand', layer.open ? 'Close' : 'Open',
      () => store.adjust(() => { store.layer(layer.id).open = !layer.open; }));
    expand.classList.add('draw-expand');
    expand.ariaExpanded = String(layer.open);
    return el('div', { className: `draw-layer${active ? ' active' : ''}${layer.visible ? '' : ' off'}` },
      expand,
      toggle(layer.visible, layer.name, '<span class="draw-check"></span>',
        () => store.edit(() => { store.layer(layer.id).visible = !layer.visible; })),
      title,
      active ? el('span', { className: 'draw-tag', textContent: 'drawing here' }) : null,
      el('span', { className: 'object-count', textContent: objects.length }),
      iconButton('pencil', 'Rename layer', () => renameLayer(layer, title)),
      iconButton('trash', 'Delete layer and its drawings', () => store.removeLayer(layer.id)));
  }

  function objectRow(object, layer) {
    const mark = object.type === 'point'
      ? iconHtml(object.icon, object.color) : `<span style="color:${object.color}">${icon(object.type)}</span>`;
    const value = object.type === 'text' ? object.text : object.type === 'route' || object.type === 'polygon'
      ? store.value(object) : definition(store, object);
    return el('div', {
      className: `draw-object${object.id === store.selected ? ' selected' : ''}${object.visible && layer.visible ? '' : ' off'}`,
    },
    toggle(object.visible, object.name, mark, () => store.update(object.id, { visible: !object.visible })),
    el('button', {
      type: 'button', className: 'draw-object-name', title: 'Click to select, double-click to go to it',
      onclick: () => store.select(object.id),
      ondblclick: () => onZoomTo(object),
    }, el('span', { textContent: object.name }), el('span', { className: 'draw-value', textContent: value })),
    object.locked ? el('span', { className: 'draw-locked', innerHTML: icon('lock'), title: 'Locked' }) : null,
    iconButton('trash', `Delete ${object.name}`, () => store.remove(object.id)));
  }

  let lastSelected = null;
  function renderList() {
    // rows are made anew: put the keyboard focus back on the same button
    const buttons = () => [...list.querySelectorAll('button')];
    const focused = buttons().indexOf(document.activeElement);
    const { layers, objects } = store.state;
    list.replaceChildren(...layers.map((layer) => {
      const members = objects.filter((object) => object.layer === layer.id);
      return el('section', {}, layerRow(layer, members),
        ...(layer.open ? members.map((object) => objectRow(object, layer)) : []));
    }),
    objects.length ? '' : el('p', {
      className: 'empty', textContent: 'Nothing drawn on this map yet. Pick a tool on the map, or type a command above.',
    }));
    if (focused >= 0) {
      buttons()[focused]?.focus({ preventScroll: true });
    }
    if (store.selected !== lastSelected) {
      lastSelected = store.selected;
      list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
    }
  }

  /* --- properties --- */

  const properties = el('div', { className: 'draw-properties', hidden: true });

  function buildEditor(object) {
    const { id, type } = object;
    const target = { set: (patch, key) => store.update(id, patch, key) };
    const layerSelect = el('select', { onchange: () => store.update(id, { layer: Number(layerSelect.value) }) });
    const note = el('textarea', {
      rows: 2, maxLength: 2000, placeholder: 'Notes', ariaLabel: 'Notes',
      oninput: () => store.update(id, { note: note.value }, 'note'),
    });
    const info = el('div', { className: 'draw-info' });
    const has = (key) => key in object;
    const fields = [
      labelled('Name', nameField(store, id)),
      type === 'text' && labelled('Text', textField(store, id)),
      type === 'point' && labelled('X, Y, Z', positionField(store, id)),
      type === 'circle' && labelled('Radius', radiusField(store, id)),
      type !== 'point' && labelled('Definition', definitionField(store, id)),
      { element: info, update(current) {
        const inside = insideList(current);
        const isArea = ['circle', 'rect', 'polygon'].includes(type);
        info.replaceChildren(
          ...measurements(store, current).map((line) => el('div', { textContent: line })),
          ...(!isArea ? [] : inside === null
            ? [el('div', { className: 'empty', textContent: 'Turn on object types to see which are inside.' })]
            : [el('div', { textContent: inside.length ? 'Map objects inside:' : 'No visible map objects inside.' }),
              ...inside.map(({ label, count }) => el('div', { className: 'draw-inside' },
                el('span', { textContent: label }), el('span', { textContent: count })))]));
        info.hidden = !info.childElementCount;
      } },
      labelled('Color', colorField(target)),
      has('icon') && { ...iconField(target) },
      has('size') && labelled('Size', rangeField(target, 'size', 8, 48, 1)),
      has('width') && labelled('Line width', rangeField(target, 'width', 1, 12, 1)),
      has('dash') && labelled('Line', dashField(target)),
      has('arrow') && labelled('Arrow', checkField(target, 'arrow')),
      has('fill') && labelled('Fill', rangeField(target, 'fill', 0, 1, 0.05)),
      has('label') && labelled('Label', labelField(target)),
      labelled('Layer', { element: layerSelect, update(current) {
        layerSelect.replaceChildren(...store.state.layers.map((layer) =>
          el('option', { value: layer.id, textContent: layer.name })));
        layerSelect.value = current.layer;
      } }),
      labelled('Locked', checkField(target, 'locked')),
      { element: note, update(current) {
        if (document.activeElement !== note) {
          note.value = current.note;
        }
      } },
    ].filter(Boolean);
    properties.replaceChildren(
      el('div', { className: 'draw-properties-title' },
        el('h3', { textContent: TYPES[type].label }),
        iconButton('close', 'Close', () => store.select(null))),
      ...fields.map(({ element }) => element));
    properties.scrollTop = 0;
    return { key: `${id}:${type}`, update: (current) => fields.forEach((field) => field.update(current)) };
  }

  function renderEditor() {
    const object = store.get(store.selected);
    properties.hidden = !object;
    if (!object) {
      editor = null;
      properties.replaceChildren();
      return;
    }
    if (editor?.key !== `${object.id}:${object.type}`) {
      editor = buildEditor(object);
    }
    editor.update(object);
  }

  /* --- */

  root.append(
    el('div', { className: 'object-panel-header' },
      el('h2', { textContent: 'Drawings' }),
      el('span', { className: 'draw-header-buttons' },
        iconButton('add', 'New layer', () => store.addLayer()), menuButton,
        iconButton('close', 'Hide drawings panel', () => setOpen(false)))),
    menu, file,
    el('div', { className: 'draw-command-row' }, command, helpButton), suggestions, output, help,
    list, properties);

  function update() {
    if (!open) {
      return;
    }
    const empty = !store.state.objects.length;
    shareItem.disabled = empty;
    exportItem.disabled = empty;
    clearItem.disabled = empty && store.state.layers.length === 1;
    renderList();
    renderEditor();
  }

  function setOpen(value, remember = true) {
    open = value;
    root.hidden = !open;
    if (remember && !NARROW_SCREEN.matches) {
      try {
        localStorage.setItem(PANEL_STATE_KEY, String(open));
      } catch {
        // the state just isn't remembered
      }
    }
    update();
    onToggle();
    onResize();
  }

  let stored = null;
  try {
    stored = localStorage.getItem(PANEL_STATE_KEY);
  } catch {
    // not remembered
  }
  const initial = stored === 'true' && !NARROW_SCREEN.matches;

  return {
    get open() { return open; },
    start: () => setOpen(initial, false),
    setOpen,
    update,
    say,
    focusCommand() {
      if (!open) {
        setOpen(true);
      }
      command.focus();
    },
  };
}
