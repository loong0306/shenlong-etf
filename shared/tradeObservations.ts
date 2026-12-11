import {bollinger,closedBars,rsi,rsiAlertKind} from './indicators.ts';
import {shanghaiMinute} from './chartTimeline.ts';
import type {Bar,Rules,Signal} from './types.ts';

export interface TradeObservation {
 kind:'entry'|'rebound'|'cooling'|'exit';time:string;price:number;rsi:number;previousRsi:number;reason:string;
}
export interface IntradayAlert {
 kind:Signal['kind'];time:string;price:number;rsi:number;continued:boolean;
}

export function tradeObservations(bars:Bar[],rules:Rules,now=Date.now(),confirmedThrough?:string|null):TradeObservation[] {
 return analyzeIntraday(bars,rules,now,confirmedThrough).observations;
}

// Entry and exit change the position state. Rebounds and cooling are observations.
// The initial position is unknown, so a confirmed reduction can precede the first entry.
// These are chart observations; the notification enabled flag does not hide history.
export function analyzeIntraday(bars:Bar[],rules:Pick<Rules,'oversold'|'overbought'>,now=Date.now(),confirmedThrough?:string|null) {
 const points:TradeObservation[]=[],alerts:IntradayAlert[]=[];
 const result={observations:points,alerts};
 if(!Number.isFinite(rules.oversold)||!Number.isFinite(rules.overbought)||rules.oversold<1||rules.overbought>99||rules.oversold>=rules.overbought)return result;
 // A cached forming candle must never become confirmed by wall-clock passage.
 const cutoff=confirmedThrough===undefined?Infinity:Date.parse(confirmedThrough??'');
 if(Number.isNaN(cutoff))return result;
 const completed=closedBars(bars,'m5',now).filter(bar=>Date.parse(bar.time)<=cutoff);
 const prices:number[]=[];
 let previousRsi:number|null=null,holding:boolean|null=null;
 let latestPullback:Bar|undefined;
 let pendingSupport:Bar|undefined;
 for(const [index,bar] of completed.entries()){
  prices.push(bar.close);
  const value=rsi(prices),previous=completed[index-1];
  const kind=rsiAlertKind(value,rules);
  if(kind&&value!==null){
   const continued=rsiAlertKind(previousRsi,rules)===kind;
   const newSession=previous&&shanghaiMinute(previous.time).slice(0,10)!==shanghaiMinute(bar.time).slice(0,10);
   if(!continued||newSession)alerts.push({kind,time:bar.time,price:bar.close,rsi:value,continued});
  }
  if(value!==null&&previousRsi!==null&&previous){
   const point={time:bar.time,price:bar.close,rsi:value,previousRsi};
   const entry=previousRsi<rules.oversold&&value>=rules.oversold&&bar.close>previous.close;
   const cooling=previousRsi>rules.overbought&&value<=rules.overbought;
   if(value>rules.overbought)pendingSupport=undefined;

   if(pendingSupport&&bar.close<pendingSupport.low){
    points.push({...point,kind:'exit',reason:`5 分钟收盘跌破 ${shanghaiMinute(pendingSupport.time)} 的回踩低点 ${pendingSupport.low.toFixed(3)}`});
    holding=false;
    pendingSupport=undefined;
   }else if(cooling){
    const supportReason=latestPullback
     ?`，参考回踩低点 ${latestPullback.low.toFixed(3)}（${shanghaiMinute(latestPullback.time)}）`
     :'，暂无已确认的回踩低点';
    points.push({...point,kind:'cooling',reason:`RSI 从超买区回落至 ${rules.overbought} 及以下${supportReason}`});
    if(holding!==false)pendingSupport=latestPullback;
   }else if(entry&&holding!==true){
    const middle=bollinger(prices)?.middle;
    const previousMiddle=bollinger(prices.slice(-21,-1))?.middle;
    const reason=`RSI 从超卖区回升至 ${rules.oversold} 及以上，收盘价高于上一根`;
    if(middle!==undefined&&previousMiddle!==undefined&&bar.close<middle&&middle<previousMiddle){
     points.push({...point,kind:'rebound',reason:`${reason}，仍低于下行的 5 分钟 BOLL 中轨 ${middle.toFixed(3)}`});
    }else{
     points.push({...point,kind:'entry',reason});
     holding=true;
     pendingSupport=undefined;
    }
   }
  }

  // The right-hand candle confirms the low for signals from the next candle onward.
  if(latestPullback&&bar.close<latestPullback.low)latestPullback=undefined;
  const left=completed[index-2];
  if(left&&previous&&previous.low<=left.low&&previous.low<bar.low)latestPullback=previous;
  previousRsi=value;
 }
 return result;
}
