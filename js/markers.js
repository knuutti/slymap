/* Builds one Leaflet layer group per object type from a map's data files. */

import { objectKind } from './grouping.js';

const ICON_SIZE = 30;
const ICON_HIGHLIGHT = '#ffff88';

/* Unlisted types still get the same colour on every map and every visit. */
function colorFromName(name) {
  let hash = 0;
  for (const char of name) {
    hash = (hash * 31 + char.charCodeAt(0)) | 0;
  }
  return '#' + (hash & 0xffffff).toString(16).padStart(6, '0');
}

export function getTypeStyle(markerTypes, type) {
  const style = markerTypes[type] ?? {};
  return {
    ...style,
    label: style.label ?? type,
    color: style.color ?? colorFromName(type),
  };
}

function getIconUrl(item, style) {
  if (style.iconBy) {
    return style.icons?.[item.parameters?.[style.iconBy]] ?? null;
  }
  return style.icon ?? null;
}

function getMarker(item, style, projection) {
  const coords = projection.toLatLng([item.position[0], item.position[1]]);
  const iconUrl = getIconUrl(item, style);
  if (iconUrl) {
    return L.canvasMarker(coords, {
      img: { url: './' + iconUrl, size: [ICON_SIZE, ICON_SIZE] },
    });
  }
  return L.circleMarker(coords, {
    radius: 8,
    color: '#000000',
    weight: 1,
    opacity: 0.8,
    fillOpacity: 0.7,
    fillColor: style.color,
  });
}

/* Corners of a box rotated around the vertical axis, in game [x, z]. */
function rotatedBoxCorners(position, dimensions, quaternion) {
  let axis = [quaternion[0], quaternion[1], quaternion[2]];
  const magnitude = 2 * Math.acos(quaternion[3]);
  if (1 - quaternion[3] ** 2 >= 0.000001) {
    const s = Math.sqrt(1 - quaternion[3] ** 2);
    axis = axis.map((value) => value / s);
  }
  const angle = axis[1] * magnitude;

  const x = position[0];
  const z = -position[2];
  const halfWidth = dimensions[0] * 0.5;
  const halfHeight = dimensions[2] * 0.5;

  const left = [x - halfWidth * Math.cos(angle), z - halfWidth * Math.sin(angle)];
  const right = [x + halfWidth * Math.cos(angle), z + halfWidth * Math.sin(angle)];
  const heightX = halfHeight * Math.sin(angle);
  const heightZ = halfHeight * Math.cos(angle);

  return [
    [left[0] + heightX, left[1] - heightZ],
    [left[0] - heightX, left[1] + heightZ],
    [right[0] - heightX, right[1] + heightZ],
    [right[0] + heightX, right[1] - heightZ],
  ].map(([cornerX, cornerZ]) => [cornerX, -cornerZ]);
}

/* Areas and lines; these objects use position[2] as the second map axis. */
function getShape(item, style, projection) {
  const params = item.parameters ?? {};
  const color = style.color;

  if (Array.isArray(params.vertices)) {
    // `holes` are rings cut out of the area, given like the vertices
    const rings = [params.vertices, ...(params.holes ?? [])].map((ring) => ring.map((vertex) =>
      projection.toLatLng([item.position[0] + vertex[0], item.position[2] + vertex[1]])));
    return L.polygon(rings, { color, weight: 1 });
  }
  if (Array.isArray(params.points)) {
    const points = params.points.map((point) =>
      projection.toLatLng([item.position[0] + point[0], item.position[2] + point[1]]));
    return L.polyline(points, { color, weight: 3 });
  }

  const size = params.size ?? params.extents;
  if (!Array.isArray(size) || size.length != 3) {
    return null;
  }
  if (params.shape == 'Capsule') {
    return L.circle(projection.toLatLng([item.position[0], item.position[2]]), {
      color,
      fillOpacity: style.fillOpacity ?? 0.2,
      radius: projection.toMapLength(params.radius),
    });
  }
  const corners = rotatedBoxCorners(item.position, size, item.rotation ?? [0, 0, 0, 0]);
  return L.polygon(corners.map((corner) => projection.toLatLng(corner)), { color, weight: 1 });
}

function getPopup(item, label, filename, findMap, id, at) {
  const params = item.parameters ?? {};
  // an object can lead to another map, e.g. a job trigger to the job's map
  const target = params.link && findMap(params.link);
  const link = target
    ? `<p><a class="popup-map-link" href="#/${target.key}" data-key="${target.key}">Open map: ${target.name} →</a></p>`
    : '';
  const model = params.name ? '<p><span class="emphasize">model: </span>' + params.name + '</p>' : '';
  const dimensions = Array.isArray(params.size)
    ? '<p><span class="emphasize">dimensions: </span>' + params.size.join(', ') + '</p>'
    : '';
  return (
    '<h1>' + (item.name ?? params.jobName ?? label) + '</h1>' +
    link +
    `<p><button type="button" class="popup-hide" data-id="${id}">Hide this object</button>` +
    (at ? ` <button type="button" class="popup-draw" data-draw="point" data-id="${id}">Mark point</button>` +
      ` <button type="button" class="popup-draw" data-draw="circle" data-id="${id}">Draw circle</button>` : '') + '</p>' +
    (hasHiddenRadius(item)
      ? '<p><label class="popup-keep-radius"><input type="checkbox"> Keep despawn radius on the map</label></p>' : '') +
    '<p><span class="emphasize">position:</span> ' + item.position.map(Math.round).join(', ') + '</p>' +
    '<p><span class="emphasize">file:</span> ' + filename + '</p>' +
    model +
    dimensions +
    '<pre>' + JSON.stringify(item, shortenOutlines, 2) + '</pre>'
  );
}

/* Has its despawn radius only as a number, not drawn as the object's shape. */
function hasHiddenRadius(item) {
  return Boolean(item.parameters?.despawnRadius && !item.parameters.radius);
}

/* A circle around a marker while its popup is open, or for as long as the
 * marker is on the map when the popup's "Keep despawn radius" is ticked. */
function showRadiusWithPopup(layer, radius, color) {
  let circle = null;
  let open = false;
  let keep = false;
  const update = (onMap) => {
    if (onMap && (open || keep)) {
      circle ??= L.circle(layer.getLatLng(), { color, radius, fillOpacity: 0.1, interactive: false }).addTo(layer._map);
    } else {
      circle?.remove();
      circle = null;
    }
  };
  layer.on('popupopen', ({ popup }) => {
    open = true;
    update(true);
    const checkbox = popup.getElement().querySelector('.popup-keep-radius input');
    checkbox.checked = keep;
    checkbox.onchange = () => {
      keep = checkbox.checked;
    };
  });
  layer.on('popupclose', () => {
    open = false;
    update(Boolean(layer._map));
  });
  layer.on('add', () => update(true));
  layer.on('remove', () => update(false));
}

/* Long outlines would fill the whole popup, so only their length is shown. */
const MAX_POPUP_POINTS = 12;
function shortenOutlines(key, value) {
  if (key == 'holes' && Array.isArray(value)) {
    return `(${value.length})`;
  }
  return key == 'vertices' && value.length > MAX_POPUP_POINTS ? `(${value.length} points)` : value;
}

/* The marker or shape an object is drawn as; an icon wins over a shape. */
export function createObjectLayer(item, style, projection) {
  const marker = getMarker(item, style, projection);
  const shape = getShape(item, style, projection);
  return shape && !marker.options.img ? shape : marker;
}

/* In-game { x, y, z } of an object drawn as a marker, box or circle; null for
 * outlines and paths, whose position isn't a spot on them. Shapes keep the
 * height in position[1], markers in position[2]. */
function gamePosition(item, layer) {
  const params = item.parameters ?? {};
  const isMarker = layer instanceof L.CircleMarker && !(layer instanceof L.Circle);
  if (!isMarker && (params.vertices || params.points)) {
    return null;
  }
  const [x, a, b] = item.position;
  const [y, z] = isMarker ? [a, b] : [b, a];
  return { x, y, ...(Number.isFinite(z) ? { z } : {}) };
}

/* Object type as used for layers, e.g. "Job Triggers" */
export function objectType(item) {
  return item.parameters?.type ? `${item.type} ${item.parameters.type}` : item.type;
}

export async function fetchObjects(file) {
  try {
    const response = await fetch('./' + file);
    if (!response.ok) {
      throw new Error(response.status);
    }
    return (await response.json())?.objects ?? [];
  } catch (error) {
    console.warn(`Could not load ${file}`, error);
    return [];
  }
}

/* Returns { [type]: { group, label, highlight, items } }. `items` are the
 * type's objects, { id, name, job, kind, layer, at, radius }; the group holds the visible ones. */
export async function loadMapLayers(mapDef, projection, markerTypes, findMap) {
  const layers = {};
  const files = await Promise.all(mapDef.data.map(async (file) => [file, await fetchObjects(file)]));

  let nextId = 0;   // same data files, same order: ids stay the same on a revisit
  files.forEach(([file, objects]) => {
    const filename = file.split('/').pop().replace(/\.[^.]+$/, '');
    objects.forEach((item) => {
      if (!Array.isArray(item.position)) {
        return;
      }
      const type = objectType(item);
      const style = getTypeStyle(markerTypes, type);
      const layer = createObjectLayer(item, style, projection);

      layers[type] ??= { group: L.layerGroup(), label: style.label, highlight: ICON_HIGHLIGHT, items: [] };
      if (!layer.options.img) {
        layers[type].highlight = style.color;
      }
      const id = nextId++;
      const job = item.parameters?.jobName;
      const at = gamePosition(item, layer);
      layers[type].items.push({
        id,
        name: String(item.name ?? job ?? style.label),
        job: job ? [job].flat().join(', ') : '',
        kind: objectKind(item, style),
        layer,
        at,
        radius: item.parameters?.despawnRadius ?? item.parameters?.radius,
      });
      layer.bindPopup(getPopup(item, style.label, filename, findMap, id, at), { maxWidth: 550 })
        .addTo(layers[type].group);
      if (hasHiddenRadius(item)) {
        showRadiusWithPopup(layer, projection.toMapLength(item.parameters.despawnRadius), style.color);
      }
    });
  });

  return layers;
}
