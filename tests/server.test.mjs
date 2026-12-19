import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {command} from '../server/rooms.mjs';
import {adapter} from '../server/adapter.mjs';
const schema=readFileSync(new URL('../netlify/database/migrations/20261219090000_rooms.sql',import.meta.url),'utf8');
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
