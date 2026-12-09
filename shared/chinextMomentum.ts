import {shanghaiMinute} from './chartTimeline.ts';
import type {Bar} from './types.ts';

export const CHINEXT_MOMENTUM_TIME='14:50';
export const CHINEXT_MOMENTUM_THRESHOLD=0.1;
export const CHINEXT_MOMENTUM_INSTRUMENTS=[
 {symbol:'sz159915',name:'创业板 ETF（159915）'},
 {symbol:'sh513100',name:'国泰纳指 ETF（513100）'},
 {symbol:'sh000001',name:'上证指数（000001）'},
] as const;
export const CHINEXT_MOMENTUM_SYMBOL=CHINEXT_MOMENTUM_INSTRUMENTS[0].symbol;

export type ChinextMomentum={date:string;state:'waiting'|'unavailable'}|{
 date:string;state:'evaluated';time:string;price:number;baselineDate:string;
 returns:[number,number,number];triggered:boolean;
};

function previousMonth(date:string):string {
 const [year,month,day]=date.split('-').map(Number);
 const lastDay=new Date(Date.UTC(year,month-1,0)).getUTCDate();
 return new Date(Date.UTC(year,month-2,Math.min(day,lastDay))).toISOString().slice(0,10);
}

type MomentumPrices={minute:Bar[];daily:Bar[]};

export function evaluateChinextMomentum(date:string,prices:[MomentumPrices,MomentumPrices,MomentumPrices]):ChinextMomentum {
 const targetTime=`${date} ${CHINEXT_MOMENTUM_TIME}`;
 const anchor=previousMonth(date);
 const baselineDate=prices[2].daily.map(bar=>bar.time).filter(time=>time<=anchor).sort().at(-1);
 const unavailable:ChinextMomentum={date,state:'unavailable'};
 if(!baselineDate)return unavailable;

 function getReturn({minute,daily}:MomentumPrices){
  const snapshot=minute.findLast(bar=>shanghaiMinute(bar.time)===targetTime);
  // The next timestamp confirms the provider has advanced past the snapshot minute.
  const confirmed=minute.some(bar=>{
   const time=shanghaiMinute(bar.time);
   return time>targetTime&&time<=`${date} 15:00`;
  });
  const close=daily.find(bar=>bar.time===baselineDate)?.close;
  // Forward-adjusted baselines need to share the price basis of the snapshot.
  if(!snapshot||!confirmed||!close||daily.some(bar=>bar.time>date))return null;
  const change=(snapshot.close-close)/close*100;
  // Remove floating-point noise at the strict threshold and on ties.
  return {snapshot,change:Number(change.toFixed(10))};
 }

 const [chinext,nasdaq,shanghai]=prices.map(getReturn);
 if(!chinext||!nasdaq||!shanghai)return unavailable;
 const returns:[number,number,number]=[chinext.change,nasdaq.change,shanghai.change];
 return {
  date,state:'evaluated',time:chinext.snapshot.time,price:chinext.snapshot.close,baselineDate,returns,
  triggered:chinext.change>CHINEXT_MOMENTUM_THRESHOLD&&chinext.change>nasdaq.change&&chinext.change>shanghai.change,
 };
}
