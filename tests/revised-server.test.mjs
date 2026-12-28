// A local SQLite adapter exercises the production server-store SQL and replay wiring.
// No Cloudflare credentials, deployed data, or student data are used.
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { registerHooks } from "node:module";
const sqlite=new DatabaseSync(":memory:");
const db={
  prepare(sql){
    const stmt=()=>sqlite.prepare(sql);
    const wrap=(args=[])=>({
      bind:(...args)=>wrap(args),
      all:async()=>({results:stmt().all(...args)}),
      first:async()=>stmt().get(...args)??null,
      run:async()=>({meta:{changes:Number(stmt().run(...args).changes)},results:[]}),
      execute:()=>{const isQuery=/^\s*(SELECT|PRAGMA)/i.test(sql);return isQuery?{results:stmt().all(...args)}:{meta:{changes:Number(stmt().run(...args).changes)},results:[]};},
    });
    return wrap();
  },
  async batch(stmts){sqlite.exec("BEGIN");try{const rows=stmts.map(s=>s.execute());sqlite.exec("COMMIT");return rows;}catch(e){sqlite.exec("ROLLBACK");throw e;}}
};
globalThis.__revisedTestDb=db;
const workerUrl="data:text/javascript,export const env = { DB: globalThis.__revisedTestDb };";
registerHooks({resolve(specifier,context,next){
  if(specifier==="cloudflare:workers")return {url:workerUrl,shortCircuit:true};
  if(specifier==="./domain"&&context.parentURL?.endsWith("/lib/server-store.ts"))return next("./domain.ts",context);
  return next(specifier,context);
}});
const store=await import("../lib/server-store.ts");
const {EVENT_ORDER}=await import("../lib/domain.ts");
const account={id:"test-account",username:"synthetic"};
function rosterRows(){
  return ["Boys","Girls"].flatMap(gender=>Array.from({length:13},(_,i)=>({school:"Test High",season:2026,player_id:gender[0]+(i+1),name:gender+" "+(i+1),gender,rank:i+1,ladder_size:13,active:1})));
}
function eventRows(date,opponent="Opponent"){
  const p=(position)=>{
    const n=Number(position.slice(2))-1;
    if(position.startsWith("BS"))return ["B"+(n+1),""];
    if(position.startsWith("GS"))return ["G"+(n+1),""];
    if(position.startsWith("BD"))return ["B"+(5+2*n),"B"+(6+2*n)];
    if(position.startsWith("GD"))return ["G"+(5+2*n),"G"+(6+2*n)];
    return ["B"+(11+n),"G"+(11+n)];
  };
  return EVENT_ORDER.map(position=>({date,home_school:"Test High",opponent_school:opponent,position,home_player_1:p(position)[0],home_player_2:p(position)[1],g1_home:21,g1_opponent:15,g2_home:21,g2_opponent:18,g3_home:"",g3_opponent:""}));
}
test("actual adapter retains raw events, applies revised replay, previews without writes, and isolates accounts", async()=>{
  const demo=await store.getDashboard(account);assert.equal(demo.demo,true);
  await store.importRosters(account,rosterRows());
  let data=await store.getDashboard(account);
  assert.equal(data.selectedHome.name,"Test High");assert.equal(data.players.length,26);
  assert.equal(data.predictionContext.baseRate,.5);assert.equal(data.dataQuality.estimatedCurrentRanks,0);
  assert.equal(Math.round(data.players.find(p=>p.playerCode==="B1").currentElo),1800);
  assert.equal(Math.round(data.players.find(p=>p.playerCode==="B13").currentElo),1400);
  const dates=eventRows("2026-03-01");
  const imported=await store.importMatches(account,dates);
  assert.equal(imported.inserted,17);
  data=await store.getDashboard(account);
  assert.equal(data.matchCount,17);assert.ok(data.predictionContext.baseRate>.9);
  assert.equal(data.dataQuality.missingRankEvents,0);assert.equal(data.dataQuality.invalidEvents,0);
  const next=eventRows("2026-03-02");
  const preview=await store.previewMeet(account,next);
  assert.equal(preview.exact,false);assert.equal((await store.getDashboard(account)).matchCount,17);
  const confirmed=await store.confirmMeet(account,next);
  assert.equal(confirmed.receipt.exact,true);
  assert.deepEqual(confirmed.receipt.playerChanges,preview.playerChanges);
  assert.deepEqual(confirmed.receipt.positionChanges,preview.positionChanges);
  assert.equal((await store.getDashboard(account)).matchCount,34);
  const another=await store.getDashboard({id:"other-account",username:"other"});
  assert.equal(another.matchCount,0);assert.equal(another.demo,true);
  // A duplicate historical upload must not alter results, and old score rows remain intact.
  const repeat=await store.importMatches(account,dates);assert.equal(repeat.duplicates,17);
  assert.equal((await store.getDashboard(account)).matchCount,34);
  const oldFormat={season:2026,boysSingles:3,girlsSingles:4,boysDoubles:3,girlsDoubles:3,mixedDoubles:3};
  await assert.rejects(store.saveSeasonFormat(account,oldFormat),/cannot be changed/);
});
