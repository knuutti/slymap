import { loadManifest } from './manifest.js';
import { createBaseLayer, createProjection, isCalibrated, imageBounds, zoomRange, DEFAULT_IMAGE_SIZE } from './coords.js';
import { parseRoute, navigate, replaceRoute, routeHash, migrateLegacyUrl } from './router.js';
import { loadMapLayers } from './markers.js';
import { MousePosition } from './controls.js';
import { setupDrawing } from './draw.js';
import { SmoothWheelZoom } from './wheelzoom.js';
import { createBrowse, createSidebar, isPlainClick } from './nav.js';
import { createObjectPanel } from './objectpanel.js';

const manifest = await loadManifest();
migrateLegacyUrl(manifest);

/* One Leaflet map for the whole session; switching maps swaps its layers. */
const map = L.map('map', {
  crs: L.CRS.Simple,
  preferCanvas: true,
  attributionControl: false,
  zoomSnap: 0.25,
  scrollWheelZoom: false, // replaced by smoothWheelZoom
  minZoom: -3,
  maxZoom: 2,
});
map.addHandler('smoothWheelZoom', SmoothWheelZoom);
map.smoothWheelZoom.enable();

let current = null;   // { def, projection, base, links, layers, enabled, carried, hidden }
let loadToken = 0;    // ignores data that arrives after the user moved on
const hiddenObjects = new Map(); // map key -> Set of hidden object ids, for this visit
let savedView = null; // the map's view while the browse page is shown

const mousePosition = new MousePosition().addTo(map);
const drawing = setupDrawing(map, document.getElementById('draw-panel'), {
  getMapObjects: shownObjects,
  linkTo: (text) => {
    const hash = routeHash(current.def.key, [...current.enabled]);
    return `${location.origin}${location.pathname}${hash}${hash.includes('?') ? '&' : '?'}draw=${text}`;
  },
  onResize: () => map.invalidateSize(),
  onPanelToggle: (open) => sidebar.setDrawingsOpen(open),
});
const objectPanel = createObjectPanel(document.getElementById('object-panel'), {
  onToggle: toggleAllObjects,
  onToggleObjects: toggleObjects,
  onHighlight: highlightObject,
  onClear: () => setEnabledLayers([]),
  onResize: () => map.invalidateSize(),
  onOpenChange: (open) => sidebar.setObjectsOpen(open),
});

// layers this map lacks stay selected for the next map that has them
const currentLayers = () => current ? [...current.enabled, ...current.carried] : [];

const sidebar = createSidebar(document.getElementById('sidebar'), manifest, {
  getLayers: currentLayers,
  onToggleDrawings: () => drawing.togglePanel(),
  onToggleObjects: () => objectPanel.toggleOpen(),
  onResize: () => map.invalidateSize(),
});
sidebar.setObjectsOpen(objectPanel.isOpen());
const browse = createBrowse(document.getElementById('browse'), manifest);

// "Open map" links in object popups keep the layers that are on
document.getElementById('map').addEventListener('click', (event) => {
  const link = event.target.closest('a[data-key]');
  if (link && isPlainClick(event)) {
    event.preventDefault();
    navigate(link.dataset.key, currentLayers());
  }
}, true);

// the "Hide this object" button in object popups
document.getElementById('map').addEventListener('click', (event) => {
  const button = event.target.closest('.popup-hide');
  const id = Number(button?.dataset.id);
  const found = button && Object.entries(current?.layers ?? {})
    .find(([, layer]) => layer.items.some((item) => item.id === id));
  if (found) {
    toggleObjects(found[0], [id], false);
  }
});

// the "Mark point" and "Draw circle" buttons in object popups
document.getElementById('map').addEventListener('click', (event) => {
  const button = event.target.closest('.popup-draw');
  const item = button && Object.values(current?.layers ?? {}).flatMap((layer) => layer.items)
    .find(({ id }) => id === Number(button.dataset.id));
  if (item) {
    map.closePopup();
    drawing.addAt({ ...item.at, name: item.name }, button.dataset.draw, item.radius);
  }
});

map.on('mousemove', (event) => {
  if (current?.projection) {
    mousePosition.setPosition(current.projection.toGame(event.latlng));
  }
});

/* The objects that are on, with their in-game position: for snapping and for
 * counting what is inside a drawn area. */
let shown = null;
function shownObjects() {
  shown ??= [...current?.enabled ?? []].flatMap((type) => {
    const layer = current.layers?.[type];
    return (layer?.items ?? []).filter((item) => item.at && !current.hidden.has(item.id))
      .map((item) => ({ ...item.at, label: layer.label }));
  });
  return shown;
}

function setEnabledLayers(types) {
  current.enabled = new Set(types.filter((type) => current.layers?.[type]));
  current.carried = current.layers ? types.filter((type) => !current.layers[type]) : [];
  Object.entries(current.layers ?? {}).forEach(([type, layer]) => {
    if (current.enabled.has(type)) {
      layer.items.forEach((item) => {
        if (current.hidden.has(item.id)) {
          layer.group.removeLayer(item.layer);
        } else {
          layer.group.addLayer(item.layer);
        }
      });
      layer.group.addTo(map);
    } else {
      layer.group.remove();
    }
  });
  objectPanel.setEnabled(current.enabled, current.hidden);
  shown = null;
  drawing.refresh();
  if (!document.body.classList.contains('browsing')) {
    replaceRoute(current.def.key, [...current.enabled]);
  }
}

function toggleLayer(type, on) {
  const types = new Set(current.enabled);
  if (on) {
    types.add(type);
  } else {
    types.delete(type);
  }
  setEnabledLayers([...types, ...current.carried]);
}

/* Switches a type with all of its objects, also those hidden one by one. */
function toggleAllObjects(type, on) {
  toggleObjects(type, current.layers[type].items.map((item) => item.id), on);
}

/* Shows or hides single objects of a type. Showing one while the type is off
 * turns the type on with only that object; hiding the last one turns it off. */
function toggleObjects(type, ids, on) {
  const { hidden, layers } = current;
  const { items } = layers[type];
  if (on && !current.enabled.has(type)) {
    items.forEach((item) => hidden.add(item.id));
  }
  ids.forEach((id) => (on ? hidden.delete(id) : hidden.add(id)));
  const allHidden = items.every((item) => hidden.has(item.id));
  if (allHidden) {
    items.forEach((item) => hidden.delete(item.id));
  }
  toggleLayer(type, !allHidden);
}

/* Thicker outline while the pointer is on an object's row in the panel. */
function highlightObject({ layer }, on) {
  if (!(layer instanceof L.Path) || layer.options.img) {
    return;
  }
  layer.normalStyle ??= { weight: layer.options.weight, fillOpacity: layer.options.fillOpacity };
  layer.setStyle(on
    ? { weight: layer.normalStyle.weight + 4, fillOpacity: Math.min(1, layer.normalStyle.fillOpacity + 0.3) }
    : layer.normalStyle);
}

/* Labelled markers that open the maps this one links to. */
function createLinkLayer(def, projection) {
  const group = L.layerGroup();
  def.links.filter((link) => Array.isArray(link.at)).forEach((link) => {
    const label = document.createElement('span');
    label.textContent = link.label ?? link.target.name;
    L.marker(projection.toLatLng(link.at), {
      icon: L.divIcon({ className: 'map-link-marker', html: label, iconSize: null }),
      title: `Open map: ${link.target.name}`,
      riseOnHover: true,
      zIndexOffset: 1000,
    }).on('click', () => navigate(link.target.key, currentLayers())).addTo(group);
  });
  return group;
}

function unloadCurrentMap() {
  current.base.remove();
  current.links.remove();
  Object.values(current.layers ?? {}).forEach((layer) => layer.group.remove());
  shown = null;
}

function showBrowse(gameId) {
  if (!document.body.classList.contains('browsing') && current) {
    savedView = { center: map.getCenter(), zoom: map.getZoom() };
  }
  document.body.classList.add('browsing');
  browse.show(gameId);
}

function showRoute() {
  const route = parseRoute();
  const def = route.mapId && manifest.maps.get(route.mapKey);
  if (def) {
    showMap(def, route.layers);
    if (route.draw) {
      drawing.addShared(route.draw);
      replaceRoute(def.key, route.layers);
    }
    return;
  }
  const game = manifest.findGame(route.gameId);
  if (route.gameId && (!game || route.mapId)) {
    // unknown game or map: show the closest page that exists
    replaceRoute(game?.id ?? '');
  }
  showBrowse(game?.id ?? null);
}

async function showMap(def, layers) {
  if (document.body.classList.contains('browsing')) {
    document.body.classList.remove('browsing');
    map.invalidateSize();
    if (savedView && current?.def === def) {
      map.setView(savedView.center, savedView.zoom, { animate: false });
    }
    savedView = null;
  }

  if (current?.def === def) {
    document.title = `${def.name} - SlyMap`;
    if (current.layers) {
      setEnabledLayers(layers);
    }
    return;
  }

  if (current) {
    unloadCurrentMap();
  }

  const token = ++loadToken;
  const size = def.assets?.size ?? def.size ?? DEFAULT_IMAGE_SIZE;
  const bounds = imageBounds(size);
  const zoom = zoomRange(size, map.getSize());
  // Set the limits without setMinZoom/setMaxZoom: when the old zoom falls
  // outside the new range they start an animated zoom around the old
  // center, which lands after fitBounds below and overrides it.
  map.smoothWheelZoom._finish();
  map.options.minZoom = zoom.min;
  map.options.maxZoom = zoom.max;
  map.fire('zoomlevelschange');
  // without a calib only the image is shown: positions would be guesses
  const projection = isCalibrated(def.calib) ? createProjection(def.calib) : null;
  current = {
    def,
    projection,
    base: createBaseLayer(def, bounds, manifest.assetBase).addTo(map),
    links: null,
    layers: null,
    enabled: new Set(layers),
    carried: [],
    hidden: hiddenObjects.get(def.key) ?? new Set(),
  };
  hiddenObjects.set(def.key, current.hidden);
  current.links = (projection ? createLinkLayer(def, projection) : L.layerGroup()).addTo(map);
  map.fitBounds(bounds, { animate: false });
  sidebar.setMap(def);
  document.title = `${def.name} - SlyMap`;
  mousePosition.setPosition(projection ? [0, 0] : null);
  drawing.setMap(def.key, projection);

  if (!projection) {
    current.layers = {};
    objectPanel.setLayers({}, current.enabled, 'This map isn\'t calibrated yet, so its objects can\'t be shown.');
    setEnabledLayers(layers);
    return;
  }
  objectPanel.setLayers({}, current.enabled, 'Loading objects…');

  const mapLayers = await loadMapLayers(def, projection, manifest.markerTypes,
    (key) => manifest.maps.get(key));
  if (token !== loadToken) {
    return;
  }
  current.layers = mapLayers;
  objectPanel.setLayers(mapLayers, current.enabled);
  setEnabledLayers(layers);
}

window.addEventListener('hashchange', showRoute);
showRoute();
