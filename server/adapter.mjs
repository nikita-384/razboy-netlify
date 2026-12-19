// SQL compatibility bridge: the game uses static parameterized queries with '?'.
export function adapter(client) {
  function prepare(sql) {
    let n=0;
    const query=sql.replace(/\?/g,()=>'$'+(++n));
    return {bind(...args){
      if(n!==args.length) throw new Error('parameter count');
      const execute=()=>client.query(query,args);
      return {
        async first(){return (await execute()).rows[0]??null},
        async all(){return {results:(await execute()).rows}},
        async run(){return {meta:{changes:(await execute()).rowCount}}}
      };
    }};
  }
  return {prepare,async batch(stmts){const out=[];for(const stmt of stmts)out.push(await stmt.run());return out}};
}
