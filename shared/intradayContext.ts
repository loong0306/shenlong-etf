import type {FocusMetrics} from './focusStrategy.ts';
import {findEtf} from './catalog.ts';
import {shanghaiMinute} from './chartTimeline.ts';
import {FIVE_MINUTES} from './comparison.ts';
import {closedBars} from './indicators.ts';
import type {Bar,ChartData} from './types.ts';

export type IntradayMarket = {
 symbol:string;
 technicals:Record<string,Pick<ChartData,'symbol'|'period'|'indicatorTime'|'bars'|'reference'>>;
};
export type MarketBias = 'strong'|'weak'|'mixed'|'unknown';
export interface IntradayReading {
 focus?:FocusMetrics;
 time:string;
 slot:number;
 close:number;
 vwap:number|null;
 atr:number|null;
 relativeVolume:number|null;
 bias:MarketBias;
 rising:number;
 falling:number;
 available:number;
 peers:string[];
}

// Keep the displayed 180 bars and Wilder seed unchanged. Older bars supply volume only.
export function withRelativeVolume(bars:Bar[]):Bar[] {
 const days=new Map<string,Map<string,number>>();
 return bars.map(bar=>{
  const stamp=shanghaiMinute(bar.time),day=stamp.slice(0,10),slot=stamp.slice(-5);
  if(!days.has(day)){
   days.set(day,new Map());
   if(days.size>4)days.delete(days.keys().next().value!);
  }
  days.get(day)!.set(slot,bar.volume);
  const prior=[...days.values()].slice(0,-1).map(slots=>slots.get(slot)??NaN);
  const valid=prior.length===3&&prior.every(v=>Number.isFinite(v)&&v>0)&&Number.isFinite(bar.volume)&&bar.volume>=0;
  return {...bar,relativeVolume:valid?bar.volume/prior.sort((a,b)=>a-b)[1]:null};
 });
}

// One representative per index family, excluding the selected family. A cross-border
// quote is compared with its onshore peer, never with today's live Hong Kong snapshot.
export function marketPeers(symbol:string):string[] {
 const category=findEtf(symbol)?.category;
 if(category==='恒生科技')return ['sh513010','sh513130'].filter(s=>s!==symbol);
 if(!category)return [];
 return ['sh510300','sh510050','sh510500','sz159915'].filter(s=>findEtf(s)?.category!==category);
}

function sessionReadings(bars:Bar[]){
 let day='',weighted=0,volume=0,complete=false,previousSlot=-1;
 const ranges:number[]=[];
 return bars.map((bar,i)=>{
  const stamp=shanghaiMinute(bar.time),date=stamp.slice(0,10);
  const minute=Number(stamp.slice(11,13))*60+Number(stamp.slice(14,16));
  const slot=FIVE_MINUTES.indexOf(minute);
  const newDay=day!==date;
  if(newDay){
   day=date;
   volume=weighted=0;
   complete=slot===0;
  }else if(slot<=0||slot!==previousSlot+1)complete=false;
  previousSlot=slot;
  const typical=(bar.high+bar.low+bar.close)/3;
  if(!Number.isFinite(typical)||typical<=0||!Number.isFinite(bar.volume)||bar.volume<0)complete=false;
  weighted+=typical*bar.volume;
  volume+=bar.volume;
  const vwap=complete&&bar.volume>0?weighted/volume:null;
  const anchor=complete?(slot>=3?bars[i-3].close:bars[i-slot].open):null;
  const direction=vwap===null||anchor===null?null:
   bar.close>vwap+1e-9&&bar.close>anchor?1:bar.close<vwap-1e-9&&bar.close<anchor?-1:0;

  // Use the preceding 14 ranges so that a break cannot inflate its own buffer.
  const atr=ranges.length===14?ranges.reduce((sum,r)=>sum+r,0)/14:null;
  const previous=newDay?bar.open:bars[i-1].close;
  ranges.push(Math.max(bar.high,previous)-Math.min(bar.low,previous));
  if(ranges.length>14)ranges.shift();
  return {time:bar.time,slot,close:bar.close,vwap,atr,direction,relativeVolume:bar.relativeVolume??null};
 });
}

export function intradayReadings(bars:Bar[],market:IntradayMarket|undefined,now:number):IntradayReading[] {
 const peers=market?marketPeers(market.symbol):[];
 const references=peers.map(symbol=>{
  const source=market?.technicals[symbol];
  const cutoff=Date.parse(source?.indicatorTime??'');
  if(source?.symbol!==symbol||source.period!=='m5'||!Number.isFinite(cutoff))return new Map<number,number|null>();
  const completed=closedBars(source.bars,'m5',now).filter(b=>Date.parse(b.time)<=cutoff);
  return new Map(sessionReadings(completed).map(r=>[Date.parse(r.time),r.direction]));
 });
 return sessionReadings(bars).map(({direction,...reading})=>{
  const stamp=Date.parse(reading.time);
  const votes=references.map(series=>series.get(stamp)).filter(v=>v!=null);
  const rising=votes.filter(v=>v===1).length,falling=votes.filter(v=>v===-1).length;
  const bias=!peers.length||votes.length!==peers.length?'unknown':
   rising>votes.length/2?'strong':falling>votes.length/2?'weak':'mixed';
  return {...reading,bias,rising,falling,available:votes.length,peers};
 });
}
