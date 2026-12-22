import {findPlaces,takePlace,isAdmin} from './places.mjs';
const TTL=8*60*60*1000, MAX=20, MAX_ROOMS=300, PRESENCE_TTL=120000, POSITION_TTL=20000, CODE_WINDOW=20000, CATCH_TRIES=3, CATCH_LOCK=30000;
const COSSACKS='Казаки', ROBBERS='Разбойники';
// Team radio: clips up to 15 s, deleted after a minute or when the round ends; nobody hears the other team.
const VOICE_TTL=60000, VOICE_MAX_MS=15000, VOICE_MAX=400000, VOICE_GAP=800, VOICE_TYPES=['audio/webm','audio/ogg','audio/mp4','audio/aac','audio/mpeg'];
const pid=()=>token().slice(0,10);
// A robber's catch code: 4 digits from a per-round secret and the current 20-second window. Only the robber is sent it.
const enc=t=>new TextEncoder().encode(t);
async function catchCode(secret,win){const key=await crypto.subtle.importKey('raw',enc(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);const m=new Uint8Array(await crypto.subtle.sign('HMAC',key,enc(String(win))));return String(((m[0]<<24|m[1]<<16|m[2]<<8|m[3])>>>0)%10000).padStart(4,'0')}
const headers={'Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",'Permissions-Policy':'geolocation=(self), camera=(), microphone=(self), payment=(), usb=(), bluetooth=()','Strict-Transport-Security':'max-age=31536000','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'strict-origin-when-cross-origin','X-Content-Type-Options':'nosniff'};
const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{...headers,'Content-Type':'application/json; charset=utf-8'}});
const fail=(message,status=400)=>json({error:message},status);
const one=(db,q,...args)=>db.prepare(q).bind(...args).first();
const run=(db,q,...args)=>db.prepare(q).bind(...args).run();
const all=async(db,q,...args)=>(await db.prepare(q).bind(...args).all()).results;
// The device derives distance locally. No precise device coordinates are received or persisted.
// A zone is a circle (radius around lat/lng) or an outline: [[east,north],…] metres from lat/lng.
const RADII=[100,150,200,300,500,1000,2000], ZONE_MAX=2000, ZONE_POINTS=80;
function inside(zone,x,y){let c=false;for(let i=0,j=zone.length-1;i<zone.length;j=i++){const [xi,yi]=zone[i],[xj,yj]=zone[j];if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)c=!c}return c}
function edgeDistance(zone,x,y){let m=Infinity;for(let i=0,j=zone.length-1;i<zone.length;j=i++){const [ax,ay]=zone[j],[bx,by]=zone[i],dx=bx-ax,dy=by-ay,l=dx*dx+dy*dy,t=l?Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/l)):0;m=Math.min(m,Math.hypot(x-ax-t*dx,y-ay-t*dy))}return m}
function cross(a,b,c,d){const o=(p,q,r)=>Math.sign((q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]));return o(a,b,c)*o(a,b,d)<0&&o(c,d,a)*o(c,d,b)<0}
// Returns the cleaned outline, or null if it is not a usable simple polygon around the meeting point.
function parseZone(z){
 if(!Array.isArray(z)||z.length<3||z.length>ZONE_POINTS)return null;
 const pts=[];for(const p of z){if(!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite))return null;const q=[Math.round(p[0]),Math.round(p[1])];if(Math.hypot(...q)>ZONE_MAX)return null;if(!pts.length||q[0]!==pts.at(-1)[0]||q[1]!==pts.at(-1)[1])pts.push(q)}
 if(pts.length>3&&pts[0][0]===pts.at(-1)[0]&&pts[0][1]===pts.at(-1)[1])pts.pop();if(pts.length<3)return null;
 let area=0;for(let i=0,j=pts.length-1;i<pts.length;j=i++)area+=(pts[j][0]*pts[i][1]-pts[i][0]*pts[j][1])/2;if(Math.abs(area)<1000)return null;
 const n=pts.length;for(let i=0;i<n;i++)for(let k=i+1;k<n;k++){if(k===i+1||(i===0&&k===n-1))continue;if(cross(pts[i],pts[(i+1)%n],pts[k],pts[(k+1)%n]))return null}
 if(!inside(pts,0,0))return null;
 return pts;
}
const zoneOf=room=>{if(!room.zone)return null;try{return JSON.parse(room.zone)}catch{return null}};
function presenceError(proof,room){
 const radius=room.radius,test=!!room.test_mode,zone=zoneOf(room);
 if(!proof||typeof proof!=='object')return 'Для участия разрешите проверку геолокации на устройстве.';
 const {distance,accuracy,age}=proof;
 if(!Number.isFinite(distance)||distance<0||!Number.isFinite(accuracy)||accuracy<=0||!Number.isFinite(age)||age<0||age>30000)return 'Не удалось получить свежую GPS-позицию. Повторите проверку.';
 if(test)return '';
 if(accuracy>Math.min(radius/2,60))return 'Недостаточная точность GPS. Выйдите на открытое место и повторите проверку.';
 if(zone){
  const {east,north}=proof;
  if(!Number.isFinite(east)||!Number.isFinite(north)||Math.abs(Math.hypot(east,north)-distance)>12)return 'Не удалось получить свежую GPS-позицию. Повторите проверку.';
  if(!inside(zone,east,north)||edgeDistance(zone,east,north)<Math.min(accuracy,20))return 'Вы вне игровой зоны или слишком близко к её границе. Подойдите к точке сбора.';
  return '';
 }
 if(distance+accuracy>radius)return 'Вы вне игровой зоны или слишком близко к её границе. Подойдите к точке сбора.';
 return '';
}

async function snapshot(db,code,auth){
 const r=await one(db,'SELECT * FROM rooms WHERE code=? AND expires>?',code,Date.now());if(!r)return fail('Комната не найдена или время приглашения истекло.',404);
 const list=await all(db,'SELECT token,pid,ready,team,caught,catch_secret,catch_lock,verified_until,pos_east,pos_north,pos_at,position_status FROM members WHERE room=? ORDER BY joined,token',code);const own=list.find(x=>x.token===auth),now=Date.now(),ended=r.phase==='playing'&&now>=r.started+r.duration*60000;const present=p=>p.verified_until>now;const ready=p=>!!p.ready&&present(p);const live=p=>r.phase==='playing'&&!ended&&p.position_status==='live'&&p.pos_at>now-POSITION_TTL&&Number.isFinite(p.pos_east)&&Number.isFinite(p.pos_north);const canSee=!!own&&!!own.team&&live(own);const active=r.phase==='playing'&&!ended;const win=Math.floor(now/CODE_WINDOW);const ownCode=active&&own?.team===ROBBERS&&own.catch_secret?{catchCode:await catchCode(own.catch_secret,win),catchCodeTtl:(win+1)*CODE_WINDOW-now}:{};const lock=active&&own?.team===COSSACKS&&own.catch_lock>now?{catchLockTtl:own.catch_lock-now}:{};const winner=r.winner||(ended?(list.some(p=>p.team===ROBBERS)?ROBBERS:COSSACKS):null);if(ended)await run(db,'DELETE FROM voice WHERE room=?',code);if(ended)await run(db,"UPDATE members SET pos_east=NULL,pos_north=NULL,pos_at=0,position_status='waiting',live_key=NULL WHERE room=? AND (pos_at<>0 OR live_key IS NOT NULL)",code);
 return json({room:{code:r.code,title:r.title,lat:r.lat,lng:r.lng,radius:r.radius,zone:zoneOf(r),duration:r.duration,test:!!r.test_mode,winner,phase:ended?'ended':r.phase,started:r.started,expires:r.expires},players:list.map((p,i)=>({pid:p.pid||String(i+1),caught:!!p.caught,name:p.token===r.owner?'Организатор':`Игрок ${i+1}`,ready:ready(p),present:present(p),team:p.team,me:p.token===auth,host:p.token===r.owner,...(r.phase==='playing'&&!ended?{locationStatus:live(p)?'live':p.position_status==='outside'?'outside':p.position_status==='paused'?'paused':'waiting'}:{}),...(canSee&&live(p)?{position:{east:p.pos_east,north:p.pos_north}}:{})})),me:own?{pid:own.pid||String(list.indexOf(own)+1),caught:!!own.caught,...ownCode,...lock,host:auth===r.owner,ready:ready(own),present:present(own),team:own.team,locationStatus:live(own)?'live':own.position_status==='outside'?'outside':own.position_status==='paused'?'paused':'waiting'}:null,max:MAX});
}
export async function command(req,db){
 const u=new URL(req.url);const action=u.pathname.split('/').pop();let auth=req.headers.get('x-razboy-token')||'';if(!/^[a-f0-9]{32}$/.test(auth))auth='';if(req.headers.get('origin')&&req.headers.get('origin')!==u.origin)return fail('Неверный источник запроса.',403);if(u.protocol!=='https:')return fail('Требуется HTTPS.',403);
 if(action==='health'&&req.method==='GET'){await one(db,'SELECT COUNT(*) AS n FROM rooms');await all(db,'SELECT live_key FROM members LIMIT 1');return json({ok:true,version:'netlify-1'})}
 if(action==='state'&&req.method==='GET'){const code=u.searchParams.get('code')||'';if(!/^[a-f0-9]{32}$/.test(code))return fail('Неверный код комнаты.');await one(db,'SELECT code FROM rooms WHERE code=? FOR UPDATE',code);return snapshot(db,code,auth)}
 if(action==='voice'&&req.method==='GET'){
  // Poll for the caller's team only. The team is read from the database, never from the request.
  const code=u.searchParams.get('code')||'';if(!/^[a-f0-9]{32}$/.test(code))return fail('Неверный код комнаты.');const now=Date.now();
  const room=await one(db,'SELECT phase,started,duration FROM rooms WHERE code=? AND expires>?',code,now);if(!room)return fail('Комната не найдена.',404);
  const me=await one(db,'SELECT pid,team FROM members WHERE room=? AND token=?',code,auth);if(!me)return fail('Сначала войдите в комнату.',403);
  if(room.phase!=='playing'||now>=room.started+room.duration*60000||!me.team)return json({messages:[],cursor:now});
  const raw=u.searchParams.get('after');const after=raw===null?now-3000:Number(raw);const since=Math.max(Number.isFinite(after)?after:now,now-VOICE_TTL);
  const rows=await all(db,'SELECT id,sender,at,ms,mime,audio FROM voice WHERE room=? AND team=? AND at>? AND sender<>? ORDER BY at,id LIMIT 6',code,me.team,since,me.pid||'');
  return json({messages:rows.map(m=>({id:m.id,sender:m.sender,ms:Number(m.ms),mime:m.mime,audio:m.audio})),cursor:rows.length?Number(rows[rows.length-1].at):since});
 }
 if(req.method!=='POST')return fail('Метод не поддерживается.',405);
 if(req.headers.get('origin')&&req.headers.get('origin')!==u.origin)return fail('Неверный источник запроса.',403);
 if(!req.headers.get('content-type')?.includes('application/json'))return fail('Ожидается JSON.',415);
 const raw=await req.text();if(new TextEncoder().encode(raw).length>(action==='voice'?VOICE_MAX+1024:4096))return fail('Запрос слишком большой.',413);let b;try{b=JSON.parse(raw)}catch{return fail('Неверный запрос.')}if(!b||typeof b!=='object'||Array.isArray(b))return fail('Неверный запрос.');
 // Parks and embankments near the organiser's map view; no database work, so it never holds a game transaction.
 if(action==='places'){const lat=Number(b.lat),lng=Number(b.lng);if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>85||Math.abs(lng)>180)return fail('Неверные координаты.');try{return json({places:await findPlaces({lat,lng})})}catch{return fail('Поиск по карте сейчас недоступен. Попробуйте через минуту.',503)}}
 if(action==='admin')return json({admin:isAdmin(b.key)});
 let now=Date.now();
 if(action==='create'){
  // Safety: everyone plays in a park or on an embankment the server looked up itself.
  // Circles, hand-drawn areas and test mode are for the administrator only.
  const admin=isAdmin(b.admin),place=b.place==null?null:takePlace(b.place);
  if(b.place!=null&&!place)return fail('Список участков устарел — нажмите «Найти рядом» ещё раз.');
  if(!place&&!admin)return fail('Игру можно создать только в парке или на набережной — выберите участок из списка.',403);
  if(b.test===true&&!admin)return fail('Тестовый режим доступен только администратору.',403);
  const {duration}=b;let {lat,lng}=place||b;let radius=b.radius;const zone=place?place.zone:b.zone==null?null:parseZone(b.zone);if(!place&&b.zone!=null&&!zone)return fail('Участок не подходит: обведите его заново (без пересечений, не больше 2 км от центра).');if(zone)radius=Math.max(20,Math.ceil(Math.max(...zone.map(p=>Math.hypot(...p)))));const test=b.test===true;const title=String(b.title||'').trim().slice(0,60)||(place?.name||'').slice(0,60)||'Городская игра';if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>85||Math.abs(lng)>180||!(zone||RADII.includes(radius))||!(test?[5,15,30,45,60]:[15,30,45,60]).includes(duration)||b.confirm!==true)return fail('Выберите общественное безопасное место и параметры зоны.');
  const busy=await one(db,'SELECT COUNT(*) AS n FROM rooms WHERE expires>?',now);if(Number(busy?.n)>=MAX_ROOMS)return fail('Сервер сейчас заполнен. Попробуйте создать комнату позже.',503);
  const code=token(),owner=token();await db.batch([db.prepare('INSERT INTO rooms(code,title,lat,lng,radius,duration,expires,owner,test_mode,zone) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(code,title,lat,lng,radius,duration,now+TTL,owner,test?1:0,zone?JSON.stringify(zone):null),db.prepare('INSERT INTO members(room,token,pid,joined,ready) VALUES(?,?,?,?,0)').bind(code,owner,pid(),now)]);return json({code,token:owner});
 }
 const code=String(b.code||'');if(!/^[a-f0-9]{32}$/.test(code))return fail('Неверный код комнаты.');const room=await one(db,'SELECT * FROM rooms WHERE code=? AND expires>? FOR UPDATE',code,now);if(!room)return fail('Комната не найдена или срок приглашения истёк.',404);now=Date.now();if(room.expires<=now)return fail('Комната просрочена.',404);
 if(action==='join'){
  if(await one(db,'SELECT token FROM members WHERE room=? AND token=?',code,auth))return json({code,token:auth});
  if(room.phase!=='lobby')return fail('Игра уже началась.',409);if(b.confirm!==true||b.geoConsent!==true)return fail('Подтвердите правила и разрешите GPS-проверку.');const err=presenceError(b.presence,room);if(err)return fail(err,403);const t=token();
  const result=await run(db,"INSERT INTO members(room,token,pid,joined,verified_until) SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM members WHERE room=?) < ? AND EXISTS (SELECT 1 FROM rooms WHERE code=? AND phase='lobby' AND expires>?)",code,t,pid(),now,now+PRESENCE_TTL,code,MAX,code,now);if(!result.meta.changes)return fail('Комната заполнена или игра уже началась.',409);return json({code,token:t});
 }
 if(!await one(db,'SELECT token FROM members WHERE room=? AND token=?',code,auth))return fail('Сначала войдите в комнату.',403);
 if(action==='ready'){
  if(room.phase!=='lobby')return fail('Игра уже началась.',409);
  if(b.ready!==true){await run(db,'UPDATE members SET ready=0, verified_until=0 WHERE room=? AND token=?',code,auth);return snapshot(db,code,auth)}
  const err=b.geoConsent===true?presenceError(b.presence,room):'Разрешите GPS-проверку перед готовностью.';
  if(err){await run(db,'UPDATE members SET ready=0, verified_until=0 WHERE room=? AND token=?',code,auth);return fail(err,403)}
  await run(db,"UPDATE members SET ready=1, verified_until=? WHERE room=? AND token=? AND EXISTS(SELECT 1 FROM rooms WHERE code=? AND phase='lobby')",now+PRESENCE_TTL,code,auth,code);return snapshot(db,code,auth)
 }
 if(action==='remove-absent'){
  if(auth!==room.owner)return fail('Только организатор может удалить отсутствующих.',403);if(room.phase!=='lobby')return fail('Игра уже началась.',409);
  await run(db,"DELETE FROM members WHERE room=? AND token<>? AND verified_until<=? AND EXISTS(SELECT 1 FROM rooms WHERE code=? AND phase='lobby')",code,auth,now,code);return snapshot(db,code,auth);
 }
 if(action==='position-enable'){
  if(b.geoConsent!==true)return fail('Разрешите GPS на время партии.',403);
  if(room.phase!=='playing'||now>=room.started+room.duration*60000)return fail('Раунд не активен.',409);
  const key=token();const result=await run(db,"UPDATE members SET live_key=?,pos_east=NULL,pos_north=NULL,pos_at=0,position_status='waiting' WHERE room=? AND token=? AND team<>'' AND EXISTS(SELECT 1 FROM rooms WHERE code=? AND phase='playing' AND started+duration*60000>?)",key,code,auth,code,now);if(!result.meta.changes)return fail('Партия уже завершена или вы не участвуете.',403);return json({liveKey:key});
 }
 if(action==='position-stop'){
  await run(db,"UPDATE members SET pos_east=NULL,pos_north=NULL,pos_at=0,position_status='paused',live_key=NULL WHERE room=? AND token=?",code,auth);return snapshot(db,code,auth);
 }
 if(action==='position'){
  if(room.phase!=='playing'||now>=room.started+room.duration*60000)return fail('Раунд не активен.',409);
  const member=await one(db,'SELECT team,live_key FROM members WHERE room=? AND token=?',code,auth);if(!member?.team)return fail('Вы не участвуете в этой партии.',403);if(!member.live_key||b.liveKey!==member.live_key)return fail('GPS отключён. Включите его заново.',403);
  // During the round a single weak or edge fix must not hide anyone: only consent problems and being clearly
  // outside the zone take the player off the map. A fix too vague to use is skipped and the last one is kept.
  const proof=b.presence,hard=async m=>{await run(db,"UPDATE members SET pos_east=NULL,pos_north=NULL,pos_at=0,position_status='outside' WHERE room=? AND token=? AND live_key=?",code,auth,b.liveKey);return fail(m,403)};
  if(b.geoConsent!==true)return hard('Разрешите показ GPS во время партии.');
  const valid=proof&&typeof proof==='object'&&[proof.distance,proof.accuracy,proof.age,proof.east,proof.north].every(Number.isFinite)&&proof.distance>=0&&proof.accuracy>0&&proof.age>=0&&Math.abs(Math.hypot(proof.east,proof.north)-proof.distance)<=Math.max(12,room.test_mode?proof.distance*0.01:0);
  if(!valid)return hard(room.test_mode?'Позиция не подтверждена.':'Позиция не подтверждена внутри зоны.');
  if(proof.age>30000||(!room.test_mode&&proof.accuracy>60))return snapshot(db,code,auth);
  if(!room.test_mode){const slack=Math.min(proof.accuracy,25),zone=zoneOf(room),d=Math.hypot(proof.east,proof.north);
   if(zone?(!inside(zone,proof.east,proof.north)&&edgeDistance(zone,proof.east,proof.north)>slack):d-slack>room.radius)return hard('Ты вне игровой зоны — вернись внутрь.');}
  // Only latest relative position, rounded to five metres. No location trail.
  const east=Math.round(proof.east/5)*5,north=Math.round(proof.north/5)*5;
  await run(db,"UPDATE members SET pos_east=?,pos_north=?,pos_at=?,position_status='live' WHERE room=? AND token=? AND live_key=? AND EXISTS(SELECT 1 FROM rooms WHERE code=? AND phase='playing' AND started+duration*60000>?)",east,north,now,code,auth,b.liveKey,code,now);return snapshot(db,code,auth);
 }
 if(action==='catch'){
  // The cossack types the code shown on the caught robber's screen. Wrong codes are limited to stop guessing.
  if(room.phase!=='playing'||now>=room.started+room.duration*60000)return fail('Раунд не активен.',409);
  const me=await one(db,'SELECT team,catch_fails,catch_lock FROM members WHERE room=? AND token=?',code,auth);if(me?.team!==COSSACKS)return fail('Ловить могут только казаки.',403);
  if(me.catch_lock>now)return fail(`Слишком много неверных кодов. Подожди ${Math.ceil((me.catch_lock-now)/1000)} с.`,429);
  const typed=String(b.catchCode||'');if(!/^\d{4}$/.test(typed))return fail('Введи 4 цифры с экрана разбойника.');
  const win=Math.floor(now/CODE_WINDOW);const robbers=await all(db,'SELECT token,catch_secret FROM members WHERE room=? AND team=? AND catch_secret IS NOT NULL',code,ROBBERS);let caught=null;
  for(const p of robbers)if(await catchCode(p.catch_secret,win)===typed||await catchCode(p.catch_secret,win-1)===typed){caught=p;break}
  if(!caught){const fails=Number(me.catch_fails)+1;if(fails>=CATCH_TRIES){await run(db,'UPDATE members SET catch_fails=0,catch_lock=? WHERE room=? AND token=?',now+CATCH_LOCK,code,auth);return fail(`Неверный код. Ввод заблокирован на ${CATCH_LOCK/1000} с.`,429)}await run(db,'UPDATE members SET catch_fails=? WHERE room=? AND token=?',fails,code,auth);return fail(`Неверный код. Осталось попыток: ${CATCH_TRIES-fails}.`,403)}
  // The caught robber joins the cossacks; their code stops working.
  await run(db,'UPDATE members SET team=?,caught=1,catch_secret=NULL WHERE room=? AND token=?',COSSACKS,code,caught.token);await run(db,'UPDATE members SET catch_fails=0 WHERE room=? AND token=?',code,auth);
  const left=await one(db,'SELECT COUNT(*) AS n FROM members WHERE room=? AND team=?',code,ROBBERS);
  // Last robber caught: cossacks win and the round ends now (start moved back so every time check sees it as over).
  if(Number(left.n)===0){await run(db,"UPDATE rooms SET winner=?,started=? WHERE code=? AND phase='playing'",COSSACKS,now-room.duration*60000,code);await run(db,"UPDATE members SET pos_east=NULL,pos_north=NULL,pos_at=0,position_status='waiting',live_key=NULL,catch_secret=NULL WHERE room=?",code);await run(db,'DELETE FROM voice WHERE room=?',code)}
  return snapshot(db,code,auth);
 }
 if(action==='voice'){
  if(room.phase!=='playing'||now>=room.started+room.duration*60000)return fail('Рация работает только во время раунда.',409);
  const me=await one(db,'SELECT pid,team FROM members WHERE room=? AND token=?',code,auth);if(!me?.team)return fail('Рация доступна только игрокам команды.',403);
  const mime=String(b.mime||'').split(';')[0].trim().toLowerCase();if(!VOICE_TYPES.includes(mime))return fail('Формат записи не поддерживается этим браузером.',415);
  const audio=typeof b.audio==='string'?b.audio:'';if(!audio||audio.length>VOICE_MAX||!/^[A-Za-z0-9+/]+={0,2}$/.test(audio))return fail('Запись пустая или слишком длинная.',413);
  const ms=Math.round(Number(b.ms));if(!Number.isFinite(ms)||ms<300||ms>VOICE_MAX_MS+1500)return fail('Сообщение должно быть от 0,3 до 15 секунд.');
  const last=await one(db,'SELECT MAX(at) AS at FROM voice WHERE room=? AND sender=?',code,me.pid||'');if(last?.at&&now-Number(last.at)<VOICE_GAP)return fail('Не так часто.',429);
  await run(db,'DELETE FROM voice WHERE room=? AND at<?',code,now-VOICE_TTL);
  await run(db,'INSERT INTO voice(id,room,team,sender,at,ms,mime,audio) VALUES(?,?,?,?,?,?,?,?)',token(),code,me.team,me.pid||'',now,ms,mime,audio);
  return json({ok:true});
 }
 if(action==='leave'){if(auth===room.owner){await db.batch([db.prepare('DELETE FROM members WHERE room=?').bind(code),db.prepare('DELETE FROM rooms WHERE code=?').bind(code)]);}else await run(db,'DELETE FROM members WHERE room=? AND token=?',code,auth);return json({ok:true})}
 if(action==='start'){
  if(auth!==room.owner)return fail('Только организатор может начать игру.',403);if(room.phase!=='lobby')return fail('Игра уже началась.',409);const err=b.geoConsent===true?presenceError(b.presence,room):'Организатор должен подтвердить GPS.';if(err){await run(db,'UPDATE members SET ready=0, verified_until=0 WHERE room=? AND token=?',code,auth);return fail(err,403)} const players=await all(db,'SELECT token,ready,verified_until FROM members WHERE room=? ORDER BY joined,token',code);if(players.length<2||players.some(p=>!p.ready||p.verified_until<=now))return fail('Для запуска все участники должны находиться в зоне и подтвердить готовность.');
  // Assign teams in one D1 batch, only if lobby with exactly the same ready roster.
  const shuffled=players.map(p=>({p,n:crypto.getRandomValues(new Uint32Array(1))[0]})).sort((a,b)=>a.n-b.n).map(x=>x.p);// One cossack for up to 9 players, two from 10 players up.
  const pursuers=players.length>=10?2:1;
  const marks=players.map(()=>'?').join(',');const gate=db.prepare("UPDATE rooms SET phase='playing',started=? WHERE code=? AND phase='lobby' AND (SELECT COUNT(*) FROM members WHERE room=?)=? AND NOT EXISTS(SELECT 1 FROM members WHERE room=? AND (ready=0 OR verified_until<=? OR token NOT IN ("+marks+")))").bind(now,code,code,players.length,code,now,...players.map(p=>p.token));
  const assignments=shuffled.map((p,i)=>db.prepare("UPDATE members SET team=?,catch_secret=?,catch_fails=0,catch_lock=0 WHERE room=? AND token=? AND EXISTS(SELECT 1 FROM rooms WHERE code=? AND started=? AND phase='playing')").bind(i<pursuers?COSSACKS:ROBBERS,token(),code,p.token,code,now));const results=await db.batch([gate,...assignments]);if(!results[0].meta.changes)return fail('Состав комнаты изменился. Попробуйте ещё раз.',409);return snapshot(db,code,auth);
 }
 return fail('Действие не найдено.',404);
}
