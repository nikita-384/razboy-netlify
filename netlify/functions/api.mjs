import { getDatabase } from '@netlify/database';
import {command} from '../../server/rooms.mjs';
import {adapter} from '../../server/adapter.mjs';
let pool;
export default async function (request) {
  let client;
  try {
    pool??=getDatabase().pool;
    client=await pool.connect();
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '8000ms'");
    const result=await command(request,adapter(client));
    await client.query('COMMIT');
    return result;
  } catch(e) {
    if(client) await client.query('ROLLBACK').catch(()=>{});
    console.error('RAZBOY: database/API failure');
    return Response.json({error:'Временно не удалось обработать запрос. Попробуйте ещё раз.'},{status:503,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  } finally {client?.release()}
}
export const config={path:['/api/catch','/api/catch-confirm','/api/health','/api/state','/api/create','/api/join','/api/ready','/api/remove-absent','/api/start','/api/position-enable','/api/position-stop','/api/position','/api/leave']};
