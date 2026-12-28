import type { EventCode, PlayerRecord, PositionRating, SeasonFormat } from "./domain.ts";
import { calibratedProbability, independentProbability, type PredictionContext } from "./revised-rating.ts";

export type RevisedPlayer = PlayerRecord & { rankPercentile: number };
export type Objective = "expectedWins" | "meetProbability";
export type RevisedAssignment = {event:EventCode;playerCodes:string[];playerNames:string[];playerElo:number;opponentElo:number;winProbability:number;independentProbability:number};
type State={boys:RevisedPlayer[];girls:RevisedPlayer[]};
function compareRank(a:RevisedPlayer,b:RevisedPlayer){return a.rank-b.rank||a.id.localeCompare(b.id);}
function comparePair(a:RevisedPlayer[],b:RevisedPlayer[]){return b.reduce((s,p)=>s+p.rankPercentile,0)-a.reduce((s,p)=>s+p.rankPercentile,0);}
function canonical(state:State,format:SeasonFormat):State{
  const normalize=(slots:RevisedPlayer[],singles:number,doubles:number)=>{
    const first=slots.slice(0,singles).sort(compareRank);
    const pairs=Array.from({length:doubles},(_,i)=>slots.slice(singles+2*i,singles+2*i+2)).sort(comparePair);
    return [...first,...pairs.flat(),...slots.slice(singles+2*doubles)];
  };
  const boys=normalize(state.boys,format.boysSingles,format.boysDoubles),girls=normalize(state.girls,format.girlsSingles,format.girlsDoubles);
  const b=boys.length-format.mixedDoubles,g=girls.length-format.mixedDoubles;
  const mixed=Array.from({length:format.mixedDoubles},(_,i)=>[boys[b+i],girls[g+i]]).sort(comparePair);
  for(let i=0;i<mixed.length;i++){boys[b+i]=mixed[i][0];girls[g+i]=mixed[i][1];}
  return {boys,girls};
}
function seeded(seed:number){let state=seed>>>0;return()=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return state/4294967296;};}
function shuffle<T>(items:T[],random:()=>number){const result=[...items];for(let i=result.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[result[i],result[j]]=[result[j],result[i]];}return result;}
export function meetWinProbability(probabilities:number[],winsNeeded:number){
  const dist=Array(probabilities.length+1).fill(0) as number[];dist[0]=1;
  probabilities.forEach((p,i)=>{for(let w=i+1;w>=0;w--)dist[w]=dist[w]*(1-p)+(w>0?dist[w-1]*p:0);});
  return dist.slice(winsNeeded).reduce((a,b)=>a+b,0);
}
export function optimizeRevisedLineup(players:RevisedPlayer[],positions:PositionRating[],format:SeasonFormat,context:PredictionContext,objective:Objective="expectedWins"){
  const active=players.filter(p=>p.active&&p.lastSeason===format.season);
  if(new Set(active.map(p=>p.id)).size!==active.length)throw new Error("Duplicate active player IDs.");
  const boys=active.filter(p=>p.gender==="Boys").sort(compareRank).slice(0,format.requiredBoys);
  const girls=active.filter(p=>p.gender==="Girls").sort(compareRank).slice(0,format.requiredGirls);
  if(boys.length!==format.requiredBoys||girls.length!==format.requiredGirls)throw new Error(`This ${format.totalEvents}-event format requires ${format.requiredBoys} ranked, active boys and ${format.requiredGirls} ranked, active girls in this season.`);
  for(const group of [boys,girls])if(new Set(group.map(p=>p.rank)).size!==group.length)throw new Error("Resolve duplicate supplied ranks before optimizing.");
  const opponent=new Map(positions.map(p=>[p.position,p.currentElo]));
  // The account's server-derived position ratings already include school shrinkage.
  const slots:(s:State,e:EventCode)=>RevisedPlayer[]=(s,e)=>{
    const i=Number(e.slice(2))-1;
    if(e.startsWith("BS"))return [s.boys[i]];
    if(e.startsWith("GS"))return [s.girls[i]];
    if(e.startsWith("BD")){const j=format.boysSingles+2*i;return s.boys.slice(j,j+2);}
    if(e.startsWith("GD")){const j=format.girlsSingles+2*i;return s.girls.slice(j,j+2);}
    return [s.boys[format.boysSingles+2*format.boysDoubles+i],s.girls[format.girlsSingles+2*format.girlsDoubles+i]];
  };
  const probability=(s:State,e:EventCode)=>{
    const p=slots(s,e),h=p.reduce((a,p)=>a+p.currentElo,0)/p.length;
    return calibratedProbability(h,opponent.get(e)??1600,e,context);
  };
  const score=(s:State)=>{const p=format.eventOrder.map(e=>probability(s,e));return objective==="expectedWins"?p.reduce((a,b)=>a+b,0):meetWinProbability(p,format.winsNeeded);};
  const improve=(start:State)=>{
    let state=start,value=score(state);
    for(let iteration=0;iteration<40;iteration++){
      let best=state,bestScore=value;
      for(const gender of ["boys","girls"] as const)for(let i=0;i<state[gender].length;i++)for(let j=i+1;j<state[gender].length;j++){
        const next={boys:[...state.boys],girls:[...state.girls]};[next[gender][i],next[gender][j]]=[next[gender][j],next[gender][i]];
        const sorted=canonical(next,format),s=score(sorted);
        if(s>bestScore+1e-10){bestScore=s;best=sorted;}
      }
      if(best===state)break;state=best;value=bestScore;
    }return {state,value};
  };
  const random=seeded([...boys,...girls].reduce((s,p)=>s+Math.round(p.currentElo)*(p.rank+format.totalEvents),format.season));
  let best:{state:State;value:number}|null=null;const batchScores:number[]=[];
  // Three 40-start batches; refine the best initial candidate from each.
  for(let batch=0;batch<3;batch++){
    let top:State|null=null,topScore=-Infinity;
    for(let i=0;i<40;i++){const candidate=canonical({boys:shuffle(boys,random),girls:shuffle(girls,random)},format),v=score(candidate);if(v>topScore){top=candidate;topScore=v;}}
    const refined=improve(top!);batchScores.push(refined.value);if(!best||refined.value>best.value)best=refined;
  }
  const lineup:RevisedAssignment[]=format.eventOrder.map(event=>{
    const p=slots(best!.state,event),playerElo=p.reduce((s,p)=>s+p.currentElo,0)/p.length,opponentElo=opponent.get(event)??1600;
    return {event,playerCodes:p.map(p=>p.playerCode),playerNames:p.map(p=>p.displayName),playerElo,opponentElo,
      winProbability:calibratedProbability(playerElo,opponentElo,event,context),
      independentProbability:independentProbability(p.map(p=>p.id),p.map(p=>p.rankPercentile),event,context)};
  });
  return {lineup,expectedWins:lineup.reduce((s,r)=>s+r.winProbability,0),
    independentExpectedWins:lineup.reduce((s,r)=>s+r.independentProbability,0),
    meetProbability:meetWinProbability(lineup.map(r=>r.winProbability),format.winsNeeded),searches:120,objective,
    restartSpread:Math.max(...batchScores)-Math.min(...batchScores)};
}
