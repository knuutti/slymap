/* Drawings as the text in a share link: JSON, deflated, base64url. */

import { sanitize, styleDefaults } from './model.js';

const MAX_TEXT = 200000;      // characters in the link
const MAX_JSON = 4000000;     // bytes unpacked; a small link can hold a huge file

async function pipe(bytes, transform, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.length;
    if (size > limit) {
      reader.cancel();
      throw new Error('The drawing is too large.');
    }
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/* Leaves out what sanitize() fills in again. */
function compact(state) {
  const objects = state.objects.map((object) => {
    const defaults = { ...styleDefaults(object.type), visible: true, locked: false, note: '' };
    return Object.fromEntries(Object.entries(object).filter(([key, value]) => defaults[key] !== value));
  });
  const layers = state.layers.map(({ source, ...layer }) => layer);
  return { v: 1, active: state.active, layers, objects };
}

export async function encodeDrawing(state) {
  const json = new TextEncoder().encode(JSON.stringify(compact(state)));
  const bytes = await pipe(json, new CompressionStream('deflate-raw'));
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function decodeDrawing(text) {
  if (text.length > MAX_TEXT) {
    throw new Error('The drawing is too large.');
  }
  let raw;
  try {
    const bytes = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
    raw = JSON.parse(new TextDecoder().decode(await pipe(bytes, new DecompressionStream('deflate-raw'), MAX_JSON)));
  } catch {
    throw new Error('The link is broken or not complete.');
  }
  return sanitize(raw);
}

/* Short fingerprint, to tell whether a link was already opened. */
export function fingerprint(text) {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return `${text.length}-${hash.toString(36)}`;
}
