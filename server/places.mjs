// Parks and embankments near a point, fetched by the server from OpenStreetMap (Overpass).
// The server builds each outline itself and hands out a short-lived id; a normal room can only be
// created from such an id, so players always get a real park or embankment, never a crafted area.
import {makeZone, parsePlaces, SEARCH_M} from '../public/zone-geo.js';
import {timingSafeEqual, createHash} from 'node:crypto';

const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const AREA_TTL = 6 * 3600000, AREA_MAX = 300, ID_TTL = 3 * 3600000, ID_MAX = 20000, FETCH_MS = 17000;
const areas = new Map();   // "53.376,51.345" → {at, list}
const issued = new Map();  // id → {lat, lng, zone, name, kind, at}
let overpassFetch = (url, init) => fetch(url, init);
export function setOverpassFetch(f) { overpassFetch = f } // tests and the local dev server

// The admin key lives only in the server environment (OTRYV_ADMIN_KEY in /etc/otryv.env).
export function isAdmin(key) {
  const real = process.env.OTRYV_ADMIN_KEY || '';
  if (real.length < 16 || typeof key !== 'string' || !key || key.length > 200) return false;
  return timingSafeEqual(createHash('sha256').update(key).digest(), createHash('sha256').update(real).digest());
}

const id = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
function trim(map, max, ttl) {
  const now = Date.now();
  for (const [k, v] of map) if (now - v.at > ttl) map.delete(k);
  while (map.size > max) map.delete(map.keys().next().value);
}

async function overpass(c) {
  const a = `(around:${SEARCH_M},${c.lat.toFixed(5)},${c.lng.toFixed(5)})`;
  const q = `[out:json][timeout:15];(way["leisure"="park"]${a};way["leisure"="garden"]${a};way["leisure"="recreation_ground"]${a};way["landuse"="recreation_ground"]${a};relation["leisure"="park"]${a};way["highway"]["name"~"[Нн]абережн"]${a};);out geom qt;`;
  const ctls = OVERPASS.map(() => new AbortController()), timer = setTimeout(() => ctls.forEach(x => x.abort()), FETCH_MS);
  try {
    return await Promise.any(OVERPASS.map((url, i) => overpassFetch(url, {method: 'POST', body: new URLSearchParams({data: q}), signal: ctls[i].signal, headers: {'User-Agent': 'otryv-game/1.0'}})
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
      .then(d => { if (!Array.isArray(d.elements) || (!d.elements.length && /error/i.test(d.remark || ''))) throw new Error('overpass'); ctls.forEach((x, k) => k !== i && x.abort()); return d })));
  } finally { clearTimeout(timer) }
}

// Returns the candidates for the map cell around c (cached for everyone for a few hours).
export async function findPlaces(c) {
  const key = `${c.lat.toFixed(3)},${c.lng.toFixed(3)}`;
  trim(areas, AREA_MAX, AREA_TTL);
  let hit = areas.get(key);
  if (!hit) {
    const list = [];
    for (const p of parsePlaces(await overpass(c), c)) {
      try { const z = makeZone(p.ring); list.push({name: p.name.slice(0, 80), kind: p.kind, size: Math.round(p.size), dist: Math.round(p.dist), lat: z.lat, lng: z.lng, zone: z.zone}) } catch {}
    }
    hit = {at: Date.now(), list}; areas.set(key, hit);
  }
  trim(issued, ID_MAX, ID_TTL);
  return hit.list.map(p => { const k = id(); issued.set(k, {...p, at: Date.now()}); return {id: k, ...p} });
}

// The outline behind an id handed out by findPlaces, or null.
export function takePlace(k) {
  if (typeof k !== 'string' || !/^[a-f0-9]{24}$/.test(k)) return null;
  const p = issued.get(k); if (!p || Date.now() - p.at > ID_TTL) return null;
  return p;
}
