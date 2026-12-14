// node --import tsx scripts/focus-replay.mjs [--csv]
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdirSync,writeFileSync} from 'node:fs';
import {historicalWindows,loadHistory} from './intraday-replay.mjs';
import {parseBars} from '../server/parsers.ts';
import {parseTechIndex,techIndexUrl} from '../server/strategyReference.ts';
import {fetchText} from '../server/providers.ts';
import {bookFile,createExecutionHistory} from '../server/executionHistory.ts';
import {DEFAULT_RULES} from '../shared/indicators.ts';
import {analyzeIntraday} from '../shared/tradeObservations.ts';
import {marketPeers} from '../shared/intradayContext.ts';
import {ETF_TICK,profiles} from '../shared/focusStrategy.ts';
import {shanghaiMinute} from '../shared/chartTimeline.ts';

const symbols=Object.keys(profiles);
const pct=(last,first)=>(last/first-1)*100;
const round=x=>Number(x.toFixed(3));
const average=values=>values.length?round(values.reduce((a,b)=>a+b,0)/values.length):null;
const fee=.0001;

// One position per fund, no leverage. An order created at the end of a candle
// cannot use that candle's price. The time exit at the eligible day's close
// is scheduled at entry and is independent of the final candle's information.
export function simulate(days,symbol,ticks=1){
 const sameDay=symbol==='sh513130',slip=ticks*ETF_TICK;
 const trades=[];
 let equity=1,peak=1,maxDrawdown=0,position=null,pending=null;
 function mark(value){
  peak=Math.max(peak,value);
  maxDrawdown=Math.min(maxDrawdown,pct(value,peak));
 }
 function sell(price,time,reason){
  const net=(price-slip)*(1-fee)/position.cost;
  trades.push({signal:position.signal,setup:position.setup,entry:position.entry,exit:time,reason,
   buy:position.buy,sell:price,netPct:round((net-1)*100),adversePct:round(position.adverse)});
  equity*=net;
  mark(equity);
  position=null;
 }
 for(const [dayIndex,day] of days.entries()){
  for(const [i,step] of day.steps.entries()){
   const {bar,entry,exit,risk}=step;
   if(pending){
    if(pending.sell)sell(bar.open,bar.time,pending.sell);
    else{
     const buy=pending.ask??bar.open;
     position={signal:pending.time,entry:bar.time,setup:pending.setup,buy,
      cost:(buy+slip)*(1+fee),adverse:0,unlock:dayIndex+(sameDay?0:1)};
    }
    pending=null;
   }
   const end=i===day.steps.length-1;
   if(position){
    position.adverse=Math.min(position.adverse,pct(bar.low,position.cost));
    mark(equity*bar.close/position.cost);
    if(dayIndex>=position.unlock){
     if(end)sell(bar.close,bar.time,'定时收盘');
     else if(exit)pending={sell:'减仓'};
    }
   }else if(!end&&entry&&!risk&&(sameDay||dayIndex+1<days.length)){
    pending={time:bar.time,setup:entry.setup??'dip',ask:step.ask};
   }
  }
 }
 const returns=trades.map(t=>t.netPct);
 return {count:trades.length,wins:returns.filter(x=>x>0).length,netPct:trades.length?round((equity-1)*100):null,
  avgPct:average(returns),maxDrawdownPct:trades.length?round(maxDrawdown):null,
  worstAdversePct:trades.length?Math.min(...trades.map(t=>t.adversePct)):null,trades};
}

function summarize(days,symbol){
 let down=0,covered=0,positive=0,positiveWarnings=0,warningDays=0;
 const counts={dip:0,pullback:0,trend:0,candidate:0,exit:0,risk:0};
 const forward={entry:[],exit:[],risk:[]};
 for(const {steps} of days){
  const change=pct(steps.at(-1).bar.close,steps[0].bar.open);
  const hasWarning=steps.slice(0,-1).some(step=>step.exit||step.risk);
  if(hasWarning)warningDays++;
  if(change<=-1){down++;if(hasWarning)covered++;}
  if(change>=0){positive++;if(hasWarning)positiveWarnings++;}
  steps.forEach((step,i)=>{
   if(step.entry)counts[step.entry.setup??'dip']++;
   if(step.candidate)counts.candidate++;
   if(step.exit)counts.exit++;
   if(step.risk)counts.risk++;
   if(i+6>=steps.length)return;
   for(const key of Object.keys(forward))if(step[key])forward[key].push(pct(steps[i+6].bar.close,key==='entry'&&step.ask?step.ask:steps[i+1].bar.open));
  });
 }
 const {trades,...result}=simulate(days,symbol);
 const direction=Object.fromEntries(Object.entries(forward).map(([k,values])=>[k,{
  aligned:values.filter(v=>k==='entry'?v>0:v<0).length,n:values.length,mean:average(values)}]));
 const tail=days.slice(-Math.floor(days.length/3));
 const late=simulate(tail,symbol);
 return {...result,noSlippagePct:simulate(days,symbol,0).netPct,twoTickPct:simulate(days,symbol,2).netPct,counts,down,covered,warningDays,positive,positiveWarnings,
  direction,tail:{from:tail[0].date,count:late.count,netPct:late.netPct},trades};
}

export function runBacktest(histories,indices,dailyBySymbol){
 const results={};
 for(const symbol of symbols){
  const dependencies=[symbol,...marketPeers(symbol)];
  const {sessions,windows,slots}=historicalWindows(Object.fromEntries(dependencies.map(s=>[s,histories[s]])));
  const index=symbol==='sh513130'?'HSTECH':'sh000300';
  const benchmark=new Map(indices[index].map(b=>[shanghaiMinute(b.time),b.close]));
  // Never skip over a missing day and then call a later sale T+1.
  const start=sessions.findIndex(d=>slots.every(t=>benchmark.has(d+' '+t)));
  if(start<0)throw new Error(symbol+' 无相同交易时段的参照指数');
  const period=sessions.slice(start);
  const variants={baseline:[],profile:[]};
  // Price-only sensitivity check, isolated from executable watch signals.
  if(symbol==='sh513130')variants.research=[];
  const daily=dailyBySymbol[symbol]??[];
  for(const [i,d] of period.entries()){
   if(!slots.every(t=>benchmark.get(d+' '+t)>0))throw new Error(index+' 缺少 '+d+' 同步价格');
   if(i>0){
    const history=histories[symbol];
    const next=history[history.findIndex(b=>b.time.startsWith(period[i-1]+'T15:00'))+1];
    if(!next.time.startsWith(d))throw new Error('交易日不连续 '+d);
   }
  }
  for(const {day,slot,technicals} of windows(period)){
   const {bars,indicatorTime}=technicals[symbol];
   const end=Date.parse(indicatorTime);
   const check=bars.at(-1).execution;
   const now=Math.max(end+3000,check?.checkedAt??end);
   const points=bars.flatMap(({time})=>{
    const close=benchmark.get(shanghaiMinute(time));
    return close>0?[{time,close}]:[];
   });
   technicals[symbol].reference={index,points,daily:daily.filter(b=>b.time<day).slice(-30)};
   for(const [variant,days] of Object.entries(variants)){
    if(!slot)days.push({date:day,steps:[]});
    const analysis=analyzeIntraday(bars,DEFAULT_RULES,now,indicatorTime,{symbol,technicals},variant);
    const point=analysis.observations.at(-1),warning=analysis.risks.at(-1);
    const latest=point?.time===indicatorTime?point:null;
    days.at(-1).steps.push({bar:bars.at(-1),entry:latest?.kind==='entry'?latest:null,ask:variant==='profile'?check?.ask:null,
     candidate:latest?.kind==='candidate',exit:latest?.kind==='exit',risk:warning?.time===indicatorTime});
   }
  }
  const meta={from:period[0],to:period.at(-1),days:period.length};
  results[symbol]=Object.fromEntries(Object.entries(variants).map(([k,days])=>[k,{...meta,...summarize(days,symbol)}]));
 }
 return results;
}

export function report(results,csv=false){
 const rows=[],trades=[];
 for(const [s,alternatives] of Object.entries(results)){
  for(const [version,a] of Object.entries(alternatives)){
   rows.push({symbol:s,version,from:a.from,to:a.to,days:a.days,entries:a.counts.dip+a.counts.trend+a.counts.pullback,
    blocked:a.counts.candidate,exits:a.counts.exit,risks:a.counts.risk,trades:a.count,wins:a.wins,net:a.netPct,noSlip:a.noSlippagePct,twoTicks:a.twoTickPct,drawdown:a.maxDrawdownPct,
    warningDays:a.warningDays,downCoverage:a.covered+'/'+a.down,nonnegative:a.positiveWarnings+'/'+a.positive,lastThird:a.tail.netPct});
   for(const t of a.trades)trades.push([s,version,t.signal,t.setup,t.entry,t.exit,t.reason,t.buy,t.sell,t.netPct,t.adversePct]);
  }
 }
 console.table(rows);
 console.log('净收益与回撤单位为 %，单边佣金万一，买卖各滑一档。时间为 5 分钟 K 线结束时间。');
 console.log('profile 为看板规则，风险预警不自动卖出。513130 缺历史盘口时不确认开仓。research 仅检验去掉盘口过滤的价格形态。baseline 为通用对照。');
 if(csv){
  const directory=process.env.ARTIFACT_DIR??'artifacts';
  mkdirSync(directory,{recursive:true});
  const head=['代码','规则','信号时间','类型','买入K线结束时间','卖出K线结束时间','退出原因','买入基准价','卖出基准价','净收益%','最大不利变动%'];
  writeFileSync(join(directory,'focus-trades.csv'),'\uFEFF'+[head,...trades].map(row=>row.join(',')).join('\n')+'\n');
  writeFileSync(join(directory,'focus-metrics.json'),JSON.stringify(results,null,2)+'\n');
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const histories={};
 for(const s of new Set([...symbols,...symbols.flatMap(marketPeers)]))histories[s]=await loadHistory(s);
 const books=createExecutionHistory(bookFile);
 await books.ready;
 if(books.failed)throw new Error('读取 513130 本地盘口失败');
 for(const bar of histories.sh513130)bar.execution=books.checks.get(bar.time);
 const daily={};
 for(const s of ['sh510300','sz159915']){
  daily[s]=parseBars(JSON.parse(await fetchText('https://ifzq.gtimg.cn/appstock/app/fqkline/get?param='+s+',day,,,240,qfq')),s,'day');
  if(daily[s].length<20)throw new Error(s+' 日线样本不足');
 }
 const indices={sh000300:await loadHistory('sh000300'),HSTECH:parseTechIndex(JSON.parse(await fetchText(techIndexUrl(2400))))};
 report(runBacktest(histories,indices,daily),process.argv.includes('--csv'));
}
