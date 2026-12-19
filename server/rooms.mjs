const TTL=8*60*60*1000, MAX=20, PRESENCE_TTL=120000, POSITION_TTL=20000, CATCH_DISTANCE=25, CLAIM_TTL=60000;
const COSSACKS='Казаки', ROBBERS='Разбойники';
const pid=()=>token().slice(0,10);
const headers={'Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",'Permissions-Policy':'geolocation=(self), camera=(), microphone=()','Referrer-Policy':'strict-origin-when-cross-origin','X-Content-Type-Options':'nosniff'};
const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{...headers,'Content-Type':'application/json; charset=utf-8'}});
const fail=(message,status=400)=>json({error:message},status);
const one=(db,q,...args)=>db.prepare(q).bind(...args).first();
const run=(db,q,...args)=>db.prepare(q).bind(...args).run();
const all=async(db,q,...args)=>(await db.prepare(q).bind(...args).all()).results;
// The device derives distance locally. No precise device coordinates are received or persisted.
function presenceError(proof,radius,test=false){
 if(!proof||typeof proof!=='object')return 'Для участия разрешите проверку геолокации на устройстве.';
 const {distance,accuracy,age}=proof;
 if(!Number.isFinite(distance)||distance<0||!Number.isFinite(accuracy)||accuracy<=0||!Number.isFinite(age)||age<0||age>30000)return 'Не удалось получить свежую GPS-позицию. Повторите проверку.';
 if(test)return '';
 if(accuracy>Math.min(radius/2,60))return 'Недостаточная точность GPS. Выйдите на открытое место и повторите проверку.';
 if(distance+accuracy>radius)return 'Вы вне игровой зоны или слишком близко к её границе. Подойдите к точке сбора.';
 return '';
}

async function snapshot(db,code,auth){
 const r=await one(db,'SELECT * FROM rooms WHERE code=? AND expires>?',code,Date.now());if(!r)return fail('Комната не найдена или время приглашения истекло.',404);
 const list=await all(db,'SELECT token,pid,ready,team,caught,capture_by,capture_at,verified_until,pos_east,pos_north,pos_at,position_status FROM members WHERE room=? ORDER BY joined,token',code);const own=list.find(x=>x.token===auth),now=Date.now(),ended=r.phase==='playing'&&now>=r.started+r.duration*60000;const present=p=>p.verified_until>now;const ready=p=>!!p.ready&&present(p);const live=p=>r.phase==='playing'&&!ended&&p.position_status==='live'&&p.pos_at>now-POSITION_TTL&&Number.isFinite(p.pos_east)&&Number.isFinite(p.pos_north);const canSee=!!own&&!!own.team&&live(own);const active=r.phase==='playing'&&!ended;const nameOf=t=>{const i=list.findIndex(x=>x.token===t);return i<0?'Игрок':t===r.owner?'Организатор':`Игрок ${i+1}`};const claimOpen=p=>active&&!!p.capture_by&&p.capture_at>now-CLAIM_TTL;const winner=r.winner||(ended?(list.some(p=>p.team===ROBBERS)?ROBBERS:COSSACKS):null);if(ended)await run(db,"UPDATE members SET pos_east=NULL,pos_north=NULL,pos_at=0,position_status='waiting',live_key=NULL WHERE room=? AND (pos_at<>0 OR live_key IS NOT NULL)",code);
 return json({room:{code:r.code,title:r.title,lat:r.lat,lng:r.lng,radius:r.radius,duration:r.duration,test:!!r.test_mode,winner,phase:ended?'ended':r.phase,started:r.started,expires:r.expires},players:list.map((p,i)=>({pid:p.pid||String(i+1),caught:!!p.caught,...(claimOpen(p)&&p.capture_by===auth?{claimPending:true}:{}),name:p.token===r.owner?'Организатор':`Игрок ${i+1}`,ready:ready(p),present:present(p),team:p.team,me:p.token===auth,host:p.token===r.owner,...(r.phase==='playing'&&!ended?{locationStatus:live(p)?'live':p.position_status==='outside'?'outside':p.position_status==='paused'?'paused':'waiting'}:{}),...(canSee&&live(p)?{position:{east:p.pos_east,north:p.pos_north}}:{})})),me:own?{pid:own.pid||String(list.indexOf(own)+1),caught:!!own.caught,...(claimOpen(own)?{captureBy:nameOf(own.capture_by)}:{}),host:auth===r.owner,ready:ready(own),present:present(own),team:own.team,locationStatus:live(own)?'live':own.position_status==='outside'?'outside':own.position_status==='paused'?'paused':'waiting'}:null,max:MAX});
}
export async function command(req,db){
 const u=new URL(req.url);const action=u.pathname.split('/').pop();let auth=req.headers.get('x-razboy-token')||'';if(!/^[a-f0-9]{32}$/.test(auth))auth='';if(req.headers.get('origin')&&req.headers.get('origin')!==u.origin)return fail('Неверный источник запроса.',403);if(u.protocol!=='https:')return fail('Требуется HTTPS.',403);
 if(action==='health'&&req.method==='GET'){await one(db,'SELECT COUNT(*) AS n FROM rooms');await all(db,'SELECT live_key FROM members LIMIT 1');return json({ok:true,version:'netlify-1'})}
 if(action==='state'&&req.method==='GET'){const code=u.searchParams.get('code')||'';if(!/^[a-f0-9]{32}$/.test(code))return fail('Неверный код комнаты.');await one(db,'SELECT code FROM rooms WHERE code=? FOR UPDATE',code);return snapshot(db,code,auth)}
 if(req.method!=='POST')return fail('Метод не поддерживается.',405);
 if(req.headers.get('origin')&&req.headers.get('origin')!==u.origin)return fail('Неверный источник запроса.',403);
 if(!req.headers.get('content-type')?.includes('application/json'))return fail('Ожидается JSON.',415);
 const raw=await req.text();if(new TextEncoder().encode(raw).length>4096)return fail('Запрос слишком большой.',413);let b;try{b=JSON.parse(raw)}catch{return fail('Неверный запрос.')}if(!b||typeof b!=='object'||Array.isArray(b))return fail('Неверный запрос.');
 let now=Date.now();
 if(action==='create'){
  const {lat,lng,radius,duration}=b;const test=b.test===true;const title=String(b.title||'').trim().slice(0,60)||'Городская игра';if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>85||Math.abs(lng)>180||![100,150,200,300,500].includes(radius)||!(test?[5,15,30,45,60]:[15,30,45,60]).includes(duration)||b.confirm!==true)return fail('Выберите общественное безопасное место и параметры зоны.');
  const code=token(),owner=token();await db.batch([db.prepare('INSERT INTO rooms(code,title,lat,lng,radius,duration,expires,owner,test_mode) VALUES(?,?,?,?,?,?,?,?,?)').bind(code,title,lat,lng,radius,duration,now+TTL,owner,test?1:0),db.prepare('INSERT INTO members(room,token,pid,joined,ready) VALUES(?,?,?,?,0)').bind(code,owner,pid(),now)]);return json({code,token:owner});
 }
 const code=String(b.code||'');if(!/^[a-f0-9]{32}$/.test(code))return fail('Неверный код комнаты.');const room=await one(db,'SELECT * FROM rooms WHERE code=? AND expires>? FOR UPDATE',code,now);if(!room)return fail('Комната не найдена или срок приглашения истёк.',404);now=Date.now();if(room.expires<=now)return fail('Комната просрочена.',404);
 if(action==='join'){
  if(await one(db,'SELECT token FROM members WHERE room=? AND token=?',code,auth))return json({code,token:auth});
  if(room.phase!=='lobby')return fail('Игра уже началась.',409);if(b.confirm!==true||b.geoConsent!==true)return fail('Подтвердите правила и разрешите GPS-проверку.');const err=presenceError(b.presence,room.radius,!!room.test_mode);if(err)return fail(err,403);const t=token();
  const result=await run(db,"INSERT INTO members(room,token,pid,joined,verified_until) SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM members WHERE room=?) < ? AND EXISTS (SELECT 1 FROM rooms WHERE code=? AND phase='lobby' AND expires>?)",code,t,pid(),now,now+PRESENCE_TTL,code,MAX,code,now);if(!result.meta.changes)return fail('Комната заполнена или игра уже началась.',409);return json({code,token:t});
 }
 if(!await one(db,'SELECT token FROM members WHERE room=? AND token=?',code,auth))return fail('Сначала войдите в комнату.',403);
 if(action==='ready'){
  if(room.phase!=='lobby')return fail('Игра уже началась.',409);
  if(b.ready!==true){await run(db,'UPDATE members SET ready=0, verified_until=0 WHERE room=? AND token=?',code,auth);return snapshot(db,code,auth)}
  const err=b.geoConsent===true?presenceError(b.presence,room.radius,!!room.test_mode):'Разрешите GPS-проверку перед готовностью.';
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
  const proof=b.presence;let err=b.geoConsent===true?presenceError(proof,room.radius,!!room.test_mode):'Разрешите показ GPS во время партии.';
  if(!err&&room.test_mode&&(!Number.isFinite(proof.east)||!Number.isFinite(proof.north)||Math.abs(Math.hypot(proof.east,proof.north)-proof.distance)>Math.max(12,proof.distance*0.01)))err='Позиция не подтверждена.';
  else if(!err&&!room.test_mode&&(!Number.isFinite(proof.east)||!Number.isFinite(proof.north)||Math.abs(proof.east)>room.radius||Math.abs(proof.north)>room.radius||Math.abs(Math.hypot(proof.east,proof.north)-proof.distance)>12||Math.hypot(proof.east,proof.north)+proof.accuracy>room.radius+1))err='Позиция не подтверждена внутри зоны.';
  if(err){await run(db,"UPDATE members SET pos_east=NULL,pos_north=NULL,pos_at=0,position_status='outside' WHERE room=? AND token=? AND live_key=?",code,auth,b.liveKey);return fail(err,403)}
  // Only latest relative position, rounded to five metres. No location trail.
  const east=Math.round(proof.east/5)*5,north=Math.round(proof.north/5)*5;
  await run(db,"UPDATE members SET pos_east=?,pos_north=?,pos_at=?,position_status='live' WHERE room=? AND token=? AND live_key=? AND EXISTS(SELECT 1 FROM rooms WHERE code=? AND phase='playing' AND started+duration*60000>?)",east,north,now,code,auth,b.liveKey,code,now);return snapshot(db,code,auth);
 }
 if(action==='catch'){
  // A cossack claims a catch; the robber must confirm it on their own phone.
  if(room.phase!=='playing'||now>=room.started+room.duration*60000)return fail('Раунд не активен.',409);
  const me=await one(db,'SELECT team,pos_east,pos_north,pos_at,position_status FROM members WHERE room=? AND token=?',code,auth);if(me?.team!==COSSACKS)return fail('Ловить могут только казаки.',403);
  const target=String(b.target||'');if(!/^[a-f0-9]{1,32}$/.test(target))return fail('Неверный игрок.');
  const t=await one(db,'SELECT token,team,pos_east,pos_north,pos_at,position_status,capture_by,capture_at FROM members WHERE room=? AND pid=?',code,target);if(!t||t.token===auth)return fail('Игрок не найден.',404);if(t.team!==ROBBERS)return fail('Этот игрок уже не разбойник.',409);
  if(!room.test_mode){const fresh=p=>p.position_status==='live'&&p.pos_at>now-POSITION_TTL&&p.pos_east!==null&&p.pos_north!==null;if(!fresh(me)||!fresh(t))return fail('Нужен включённый GPS у тебя и у разбойника.',409);const d=Math.hypot(me.pos_east-t.pos_east,me.pos_north-t.pos_north);if(d>CATCH_DISTANCE)return fail(`Слишком далеко: около ${Math.round(d)} м. Подойди ближе ${CATCH_DISTANCE} м.`,409)}
  if(t.capture_by&&t.capture_by!==auth&&t.capture_at>now-CLAIM_TTL)return fail('Этого разбойника уже ловит другой казак.',409);
  await run(db,'UPDATE members SET capture_by=?,capture_at=? WHERE room=? AND token=?',auth,now,code,t.token);return snapshot(db,code,auth);
 }
 if(action==='catch-confirm'){
  if(room.phase!=='playing'||now>=room.started+room.duration*60000)return fail('Раунд не активен.',409);
  const me=await one(db,'SELECT team,capture_by,capture_at FROM members WHERE room=? AND token=?',code,auth);if(me?.team!==ROBBERS||!me.capture_by||me.capture_at<=now-CLAIM_TTL)return fail('Нет запроса на поимку.',409);
  if(b.accept!==true){await run(db,'UPDATE members SET capture_by=NULL,capture_at=0 WHERE room=? AND token=?',code,auth);return snapshot(db,code,auth)}
  // The caught robber joins the cossacks.
  await run(db,'UPDATE members SET team=?,caught=1,capture_by=NULL,capture_at=0 WHERE room=? AND token=?',COSSACKS,code,auth);
  const left=await one(db,'SELECT COUNT(*) AS n FROM members WHERE room=? AND team=?',code,ROBBERS);
  // Last robber caught: cossacks win and the round ends now (start moved back so every time check sees it as over).
  if(Number(left.n)===0){await run(db,"UPDATE rooms SET winner=?,started=? WHERE code=? AND phase='playing'",COSSACKS,now-room.duration*60000,code);await run(db,"UPDATE members SET pos_east=NULL,pos_north=NULL,pos_at=0,position_status='waiting',live_key=NULL,capture_by=NULL,capture_at=0 WHERE room=?",code)}
  return snapshot(db,code,auth);
 }
 if(action==='leave'){if(auth===room.owner){await db.batch([db.prepare('DELETE FROM members WHERE room=?').bind(code),db.prepare('DELETE FROM rooms WHERE code=?').bind(code)]);}else await run(db,'DELETE FROM members WHERE room=? AND token=?',code,auth);return json({ok:true})}
 if(action==='start'){
  if(auth!==room.owner)return fail('Только организатор может начать игру.',403);if(room.phase!=='lobby')return fail('Игра уже началась.',409);const err=b.geoConsent===true?presenceError(b.presence,room.radius,!!room.test_mode):'Организатор должен подтвердить GPS.';if(err){await run(db,'UPDATE members SET ready=0, verified_until=0 WHERE room=? AND token=?',code,auth);return fail(err,403)} const players=await all(db,'SELECT token,ready,verified_until FROM members WHERE room=? ORDER BY joined,token',code);if(players.length<2||players.some(p=>!p.ready||p.verified_until<=now))return fail('Для запуска все участники должны находиться в зоне и подтвердить готовность.');
  // Assign teams in one D1 batch, only if lobby with exactly the same ready roster.
  const shuffled=players.map(p=>({p,n:crypto.getRandomValues(new Uint32Array(1))[0]})).sort((a,b)=>a.n-b.n).map(x=>x.p);const pursuers=Math.max(1,Math.floor(players.length/4));
  const marks=players.map(()=>'?').join(',');const gate=db.prepare("UPDATE rooms SET phase='playing',started=? WHERE code=? AND phase='lobby' AND (SELECT COUNT(*) FROM members WHERE room=?)=? AND NOT EXISTS(SELECT 1 FROM members WHERE room=? AND (ready=0 OR verified_until<=? OR token NOT IN ("+marks+")))").bind(now,code,code,players.length,code,now,...players.map(p=>p.token));
  const assignments=shuffled.map((p,i)=>db.prepare("UPDATE members SET team=? WHERE room=? AND token=? AND EXISTS(SELECT 1 FROM rooms WHERE code=? AND started=? AND phase='playing')").bind(i<pursuers?COSSACKS:ROBBERS,code,p.token,code,now));const results=await db.batch([gate,...assignments]);if(!results[0].meta.changes)return fail('Состав комнаты изменился. Попробуйте ещё раз.',409);return snapshot(db,code,auth);
 }
 return fail('Действие не найдено.',404);
}
