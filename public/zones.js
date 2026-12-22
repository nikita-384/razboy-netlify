// Organiser tools for the game zone. Everyone picks a park or embankment that the server looked up
// (POST /api/places); the administrator also gets circles, hand-drawn outlines and test mode.
// Shares app.js globals (map, point, marker, circle, halo, status, show, api, storage, updateCreate, $).
import {makeZone, toLL, ZONE_MAX_POINTS} from './zone-geo.js?v=otryv14';

const ZONE_STYLE = {color: '#1f5200', weight: 4, fillColor: '#b9ef62', fillOpacity: .18, interactive: false};
const HALO_STYLE = {color: '#ffffff', weight: 9, opacity: .9, fill: false, interactive: false};
const ADMIN_KEY = 'otryv:admin', PLACE_TTL = 20 * 60000;

let zoneMode = 'place', drawPts = [], draft = null, draftLayer = null, placeLayer = null, places = [], placeBusy = false;
let adminKey = storage.get(ADMIN_KEY), adminOn = false;
const placeCache = new Map();

function clearDraft() {
  draft = null; draftLayer?.remove(); draftLayer = null;
  if (marker) { marker.remove(); marker = null }
  circle?.remove(); halo?.remove(); circle = halo = null; point = null;
}
function setDraft(z, label) {
  clearDraft(); draft = z; point = {lat: z.lat, lng: z.lng};
  draftLayer = L.layerGroup([L.polygon(z.ring, HALO_STYLE), L.polygon(z.ring, ZONE_STYLE)]).addTo(map);
  marker = L.marker([z.lat, z.lng], {icon: L.divIcon({className: 'pin', html: '●', iconSize: [32, 32], iconAnchor: [16, 16]}), title: 'Место сбора'}).addTo(map);
  $('lat').value = z.lat; $('lng').value = z.lng;
  $('pointInfo').textContent = `${label} • точка сбора ${z.lat.toFixed(5)}, ${z.lng.toFixed(5)}`;
  $('mapLink').href = `https://www.openstreetmap.org/?mlat=${z.lat}&mlon=${z.lng}#map=16/${z.lat}/${z.lng}`; show('mapLink');
  updateCreate();
}

// ---------- hand-drawn outline ----------
function redrawOutline() {
  draftLayer?.remove(); draftLayer = null;
  if (!drawPts.length) return;
  const g = [];
  if (drawPts.length >= 3) g.push(L.polygon(drawPts, {...ZONE_STYLE, dashArray: '8 6', fillOpacity: .1}));
  else g.push(L.polyline(drawPts, {color: '#1f5200', weight: 4, dashArray: '8 6', interactive: false}));
  drawPts.forEach(p => g.push(L.circleMarker(p, {radius: 6, color: '#fff', weight: 2, fillColor: '#1f5200', fillOpacity: 1, interactive: false})));
  draftLayer = L.layerGroup(g).addTo(map);
}
function outlineChanged() {
  draft = null; point = null; if (marker) { marker.remove(); marker = null }
  redrawOutline(); $('drawCount').textContent = drawPts.length ? `Точек: ${drawPts.length}` : '';
  if (drawPts.length >= 3) {
    try { const z = makeZone(drawPts); const keep = drawPts; setDraft(z, 'Свой участок'); drawPts = keep; draftLayer?.remove(); redrawOutline(); draftLayer.addLayer(L.polygon(z.ring, ZONE_STYLE)); status() }
    catch (e) { status(e.message, true) }
  } else $('pointInfo').textContent = 'Нажимай на карту по контуру участка';
  updateCreate();
}

// ---------- parks and embankments (looked up by the server) ----------
const placeKey = c => `${c.lat.toFixed(3)},${c.lng.toFixed(3)}`;
function cachedPlaces(c) { const h = placeCache.get(placeKey(c)); return h && Date.now() - h.at < PLACE_TTL ? h.list : null }
async function fetchPlaces(c) {
  const hit = cachedPlaces(c); if (hit) return hit;
  const list = (await api('places', {lat: c.lat, lng: c.lng})).places || [];
  placeCache.set(placeKey(c), {at: Date.now(), list}); return list;
}
const ringOf = p => p.zone.map(([x, y]) => toLL(p, x, y));
function choosePlace(i) {
  const p = places[i]; if (!p) return;
  setDraft({lat: p.lat, lng: p.lng, zone: p.zone, ring: ringOf(p), place: p.id}, `${p.kind}${p.name ? ' «' + p.name + '»' : ''}`);
  map.fitBounds(L.polygon(draft.ring).getBounds(), {padding: [24, 24]});
  document.querySelectorAll('#placeList button').forEach((b, k) => b.classList.toggle('active', k === i));
  showMap();
  const t = $('roomTitle'); if (p.name && (!t.value.trim() || t.value === 'Городская игра')) t.value = p.name.slice(0, 60);
  status();
}
async function searchPlaces() {
  if (placeBusy) return;
  if (map.getZoom() < 12) return status('Приблизь карту к нужному району — поиск идёт в радиусе 2 км от центра карты.', true);
  const c = {lat: map.getCenter().lat, lng: map.getCenter().lng};
  placeBusy = true; $('placeSearch').disabled = true; $('placeSearch').textContent = 'Ищем…'; $('placeList').replaceChildren();
  status(cachedPlaces(c) ? '' : 'Ищем парки и набережные рядом… обычно 5–15 секунд.');
  placeLayer?.remove(); placeLayer = null; places = []; clearDraft(); updateCreate();
  try {
    places = await fetchPlaces(c);
    if (!places.length) { status('Рядом не нашлось парков и набережных. Сдвинь карту к другому району.', true); return }
    placeLayer = L.layerGroup().addTo(map);
    places.forEach((p, i) => {
      L.polygon(ringOf(p), {color: '#2b6cb0', weight: 2, dashArray: '6 6', fillOpacity: .06}).on('click', () => choosePlace(i)).addTo(placeLayer);
      const li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.innerHTML = `<b></b><small></small>`;
      b.querySelector('b').textContent = p.name || `${p.kind} без названия`;
      b.querySelector('small').textContent = `${p.kind} · ≈${p.size >= 1000 ? (p.size / 1000).toFixed(1) + ' км' : Math.round(p.size / 10) * 10 + ' м'} · ${p.dist >= 1000 ? (p.dist / 1000).toFixed(1) + ' км' : Math.round(p.dist / 10) * 10 + ' м'} от центра карты`;
      b.onclick = () => choosePlace(i); li.append(b); $('placeList').append(li);
    });
    status(`Нашли: ${places.length}. Выбери участок в списке или на карте.`);
  } catch (e) { status(e.message || 'Поиск по карте сейчас недоступен. Попробуй через минуту.', true) }
  finally { placeBusy = false; $('placeSearch').disabled = false; $('placeSearch').textContent = 'Найти рядом' }
}

// ---------- administrator ----------
function setAdmin(on) {
  adminOn = on;
  show('zoneTabs', on); show('adminLogin', !on); show('adminKey', !on); show('adminLogout', on);
  $('adminState').textContent = on ? 'Режим администратора: доступны круг, свой участок и тестовый режим.' : '';
  document.querySelector('.test-check').hidden = !on;
  document.querySelector('.coordrow').hidden = !on;
  if (!on && $('testMode').checked) { $('testMode').checked = false; $('testMode').dispatchEvent(new Event('change')) }
  if (!on && zoneMode !== 'place' && mode === 'create') setZoneMode('place');
  if (on && zoneMode === 'place' && !draft && mode === 'create') setZoneMode('circle');
}
async function adminLogin() {
  const key = $('adminKey').value.trim(); if (!key) return;
  try {
    if (!(await api('admin', {key})).admin) return $('adminState').textContent = 'Неверный ключ.';
    adminKey = key; storage.set(ADMIN_KEY, key); $('adminKey').value = ''; setAdmin(true);
  } catch (e) { $('adminState').textContent = e.message }
}

// On phones the map sits above the form: bring it into view when the organiser has to work on it.
const showMap = () => { const r = $('map').getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) $('map').scrollIntoView({behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center'}) };

// ---------- hooks used by app.js ----------
function setZoneMode(m) {
  if (!m || (!adminOn && m !== 'place')) m = adminOn ? 'circle' : 'place';
  zoneMode = m; drawPts = []; clearDraft(); placeLayer?.remove(); placeLayer = null; places = [];
  $('placeList').replaceChildren(); $('drawCount').textContent = '';
  document.querySelectorAll('#zoneTabs button').forEach(b => { const on = b.dataset.zone === m; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)) });
  show('zoneCircle', m === 'circle'); show('zonePlace', m === 'place'); show('zoneDraw', m === 'draw');
  $('mapSubtitle').textContent = m === 'circle' ? 'Нажми на карту, чтобы поставить точку' : m === 'place' ? 'Сдвинь карту к нужному месту и нажми «Найти рядом»' : 'Нажимай на карту по контуру участка';
  $('pointInfo').textContent = m === 'circle' ? 'Точка ещё не выбрана' : m === 'place' ? 'Участок ещё не выбран' : 'Нажимай на карту по контуру участка';
  show('mapLink', false); status(); updateCreate();
  if (m === 'draw') showMap();
}
// Map tap while creating: returns true when the zone tools handled it.
function zoneClick(ll) {
  if (zoneMode === 'circle') return false;
  if (zoneMode === 'draw') { if (drawPts.length >= ZONE_MAX_POINTS) return status('Слишком много точек.', true), true; drawPts.push([ll.lat, ll.lng]); outlineChanged() }
  return true;
}
// Extra fields for POST /api/create: a server-issued park id, or (administrator) an outline; plus the admin key.
const zoneBody = () => ({
  ...(zoneMode === 'place' && draft ? {place: draft.place} : zoneMode === 'draw' && draft ? {lat: draft.lat, lng: draft.lng, zone: draft.zone} : {}),
  ...(adminOn ? {admin: adminKey} : {})
});
// Room view: draw the room's outline in place of the circle.
function applyZone(room) {
  if (!room.zone || !map) return;
  circle?.remove(); halo?.remove();
  const ring = room.zone.map(([e, n]) => toLatLng(room, e, n));
  halo = L.polygon(ring, HALO_STYLE).addTo(map); circle = L.polygon(ring, ZONE_STYLE).addTo(map);
  $('pointInfo').textContent = `${room.lat.toFixed(5)}, ${room.lng.toFixed(5)} • участок`;
  const fit = () => { if (circle?.getBounds) { map.invalidateSize(); map.fitBounds(circle.getBounds(), {padding: [24, 24]}) } };
  fit(); setTimeout(fit, 350);
}

$('zoneTabs').onclick = e => { const b = e.target.closest('button[data-zone]'); if (b && b.dataset.zone !== zoneMode) setZoneMode(b.dataset.zone) };
$('placeSearch').onclick = searchPlaces;
$('drawUndo').onclick = () => { drawPts.pop(); outlineChanged() };
$('drawClear').onclick = () => { drawPts = []; outlineChanged() };
$('adminLogin').onclick = adminLogin;
$('adminKey').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); adminLogin() } };
$('adminLogout').onclick = () => { adminKey = ''; storage.remove(ADMIN_KEY); setAdmin(false) };
Object.assign(window, {setZoneMode, zoneClick, zoneBody, applyZone});
setAdmin(false);
if (adminKey) api('admin', {key: adminKey}).then(r => { if (r.admin) setAdmin(true); else { adminKey = ''; storage.remove(ADMIN_KEY) } }).catch(() => {});
if (mode === 'create') setZoneMode();
