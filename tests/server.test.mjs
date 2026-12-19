import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {command} from '../server/rooms.mjs';
import {adapter} from '../server/adapter.mjs';
const migration=name=>readFileSync(new URL('../netlify/database/migrations/'+name,import.meta.url),'utf8');
// SQLite cannot alter CHECK constraints: widen the original one and skip constraint statements of later migrations.
const schema=migration('20261219090000_rooms.sql').replace('CHECK(duration IN (15,30,45,60))','CHECK(duration IN (5,15,30,45,60))')
 +'\n'+migration('20261219120000_test_mode.sql').split('\n').filter(l=>!/CONSTRAINT/.test(l)).join('\n')
 +'\n'+migration('20261219150000_capture.sql');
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
const create={lat:53.37596,lng:51.3452,radius:150,duration:15,confirm:true,title:'Тест'};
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

test('Capture: cossack claims, robber confirms, joins cossacks; last robber ends the round',async()=>{
 const {db,call}=fixture();
 const r=await call('create',{body:create});
 const post=(action,body={},token='',status=200)=>call(action,{body:{code:r.code,...body},token,status});
 const tokens=[r.token];
 for(let i=0;i<4;i++)tokens.push((await post('join',{confirm:true,geoConsent:true,presence:proof})).token);
 for(const t of tokens)await post('ready',{ready:true,geoConsent:true,presence:proof},t);
 const s=await post('start',{geoConsent:true,presence:proof},r.token);
 const teamOf={};for(const t of tokens){const st=await call('state',{code:r.code,token:t});teamOf[t]={team:st.me.team,pid:st.me.pid}}
 const cossack=tokens.find(t=>teamOf[t].team==='Казаки');const robbers=tokens.filter(t=>teamOf[t].team==='Разбойники');
 assert.equal(robbers.length,4);assert.equal(s.room.winner,null);
 const live=async(t,east)=>{const k=(await post('position-enable',{geoConsent:true},t)).liveKey;await post('position',{geoConsent:true,liveKey:k,presence:{distance:Math.abs(east),accuracy:5,age:0,east,north:0}},t)};
 // Robber cannot catch, GPS required, distance enforced.
 await post('catch',{target:teamOf[cossack].pid},robbers[0],403);
 await post('catch',{target:teamOf[robbers[0]].pid},cossack,409);
 await live(cossack,0);await live(robbers[0],60);
 await post('catch',{target:teamOf[robbers[0]].pid},cossack,409);
 await live(robbers[0],15);
 const claimed=await post('catch',{target:teamOf[robbers[0]].pid},cossack);
 assert.equal(claimed.players.find(p=>p.pid===teamOf[robbers[0]].pid).claimPending,true);
 // Robber sees the claim and can reject it.
 assert.equal((await call('state',{code:r.code,token:robbers[0]})).me.captureBy.length>0,true);
 await post('catch-confirm',{accept:false},robbers[0]);
 assert.equal((await call('state',{code:r.code,token:robbers[0]})).me.captureBy,undefined);
 await post('catch-confirm',{accept:true},robbers[0],409);
 // Claim again and confirm: robber becomes a cossack.
 await post('catch',{target:teamOf[robbers[0]].pid},cossack);
 const after=await post('catch-confirm',{accept:true},robbers[0]);
 assert.equal(after.me.team,'Казаки');assert.equal(after.me.caught,true);assert.equal(after.room.phase,'playing');
 // Remaining robbers: the converted player can catch too. Catch them all.
 for(const rb of robbers.slice(1)){await live(rb,10);await post('catch',{target:teamOf[rb].pid},cossack);await post('catch-confirm',{accept:true},rb)}
 const end=await call('state',{code:r.code,token:cossack});
 assert.equal(end.room.phase,'ended');assert.equal(end.room.winner,'Казаки');
 assert(end.players.every(p=>p.team==='Казаки'));
 await post('catch',{target:teamOf[robbers[1]].pid},cossack,409);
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
