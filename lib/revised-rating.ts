/**
 * Revised experimental Elo model from the retrospective research revision.
 * Raw forecasts for a date are frozen before any outcomes on that date update state.
 * No legacy positional offsets, point-margin weights, or stored rating values are used.
 */
import type { EventCode, Gender } from "./domain.ts";

export const REVISED_MODEL_VERSION = "revised-date-frozen-pooled-elo-v1";
export const DEFAULT_RATING = 1600;
export const UPDATE_K = 32;
const SCALE = Math.log(10) / 400;
export type Discipline = 0 | 1 | 2;
export type Calibration = [number, number][];
export type RankEntry = { id: string; season: number; gender: Gender; rank: number; percentile: number; estimated?: boolean };
export type HistoricalEvent = { date: string; opponent: string; position: EventCode; players: string[]; outcome: 0 | 1 };
type Stats = { wins: number; count: number };
type CalSample = { x: number; y: number; d: Discipline };
type IndSample = { features: number[]; y: number };
export type EventPrediction = { event: HistoricalEvent; rawLogOdds: number; p: number; independentP: number };
export type PredictionContext = {
  version: string;
  baseRate: number;
  calibration: Calibration;
  independentCoefficients: number[] | null;
  independentPlayerRate: Record<string, number>;
  independentSchoolRate: number;
  independentPositionRate: Record<string, number>;
};
const EMPTY: Stats = { wins: 0, count: 0 };
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x));
export function sigmoid(x: number) { return x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)); }
export function logOdds(p: number) { const q = clamp(p, 1e-12, 1 - 1e-12); return Math.log(q / (1 - q)); }
export function percentile(rank: number, ladderSize: number) {
  if (!Number.isInteger(rank) || !Number.isInteger(ladderSize) || rank < 1 || rank > ladderSize) throw new Error("Invalid rank or ladder size.");
  return ladderSize === 1 ? 1 : (ladderSize - rank) / (ladderSize - 1);
}
/** Existing records contain rounded v6 preseason Elo, not the original ladder size. */
export function legacyRankPercentile(initializedElo: number) {
  return Math.pow(clamp((initializedElo - 1000) / 1200, 0, 1), 1 / 1.8);
}
export function preseasonRating(q: number) { return 1600 + 400 * (q - 0.5); }
export function seasonRating(previous: number | undefined, q: number) {
  const prior = preseasonRating(q); return previous === undefined ? prior : (previous + prior) / 2;
}
export function discipline(position: EventCode): Discipline {
  return position.startsWith("XD") ? 2 : position.startsWith("BD") || position.startsWith("GD") ? 1 : 0;
}
export function shrinkOpponent(position: number, count: number, school: number) {
  return (count * position + 4 * school) / (count + 4);
}
export function rawLogOdds(home: number, opponent: number, baseRate: number) {
  return SCALE * (home - opponent) + logOdds(baseRate);
}
export function calibratedProbability(home: number, opponent: number, event: EventCode, context: PredictionContext) {
  const [a, b] = context.calibration[discipline(event)];
  return sigmoid(a + b * rawLogOdds(home, opponent, context.baseRate));
}
function addStats(map: Map<string, Stats>, key: string, y: number) {
  const old = map.get(key) ?? EMPTY; map.set(key, {wins: old.wins + y, count: old.count + 1});
}
function rate(stats: Stats | undefined, prior: number, k: number) { const s = stats ?? EMPTY; return (s.wins + k * prior) / (s.count + k); }
function positionKey(opponent: string, event: EventCode) { return JSON.stringify([opponent, event]); }
export function independentFeatures(q: number[], playerRates: number[], school: number, position: number, code: EventCode) {
  const mean = (x: number[]) => x.reduce((a,b) => a+b, 0) / x.length;
  const d = discipline(code);
  return [mean(q)-.5, Math.abs(q[0]-q[q.length-1]), mean(playerRates)-.5, school-.5, position-.5, +(d===1), +(d===2), (Number(code.slice(2))-1)/3];
}
export function independentProbability(ids: string[], q: number[], code: EventCode, context: PredictionContext) {
  const b = context.independentCoefficients;
  if (!b) return context.baseRate;
  const features = independentFeatures(q, ids.map(id => context.independentPlayerRate[id] ?? context.baseRate),
    context.independentSchoolRate, context.independentPositionRate[code] ?? context.independentSchoolRate, code);
  return sigmoid(b[0] + features.reduce((a, x, i) => a + x * b[i+1], 0));
}
/** Solve a small positive-definite system via pivoted elimination. */
function solve(a: number[][], v: number[]) {
  const n = v.length; const m = a.map((row,i) => [...row,v[i]]);
  for (let i=0;i<n;i++) {
    let pivot=i; for(let j=i+1;j<n;j++) if(Math.abs(m[j][i])>Math.abs(m[pivot][i])) pivot=j;
    [m[i],m[pivot]]=[m[pivot],m[i]];
    if(Math.abs(m[i][i]) < 1e-12) throw new Error("Singular calibration matrix.");
    for(let j=i+1;j<n;j++) { const f=m[j][i]/m[i][i]; for(let k=i;k<=n;k++) m[j][k]-=f*m[i][k]; }
  }
  const x=Array(n).fill(0) as number[];
  for(let i=n-1;i>=0;i--) { let r=m[i][n];for(let j=i+1;j<n;j++)r-=m[i][j]*x[j];x[i]=r/m[i][i]; }
  return x;
}
/** Ridge logistic fit: design vector includes intercept; lambda is Hessian penalty. */
function fitLogistic(rows: { x: number[]; y: number }[], prior: number[], lambda: number[], iterations: number) {
  const n=prior.length, b=[...prior];
  for(let it=0;it<iterations;it++) {
    const grad=b.map((x,i)=>lambda[i]*(x-prior[i]));
    const h=Array.from({length:n},(_,i)=>Array.from({length:n},(_,j)=>i===j?lambda[i]:0));
    for(const row of rows) {
      const p=sigmoid(row.x.reduce((a,x,i)=>a+x*b[i],0));
      const weight=Math.max(p*(1-p),1e-6);
      for(let i=0;i<n;i++){grad[i]+=row.x[i]*(p-row.y);for(let j=0;j<n;j++)h[i][j]+=row.x[i]*weight*row.x[j];}
    }
    const step=solve(h,grad); for(let i=0;i<n;i++) b[i]-=step[i];
    if(Math.hypot(...step)<1e-7)break;
  }
  return b;
}
export function fitCalibration(samples: CalSample[]): Calibration {
  if(samples.length<17)return [[0,1],[0,1],[0,1]];
  const rows=samples.map(s=>({x:[1,s.x],y:s.y,d:s.d}));
  const pooled=fitLogistic(rows,[0,1],[8,8],12) as [number,number];
  return ([0,1,2] as const).map(d=>fitLogistic(rows.filter(r=>r.d===d),pooled,[20,20],12) as [number,number]);
}
function fitIndependent(samples: IndSample[]) {
  if(samples.length<17 || !samples.some(s=>s.y===0) || !samples.some(s=>s.y===1))return null;
  return fitLogistic(samples.map(s=>({x:[1,...s.features],y:s.y})),Array(9).fill(0),[0,1,1,1,1,1,1,1,1],100);
}

export class RevisedRatingState {
  ratings = new Map<string, number>();
  ranks = new Map<string, RankEntry>();
  positions = new Map<string, {rating:number; count:number}>();
  schools = new Map<string, number>();
  outcomes: Stats = { wins:0,count:0 };
  calibrationSamples: CalSample[] = [];
  independentSamples: IndSample[] = [];
  playerStats = new Map<string, Stats>();
  schoolStats = new Map<string, Stats>();
  positionStats = new Map<string, Stats>();
  predictions: EventPrediction[] = [];
  skippedMissingRank = 0;
  estimatedRankUses = 0;
  currentSeason: number | null = null;
  startSeason(season: number, rows: RankEntry[]) {
    if(this.currentSeason!==null && season<=this.currentSeason) throw new Error("Seasons must advance chronologically.");
    this.currentSeason=season;
    this.ranks=new Map(rows.map(r=>[r.id,r]));
    for(const r of rows)this.ratings.set(r.id,seasonRating(this.ratings.get(r.id),r.percentile));
  }
  get baseRate() { return rate(this.outcomes,.5,4); }
  opponentRating(opponent: string, code: EventCode) {
    const pos=this.positions.get(positionKey(opponent,code));
    const school=this.schools.get(opponent)??DEFAULT_RATING;
    return shrinkOpponent(pos?.rating??DEFAULT_RATING,pos?.count??0,school);
  }
  positionCount(opponent: string, code: EventCode) { return this.positions.get(positionKey(opponent,code))?.count??0; }
  features(event: HistoricalEvent) {
    const s=rate(this.schoolStats.get(event.opponent),this.baseRate,10);
    const p=rate(this.positionStats.get(positionKey(event.opponent,event.position)),s,6);
    return independentFeatures(event.players.map(id=>this.ranks.get(id)!.percentile),
      event.players.map(id=>rate(this.playerStats.get(id),this.baseRate,6)),s,p,event.position);
  }
  /** A whole date is forecast before any updates. Event ordering must be deterministic. */
  processDate(events: HistoricalEvent[]) {
    const coef=fitCalibration(this.calibrationSamples);
    const independent=fitIndependent(this.independentSamples);
    const frozen = events.flatMap(event=>{
      if(event.players.some(id=>!this.ranks.has(id))) {this.skippedMissingRank++;return [];}
      const home=event.players.reduce((s,id)=>s+this.ratings.get(id)!,0)/event.players.length;
      const x=rawLogOdds(home,this.opponentRating(event.opponent,event.position),this.baseRate);
      const d=discipline(event.position);const [a,b]=coef[d],p=sigmoid(a+b*x);
      if(event.players.some(id=>this.ranks.get(id)!.estimated))this.estimatedRankUses++;
      const features=this.features(event);
      const independentP=independent?sigmoid(independent[0]+features.reduce((sum,f,i)=>sum+f*independent[i+1],0)):this.baseRate;
      return [{event,x,p,d,features,independentP}];
    });
    for(const row of frozen){
      const {event,x,p,d,features,independentP}=row;
      const y=event.outcome,delta=UPDATE_K*(y-sigmoid(x));
      for(const id of event.players)this.ratings.set(id,this.ratings.get(id)!+delta/event.players.length);
      const key=positionKey(event.opponent,event.position);
      const pos=this.positions.get(key)??{rating:DEFAULT_RATING,count:0};
      this.positions.set(key,{rating:pos.rating-delta,count:pos.count+1});
      this.schools.set(event.opponent,(this.schools.get(event.opponent)??DEFAULT_RATING)-delta/4);
      this.outcomes.wins+=y;this.outcomes.count++;
      this.calibrationSamples.push({x,y,d});this.independentSamples.push({features,y});
      for(const id of event.players)addStats(this.playerStats,id,y);
      addStats(this.schoolStats,event.opponent,y);addStats(this.positionStats,key,y);
      this.predictions.push({event,rawLogOdds:x,p,independentP});
    }
  }
  context(opponent: string, events: EventCode[]): PredictionContext {
    const school=rate(this.schoolStats.get(opponent),this.baseRate,10);
    return {version:REVISED_MODEL_VERSION,baseRate:this.baseRate,calibration:fitCalibration(this.calibrationSamples),
      independentCoefficients:fitIndependent(this.independentSamples),
      independentSchoolRate:school,
      independentPlayerRate:Object.fromEntries([...this.ranks.keys()].map(id=>[id,rate(this.playerStats.get(id),this.baseRate,6)])),
      independentPositionRate:Object.fromEntries(events.map(code=>[code,rate(this.positionStats.get(positionKey(opponent,code)),school,6)]))};
  }
  history(opponent: string, totalEvents: number) {
    const predictions=this.predictions.filter(p=>p.event.opponent===opponent);
    if(!predictions.length)return null;
    const n=predictions.length;
    return {actualWinsPerMeet:predictions.reduce((s,p)=>s+p.event.outcome,0)/n*totalEvents,
      projectedWinsPerMeet:predictions.reduce((s,p)=>s+p.p,0)/n*totalEvents,
      meetCount:new Set(predictions.map(p=>p.event.date)).size};
  }
}
const order=(code:EventCode)=>["BS","GS","BD","GD","XD"].indexOf(code.slice(0,2))*100+Number(code.slice(2));
export function replayRevised(rosters: RankEntry[], events: HistoricalEvent[], throughSeason?:number) {
  const state=new RevisedRatingState();
  const rosterBySeason=new Map<number,RankEntry[]>();
  for(const row of rosters){const rows=rosterBySeason.get(row.season)??[];rows.push(row);rosterBySeason.set(row.season,rows);}
  const byDate=new Map<string,HistoricalEvent[]>();
  for(const event of events){const list=byDate.get(event.date)??[];list.push(event);byDate.set(event.date,list);}
  const seasons=[...new Set([...rosterBySeason.keys(),...events.map(e=>Number(e.date.slice(0,4))),...(throughSeason?[throughSeason]:[])])].sort((a,b)=>a-b);
  const dates=[...byDate.keys()].sort();
  for(const season of seasons) {
    if(throughSeason!==undefined&&season>throughSeason)break;
    state.startSeason(season,rosterBySeason.get(season)??[]);
    for(const date of dates.filter(d=>Number(d.slice(0,4))===season)) {
      state.processDate(byDate.get(date)!.sort((a,b)=>a.opponent.localeCompare(b.opponent)||order(a.position)-order(b.position)));
    }
  }
  return state;
}
