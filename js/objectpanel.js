/* The object panel on the right of the map: object type toggles with a
 * text filter and counts. A type opens to a list of its objects, grouped by
 * job or kind, that can be shown and hidden one by one. Collapsed, it is a button over the map's
 * top-right corner that shows how many types are on. */

import { groupings } from './grouping.js';

const NARROW_SCREEN = window.matchMedia('(max-width: 700px)');
const PANEL_STATE_KEY = 'slymap.objectPanelOpen';

const ICONS = {
  layers: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.5l9 5-9 5-9-5 9-5zM3 14.5l9 5 9-5"/></svg>',
  expand: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

function readStoredOpen() {
  try {
    const value = localStorage.getItem(PANEL_STATE_KEY);
    return value === null ? null : value === 'true';
  } catch {
    return null;
  }
}

function storeOpen(open) {
  try {
    localStorage.setItem(PANEL_STATE_KEY, String(open));
  } catch {
    // private mode etc.; the state just isn't remembered
  }
}

/* onToggle(type, on) when a type is switched, onToggleObjects(type, ids, on)
 * for single objects or a group's objects, onHighlight(item, on) when the
 * pointer enters or leaves an object's row, onClear() for "Clear all",
 * onResize() when the panel changes the map's width, onOpenChange(open) when
 * the user opens or closes it (not for its first state, see isOpen()). */
export function createObjectPanel(root, {
  onToggle, onToggleObjects, onHighlight, onClear, onResize, onOpenChange,
}) {
  root.innerHTML = `
    <button class="object-panel-open" type="button" aria-controls="object-panel-body">
      ${ICONS.layers}<span>Objects</span><span class="object-panel-badge"></span>
    </button>
    <div class="object-panel-body" id="object-panel-body">
      <div class="object-panel-header">
        <h2>Objects</h2>
        <button class="icon-button object-panel-close" type="button" title="Hide objects" aria-label="Hide objects">${ICONS.close}</button>
      </div>
      <input class="search" type="search" placeholder="Filter object types" aria-label="Filter object types" autocomplete="off">
      <div class="object-panel-summary">
        <span>No layers selected</span>
        <button type="button" class="object-panel-clear" disabled>Clear all</button>
      </div>
      <div class="object-list" role="group" aria-label="Object types"></div>
      <p class="empty"></p>
    </div>`;

  const openButton = root.querySelector('.object-panel-open');
  const badge = root.querySelector('.object-panel-badge');
  const filter = root.querySelector('.search');
  const summary = root.querySelector('.object-panel-summary');
  const clearButton = root.querySelector('.object-panel-clear');
  const list = root.querySelector('.object-list');
  const empty = root.querySelector('.empty');
  let rows = [];
  const groupedBy = new Map(); // type -> 'job' or 'kind', when chosen by the user
  let state = { enabled: new Set(), hidden: new Set() };

  function setOpen(open, remember = true) {
    root.classList.toggle('collapsed', !open);
    openButton.setAttribute('aria-expanded', String(open));
    if (remember && !NARROW_SCREEN.matches) {
      storeOpen(open);
    }
    onResize();
  }

  const isOpen = () => !root.classList.contains('collapsed');

  function changeOpen(open) {
    setOpen(open);
    onOpenChange(open);
  }

  function applyFilter() {
    const search = filter.value.trim().toLowerCase();
    rows.forEach((row) => {
      row.element.hidden = !row.text.includes(search);
    });
  }

  function createCheckRow(className, text, onChange) {
    const label = document.createElement('label');
    label.className = `object-row ${className}`;
    label.title = text;
    label.innerHTML = `<input type="checkbox"><span class="object-swatch" aria-hidden="true"></span>
      <span class="object-name"></span><span class="object-count"></span>`;
    label.querySelector('.object-name').textContent = text;
    const checkbox = label.querySelector('input');
    checkbox.addEventListener('change', () => onChange(checkbox.checked));
    return {
      label,
      set(shown, total) {
        // partly shown isn't checked, so a click on it shows all of them
        checkbox.checked = shown > 0 && shown === total;
        checkbox.indeterminate = shown > 0 && shown < total;
        label.classList.toggle('on', shown > 0);
        label.classList.toggle('partial', shown > 0 && shown < total);
        label.querySelector('.object-count').textContent =
          shown > 0 && shown < total ? `${shown}/${total}` : total;
      },
    };
  }

  /* The object list of a type, built when it is first opened. */
  function createDetails(type, items) {
    const element = document.createElement('div');
    element.className = 'object-details';
    element.setAttribute('role', 'group');
    const options = groupings(items);
    let checks = [];
    const add = (className, text, members) => {
      const check = createCheckRow(className, text,
        (on) => onToggleObjects(type, members.map((item) => item.id), on));
      checks.push({ ...check, members });
      element.append(check.label);
      return check;
    };

    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
    const addGroup = (group) => {
      const members = [...group.items].sort(byName);
      if (group.label) {
        add('object-group', group.label, members);
      }
      members.forEach((item) => {
        const sameName = members.filter((other) => other.name === item.name);
        const number = sameName.length > 1 ? ` (${sameName.indexOf(item) + 1})` : '';
        const { label } = add('object-item', item.name + number, [item]);
        label.addEventListener('mouseenter', () => onHighlight(item, true));
        label.addEventListener('mouseleave', () => onHighlight(item, false));
      });
    };

    /* Job / Kind buttons, for types that can be grouped either way */
    const createGroupSwitch = (selected) => {
      const bar = document.createElement('div');
      bar.className = 'object-group-by';
      bar.append('Group by');
      ['job', 'kind'].forEach((by) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = by == 'job' ? 'Job' : 'Kind';
        button.setAttribute('aria-pressed', String(by === selected));
        button.addEventListener('click', () => {
          groupedBy.set(type, by);
          build();
          rows.forEach((row) => row.type === type && row.update(state.enabled, state.hidden));
          element.querySelector('.object-group-by [aria-pressed="true"]').focus();
        });
        bar.append(button);
      });
      return bar;
    };

    function build() {
      const option = options.find(({ by }) => by === groupedBy.get(type)) ?? options[0];
      checks = [];
      element.replaceChildren();
      if (options.length > 1) {
        element.append(createGroupSwitch(option.by));
      }
      (option?.groups ?? [{ items }]).forEach(addGroup);
    }
    build();

    return {
      element,
      update(on, hidden) {
        checks.forEach(({ set, members }) => {
          set(on ? members.filter((item) => !hidden.has(item.id)).length : 0, members.length);
        });
      },
    };
  }

  function createTypeRow(type, layer) {
    const element = document.createElement('div');
    element.className = 'object-type';
    element.style.setProperty('--swatch', layer.highlight);
    const check = createCheckRow('', layer.label, (on) => onToggle(type, on));
    const expand = document.createElement('button');
    expand.type = 'button';
    expand.className = 'object-expand';
    expand.innerHTML = ICONS.expand;
    expand.title = 'Choose objects';
    expand.setAttribute('aria-label', `Choose objects: ${layer.label}`);
    expand.setAttribute('aria-expanded', 'false');
    const header = document.createElement('div');
    header.className = 'object-type-header';
    header.append(expand, check.label);
    element.append(header);

    const row = {
      type, element, text: layer.label.toLowerCase(), details: null,
      update(enabled, hidden) {
        const on = enabled.has(type);
        check.set(on ? layer.items.filter((item) => !hidden.has(item.id)).length : 0, layer.items.length);
        row.details?.update(on, hidden);
      },
    };
    expand.addEventListener('click', () => {
      if (!row.details) {
        row.details = createDetails(type, layer.items);
        row.details.element.hidden = true;
        row.update(state.enabled, state.hidden);
        element.append(row.details.element);
      }
      const open = row.details.element.hidden;
      row.details.element.hidden = !open;
      expand.setAttribute('aria-expanded', String(open));
    });
    return row;
  }

  openButton.addEventListener('click', () => {
    changeOpen(true);
    filter.focus();
  });
  root.querySelector('.object-panel-close').addEventListener('click', () => changeOpen(false));
  clearButton.addEventListener('click', () => onClear());
  filter.addEventListener('input', applyFilter);

  setOpen(NARROW_SCREEN.matches ? false : readStoredOpen() ?? true, false);

  return {
    isOpen,
    toggleOpen: () => changeOpen(!isOpen()),

    /* layers: { [type]: { label, highlight, items } }, enabled: Set of types,
     * emptyText: shown when there are no layers */
    setLayers(layers, enabled, emptyText = 'No objects mapped yet.') {
      empty.textContent = Object.keys(layers).length ? '' : emptyText;
      rows = Object.entries(layers)
        .sort(([, a], [, b]) => a.label.localeCompare(b.label))
        .map(([type, layer]) => createTypeRow(type, layer));
      list.replaceChildren(...rows.map((row) => row.element));
      this.setEnabled(enabled);
      applyFilter();
    },

    /* hidden: Set of ids of objects that are off in a type that is on */
    setEnabled(enabled, hidden = new Set()) {
      state = { enabled, hidden };
      rows.forEach((row) => row.update(enabled, hidden));
      const count = rows.filter((row) => enabled.has(row.type)).length;
      // always in place, so the rows below don't move when a type is switched
      summary.querySelector('span').textContent =
        count ? `${count} ${count == 1 ? 'type' : 'types'} shown` : 'No layers selected';
      clearButton.disabled = !count;
      badge.textContent = count || '';
    },
  };
}
