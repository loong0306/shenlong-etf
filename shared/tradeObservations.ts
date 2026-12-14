import {bollinger,closedBars,rsi,rsiAlertKind} from './indicators.ts';
import {shanghaiMinute} from './chartTimeline.ts';
import {FIVE_MINUTES} from './comparison.ts';
import {intradayReadings,type IntradayMarket,type IntradayReading} from './intradayContext.ts';
import {buyRestriction,continuation,downside,ETF_TICK,excessivePremium,focusSeries,isFocus,matchingExecution,protectiveExit,type TrackedEntry} from './focusStrategy.ts';
import type {Bar,Rules} from './types.ts';

export const CONFIRM_BARS=6;
export interface TradeObservation {
 kind:'entry'|'rebound'|'cooling'|'exit'|'risk'|'candidate';setup?:'trend'|'pullback'|'dip';time:string;price:number;rsi:number;previousRsi:number;reason:string;
 reading:IntradayReading;
}
export interface IntradayAlert {
 kind:'oversold'|'overbought';time:string;price:number;rsi:number;continued:boolean;
}
export interface IntradayResult {
 observations:TradeObservation[];
 risks:TradeObservation[];
 alerts:IntradayAlert[];
 current?:IntradayReading;
 position?:TrackedEntry;
 riskActive?:boolean;
 waiting?:string;
}

export function tradeObservations(bars:Bar[],rules:Rules,now=Date.now(),confirmedThrough?:string|null,market?:IntradayMarket):TradeObservation[] {
 return analyzeIntraday(bars,rules,now,confirmedThrough,market).observations;
}

function entryBlocker(reading:IntradayReading,bar:Bar,prior:Bar,prices:number[],delayed:boolean):string|null {
 const {vwap,bias,relativeVolume,peers}=reading;
 if(vwap===null)return '当日量价数据不完整';
 if(reading.focus){
  if(!reading.atr)return '波动样本不足';
  const blocked=buyRestriction(reading.focus,reading);
  if(blocked)return blocked;
 }
 if(bias==='unknown'&&peers.length)return '同一时点的参照行情不全';
 if(bias==='weak')return '参照走势仍偏弱';
 const middle=bollinger(prices)?.middle,previousMiddle=bollinger(prices.slice(-21,-1))?.middle;
 if(middle!==undefined&&previousMiddle!==undefined&&bar.close<middle&&middle<previousMiddle)
  return `仍低于下行的 5 分钟 BOLL 中轨 ${middle.toFixed(3)}`;
 if(bar.close<=vwap+1e-9)return `尚未站上估算 VWAP ${vwap.toFixed(4)}`;
 if(bar.close<=prior.close)return '本根收盘未上涨';
 if(delayed&&reading.atr!==null&&bar.close-vwap>reading.atr+1e-9)return '距 VWAP 超过 1 倍 ATR，等回踩';
 if(relativeVolume!==null&&relativeVolume<1)return '同时段量比低于 1';
 if(relativeVolume===null&&bar.close<=prior.high)return '缺少同时段量比，等收盘突破上一根高点';
 return null;
}

export function analyzeIntraday(bars:Bar[],rules:Pick<Rules,'oversold'|'overbought'>,now=Date.now(),confirmedThrough?:string|null,market?:IntradayMarket,variant:'profile'|'baseline'|'research'='profile'):IntradayResult {
 const points:TradeObservation[]=[],alerts:IntradayAlert[]=[];
 const result:IntradayResult={observations:points,alerts,risks:[]};
 if(!Number.isFinite(rules.oversold)||!Number.isFinite(rules.overbought)||rules.oversold<1||rules.overbought>99||rules.oversold>=rules.overbought)return result;
 // A cached forming candle must never become confirmed by wall-clock passage.
 const cutoff=confirmedThrough===undefined?Infinity:Date.parse(confirmedThrough??'');
 if(Number.isNaN(cutoff))return result;
 const completed=closedBars(bars,'m5',now).filter(bar=>Date.parse(bar.time)<=cutoff);
 const readings=intradayReadings(completed,market,now);
 if(variant!=='baseline'&&market&&isFocus(market.symbol)){
  const metrics=focusSeries(market.symbol,completed,readings,market.technicals[market.symbol]?.reference);
  for(const [i,reading] of readings.entries())reading.focus=metrics[i];
 }
 const prices:number[]=[];
 let tracked:TrackedEntry|undefined;
 let riskActive=false,lastRisk=-Infinity;
 let previousRsi:number|null=null;
 const state:{holding:boolean|null}={holding:null};
 let latestPullback:Bar|undefined,pendingSupport:Bar|undefined;
 let recovery:number|undefined;
 let sessionStart=0;
 for(const [index,bar] of completed.entries()){
  prices.push(bar.close);
  const value=rsi(prices),previous=completed[index-1],reading=readings[index];
  const newSession=previous&&shanghaiMinute(previous.time).slice(0,10)!==shanghaiMinute(bar.time).slice(0,10);
  const gap=previous&&!newSession&&reading.slot!==readings[index-1].slot+1;
  const traded=reading.slot>=0&&Number.isFinite(bar.volume)&&bar.volume>0;
  const remainingToday=FIVE_MINUTES.length-1-reading.slot;
  result.waiting=undefined;
  if(newSession||gap||!traded){
   // Carry exactly one complete overnight interval for T+1 funds. Never
   // infer the peak or the sellable position across gaps in the local bars.
   sessionStart=traded?index:index+1;
   if(newSession&&tracked&&!tracked.overnight&&reading.focus&&reading.focus.symbol!=='sh513130'&&
      readings[index-1].slot===47&&reading.slot===0&&traded){
    tracked.overnight=true;
   }else{
    tracked=undefined;
    if(reading.focus)state.holding=null;
   }
   if(newSession){
    state.holding=tracked?true:null;
    riskActive=false;
    lastRisk=-Infinity;
   }
   latestPullback=pendingSupport=undefined;
   recovery=undefined;
  }
  const kind=rsiAlertKind(value,rules);
  if(kind&&value!==null){
   const continued=rsiAlertKind(previousRsi,rules)===kind;
   if(!continued||newSession)alerts.push({kind,time:bar.time,price:bar.close,rsi:value,continued});
  }
  if(traded&&value!==null&&previousRsi!==null&&previous){
   const point={time:bar.time,price:bar.close,rsi:value,previousRsi,reading};
   const recovered=previousRsi<rules.oversold&&value>=rules.oversold&&bar.close>previous.close;
   const cooling=previousRsi>rules.overbought&&value<=rules.overbought;
   if(value>rules.overbought)pendingSupport=undefined;
   if(kind||(recovery!==undefined&&index-recovery>CONFIRM_BARS))recovery=undefined;
   if(recovered&&!kind&&state.holding!==true)recovery=index;

   const focus=reading.focus;
   const hk=focus?.symbol==='sh513130';
   const snapshot=hk&&variant==='profile'?matchingExecution(bar,now):undefined;
   const locked=tracked&&!hk&&!tracked.overnight;
   const warn=(reason:string)=>{
    if(riskActive)return;
    result.risks.push({...point,kind:'risk',reason:reason+(locked?'。T+1 当日新增份额暂不可卖':'')});
    riskActive=true;
    lastRisk=index;
   };
   const open=(reason:string,setup?:TradeObservation['setup'])=>{
    recovery=undefined;
    let price=bar.close;
    if(hk&&variant!=='research'){
     if(!snapshot||snapshot.blocked!==false||!snapshot.ask){
      const why=snapshot?'折溢价或价差未通过核验 · '+snapshot.text:'未取得该时点有效盘口与 IOPV';
      points.push({...point,kind:'candidate',setup,reason:reason+'，'+why+'，未确认开仓'});
      result.waiting=why;
      return;
     }
     price=snapshot.ask;
     reason+='，'+shanghaiMinute(snapshot.quoteTime).slice(-5)+' 盘口核验通过 · '+snapshot.text;
    }
    if(focus&&(setup==='dip'||setup==='pullback'))reason='低吸观察，'+reason;
    if(focus&&!hk)reason+='，T+1 当日新增份额暂不可卖';
    points.push({...point,kind:'entry',setup,reason});
    if(focus&&reading.atr)tracked={time:bar.time,price,peak:price,atr:reading.atr,overnight:false};
    state.holding=true;
    pendingSupport=undefined;
   };
   const close=(reason:string)=>{
    pendingSupport=recovery=undefined;
    if(locked){warn(reason);return;}
    points.push({...point,kind:'exit',reason:focus&&!hk?(tracked?'隔夜参考仓，':'仅适用于可卖底仓，')+reason:reason});
    state.holding=false;
    tracked=undefined;
   };
   if(focus){
    if(riskActive&&index-lastRisk>=6&&readings.slice(index-1,index+1).every(r=>r.vwap!==null&&r.close>r.vwap))riskActive=false;
    const warning=!riskActive&&downside(completed,readings,index,focus);
    if(warning)warn(warning);
   }
   const premium=snapshot?.bidPremium;
   const elevated=tracked&&premium!==undefined&&excessivePremium(premium);
   const persistent=elevated&&reading.slot!==24&&excessivePremium(matchingExecution(previous,now)?.bidPremium??0);
   const protection=persistent?'连续两根买一溢价超过 0.5%，留意溢价回落':
    focus&&tracked?protectiveExit(focus,reading,tracked):null;
   if(!protection&&tracked&&premium!==undefined&&excessivePremium(Math.abs(premium)))
    warn(`买一相对 IOPV 偏离 ${premium.toFixed(2)}%，留意折溢价风险`);
   if(tracked)tracked.peak=Math.max(tracked.peak,bar.close);
   const allowBreakout=focus?.symbol==='sz159915'&&kind==='overbought';
   const setup=focus&&!riskActive&&(!kind||allowBreakout)&&!cooling&&state.holding!==true?
    continuation(completed,readings,index,focus):null;
   if(protection){
    close(protection);
   }else if(pendingSupport&&bar.close<pendingSupport.low){
    recovery=undefined;
    const low=pendingSupport.low;
    const multiplier=reading.bias==='strong'?0.5:0.25;
    const buffer=Math.max(hk?2*ETF_TICK:0,(reading.atr??0)*multiplier);
    const twice=previous.close<low;
    const benchmarkFirm=focus?.benchmark!=null&&focus.benchmark>0&&
     (focus.symbol!=='sz159915'||(focus.relative??0)>0);
    const decisive=!benchmarkFirm&&((!hk&&reading.bias==='weak')||low-bar.close+1e-9>=buffer);
    if(twice||decisive){
     const basis=twice?'连续两根收在支撑下方':hk?'跌破幅度达到波动门槛且至少两档':reading.bias==='weak'?'参照走势偏弱':`跌破幅度达到 ${multiplier} 倍 ATR（${buffer.toFixed(4)}）`;
     close(`5 分钟收盘跌破 ${shanghaiMinute(pendingSupport.time)} 的回踩低点 ${low.toFixed(3)}，${basis}`);
    }else result.waiting=benchmarkFirm?'指数仍强，等待第二根收盘确认':`初次跌破 ${low.toFixed(3)}，幅度不足 ${buffer.toFixed(4)}，等下一根收盘确认`;
   }else if(cooling){
    const supportReason=latestPullback
     ?`，参考回踩低点 ${latestPullback.low.toFixed(3)}（${shanghaiMinute(latestPullback.time)}）`
     :'，暂无当日已确认的回踩低点';
    points.push({...point,kind:'cooling',reason:`RSI 从超买区回落至 ${rules.overbought} 及以下${supportReason}`});
    if(state.holding!==false)pendingSupport=latestPullback;
    recovery=undefined;
   }else if(setup&&focus&&(!kind||setup==='trend')){
    const reason=setup==='trend'?'放量突破前 6 根高点，EMA8 高于 EMA21，ADX 与方向指标确认':
     focus.symbol==='sh510300'?'前期守在均价上方，缩量回踩 VWAP 后放量收复前高':'回踩均线后放量收复前高，短期趋势向上';
    open(reason,setup);
   }else if(recovery!==undefined){
    const blocker=riskActive?'风险尚未解除':entryBlocker(reading,bar,previous,prices,!recovered);
    const start=shanghaiMinute(completed[recovery].time).slice(-5);
    const reason=`${start} RSI 从超卖区回升至 ${rules.oversold} 及以上`;
    if(blocker){
     if(recovered)points.push({...point,kind:'rebound',reason:`${reason}，${blocker}`});
     const remaining=Math.min(remainingToday,CONFIRM_BARS-(index-recovery));
     if(remaining>0)result.waiting=`${blocker}，还可观察 ${remaining} 根`;
     else recovery=undefined;
    }else{
     const volumeReason=reading.relativeVolume===null?'量比缺失，收盘突破前一根高点':'同时段量比达标';
     open(`${reason}，${recovered?'':'随后'}收盘上涨并站上估算 VWAP ${reading.vwap!.toFixed(4)}，${volumeReason}`,focus?'dip':undefined);
    }
   }
   if(!result.waiting&&pendingSupport)result.waiting=`关注当日回踩低点 ${pendingSupport.low.toFixed(3)}，等待后续收盘确认`;
   if(riskActive)result.waiting='短线风险尚未解除，暂停新增买点';
   if(remainingToday===0){
    result.waiting=tracked?.overnight?'隔夜参考仓已到观察期末':undefined;
    if(tracked?.overnight||hk)tracked=undefined;
   }
  }
  // Only a completed right-hand candle can confirm a pivot for a later signal.
  if(latestPullback&&bar.close<latestPullback.low)latestPullback=undefined;
  const left=completed[index-2];
  if(index>=sessionStart+2&&previous.low<=left.low&&previous.low<bar.low)latestPullback=previous;
  previousRsi=value;
 }
 if(readings.length)result.current=readings.at(-1);
 result.position=tracked;
 result.riskActive=riskActive;
 return result;
}
