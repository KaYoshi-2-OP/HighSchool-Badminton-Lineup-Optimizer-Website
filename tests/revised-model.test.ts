import assert from "node:assert/strict";
import test from "node:test";
import { makeSeasonFormat, type EventCode, type PositionRating } from "../lib/domain.ts";
import {
  RevisedRatingState, replayRevised, percentile, legacyRankPercentile, preseasonRating,
  seasonRating, shrinkOpponent, calibratedProbability, fitCalibration, type HistoricalEvent, type RankEntry,
} from "../lib/revised-rating.ts";
import { optimizeRevisedLineup, meetWinProbability, type RevisedPlayer } from "../lib/revised-optimizer.ts";

const roster = (year=2026, size=13):RankEntry[] => (["Boys","Girls"] as const).flatMap(g=>Array.from({length:size},(_,i)=>({
  id:g[0]+(i+1),season:year,gender:g,rank:i+1,percentile:percentile(i+1,size),
})));
const event=(date:string,position:EventCode,players:string[],outcome:0|1,opponent="other"):HistoricalEvent=>({date,position,players,outcome,opponent});
test("linear preseason rating, returning-player regression, and shared doubles scale",()=>{
  assert.equal(preseasonRating(0),1400);
  assert.equal(preseasonRating(1),1800);
  assert.equal(seasonRating(1900,0),1650);
  assert.equal(shrinkOpponent(1800,2,1500),1600);
  assert.equal(legacyRankPercentile(1000),0);
  assert.equal(legacyRankPercentile(2200),1);
  const state=new RevisedRatingState();
  state.startSeason(2026,roster());
  state.processDate([event("2026-03-01","BD1",["B1","B13"],1)]);
  assert.ok(Math.abs(state.predictions[0].rawLogOdds)<1e-12);
  assert.equal(state.ratings.get("B1"),1808);
  assert.equal(state.ratings.get("B13"),1408);
  assert.equal(state.positionCount("other","BD1"),1);
});
test("same-date results cannot leak into other forecasts or calibrator",()=>{
  const a=replayRevised(roster(),[event("2026-03-01","BS1",["B1"],1,"A"),event("2026-03-01","BS1",["B1"],1,"B")]);
  const b=replayRevised(roster(),[event("2026-03-01","BS1",["B1"],0,"A"),event("2026-03-01","BS1",["B1"],1,"B")]);
  assert.deepEqual(a.predictions.map(p=>p.p),b.predictions.map(p=>p.p));
  assert.notEqual(a.ratings.get("B1"),b.ratings.get("B1"));
});
test("missing season rank is skipped without using a later roster",()=>{
  const s=replayRevised([...roster(2026).filter(r=>r.id!=="B1"),...roster(2027)],[event("2026-03-01","BS1",["B1"],1)]);
  assert.equal(s.skippedMissingRank,1);assert.equal(s.predictions.length,0);assert.equal(s.ratings.get("B1"),1800);
});
test("calibration shrinks sparse disciplines toward the pooled fit",()=>{
  const b=fitCalibration(Array.from({length:34},(_,i)=>({x:i%2===0?-1:1,y:i%2,d:0 as const})));
  assert.equal(b.length,3);assert.deepEqual(b[1],b[2]);assert.ok(b[0][1]>1);assert.ok(b.every(v=>v.every(Number.isFinite)));
});
test("Poisson-binomial majority probability is exact on simple examples",()=>{
  assert.ok(Math.abs(meetWinProbability([.5,.5,.5],2)-.5)<1e-12);
  assert.equal(meetWinProbability([1,1,0],2),1);
  assert.equal(meetWinProbability([0,0,1],2),0);
});
test("both objectives use unique athletes and the rank order proxy for standard and custom formats",()=>{
  for(const format of [makeSeasonFormat(2026),makeSeasonFormat(2026,{boysSingles:5,girlsSingles:5,boysDoubles:4,girlsDoubles:4,mixedDoubles:3})]){
    const ranks=roster(2026,18);
    const players:RevisedPlayer[]=ranks.map(r=>({id:r.id,schoolId:"home",playerCode:r.id,displayName:r.id,gender:r.gender,
      rank:r.rank,rankPercentile:r.percentile,initialElo:preseasonRating(r.percentile),currentElo:preseasonRating(r.percentile),firstSeason:2026,lastSeason:2026,active:true}));
    const state=replayRevised(ranks,[]);
    const positions:PositionRating[]=format.eventOrder.map((position,i)=>({position,currentElo:1800-i*20,totalWeight:0,matchesUsed:0}));
    const context=state.context("op",format.eventOrder);
    const byId=new Map(players.map(p=>[p.playerCode,p]));
    for(const objective of ["expectedWins","meetProbability"] as const){
      const result=optimizeRevisedLineup(players,positions,format,context,objective);
      assert.equal(result.lineup.length,format.totalEvents);assert.deepEqual(result.lineup.map(r=>r.event),format.eventOrder);
      const used=result.lineup.flatMap(r=>r.playerCodes);assert.equal(new Set(used).size,used.length);
      assert.equal(used.length,format.requiredBoys+format.requiredGirls);
      for(const prefix of ["BS","GS","BD","GD","XD"]){
        const rs=result.lineup.filter(r=>r.event.startsWith(prefix));
        const strength=rs.map(r=>r.playerCodes.reduce((s,id)=>s+byId.get(id)!.rankPercentile,0));
        for(let i=1;i<strength.length;i++)assert.ok(strength[i-1]>=strength[i]-1e-12);
        for(const row of rs){
          const selected=row.playerCodes.map(id=>byId.get(id)!);
          assert.equal(selected[0].gender,prefix==="GS"||prefix==="GD"?"Girls":"Boys");
          if(selected.length===2)assert.equal(selected[1].gender,prefix==="GD"||prefix==="XD"?"Girls":"Boys");
          assert.ok(Math.abs(row.playerElo-selected.reduce((a,p)=>a+p.currentElo,0)/selected.length)<1e-10);
          assert.ok(Math.abs(row.winProbability-calibratedProbability(row.playerElo,row.opponentElo,row.event,context))<1e-12);
          assert.equal(row.independentProbability,.5);
        }
      }
      assert.equal(result.objective,objective);assert.equal(result.searches,120);assert.ok(result.meetProbability>=0 && result.meetProbability<=1);
    }
  }
});
