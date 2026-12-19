// Physical TTL cleanup, no location history. Shared by the Netlify scheduled function and the VPS server.
export async function cleanup(client) {
  try {
    await client.query('BEGIN');
    const n=Date.now();
    // Acquire the room locks first, skipping rooms handling another request.
    const {rows}=await client.query("SELECT code FROM rooms WHERE expires<=$1 OR (phase='playing' AND started+duration*60000<=$1 AND EXISTS(SELECT 1 FROM members WHERE room=rooms.code AND (pos_at<>0 OR live_key IS NOT NULL))) OR EXISTS(SELECT 1 FROM members WHERE room=rooms.code AND pos_at>0 AND pos_at<=$2) LIMIT 100 FOR UPDATE SKIP LOCKED",[n,n-20000]);
    const codes=rows.map(r=>r.code);
    if(codes.length) {
      await client.query("UPDATE members SET pos_east=NULL,pos_north=NULL,pos_at=0,position_status='waiting',live_key=NULL WHERE room IN (SELECT code FROM rooms WHERE code=ANY($1::text[]) AND phase='playing' AND started+duration*60000<=$2) AND (pos_at<>0 OR live_key IS NOT NULL)",[codes,n]);
      await client.query("UPDATE members SET pos_east=NULL,pos_north=NULL,pos_at=0,position_status='waiting' WHERE room=ANY($1::text[]) AND pos_at>0 AND pos_at<=$2",[codes,n-20000]);
      await client.query('DELETE FROM rooms WHERE code=ANY($1::text[]) AND expires<=$2',[codes,n]);
    }
    await client.query('DELETE FROM voice WHERE at<$1',[n-120000]);
    await client.query('COMMIT');
  } catch(e) {await client.query('ROLLBACK').catch(()=>{});throw new Error('OTRYV cleanup failed')}
}
