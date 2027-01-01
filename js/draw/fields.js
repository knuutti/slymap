/* Inputs for a drawing's properties, used by the bar over the map and by the
 * Drawings panel. A field is { element, update(object) }: update() shows the
 * current value, but leaves an input the user is typing in alone. */

import { ICON_NAMES, LABELS, DASHES, plain, measure } from './model.js';
import { COLORS, parseCoordinates, definition, redefine } from './commands.js';
import { iconHtml } from './view.js';

const SWATCHES = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'white'];
const LABEL_TEXT = { none: 'No label', name: 'Name', value: 'Value', both: 'Name and value' };
const capital = (word) => word[0].toUpperCase() + word.slice(1);

const ICON_PATHS = {
  move: '<path d="M6 3l12 9-5.5 1.2L15.5 20l-2.8 1.2-3-6.7L6 18z"/>',
  point: '<circle cx="12" cy="12" r="4" fill="currentColor"/>',
  line: '<path d="M6 18L18 6"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/>',
  route: '<path d="M4 19l5-9 6 5 5-10"/><path d="M15.5 6L20 5l1 4.5"/>',
  polygon: '<path d="M12 3l9 7-3.5 10h-11L3 10z"/>',
  rect: '<path d="M4 6h16v12H4z"/>',
  circle: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  snap: '<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4zM6 8h4M14 8h4"/>',
  undo: '<path d="M8 4L3 9l5 5M3 9h11a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="M16 4l5 5-5 5M21 9H10a6 6 0 0 0 0 12h3"/>',
  copy: '<path d="M9 9h11v11H9zM5 15H4V4h11v1"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  more: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.5"/><circle cx="8" cy="17" r="2.5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  expand: '<path d="M9 6l6 6-6 6"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  lock: '<path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>',
  save: '<path d="M12 4v11M7 10l5 5 5-5M4 20h16"/>',
  open: '<path d="M3 19V5h6l2 3h10v11z"/>',
  pencil: '<path d="M4 20l1-4L16 5l3 3L8 19z"/>',
};
export const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[name]}</svg>`;

export function el(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  Object.entries(props).forEach(([key, value]) => {
    if (key in element) {
      element[key] = value;
    } else {
      element.setAttribute(key, value);
    }
  });
  element.append(...children.filter((child) => child !== null && child !== undefined));
  return element;
}

export const iconButton = (name, title, onclick) =>
  el('button', { type: 'button', className: 'draw-button', title, ariaLabel: title, innerHTML: icon(name), onclick });

export function labelled(text, field) {
  return { ...field, element: el('label', { className: 'draw-field' }, el('span', { textContent: text }), field.element) };
}

/* A text box that is read when the user is done (Enter or leaving it).
 * read(text) applies it, and throws an Error with a message if it can't. */
export function commitField({ show, read, multiline = false, ...props }) {
  const input = el(multiline ? 'textarea' : 'input', { autocomplete: 'off', spellcheck: false, ...props });
  let shown = '';
  const revert = () => {
    input.value = shown;
    input.setCustomValidity('');
    input.title = props.title ?? '';
  };
  const apply = () => {
    if (input.value === shown) {
      return true;
    }
    try {
      read(input.value);
      shown = input.value;
      input.setCustomValidity('');
      input.title = props.title ?? '';
      return true;
    } catch (error) {
      input.setCustomValidity(error.message);
      input.title = error.message;
      return false;
    }
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !multiline) {
      event.preventDefault();
      if (apply()) {
        input.blur();
      } else {
        input.reportValidity();
      }
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      revert();
      input.blur();
    }
  });
  input.addEventListener('blur', () => {
    if (!apply()) {
      revert();
    }
  });
  return {
    element: input,
    update(object) {
      const value = show(object);
      // also while focused, unless something was typed: a drag changes it
      if (document.activeElement !== input || input.value === shown) {
        shown = value;
        revert();
      }
    },
  };
}

/* The fields below change a drawing, or the defaults of a tool: `target` is
 * { set(patch, editKey) } for either. */

export function colorField(target) {
  const swatches = SWATCHES.map((name) => el('button', {
    type: 'button', className: 'draw-swatch', title: capital(name), ariaLabel: capital(name),
    style: `--c:${COLORS[name]}`, onclick: () => target.set({ color: COLORS[name] }),
  }));
  const custom = el('input', {
    type: 'color', title: 'Other color', ariaLabel: 'Other color',
    oninput: () => target.set({ color: custom.value }, 'color'),
  });
  return {
    element: el('span', { className: 'draw-colors' }, ...swatches, custom),
    update({ color }) {
      swatches.forEach((swatch, i) => swatch.setAttribute('aria-pressed', String(COLORS[SWATCHES[i]] === color)));
      custom.value = color;
    },
  };
}

export function iconField(target) {
  const buttons = ICON_NAMES.map((name) => el('button', {
    type: 'button', className: 'draw-icon-choice', title: capital(name), ariaLabel: capital(name),
    onclick: () => target.set({ icon: name }),
  }));
  let color = null;
  return {
    element: el('span', { className: 'draw-icons' }, ...buttons),
    update(object) {
      buttons.forEach((button, i) => {
        if (object.color !== color) {
          button.innerHTML = iconHtml(ICON_NAMES[i], object.color);
        }
        button.setAttribute('aria-pressed', String(ICON_NAMES[i] === object.icon));
      });
      color = object.color;
    },
  };
}

function selectField(target, key, options, names) {
  const select = el('select', { onchange: () => target.set({ [key]: select.value }) },
    ...options.map((option) => el('option', { value: option, textContent: names?.[option] ?? capital(option) })));
  return { element: select, update: (object) => { select.value = object[key]; } };
}
export const labelField = (target) => selectField(target, 'label', LABELS, LABEL_TEXT);
export const dashField = (target) => selectField(target, 'dash', DASHES);

export function rangeField(target, key, min, max, step) {
  const input = el('input', { type: 'range', min, max, step,
    oninput: () => target.set({ [key]: Number(input.value) }, key) });
  return { element: input, update: (object) => { input.value = object[key]; } };
}

export function checkField(target, key) {
  const input = el('input', { type: 'checkbox', onchange: () => target.set({ [key]: input.checked }) });
  return { element: input, update: (object) => { input.checked = object[key]; } };
}

/* --- a drawing's position and size --- */

export const nameField = (store, id) => commitField({
  className: 'draw-name', maxLength: 80, ariaLabel: 'Name',
  show: (object) => object.name,
  read(text) {
    if (!text.trim()) {
      throw new Error('A drawing needs a name.');
    }
    store.rename(id, text);
  },
});

export const textField = (store, id) => {
  const input = el('textarea', {
    className: 'draw-text-input', rows: 1, maxLength: 500, ariaLabel: 'Text',
    // shown while typing; an empty text couldn't be seen or clicked
    oninput: () => input.value.trim() && store.update(id, { text: input.value }, 'text'),
  });
  return {
    element: input,
    update(object) {
      if (document.activeElement !== input) {
        input.value = object.text;
      }
    },
  };
};

export const positionField = (store, id) => commitField({
  className: 'draw-position', ariaLabel: 'X, Y and optionally Z', title: 'X, Y and optionally Z (height)',
  show: (object) => store.value(object).slice(1, -1),
  read(text) {
    const pt = parseCoordinates(text);
    if (!pt) {
      throw new Error('Type X, Y or X, Y, Z.');
    }
    store.update(id, { pts: [pt] });
  },
});

export const radiusField = (store, id) => commitField({
  className: 'draw-number', inputMode: 'decimal', ariaLabel: 'Radius',
  show: (object) => object.r ? plain(object.r) : store.format(store.measure(object).radius),
  read(text) {
    const r = Number(text.replace(',', '.'));
    if (!(r > 0 && r <= 1e9)) {
      throw new Error('Type a number above 0.');
    }
    // a typed radius replaces a second point
    store.update(id, { r, pts: store.get(id).pts.slice(0, 1) });
  },
});

export const definitionField = (store, id) => commitField({
  className: 'draw-definition', ariaLabel: 'Definition', title: 'Definition, as in the command line',
  show: (object) => definition(store, object),
  read: (text) => redefine(store, store.get(id), text),
});

/* All measurements of a drawing, as lines of text. */
export function measurements(store, object) {
  const { format } = store;
  const pts = store.points(object);
  const size = measure(object.type, pts, object.r);
  const lines = [];
  if (object.type === 'circle') {
    lines.push(`Diameter ${format(size.radius * 2)}`);
  }
  if (size.segments) {
    lines.push(`Length ${format(size.length)}${size.length3d === null ? '' : ` · 3D ${format(size.length3d)}`}`);
    if (size.segments.length > 1) {
      lines.push(`Legs ${size.segments.map(format).join(' + ')}`);
    } else {
      lines.push(['x', 'y', 'z'].filter((axis) => axis in pts[0] && axis in pts[1])
        .map((axis) => `Δ${axis.toUpperCase()} ${format(pts[1][axis] - pts[0][axis])}`).join(' · '));
    }
  }
  if (size.area !== undefined) {
    lines.push(`Area ${format(size.area)} · around ${format(size.perimeter)}`);
  }
  return lines;
}
