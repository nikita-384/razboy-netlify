import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {command} from '../server/rooms.mjs';
import {adapter} from '../server/adapter.mjs';
import {setOverpassFetch} from '../server/places.mjs';
const ADMIN='test-admin-key-0123456789';process.env.OTRYV_ADMIN_KEY=ADMIN;
const migration=name=>readFileSync(new URL('../netlify/database/migrations/'+name,import.meta.url),'utf8');
// SQLite cannot alter CHECK constraints: widen the original one and skip constraint statements of later migrations.
const schema=migration('20261219090000_rooms.sql').replace('CHECK(duration IN (15,30,45,60))','CHECK(duration IN (5,15,30,45,60))').replace('CHECK(radius IN (100,150,200,300,500))','CHECK(radius BETWEEN 20 AND 2000)')
 +'\n'+migration('20261219120000_test_mode.sql').split('\n').filter(l=>!/CONSTRAINT/.test(l)).join('\n')
 +'\n'+migration('20261219150000_capture.sql')+'\n'+migration('20261219180000_catch_code.sql')+'\n'+migration('20261219210000_voice.sql')
 +'\n'+migration('20261222090000_zones.sql').split('\n').filter(l=>!/CONSTRAINT/.test(l)).join('\n');
// A SQLite fixture verifies the migrated game protocol and query bindings.
// It does not substitute for a live Netlify/Postgres and concurrency test.
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec(schema.replaceAll('double precision','real'));
 const a=adapter({async query(q,args){
   const ordered=[];
   q=q.replace(/\$(\d+)/g,(_,n)=>{ordered.push(args[n-1]);return '?'})
     .replace(/ FOR UPDATE/g,'');
   const st=db.prepare(q);
   if(/^SELECT/i.test(q))return {rows:st.all(...ordered),rowCount:0};
   return {rows:[],rowCount:st.run(...ordered).changes};
 }});
 const call=async(action,{body,code='',token='',status=200}={})=>{
   const url='https://test.example/api/'+action+(code?'?code='+code:'');
   const req=new Request(url,{method:body?'POST':'GET',headers:{'X-Razboy-Token':token,...(body?{'Content-Type':'application/json','Origin':'https://test.example'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   const res=await command(req,a);
   const payload=await res.json();
   assert.equal(res.status,status,JSON.stringify(payload));return payload;
 };
 return {db,call};
}
const proof={distance:10,accuracy:5,age:0,east:10,north:0};
const create={lat:53.37596,lng:51.3452,radius:150,duration:15,confirm:true,title:'Тест',admin:ADMIN};
test('Netlify room protocol: consent, zone, readiness, live markers, revocation, expired round, leave',async()=>{
 const {db,call}=fixture();
 assert.equal((await call('health')).ok,true);
 const r=await call('create',{body:create});
 const post=(action,body={},token='',status=200)=>call(action,{body:{code:r.code,...body},token,status});
 const state=(token='')=>call('state',{code:r.code,token});
 await post('join',{confirm:true,geoConsent:true,presence:{...proof,distance:700}},'',403);
 await post('join',{confirm:true,presence:proof},'',400);
 const guest=(await post('join',{confirm:true,geoConsent:true,presence:proof})).token;
 await post('start',{geoConsent:true,presence:proof},r.token,400);
 for(const t of [r.token,guest])await post('ready',{ready:true,geoConsent:true,presence:proof},t);
 assert.equal((await post('start',{geoConsent:true,presence:proof},r.token)).room.phase,'playing');
 const h=await post('position-enable',{geoConsent:true},r.token);
 const g=await post('position-enable',{geoConsent:true},guest);
 await post('position',{geoConsent:true,presence:proof,liveKey:h.liveKey},r.token);
 await post('position',{geoConsent:true,presence:proof,liveKey:g.liveKey},guest);
 assert.equal((await state(r.token)).players.filter(p=>p.position).length,2);
 assert.equal((await state()).players.filter(p=>p.position).length,0);
 await post('position-stop',{},guest);
 assert.equal((await state(r.token)).players.filter(p=>p.position).length,1);
 await post('position',{geoConsent:true,presence:proof,liveKey:g.liveKey},guest,403);
 db.prepare("UPDATE rooms SET started=? WHERE code=?").run(Date.now()-16*60000,r.code);
 assert.equal((await state(r.token)).room.phase,'ended');
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM members WHERE pos_at<>0 OR live_key IS NOT NULL').get().n,0);
 await post('position',{geoConsent:true,presence:proof,liveKey:h.liveKey},r.token,409);
 await post('leave',{},r.token);
 await call('state',{code:r.code,status:404});
 db.close();
});
test('room capacity is 20 and guest cannot start',async()=>{
 const {db,call}=fixture();const r=await call('create',{body:create});
 const join=()=>call('join',{body:{code:r.code,confirm:true,geoConsent:true,presence:proof}});
 const first=await join();
 await call('start',{token:first.token,body:{code:r.code,geoConsent:true,presence:proof},status:403});
 for(let i=0;i<18;i++)await join();
 await call('join',{body:{code:r.code,confirm:true,geoConsent:true,presence:proof},status:409});
 assert.equal((await call('state',{code:r.code})).players.length,20);
 db.close();
});
test('Test mode: 5-minute round for two players without the zone check',async()=>{
 const {db,call}=fixture();
 await call('create',{body:{...create,duration:5},status:400});
 const r=await call('create',{body:{...create,duration:5,test:true}});
 const post=(action,body={},token='',status=200)=>call(action,{body:{code:r.code,...body},token,status});
 const far={distance:5000,accuracy:80,age:0,east:3000,north:4000};
 const guest=(await post('join',{confirm:true,geoConsent:true,presence:far})).token;
 await post('join',{confirm:true,geoConsent:true,presence:{...far,age:60000}},'',403);
 for(const t of [r.token,guest])await post('ready',{ready:true,geoConsent:true,presence:far},t);
 const started=await post('start',{geoConsent:true,presence:far},r.token);
 assert.equal(started.room.phase,'playing');assert.equal(started.room.test,true);assert.equal(started.room.duration,5);
 assert.deepEqual(started.players.map(p=>p.team).sort(),['Казаки','Разбойники']);
 const key=(await post('position-enable',{geoConsent:true},guest)).liveKey;
 await post('position',{geoConsent:true,liveKey:key,presence:far},guest);
 await post('position',{geoConsent:true,liveKey:key,presence:{...far,east:1,north:1}},guest,403);
 const normal=await call('create',{body:create});
 assert.equal((await call('state',{code:normal.code})).room.test,false);
 await call('join',{body:{code:normal.code,confirm:true,geoConsent:true,presence:far},status:403});
});

test('Capture by code: only the robber sees it, wrong codes lock, caught robber joins cossacks, last catch wins',async()=>{
 const {db,call}=fixture();
 const r=await call('create',{body:create});
 const post=(action,body={},token='',status=200)=>call(action,{body:{code:r.code,...body},token,status});
 const tokens=[r.token];
 for(let i=0;i<4;i++)tokens.push((await post('join',{confirm:true,geoConsent:true,presence:proof})).token);
 for(const t of tokens)await post('ready',{ready:true,geoConsent:true,presence:proof},t);
 const s=await post('start',{geoConsent:true,presence:proof},r.token);
 const me={};for(const t of tokens)me[t]=(await call('state',{code:r.code,token:t})).me;
 const cossack=tokens.find(t=>me[t].team==='Казаки');const robbers=tokens.filter(t=>me[t].team==='Разбойники');
 assert.equal(robbers.length,4);assert.equal(tokens.filter(t=>me[t].team==='Казаки').length,1);assert.equal(s.room.winner,null);
 // Codes: 4 digits, only for the robber themself, never in the player list.
 for(const t of robbers){assert.match(me[t].catchCode,/^\d{4}$/);assert(me[t].catchCodeTtl>0&&me[t].catchCodeTtl<=20000)}
 assert.equal(me[cossack].catchCode,undefined);
 const listed=JSON.stringify(await call('state',{code:r.code,token:cossack}));
 assert(!/catch_secret|catchCode/.test(listed));
 const codeOf=async t=>(await call('state',{code:r.code,token:t})).me.catchCode;
 // Robbers cannot catch; malformed code is rejected without counting.
 await post('catch',{catchCode:await codeOf(robbers[1])},robbers[0],403);
 await post('catch',{catchCode:'12a4'},cossack,400);
 // Wrong codes: two warnings, the third locks.
 const valid=new Set();for(const t of robbers)valid.add(await codeOf(t));
 const wrong=[...Array(10000).keys()].map(n=>String(n).padStart(4,'0')).filter(c=>!valid.has(c));
 await post('catch',{catchCode:wrong[0]},cossack,403);await post('catch',{catchCode:wrong[1]},cossack,403);
 await post('catch',{catchCode:wrong[2]},cossack,429);
 assert((await call('state',{code:r.code,token:cossack})).me.catchLockTtl>0);
 await post('catch',{catchCode:await codeOf(robbers[0])},cossack,429);
 db.prepare('UPDATE members SET catch_lock=0').run();
 // Correct code: robber joins the cossacks and loses the code.
 const after=await post('catch',{catchCode:await codeOf(robbers[0])},cossack);
 assert.equal(after.room.phase,'playing');
 const caughtMe=(await call('state',{code:r.code,token:robbers[0]})).me;assert.equal(caughtMe.team,'Казаки');assert.equal(caughtMe.caught,true);assert.equal(caughtMe.catchCode,undefined);
 // The previous window's code still works (screen seen just before it changed).
 const prev=await codeOf(robbers[1]);
 db.prepare('UPDATE rooms SET started=started').run();
 const realNow=Date.now;Date.now=()=>realNow()+20000;
 try{await post('catch',{catchCode:prev},robbers[0])}finally{Date.now=realNow}
 // Catch the rest; the last one ends the round with a cossack win.
 for(const t of robbers.slice(2))await post('catch',{catchCode:await codeOf(t)},cossack);
 const end=await call('state',{code:r.code,token:cossack});
 assert.equal(end.room.phase,'ended');assert.equal(end.room.winner,'Казаки');assert(end.players.every(p=>p.team==='Казаки'));
 await post('catch',{catchCode:'0000'},cossack,409);
});
test('Capture: robbers win when the timer runs out',async()=>{
 const {db,call}=fixture();
 const r=await call('create',{body:{...create,duration:5,test:true}});
 const post=(action,body={},token='',status=200)=>call(action,{body:{code:r.code,...body},token,status});
 const guest=(await post('join',{confirm:true,geoConsent:true,presence:proof})).token;
 for(const t of [r.token,guest])await post('ready',{ready:true,geoConsent:true,presence:proof},t);
 await post('start',{geoConsent:true,presence:proof},r.token);
 db.prepare('UPDATE rooms SET started=started-400000').run();
 const end=await call('state',{code:r.code});
 assert.equal(end.room.phase,'ended');assert.equal(end.room.winner,'Разбойники');
});
test('Team radio: clips reach only the sender\'s own team, are validated and vanish when the round ends',async()=>{
 const {db,call}=fixture();
 const r=await call('create',{body:create});
 const post=(action,body={},token='',status=200)=>call(action,{body:{code:r.code,...body},token,status});
 const tokens=[r.token];
 for(let i=0;i<4;i++)tokens.push((await post('join',{confirm:true,geoConsent:true,presence:proof})).token);
 const clip={audio:'GkXfo0AgQoaBAUL3gQFC8oEEQvOBCEKC',mime:'audio/webm;codecs=opus',ms:1200};
 await post('voice',clip,tokens[1],409);
 for(const t of tokens)await post('ready',{ready:true,geoConsent:true,presence:proof},t);
 await post('start',{geoConsent:true,presence:proof},r.token);
 const team={};for(const t of tokens)team[t]=(await call('state',{code:r.code,token:t})).me.team;
 const cossack=tokens.find(t=>team[t]==='Казаки');const robbers=tokens.filter(t=>team[t]==='Разбойники');
 const listen=async(t,after)=>(await call('voice',{code:r.code+(after===undefined?'':'&after='+after),token:t})).messages;
 const start=Date.now()-1;
 // A robber talks: the other robbers hear it, the cossack and the sender do not.
 await post('voice',clip,robbers[0]);
 for(const t of robbers.slice(1)){const m=await listen(t,start);assert.equal(m.length,1);assert.equal(m[0].audio,clip.audio);assert.equal(m[0].mime,'audio/webm')}
 assert.equal((await listen(cossack,start)).length,0);assert.equal((await listen(robbers[0],start)).length,0);
 // The cossack talks: no robber hears it.
 await post('voice',clip,cossack);
 for(const t of robbers.slice(1))assert.equal((await listen(t,start)).length,1);assert.equal((await listen(robbers[0],start)).length,0);
 // Too fast, bad format, bad data, too long or too short.
 await post('voice',clip,robbers[0],429);
 db.prepare('UPDATE voice SET at=at-5000').run();
 await post('voice',{...clip,mime:'text/html'},robbers[0],415);
 await post('voice',{...clip,audio:'<script>'},robbers[0],413);
 await post('voice',{...clip,audio:'A'.repeat(400004)},robbers[0],413);
 await post('voice',{...clip,ms:100},robbers[0],400);
 await post('voice',{...clip,ms:60000},robbers[0],400);
 // Outsiders cannot listen.
 await call('voice',{code:r.code,token:'f'.repeat(32),status:403});
 // A caught robber switches to the cossack channel.
 const codeOf=async t=>(await call('state',{code:r.code,token:t})).me.catchCode;
 await post('catch',{catchCode:await codeOf(robbers[0])},cossack);
 const t2=Date.now()-1;await post('voice',clip,cossack);
 assert.equal((await listen(robbers[0],t2)).length,1);
 for(const t of robbers.slice(1))assert.equal((await listen(t,t2)).length,0);
 // Round over: radio is closed and every clip is deleted.
 db.prepare('UPDATE rooms SET started=started-1000000').run();
 await call('state',{code:r.code,token:cossack});
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM voice').get().n,0);
 await post('voice',clip,cossack,409);
 assert.deepEqual(await listen(cossack),[]);
});
test('Teams: one cossack up to 9 players, two from 10 players up',async()=>{
 for(const n of [2,3,9,10,20]){
  const {call}=fixture();
  const r=await call('create',{body:create});
  const post=(action,body={},token='',status=200)=>call(action,{body:{code:r.code,...body},token,status});
  const tokens=[r.token];
  for(let i=1;i<n;i++)tokens.push((await post('join',{confirm:true,geoConsent:true,presence:proof})).token);
  for(const t of tokens)await post('ready',{ready:true,geoConsent:true,presence:proof},t);
  const s=await post('start',{geoConsent:true,presence:proof},r.token);
  const c=s.players.filter(p=>p.team==='Казаки').length;
  assert.equal(c,n>=10?2:1,`${n} players`);assert.equal(s.players.filter(p=>p.team==='Разбойники').length,n-c);
 }
});

test('Zones: 1-2 km circles and outlined areas (park, embankment) with an inside-the-outline check',async()=>{
 const {call}=fixture();
 for(const radius of [1000,2000])assert.equal((await call('create',{body:{...create,radius}})).code.length>0,true);
 await call('create',{body:{...create,radius:5000},status:400});
 // A long narrow embankment strip: 600 m along, 60 m across; the meeting point (0,0) is inside it.
 const strip=[[-300,-30],[300,-30],[300,30],[-300,30]];
 const r=await call('create',{body:{...create,radius:undefined,zone:strip}});
 const state=await call('state',{code:r.code,token:r.token});
 assert.deepEqual(state.room.zone,strip);assert.equal(state.room.radius,302);
 const post=(action,body={},token='',status=200)=>call(action,{body:{code:r.code,...body},token,status});
 const at=(east,north,accuracy=8)=>({distance:Math.round(Math.hypot(east,north)),accuracy,age:0,east,north});
 // inside the bounding circle but outside the strip
 await post('join',{confirm:true,geoConsent:true,presence:at(0,150)},'',403);
 // too close to the edge for the GPS accuracy
 await post('join',{confirm:true,geoConsent:true,presence:at(250,25,10)},'',403);
 // offsets that disagree with the reported distance
 await post('join',{confirm:true,geoConsent:true,presence:{...at(250,0),distance:20}},'',403);
 const guest=(await post('join',{confirm:true,geoConsent:true,presence:at(250,0)})).token;
 for(const [t,p] of [[r.token,at(0,0)],[guest,at(-250,5)]])await post('ready',{ready:true,geoConsent:true,presence:p},t);
 assert.equal((await post('start',{geoConsent:true,presence:at(10,0)},r.token)).room.phase,'playing');
 const g=await post('position-enable',{geoConsent:true},guest);
 await post('position',{geoConsent:true,presence:at(-280,0),liveKey:g.liveKey},guest);
 await post('position',{geoConsent:true,presence:at(0,120),liveKey:g.liveKey},guest,403);
 // bad outlines: self-crossing, too far, too small, meeting point outside
 for(const zone of [[[-100,-100],[100,100],[100,-100],[-100,100]],[[-100,-100],[2500,0],[-100,100]],[[0,-5],[10,0],[0,5]],[[100,100],[200,100],[200,200],[100,200]],'x'])
  await call('create',{body:{...create,zone},status:400});
});

test('Safety: players create rooms only in a park or embankment the server looked up; circles, outlines and test mode need the admin key',async()=>{
 const {call}=fixture();
 const R=6371000,D=Math.PI/180,C={lat:53.37596,lng:51.3452};
 const ll=(x,y)=>({lat:C.lat+y/R/D,lon:C.lng+x/(R*Math.cos(C.lat*D))/D});
 const ring=pts=>pts.concat([pts[0]]).map(([x,y])=>ll(x,y));
 const overpass={elements:[
  {type:'way',tags:{leisure:'park',name:'Парк Победы'},geometry:ring([[-200,-150],[250,-150],[250,0],[0,0],[0,200],[-200,200]])},
  {type:'way',tags:{highway:'footway',name:'Волжская набережная'},geometry:[ll(-800,-500),ll(-400,-450),ll(0,-380),ll(300,-420)]}]};
 let fetched=0;
 setOverpassFetch(async(url)=>{fetched++;if(/mail\.ru/.test(url))return new Response('busy',{status:504});return new Response(JSON.stringify(overpass),{headers:{'Content-Type':'application/json'}})});
 const {admin:_,...plain}=create;
 assert.equal((await call('admin',{body:{key:ADMIN}})).admin,true);
 assert.equal((await call('admin',{body:{key:'wrong'}})).admin,false);
 await call('create',{body:plain,status:403});
 await call('create',{body:{...plain,zone:[[-100,-100],[100,-100],[100,100],[-100,100]]},status:403});
 await call('create',{body:{...create,test:true,duration:5,admin:'wrong'},status:403});
 const found=(await call('places',{body:{lat:C.lat,lng:C.lng}})).places;
 assert.deepEqual(found.map(p=>p.kind),['Парк','Набережная']);
 const again=(await call('places',{body:{lat:C.lat,lng:C.lng}})).places;
 assert.equal(fetched,2,'second search in the same area is served from the cache');
 assert.notEqual(found[0].id,again[0].id);
 // the room gets the server's outline, whatever the browser claims
 const r=await call('create',{body:{...plain,title:'',place:found[0].id,lat:0,lng:0,zone:[[-1900,-1900],[1900,-1900],[0,1900]]}});
 const st=await call('state',{code:r.code,token:r.token});
 assert.equal(st.room.title,'Парк Победы');assert.deepEqual(st.room.zone,found[0].zone);assert.equal(st.room.lat,found[0].lat);
 await call('create',{body:{...plain,place:'0'.repeat(24)},status:400});
 await call('create',{body:{...plain,place:found[1].id,test:true,duration:5},status:403});
 assert.ok((await call('create',{body:{...plain,place:found[1].id}})).code);
 setOverpassFetch(async()=>{throw new Error('down')});
 await call('places',{body:{lat:55.7558,lng:37.6173},status:503});
});

test('Live round: a weak or edge GPS fix keeps players on the map; only clearly leaving the zone hides them',async()=>{
 const {call}=fixture();
 const room=await call('create',{body:{...create,zone:[[-300,-30],[300,-30],[300,30],[-300,30]]}});
 const C=room.code,host=room.token;
 const g=await call('join',{body:{code:C,presence:{east:50,north:0,distance:50,accuracy:5,age:0},geoConsent:true,confirm:true}});
 const guest=g.token;
 for(const who of [host,guest])await call('ready',{token:who,body:{code:C,ready:true,presence:{east:0,north:0,distance:0,accuracy:5,age:0},geoConsent:true,confirm:true}});
 await call('start',{token:host,body:{code:C,geoConsent:true,presence:{east:0,north:0,distance:0,accuracy:5,age:0}}});
 const keys={};for(const [n,who] of Object.entries({host,guest}))keys[n]=(await call('position-enable',{token:who,body:{code:C,geoConsent:true}})).liveKey;
 const at=(who,key,east,north,accuracy=8)=>call('position',{token:who,body:{code:C,geoConsent:true,liveKey:key,presence:{east,north,distance:Math.hypot(east,north),accuracy,age:0}}});
 await at(host,keys.host,0,0);await at(guest,keys.guest,100,0);
 const seesGuest=s=>s.players.some(p=>!p.me&&p.position);
 // host stands 5 m from the long edge with a 20 m GPS circle; then the fix gets vague (90 m) under trees
 assert.ok(seesGuest(await at(host,keys.host,0,25,20)),'near the edge: still sees the other player');
 const vague=await at(host,keys.host,0,0,90);assert.ok(seesGuest(vague),'vague fix: nothing disappears');
 assert.equal(vague.me.locationStatus,'live');
 // guest steps just over the line, within GPS error: stays on the map
 assert.ok(seesGuest(await at(host,keys.host,0,0)));await at(guest,keys.guest,100,40,15);
 assert.ok(seesGuest(await at(host,keys.host,0,0)),'GPS error over the edge is tolerated');
 // guest really leaves the embankment
 await call('position',{token:guest,status:403,body:{code:C,geoConsent:true,liveKey:keys.guest,presence:{east:100,north:120,distance:Math.hypot(100,120),accuracy:8,age:0}}});
 assert.ok(!seesGuest(await at(host,keys.host,0,0)),'player who left the zone disappears');
});
