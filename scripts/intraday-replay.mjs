// Run with node --import tsx scripts/intraday-replay.mjs. Direction checks only, no fills or P&L.
import {pathToFileURL} from 'node:url';
import {ETFS} from '../shared/catalog.ts';
import {FIVE_MINUTES} from '../shared/comparison.ts';
import {shanghaiMinute} from '../shared/chartTimeline.ts';
import {DEFAULT_RULES} from '../shared/indicators.ts';
import {withRelativeVolume} from '../shared/intradayContext.ts';
import {analyzeIntraday} from '../shared/tradeObservations.ts';
import {fetchText} from '../server/providers.ts';

export async function loadHistory(symbol){
 const url=`https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=${symbol}&scale=5&ma=no&datalen=1970`;
 const rows=JSON.parse(await fetchText(url));
 return rows.map(row=>({
  time:row.day.replace(' ','T')+'+08:00',open:Number(row.open),high:Number(row.high),
  low:Number(row.low),close:Number(row.close),volume:Number(row.volume),amount:null,
 }));
}

export function historicalWindows(histories){
 const symbols=Object.keys(histories);
 const series=new Map();
 const today=shanghaiMinute(new Date().toISOString()).slice(0,10);
 const dates=new Set();
 for(const symbol of symbols){
  const bars=withRelativeVolume(histories[symbol]);
  const indices=new Map();
  for(const [i,b] of bars.entries()){
   if(![b.open,b.close,b.high,b.low].every(v=>Number.isFinite(v)&&v>0)||!Number.isFinite(b.volume)||b.volume<0)
    throw new Error(`${symbol} ${b.time} 量价无效`);
   const stamp=shanghaiMinute(b.time);
   if(!stamp||indices.has(stamp)||i&&Date.parse(b.time)<=Date.parse(bars[i-1].time))
    throw new Error(`${symbol} ${b.time} 时间无效或重复`);
   indices.set(stamp,i);
   if(stamp.slice(0,10)<today)dates.add(stamp.slice(0,10));
  }
  series.set(symbol,{bars,indices});
 }
 const slots=FIVE_MINUTES.map(m=>`${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`);
 const sessions=[...dates].sort().filter(day=>symbols.every(s=>{
  const {indices}=series.get(s);
  const start=indices.get(day+' '+slots[0]);
  return start>=179&&slots.every((t,j)=>indices.get(day+' '+t)===start+j);
 })).slice(-36);
 if(!sessions.length)throw new Error('没有可共同回放的完整交易日');
 function* windows(days=sessions){
 for(const day of days){
  for(const [slot,time] of slots.entries()){
   // Every decision receives a rolling 180-bar prefix ending at the time under test.
   const technicals={};
   for(const symbol of symbols){
    const {bars,indices}=series.get(symbol);
    const i=indices.get(day+' '+time);
    technicals[symbol]={symbol,period:'m5',indicatorTime:bars[i].time,bars:bars.slice(i-179,i+1)};
   }
   yield {day,slot,time,technicals};
  }
 }
 }
 return {series,sessions,windows,slots};
}

export function replay(histories,analyze=(...args)=>analyzeIntraday(...args,'baseline')){
 const {series,sessions,windows,slots}=historicalWindows(histories);
 const counts={entry:0,exit:0,rebound:0,cooling:0};
 const events=[];
 for(const {day,slot,time,technicals} of windows()){
   for(const symbol of Object.keys(technicals)){
    const {bars,indicatorTime}=technicals[symbol];
    const now=Date.parse(indicatorTime)+3000;
    const point=analyze(bars,DEFAULT_RULES,now,indicatorTime,{symbol,technicals}).observations.at(-1);
    if(!point||point.time!==indicatorTime)continue;
    counts[point.kind]++;
    if(!['entry','exit'].includes(point.kind)||slot+6>=slots.length)continue;
    const history=series.get(symbol),i=history.indices.get(day+' '+time);
    const change=(history.bars[i+6].close/history.bars[i+1].open-1)*100;
    events.push({symbol,day,kind:point.kind,change});
   }
 }
 const summary=['entry','exit'].map(kind=>{
  const group=events.filter(e=>e.kind===kind);
  const aligned=group.filter(e=>kind==='entry'?e.change>0:e.change<0);
  return {kind,total:counts[kind],eligible:group.length,dates:new Set(group.map(e=>e.day)).size,
   aligned:aligned.length,flat:group.filter(e=>e.change===0).length,
   meanPriceChangePct:group.length?(group.reduce((sum,e)=>sum+e.change,0)/group.length).toFixed(3):null};
 });
 return {from:sessions[0],to:sessions.at(-1),days:sessions.length,counts,summary};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const histories={};
 for(const {symbol} of ETFS)histories[symbol]=await loadHistory(symbol);
 const result=replay(histories);
 console.log(`新浪 5 分钟线 · ${result.from} 至 ${result.to} · ${result.days} 个完整交易日 · 下一根开盘至第六根收盘，限当日`);
 console.table(result.summary);
 console.log('仅统计方向，未扣成本，同类 ETF 样本相关。');
}
