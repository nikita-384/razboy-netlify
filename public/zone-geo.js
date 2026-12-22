// Zone geometry shared by the server (server/places.mjs, server/rooms.mjs) and the organiser's browser (zones.js).
// Distances are metres on a local flat projection around a reference point; good to well under 1 m inside 2 km.

export const ZONE_MAX_M = 2000, ZONE_MAX_POINTS = 80, ZONE_MIN_AREA = 1000, EMBANKMENT_HALF_WIDTH = 30, SEARCH_M = 2000;
const EARTH_R = 6371000, DEG = Math.PI / 180;

// ---------- geometry in metres ----------
export const toXY = (o, lat, lng) => [EARTH_R * ((((lng - o.lng) + 540) % 360) - 180) * DEG * Math.cos(o.lat * DEG), EARTH_R * (lat - o.lat) * DEG];
export const toLL = (o, x, y) => [o.lat + y / EARTH_R / DEG, o.lng + x / (EARTH_R * Math.cos(o.lat * DEG)) / DEG];
export function ringArea(p) { let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] * p[i][1] - p[i][0] * p[j][1]) / 2; return Math.abs(a) }
export function insideRing(p, x, y) { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const [xi, yi] = p[i], [xj, yj] = p[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c } return c }
function segDist(x, y, [ax, ay], [bx, by]) { const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0; return Math.hypot(x - ax - t * dx, y - ay - t * dy) }
export function edgeDist(p, x, y) { let m = Infinity; for (let i = 0, j = p.length - 1; i < p.length; j = i++) m = Math.min(m, segDist(x, y, p[j], p[i])); return m }
function crosses(a, b, c, d) { const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])); return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0 }
export function selfCrossing(p) { const n = p.length; for (let i = 0; i < n; i++) for (let k = i + 1; k < n; k++) { if (k === i + 1 || (i === 0 && k === n - 1)) continue; if (crosses(p[i], p[(i + 1) % n], p[k], p[(k + 1) % n])) return true } return false }
// Douglas–Peucker on an open polyline.
export function simplifyLine(p, tol) {
  if (p.length < 3) return p.slice();
  let idx = 0, max = 0;
  for (let i = 1; i < p.length - 1; i++) { const d = segDist(p[i][0], p[i][1], p[0], p.at(-1)); if (d > max) { max = d; idx = i } }
  if (max <= tol) return [p[0], p.at(-1)];
  return simplifyLine(p.slice(0, idx + 1), tol).slice(0, -1).concat(simplifyLine(p.slice(idx), tol));
}
// Closed ring: split at the point farthest from the first one, simplify both halves, and keep it under the point limit.
function simplifyRing(p) {
  let far = 0; p.forEach((q, i) => { if (Math.hypot(q[0] - p[0][0], q[1] - p[0][1]) > Math.hypot(p[far][0] - p[0][0], p[far][1] - p[0][1])) far = i });
  for (let tol = 1; ; tol *= 1.5) {
    const r = simplifyLine(p.slice(0, far + 1), tol).slice(0, -1).concat(simplifyLine(p.slice(far).concat([p[0]]), tol).slice(0, -1));
    if (r.length <= ZONE_MAX_POINTS || tol > 200) return r;
  }
}
// Meeting point: the inside spot farthest from the edge (works for curved or narrow areas where the centroid is outside).
function innerPoint(p) {
  const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  // area centroid, to keep the point central along long strips (embankments) where many spots are equally deep
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const f = p[j][0] * p[i][1] - p[i][0] * p[j][1]; a += f; cx += (p[j][0] + p[i][0]) * f; cy += (p[j][1] + p[i][1]) * f }
  cx /= 3 * a; cy /= 3 * a;
  const cand = [];
  for (let i = 0; i <= 40; i++) for (let k = 0; k <= 40; k++) {
    const x = x0 + (x1 - x0) * i / 40, y = y0 + (y1 - y0) * k / 40;
    if (insideRing(p, x, y)) cand.push([x, y, edgeDist(p, x, y)]);
  }
  if (!cand.length) return null;
  const deep = Math.max(...cand.map(c => c[2])) * .75;
  const best = cand.filter(c => c[2] >= deep).sort((u, v) => Math.hypot(u[0] - cx, u[1] - cy) - Math.hypot(v[0] - cx, v[1] - cy))[0];
  return [best[0], best[1]];
}
// A strip of the given half-width around a polyline (for embankments mapped as paths).
export function bufferLine(p, w) {
  const left = [], right = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[Math.max(0, i - 1)], b = p[i], c = p[Math.min(p.length - 1, i + 1)];
    let d1 = [b[0] - a[0], b[1] - a[1]], d2 = [c[0] - b[0], c[1] - b[1]];
    const n = v => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l] };
    d1 = n(i === 0 ? d2 : d1); d2 = n(i === p.length - 1 ? d1 : d2);
    let m = n([d1[0] + d2[0], d1[1] + d2[1]]); const cos = Math.max(.4, m[0] * d1[0] + m[1] * d1[1]);
    const nx = -m[1] * w / cos, ny = m[0] * w / cos;
    left.push([b[0] + nx, b[1] + ny]); right.push([b[0] - nx, b[1] - ny]);
  }
  return left.concat(right.reverse());
}

// ---------- turning an outline into a zone ----------
// latlngs: [[lat,lng],…] (open ring). Returns {lat,lng,zone,ring} or throws a message for the organiser.
export function makeZone(latlngs) {
  if (latlngs.length < 3) throw new Error('Нужно минимум 3 точки контура.');
  const o = {lat: latlngs[0][0], lng: latlngs[0][1]};
  let pts = latlngs.map(([la, ln]) => toXY(o, la, ln));
  if (pts.length > 3 && Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < .5) pts.pop();
  if (pts.length > ZONE_MAX_POINTS) pts = simplifyRing(pts);
  if (selfCrossing(pts)) throw new Error('Контур пересекает сам себя — обведи участок по порядку.');
  if (ringArea(pts) < ZONE_MIN_AREA) throw new Error('Участок слишком маленький для игры.');
  const c = innerPoint(pts); if (!c) throw new Error('Не удалось найти точку сбора внутри участка.');
  const [lat, lng] = toLL(o, c[0], c[1]), center = {lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6};
  // re-measure around the rounded meeting point so the server sees exactly what is drawn
  const zone = pts.map(([x, y]) => toLL(o, x, y)).map(([la, ln]) => toXY(center, la, ln).map(Math.round));
  if (zone.some(q => Math.hypot(...q) > ZONE_MAX_M)) throw new Error('Участок больше 2 км от точки сбора — выбери поменьше или обведи часть.');
  if (selfCrossing(zone) || !insideRing(zone, 0, 0)) throw new Error('Не удалось построить участок — обведи его заново.');
  return {...center, zone, ring: zone.map(([x, y]) => toLL(center, x, y))};
}

// ---------- parks and embankments from OpenStreetMap ----------
const KIND = t => /[Нн]абережн/.test(t.name || '') ? 'Набережная' : t.leisure === 'park' ? 'Парк' : t.leisure === 'garden' ? 'Сад' : 'Зона отдыха';
export function stitch(ways) {
  // join open polylines sharing end points into longer chains
  const key = p => p[0].toFixed(6) + ',' + p[1].toFixed(6), chains = ways.map(w => w.slice());
  for (let merged = true; merged;) {
    merged = false;
    for (let i = 0; i < chains.length && !merged; i++) for (let k = i + 1; k < chains.length && !merged; k++) {
      const a = chains[i], b = chains[k]; let r = null;
      if (key(a.at(-1)) === key(b[0])) r = a.concat(b.slice(1));
      else if (key(a.at(-1)) === key(b.at(-1))) r = a.concat(b.slice(0, -1).reverse());
      else if (key(a[0]) === key(b.at(-1))) r = b.concat(a.slice(1));
      else if (key(a[0]) === key(b[0])) r = b.slice().reverse().concat(a.slice(1));
      if (r) { chains[i] = r; chains.splice(k, 1); merged = true }
    }
  }
  return chains;
}
// Overpass JSON (out geom) → candidate outlines near the search centre.
export function parsePlaces(data, c) {
  const geom = g => (g || []).map(p => [p.lat, p.lon]);
  const closed = r => r.length > 3 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1];
  const out = [], lines = new Map();
  for (const el of data.elements || []) {
    const t = el.tags || {};
    if (el.type === 'way') {
      const g = geom(el.geometry); if (g.length < 2) continue;
      if (closed(g) && (t.leisure || t.landuse || t.area === 'yes' || t.place)) out.push({name: t.name || '', kind: KIND(t), ring: g.slice(0, -1)});
      else if (/[Нн]абережн/.test(t.name || '')) { if (!lines.has(t.name)) lines.set(t.name, []); lines.get(t.name).push(g) }
    } else if (el.type === 'relation') {
      const rings = stitch((el.members || []).filter(m => m.role === 'outer' && m.geometry).map(m => geom(m.geometry))).filter(closed);
      if (!rings.length) continue;
      const o = {lat: rings[0][0][0], lng: rings[0][0][1]};
      rings.sort((a, b) => ringArea(b.map(p => toXY(o, ...p))) - ringArea(a.map(p => toXY(o, ...p))));
      out.push({name: t.name || '', kind: KIND(t), ring: rings[0].slice(0, -1)});
    }
  }
  // embankments mapped as paths: the stretch nearest to the search centre, up to 900 m each way, as a 60 m wide strip
  for (const [name, ways] of lines) {
    let best = null;
    for (const ch of stitch(ways)) {
      const xy = ch.map(p => toXY(c, ...p)); let i0 = 0;
      xy.forEach((p, i) => { if (Math.hypot(...p) < Math.hypot(...xy[i0])) i0 = i });
      if (!best || Math.hypot(...xy[i0]) < best.d) best = {d: Math.hypot(...xy[i0]), xy, i0};
    }
    if (!best) continue;
    const {xy, i0} = best, part = [xy[i0]];
    for (let i = i0 + 1, len = 0; i < xy.length && len < 900; i++) { len += Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]); part.push(xy[i]) }
    for (let i = i0 - 1, len = 0; i >= 0 && len < 900; i--) { len += Math.hypot(xy[i][0] - xy[i + 1][0], xy[i][1] - xy[i + 1][1]); part.unshift(xy[i]) }
    if (part.length < 2) continue;
    const strip = bufferLine(simplifyLine(part, 8), EMBANKMENT_HALF_WIDTH);
    out.push({name, kind: 'Набережная', ring: strip.map(([x, y]) => toLL(c, x, y))});
  }
  // measure, drop tiny and duplicate outlines, nearest first
  const seen = new Set();
  return out.map(p => {
    const xy = p.ring.map(q => toXY(c, ...q)), xs = xy.map(q => q[0]), ys = xy.map(q => q[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    return {...p, area: ringArea(xy), dist: Math.hypot(cx, cy), size: Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))};
  }).filter(p => p.area >= ZONE_MIN_AREA && p.size <= 2 * ZONE_MAX_M)
    .sort((a, b) => a.dist - b.dist)
    .filter(p => { const k = p.kind + '|' + (p.name || Math.round(p.dist)); if (seen.has(k)) return false; seen.add(k); return true })
    .slice(0, 15);
}
