/* Drawing and measuring on the map: points, lines, routes, areas, circles and
 * text that can be moved, styled, saved and shared. This file connects the
 * parts in js/draw/ to the map; docs/drawing-tools.md describes them. */

import { createStore, distance } from './draw/model.js';
import { createView } from './draw/view.js';
import { createTools } from './draw/tools.js';
import { createToolbar, createBar, TOOLS } from './draw/bar.js';
import { createPanel } from './draw/panel.js';
import { encodeDrawing, decodeDrawing, fingerprint } from './draw/share.js';

function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const isTyping = (target) => target instanceof Element &&
  target.closest('input:not([type=checkbox], [type=range], [type=color]), textarea, select');

/* getMapObjects() returns the map objects that are shown, as
 * { x, y, z?, label }; linkTo(text) the address that opens the current map
 * with a shared drawing; onResize() is called when the panel's width changes;
 * onPanelToggle(open) when it opens or closes, never during setup. */
export function setupDrawing(map, panelRoot, { getMapObjects, linkTo, onResize, onPanelToggle }) {
  const store = createStore(safeStorage());
  const view = createView(map, store);
  let projection = null;
  let mapKey = null;
  let frame = 0;

  /* Redraws once per frame, however many changes there were. */
  function render() {
    frame ||= requestAnimationFrame(renderNow);
  }

  function renderNow() {
    cancelAnimationFrame(frame);
    frame = 0;
    view.render(tools.scene());
    toolbar.update();
    onPanelToggle(panel.open);
    bar.update();
    panel.update();
  }

  function insideList(object) {
    if (!['circle', 'rect', 'polygon'].includes(object.type)) {
      return null;
    }
    const objects = getMapObjects();
    if (!objects.length) {
      return null;
    }
    const counts = new Map();
    objects.filter((item) => store.contains(object, item))
      .forEach(({ label }) => counts.set(label, (counts.get(label) ?? 0) + 1));
    return [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
  }

  /* a length in game units that is `pixels` long on the screen now */
  const onScreen = (pixels) => {
    const [a, b] = [[0, 0], [pixels, 0]].map((pixel) => {
      const [x, y] = projection.toGame(map.containerPointToLatLng(pixel));
      return { x, y };
    });
    return distance(a, b);
  };

  function download(name, text) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  const tools = createTools(map, store, {
    getMapObjects,
    onChange: render,
    onMessage: (text) => bar.message(text),
    onMade(object) {
      if (object.type === 'text' && tools.tool === 'move') {
        // at once: keys typed before the input has focus would pick tools
        renderNow();
        bar.focusText();
      }
    },
  });

  const panel = createPanel(panelRoot, store, {
    onResize,
    onToggle: render,
    insideList,
    onZoomTo(object) {
      const pts = store.points(object);
      if (object.type === 'circle') {
        const { radius } = store.measure(object);
        pts.push({ x: pts[0].x - radius, y: pts[0].y - radius }, { x: pts[0].x + radius, y: pts[0].y + radius });
      }
      const bounds = L.latLngBounds(pts.map(({ x, y }) => projection.toLatLng([x, y])));
      if (['point', 'text'].includes(object.type)) {
        map.panTo(bounds.getCenter());
      } else {
        map.fitBounds(bounds.pad(0.15));
      }
    },
    async onShare() {
      try {
        const link = linkTo(await encodeDrawing(store.state));
        try {
          await navigator.clipboard.writeText(link);
          panel.say(link.length > 1900
            ? `Link copied. It is ${link.length} characters long, too long for a Discord message; a file may work better.`
            : 'Link copied. It opens this map with these drawings.');
        } catch {
          window.prompt('Copy this link:', link);
        }
      } catch (error) {
        panel.say(error.message, true);
      }
    },
    onExport() {
      const { v, active, layers, objects } = store.state;
      download(`slymap-${mapKey.replace('/', '-')}.json`,
        JSON.stringify({ app: 'slymap', map: mapKey, v, active, layers, objects }, null, 1));
    },
    async onImport(file) {
      try {
        if (file.size > 20e6) {
          throw new Error('The file is too large.');
        }
        let data;
        try {
          data = JSON.parse(await file.text());
        } catch {
          throw new Error('This is not a SlyMap drawing.');
        }
        store.merge(data);
        panel.say(data.map && data.map !== mapKey
          ? `Drawings added. They were made on another map (${String(data.map).slice(0, 60)}).` : 'Drawings added.');
      } catch (error) {
        panel.say(error.message, true);
      }
    },
  });

  const toolbar = createToolbar(map, store, tools);
  const bar = createBar(map, store, tools, {
    onMore: () => panel.setOpen(true),
    countInside: (object) => insideList(object)?.reduce((sum, { count }) => sum + count, 0) ?? null,
    offset: () => {
      const step = store.round(onScreen(30)) || 1;
      return { x: step, y: step };
    },
  });

  store.onSaveError = () => bar.message('The browser can\'t save the drawings. Save them to a file to keep them.');
  store.subscribe(render);
  panel.start();

  document.addEventListener('keydown', (event) => {
    if (!projection || document.body.classList.contains('browsing') || isTyping(event.target)) {
      return;
    }
    const key = event.key.toLowerCase();
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.ctrlKey || event.metaKey) {
      if (key === 'z' || key === 'y') {
        handled();
        if (key === 'y' || event.shiftKey) {
          store.redo();
        } else {
          store.undo();
        }
      }
      return;
    }
    if (event.altKey) {
      return;
    }
    const tool = TOOLS.find((entry) => entry.key.toLowerCase() === key);
    if (tool) {
      handled();
      tools.setTool(tool.id);
    } else if (key === 'escape') {
      if (tools.escape()) {
        handled();
      }
    } else if (key === 'enter' && tools.placed && !event.target.closest('button, a')) {
      handled();
      tools.finish();
    } else if (key === 'backspace' && tools.placed) {
      handled();
      tools.removeLast();
    } else if ((key === 'delete' || key === 'backspace') && store.selected && tools.tool === 'move') {
      handled();
      store.remove(store.selected);
    } else if (key === '/') {
      handled();
      panel.focusCommand();
    }
  }, true);

  return {
    /* Shows a map's own drawings; no projection (no calib): no drawing. */
    setMap(key, newProjection) {
      mapKey = key;
      projection = newProjection;
      view.setProjection(projection);
      store.load(projection ? key : null, projection?.precision);
      tools.setProjection(projection);
      toolbar.setVisible(Boolean(projection));
      panelRoot.classList.toggle('unavailable', !projection);
      panel.say('');
      render();
    },

    /* Adds the drawing of an opened share link as its own layer. */
    async addShared(text) {
      const key = mapKey;
      try {
        const data = await decodeDrawing(text);
        if (key === mapKey && projection) {
          bar.message(store.merge(data, fingerprint(text))
            ? 'Added the drawings from the link. They are saved in this browser.'
            : 'You already have the drawings from this link.');
        }
      } catch (error) {
        bar.message(error.message);
      }
    },

    /* From a map object's popup: a point or circle at its exact position. */
    addAt({ x, y, z, name }, kind, radius) {
      const pt = { x, y, ...(Number.isFinite(z) ? { z } : {}) };
      tools.setTool('move');
      if (kind === 'circle') {
        store.add({ type: 'circle', pts: [pt], r: radius > 0 ? radius : niceNumber(onScreen(120)) });
      } else {
        store.add({ type: 'point', pts: [pt], name });
      }
    },

    togglePanel: () => panel.setOpen(!panel.open),

    /* The map objects that are shown changed. */
    refresh: render,
  };
}

/* rounded to one digit: 1834 -> 2000 */
function niceNumber(value) {
  const step = 10 ** Math.floor(Math.log10(value));
  return Number((Math.round(value / step) * step).toPrecision(2));
}
