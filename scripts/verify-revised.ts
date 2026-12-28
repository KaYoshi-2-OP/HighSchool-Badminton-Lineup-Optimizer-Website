// Run only with authorized local research CSVs; output is aggregate metrics.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { EVENT_ORDER, type EventCode, type Gender } from "../lib/domain.ts";
import { replayRevised, percentile, type HistoricalEvent, type RankEntry } from "../lib/revised-rating.ts";
function csv(file:string){
  const input=fs.readFileSync(file,"utf8").replace(/^\uFEFF/,"");
  const rows:string[][]=[];let row:string[]=[],field="",quoted=false;
  for(let i=0;i<input.length;i++){
    const c=input[i];
    if(c==='"'){if(quoted&&input[i+1]==='"'){field+='"';i++;}else quoted=!quoted;}
    else if(c===','&&!quoted){row.push(field);field="";}
    else if(c==='\n'&&!quoted){row.push(field.replace(/\r$/,""));if(row.some(Boolean))rows.push(row);row=[];field="";}
    else field+=c;
  }
  if(row.length||field){row.push(field.replace(/\r$/,""));rows.push(row);}
  const header=rows.shift()!;
  return rows.map(r=>Object.fromEntries(header.map((h,i)=>[h,r[i]??""])));
}
const dir=process.env.RESEARCH_DATA_DIR;
if(!dir)throw new Error("Set RESEARCH_DATA_DIR to the authorized research CSV directory.");
for (const [name, hash] of [
  ["historical_matches_analysis_ready.csv","7e82ccb6e54c0ae17246ccbc7096a8181a307eeb59a3c896a2234b3a7de2c10d"],
  ["seasonal_rosters(1).csv","cc595a39fd68ccc9d7adca0b212739302391245f0948502d3eff631fb5c3cc0d"],
  ["missing_player_season_rankings.csv","c4cc1c2372c898e470ab7aa220d2c576b67ac9cb6082a53b6e18c244b07d0558"],
]) assert.equal(crypto.createHash("sha256").update(fs.readFileSync(path.join(dir,name))).digest("hex"),hash,`Unexpected input hash for ${name}`);
const base=csv(path.join(dir,"seasonal_rosters(1).csv"));
const missing=csv(path.join(dir,"missing_player_season_rankings.csv"));
const matches=csv(path.join(dir,"historical_matches_analysis_ready.csv"));
const events:HistoricalEvent[]=matches.map(r=>{
  const wins=[1,2,3].filter(i=>r[`g${i}_home`]&&Number(r[`g${i}_home`])>Number(r[`g${i}_opponent`])).length;
  return {date:r.date,opponent:r.opponent_school,position:r.position as EventCode,players:[r.home_player_1,r.home_player_2].filter(Boolean),outcome:wins===2?1:0};
});
const groupKey=(e:HistoricalEvent)=>JSON.stringify([e.date,e.opponent]);
const groups=new Map<string,HistoricalEvent[]>();
for(const e of events){const k=groupKey(e);groups.set(k,[...(groups.get(k)??[]),e]);}
const complete=[...groups.entries()].filter(([,rs])=>rs.length===17&&EVENT_ORDER.every(p=>rs.some(r=>r.position===p))).sort(([a],[b])=>a<b?-1:a>b?1:0);
for(const impute of [false,true]){
  const rows=base.map(r=>({...r}));
  if(impute){
    const batches=new Map<string,typeof missing>();
    for(const m of missing){
      const source=base.filter(r=>r.player_id===m.player_id).sort((a,b)=>Math.abs(Number(a.season)-Number(m.season))-Math.abs(Number(b.season)-Number(m.season))||Number(a.season)-Number(b.season))[0];
      const key=JSON.stringify([m.season,source.gender]);
      batches.set(key,[...(batches.get(key)??[]),m]);
    }
    for(const [key,batch] of batches){
      const [season,gender]=JSON.parse(key);
      const existing=rows.filter(r=>r.season===season&&r.gender===gender);
      const n=Math.max(...existing.map(r=>Math.max(Number(r.rank),Number(r.ladder_size))));
      for(const r of existing)r.ladder_size=String(n+batch.length);
      batch.sort((a,b)=>a.player_id<b.player_id?-1:a.player_id>b.player_id?1:0).forEach((m,i)=>rows.push({season,gender,player_id:m.player_id,rank:String(n+1+i),ladder_size:String(n+batch.length)}));
    }
  }
  const roster:RankEntry[]=rows.map(r=>({id:r.player_id,season:Number(r.season),gender:r.gender as Gender,rank:Number(r.rank),percentile:percentile(Number(r.rank),Number(r.ladder_size))}));
  const keys=new Set(roster.map(r=>JSON.stringify([r.id,r.season])));
  const targets=new Set(complete.slice(1).filter(([,rs])=>rs.every(e=>e.players.every(p=>keys.has(JSON.stringify([p,Number(e.date.slice(0,4))]))))).map(([k])=>k));
  const state=replayRevised(roster,events);
  const preds=state.predictions.filter(p=>targets.has(groupKey(p.event)));
  const score=(get:(p:typeof preds[number])=>number)=>{
    const n=preds.length;
    return {n,accuracy:preds.filter(p=>Number(get(p)>=.5)===p.event.outcome).length/n,brier:preds.reduce((s,p)=>s+(get(p)-p.event.outcome)**2,0)/n};
  };
  const elo=score(p=>p.p),independent=score(p=>p.independentP);
  const expected=impute?{n:425,accuracy:.668235294117647,brier:.21674928695892032,indBrier:.20630227725133932}:{n:153,accuracy:.6535947712418301,brier:.23987629887181955,indBrier:.22718506553319168};
  assert.equal(elo.n,expected.n);
  assert.ok(Math.abs(elo.accuracy-expected.accuracy)<1e-12);
  assert.ok(Math.abs(elo.brier-expected.brier)<1e-9,`Elo Brier parity: ${elo.brier}`);
  // The independent JS Newton fit uses a stricter stopping tolerance than scikit-learn's default.
  assert.ok(Math.abs(independent.brier-expected.indBrier)<.0001,`Independent Brier parity: ${independent.brier}`);
  console.log(JSON.stringify({imputation:impute?"bottom sensitivity only":"none (website default)",heldOutMeets:targets.size,elo,independent,skippedRankEvents:state.skippedMissingRank}));
}
