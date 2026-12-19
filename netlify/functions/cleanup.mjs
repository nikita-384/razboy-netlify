import { getDatabase } from '@netlify/database';
import {cleanup} from '../../server/cleanup.mjs';
// Scheduled only.
export default async function() {
  const client=await getDatabase().pool.connect();
  try {await cleanup(client)} finally {client.release()}
  return new Response(null,{status:204});
}
export const config={schedule:'*/5 * * * *'};
