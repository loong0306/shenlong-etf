import {closedBars} from '../shared/indicators.ts';
import type {Bar,StrategyReference} from '../shared/types.ts';

export function techIndexUrl(length:number){
 return 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=124.HSTECH&klt=5&fqt=0&end=20500101&lmt='+length+
  '&fields1=f1,f2,f3,f4,f5&fields2=f51,f52,f53,f54,f55,f56,f57,f58';
}

export function parseTechIndex(payload:any):Bar[]{
 const data=payload?.data;
 if(data?.code!=='HSTECH'||data.market!==124||!Array.isArray(data.klines))return [];
 const bars=new Map<string,Bar>();
 for(const row of data.klines){
  if(typeof row!=='string')continue;
  const [stamp,...values]=row.split(',');
  const [open,close,high,low,volume]=values.map(Number);
  if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(stamp)||![open,close,high,low].every(p=>Number.isFinite(p)&&p>0))continue;
  const time=stamp.replace(' ','T')+':00+08:00';
  if(Number.isFinite(Date.parse(time)))bars.set(time,{time,open,close,high,low,volume,amount:null});
 }
 return [...bars.values()].sort((a,b)=>a.time.localeCompare(b.time));
}

export function strategyReference(index:StrategyReference['index'],bars:Bar[],daily:Bar[]=[],now=Date.now()):StrategyReference {
 // Freeze at the provider snapshot. Client time alone cannot complete a forming bar.
 return {index,points:closedBars(bars,'m5',now).map(({time,close})=>({time,close})),
  daily:closedBars(daily,'day',now).map(({time,close})=>({time,close}))};
}
