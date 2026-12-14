import {shanghaiMinute} from './chartTimeline.ts';
import {isFresh} from './indicators.ts';
import type {IntradayReading} from './intradayContext.ts';
import type {Bar,Quote,StrategyReference,ExecutionSnapshot} from './types.ts';

export const profiles={
 sh510300:'沪深300 · 均价回踩',
 sz159915:'创业板 · 相对强度',
 sh513130:'恒生科技 · 跨市联动',
};
export type FocusSymbol=keyof typeof profiles;
export function isFocus(symbol:string):symbol is FocusSymbol {
 return Object.hasOwn(profiles,symbol);
}

export interface FocusMetrics {
 symbol:FocusSymbol;
 fast:number;
 slow:number;
 adx:number|null;
 positive:boolean;
 benchmark:number|null;
 relative:number|null;
 daily:'up'|'down'|'mixed'|null;
}
export const ETF_TICK=0.001;
const epsilon=1e-9;

// EMA seeded with its first SMA. Wilder DM and TR start at bar 14, ADX at bar 27.
export function trendSeries(bars:Bar[]){
 let fast=0,slow=0,plus=0,minus=0,range=0,smooth=0;
 const n=14;
 return bars.map((bar,i)=>{
  fast=i<8?fast+bar.close/8:fast+(bar.close-fast)*2/9;
  slow=i<21?slow+bar.close/21:slow+(bar.close-slow)*2/22;
  const prior=bars[i-1];
  if(prior){
   const up=bar.high-prior.high,down=prior.low-bar.low;
   const weight=i<=n?1:(n-1)/n;
   plus=plus*weight+(up>down&&up>0?up:0);
   minus=minus*weight+(down>up&&down>0?down:0);
   range=range*weight+Math.max(bar.high,prior.close)-Math.min(bar.low,prior.close);
   if(i>=n){
    const dx=range>0&&plus+minus>0?100*Math.abs(plus-minus)/(plus+minus):0;
    smooth=i<2*n?smooth+dx/n:smooth+(dx-smooth)/n;
   }
  }
  return {fast:i>=7?fast:NaN,slow:i>=20?slow:NaN,adx:i>=2*n-1?smooth:null,positive:plus>minus};
 });
}

function dailyDirection(reference:StrategyReference|undefined,date:string,previousDate:string):FocusMetrics['daily']{
 const history=reference?.daily.filter(d=>d.time<date).slice(-20);
 if(!history||history.length!==20||history[19].time!==previousDate||history.some((b,i)=>!(b.close>0)||i>0&&b.time<=history[i-1].time))return null;
 const average=(n:number)=>history.slice(-n).reduce((sum,b)=>sum+b.close,0)/n;
 const last=history[19].close,ma5=average(5),ma20=average(20);
 return last<ma20&&ma5<ma20?'down':last>=ma20&&ma5>=ma20?'up':'mixed';
}

export function focusSeries(symbol:FocusSymbol,bars:Bar[],readings:IntradayReading[],ref?:StrategyReference):FocusMetrics[]{
 const reference=ref?.index===(symbol==='sh513130'?'HSTECH':'sh000300')?ref:undefined;
 const index=new Map(reference?.points.filter(p=>Number.isFinite(p.close)&&p.close>0).map(p=>[Date.parse(p.time),p.close]));
 const trends=trendSeries(bars);
 let lastDate='',daily:FocusMetrics['daily']=null;
 return bars.map((bar,i)=>{
  const date=shanghaiMinute(bar.time).slice(0,10);
  if(date!==lastDate){
   if(symbol!=='sh513130')daily=dailyDirection(reference,date,lastDate);
   lastDate=date;
  }
  const {slot,vwap}=readings[i];
  // Hong Kong trades through 12:00. Don't compare its afternoon with an A-share 11:30 anchor.
  const aligned=vwap!==null&&slot>=3&&!(symbol==='sh513130'&&slot>=24&&slot<27);
  const first=aligned?index.get(Date.parse(bars[i-3].time)):undefined;
  const end=index.get(Date.parse(bar.time));
  const benchmark=first&&end&&[1,2].every(k=>index.has(Date.parse(bars[i-k].time)))?(end/first-1)*100:null;
  const relative=benchmark===null?null:(bar.close/bars[i-3].close-1)*100-benchmark;
  return {symbol,...trends[i],daily,benchmark,relative};
 });
}

export function buyRestriction(f:FocusMetrics,r:IntradayReading):string|null {
 if(r.slot>=47||f.symbol==='sh513130'&&r.slot>=42)return '已过当日新增买点时段';
 if(f.symbol==='sh513130'&&r.slot>=23&&r.slot<27)return '跨市午休，等待 13:20 同步确认';
 if(f.benchmark===null)return f.symbol==='sh513130'?'恒生科技指数未同步或交易时段不齐':'沪深300指数未同步或不足 15 分钟';
 if(f.symbol!=='sh513130'){
  if(!f.daily)return '缺少前一交易日的 MA5 / MA20';
  if(f.daily==='down')return '前收及 MA5 均在 MA20 下方';
 }
 if(f.symbol==='sh510300'){
  if(f.benchmark<0)return '沪深300近 15 分钟仍下跌';
 }else if(f.symbol==='sz159915'){
  if(f.relative===null||f.relative<=0)return '近 15 分钟未跑赢沪深300';
  if(f.relative+f.benchmark<=0)return '创业板近 15 分钟未上涨';
 }else{
  if(f.benchmark<=0)return '恒生科技指数近 15 分钟未上涨';
  if(r.bias!=='strong')return '恒科同类 ETF 暂未同步走强';
 }
 if(f.adx!==null&&f.adx>=25&&!f.positive)return 'ADX 显示空方趋势仍强';
 return null;
}

export function continuation(bars:Bar[],readings:IntradayReading[],i:number,f:FocusMetrics):'trend'|'pullback'|null {
 const r=readings[i],prev=readings[i-1],bar=bars[i],last=bars[i-1];
 if(r.slot<4||r.vwap===null||prev.vwap===null||!r.atr||r.bias==='weak'||r.bias==='unknown'||
    !r.relativeVolume||bar.close<=r.vwap+epsilon||bar.close<=last.close||buyRestriction(f,r))return null;
 const rising=f.fast>f.slow&&f.positive;
 const near=bar.close-r.vwap<=1.5*r.atr;
 const touch=last.low<=prev.vwap+0.25*r.atr&&last.close>=prev.vwap-0.5*r.atr;
 const rebound=last.close<=bars[i-2].close&&bar.close+epsilon>=last.high&&bar.volume>last.volume;
 if(f.symbol==='sh510300'){
  return touch&&near&&rebound&&bars[i-2].close>(readings[i-2].vwap??Infinity)&&r.vwap>=prev.vwap&&
   r.relativeVolume>=1&&last.volume<bars[i-2].volume?'pullback':null;
 }
 if(!rising||f.adx===null||f.adx<20||bar.close-f.fast>2*r.atr)return null;
 if(r.slot>=6&&r.relativeVolume>=1.2&&bar.close>Math.max(...bars.slice(i-6,i).map(b=>b.high)))return 'trend';
 const emaTouch=last.low<=f.fast+0.25*r.atr&&last.close>=f.slow;
 return (touch||emaTouch)&&rebound&&bar.close>f.fast&&r.relativeVolume>=1?'pullback':null;
}

// Require corroboration for ordinary moves. An unusually deep, sustained break
// can still warn when the index is delayed or the ETF diverges from its peers.
export function downside(bars:Bar[],readings:IntradayReading[],i:number,f:FocusMetrics):string|null {
 const r=readings[i],prev=readings[i-1],bar=bars[i];
 if(r.slot<3||!r.atr||r.vwap===null||prev.vwap===null||prev.close>=prev.vwap||
    bar.close>=Math.min(...bars.slice(i-3,i).map(b=>b.close)))return null;
 const high=Math.max(...bars.slice(i-r.slot,i).map(b=>b.high));
 const hk=f.symbol==='sh513130',growth=f.symbol==='sz159915';
 // Quiet stretches can compress five-minute ATR down to a few ticks.
 const floor=hk?2*ETF_TICK:r.vwap*(growth?0.005:0.0025);
 const loss=Math.max(floor,r.atr*(growth?1.5:1.25));
 const trailing=high-Math.max(hk?3*ETF_TICK:0,r.atr*(growth?3:2.5));
 if(bar.close>r.vwap-loss+epsilon||bar.close>trailing+epsilon||bar.close>=f.fast)return null;
 const weak=f.benchmark!==null&&f.benchmark<0&&r.bias==='weak'&&(!growth||(f.relative??0)<0);
 const deep=bar.close<=r.vwap-2*loss&&prev.close<=prev.vwap-loss&&bar.close<f.slow;
 const volume=(r.relativeVolume??0)>=1.2;
 if(!deep&&!(weak&&volume))return null;
 const detail=deep?'持续偏离均价且跌破 EMA21':'指数与参照同步走弱，量比至少 1.2';
 return `${detail}，连续两根低于 VWAP，创近 15 分钟收盘新低，触及风险线 ${trailing.toFixed(4)}`;
}

export interface TrackedEntry {time:string; price:number; peak:number; atr:number; overnight:boolean}
export function protectionLine(symbol:FocusSymbol,position:TrackedEntry){
 const atr=position.atr;
 return position.peak-(symbol==='sh513130'?Math.max(2*ETF_TICK,1.5*atr):atr*(symbol==='sz159915'?2.5:2));
}
export function protectiveExit(f:FocusMetrics,r:IntradayReading,position:TrackedEntry):string|null {
 const hk=f.symbol==='sh513130';
 if(hk&&r.slot>=45)return '14:50 尾盘，结束日内跟踪';
 const atr=position.atr;
 if(hk&&r.close-position.price+epsilon>=Math.max(3*ETF_TICK,3*atr))return '达到日内止盈线（3 倍入场 ATR，至少 3 档）';
 const stop=protectionLine(f.symbol,position);
 if(r.close<=stop+epsilon&&(hk||r.vwap!==null&&(r.close<r.vwap||r.close<=position.price-(position.peak-stop)+epsilon)))
  return `收盘回落至跟踪保护线 ${stop.toFixed(4)} 以下`;
 return null;
}

export const CHECK_WINDOW=120_000;
export const PREMIUM_LIMIT=0.5;
export const excessivePremium=(percent:number)=>percent>PREMIUM_LIMIT+epsilon;
export type Book=Pick<Quote,'symbol'|'time'|'price'|'iopv'|'asks'|'bids'>;
export function executionCheck(quote:Book|undefined,now:number){
 if(quote?.symbol!=='sh513130'||!isFresh(quote.time,now))return {blocked:true,text:'盘口已过期或缺失，暂停确认'};
 const bid=quote.bids[0],ask=quote.asks[0];
 const spread=ask?.volume>0&&bid?.volume>0&&bid.price>0&&ask.price>bid.price&&Number.isFinite(ask.price)
  ?(ask.price-bid.price)/ETF_TICK:null;
 const nav=quote.iopv;
 const premium=nav&&nav>0&&Number.isFinite(nav)&&Number.isFinite(quote.price)?(quote.price/nav-1)*100:null;
 const blocked=spread===null||Math.abs(spread-1)>epsilon||premium===null||excessivePremium(Math.abs(premium))||
  !nav||excessivePremium(Math.abs(ask.price/nav-1)*100);
 const text=[`IOPV ${nav?.toFixed(4)??'—'}`,`折溢价 ${premium===null?'—':premium.toFixed(2)+'%'}`,
  `卖一 ${ask?.price.toFixed(3)??'—'}`,`价差 ${spread===null?'—':Math.round(spread)+' 档（'+((ask.price-bid.price)/ask.price*100).toFixed(2)+'%）'}`].join(' · ');
 return {blocked,text};
}

// Capture only the first post-close quote for this bar. Later prices must not
// qualify historical entries, even when a browser reopens the chart.
export function captureExecution(time:string,quote:Book|undefined,now:number):ExecutionSnapshot|undefined {
 const end=Date.parse(time),stamp=Date.parse(quote?.time??'');
 if(quote?.symbol!=='sh513130'||!Number.isFinite(end)||!Number.isFinite(stamp)||
    stamp<end||stamp>now||now<=end+2000||now-end>CHECK_WINDOW)return;
 const bid=quote.bids[0],ask=quote.asks[0];
 const bidPremium=quote.iopv&&quote.iopv>0&&bid?.volume>0&&ask?.volume>0&&bid.price>0&&ask.price>bid.price
  ?(bid.price/quote.iopv-1)*100:undefined;
 return {quoteTime:quote.time,checkedAt:now,ask:ask?.price??null,bidPremium,...executionCheck(quote,now)};
}

export function matchingExecution(bar:Bar,now:number){
 const snapshot=bar.execution,end=Date.parse(bar.time);
 if(snapshot&&snapshot.checkedAt<=now&&snapshot.checkedAt>end+2000&&snapshot.checkedAt-end<=CHECK_WINDOW&&
    Date.parse(snapshot.quoteTime)>=end&&Date.parse(snapshot.quoteTime)<=snapshot.checkedAt)return snapshot;
}
