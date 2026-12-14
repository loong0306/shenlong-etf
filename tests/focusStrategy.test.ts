import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FIVE_MINUTES} from '../shared/comparison.ts';
import {DEFAULT_RULES} from '../shared/indicators.ts';
import {analyzeIntraday} from '../shared/tradeObservations.ts';
import {marketPeers,type IntradayMarket} from '../shared/intradayContext.ts';
import {buyRestriction,captureExecution,executionCheck,trendSeries,downside,type FocusSymbol} from '../shared/focusStrategy.ts';
import {collectSignals} from '../shared/monitor.ts';
import {normalizeHistory} from '../src/storage.ts';
import {quoteSamples} from './fixtures.ts';
import {parseTechIndex,strategyReference} from '../server/strategyReference.ts';
import {parseTencentQuotes} from '../server/parsers.ts';
import type {Bar,ChartData,Quote,StrategyReference} from '../shared/types.ts';

const date='2026-11-11';
const stamps=(day:string,slot:number)=>new Date(Date.parse(day+'T00:00:00+08:00')+FIVE_MINUTES[slot]*60000).toISOString();
function session(prices:number[],day=date):Bar[]{
 return prices.map((close,i)=>({time:stamps(day,i),open:close,close,high:close+.001,low:close-.001,volume:100,relativeVolume:1.5,amount:null}));
}
const prior=session(Array(48).fill(4),'2026-11-10');
const daily=Array.from({length:20},(_,i)=>({time:new Date(Date.UTC(2026,10,i-9)).toISOString().slice(0,10),close:4}));
const flat=[4,4,4,4.001,4.002,4.003,4.001,4.002];
function pullback(){
 const bars=session(flat);
 bars[6].volume=50;
 return [...prior,...bars];
}
function context(symbol:FocusSymbol,bars:Bar[]):IntradayMarket{
 const technicals:IntradayMarket['technicals']={};
 const reference:StrategyReference={index:symbol==='sh513130'?'HSTECH':'sh000300',
  daily,points:bars.map((b,i)=>({time:b.time,close:4000+i*.1}))};
 const indicatorTime=bars.at(-1)!.time;
 technicals[symbol]={symbol,bars,period:'m5',reference,indicatorTime};
 for(const peer of marketPeers(symbol)){
  const quotes=bars.map((b,i)=>({...b,open:4,high:4+i*.001,low:4,close:4+i*.001}));
  technicals[peer]={symbol:peer,period:'m5',bars:quotes,indicatorTime};
 }
 return {symbol,technicals};
}
function run(symbol:FocusSymbol,bars:Bar[],market=context(symbol,bars)){
 const time=bars.at(-1)!.time;
 return analyzeIntraday(bars,DEFAULT_RULES,Date.parse(time)+10000,time,market);
}
function book(time:string):Quote{
 return {...quoteSamples().find(q=>q.symbol==='sh513130')!,time,price:.446,iopv:.4468,
  bids:[{price:.446,volume:100}],asks:[{price:.447,volume:100}]};
}
test('EMA and ADX wait for their seeds and identify a rising trend',()=>{
 const trend=trendSeries(session(Array.from({length:30},(_,i)=>i+1)));
 assert.equal(trend[7].fast,4.5);
 assert.ok(Math.abs(trend[20].slow-11)<1e-9);
 assert.equal(trend[26].adx,null);
 assert.ok(Math.abs(trend[27].adx!-100)<1e-8);
 assert.ok(trend[27].positive);
});
test('510300 needs a shrinking pullback, a rising confirmation and synchronized references',()=>{
 const bars=pullback();
 const entry=run('sh510300',bars).observations.at(-1);
 assert.equal(entry?.setup,'pullback');
 assert.match(entry!.reason,/T\+1/);
 const market=context('sh510300',bars);
 const ref=market.technicals.sh510300.reference!;
 ref.points.splice(-2,1);
 assert.equal(run('sh510300',bars,market).position,undefined);
 bars.at(-2)!.volume=100;
 assert.equal(run('sh510300',bars).position,undefined);
});
test('T+1 locks same-day exits, carries the peak once and permits an overnight stop, including a gap down',()=>{
 const bars=[...pullback(),...session([...flat,...Array(40).fill(3.98)]).slice(flat.length)];
 const d=run('sh510300',bars);
 assert.ok(d.position&&!d.position.overnight);
 assert.ok(d.risks.some(x=>x.reason.includes('暂不可卖')));
 assert.ok(!d.observations.some(p=>p.kind==='exit'));
 const next=run('sh510300',[...bars,...session([3.95],'2026-11-12')]);
 assert.equal(next.observations.at(-1)?.kind,'exit');
 assert.match(next.observations.at(-1)!.reason,/隔夜参考仓/);
 assert.equal(next.position,undefined);
 const unchanged=session(Array(48).fill(4.003),'2026-11-12');
 const good=[...pullback(),...session(Array(48).fill(4.003)).slice(flat.length)];
 assert.equal(run('sh510300',[...good,unchanged[0]]).position?.overnight,true);
 assert.equal(run('sh510300',[...good,...unchanged]).position,undefined);
 assert.equal(run('sh510300',[...good.slice(0,-1),unchanged[0]]).position,undefined);
});
test('159915 can break out while RSI stays overbought, but requires both relative strength and prior daily trend',()=>{
 const bars=[...prior,...session(Array.from({length:15},(_,i)=>4+i*.0015))];
 const hit=run('sz159915',bars).observations.find(p=>p.kind==='entry');
 assert.equal(hit?.setup,'trend');
 assert.ok(hit!.rsi>70);
 const market=context('sz159915',bars);
 const ref=market.technicals.sz159915.reference!;
 ref.daily=[...daily.slice(0,-5),...daily.slice(-5).map(b=>({...b,close:3})),{time:date,close:10}];
 assert.equal(run('sz159915',bars,market).position,undefined);
 ref.daily=daily;
 ref.points=ref.points.map((p,i)=>({...p,close:4000+20*i}));
 assert.equal(run('sz159915',bars,market).position,undefined);
 ref.daily=[];
 assert.equal(run('sz159915',bars,market).current?.focus?.daily,null);
});
test('ordinary moves require volume and cross-market weakness, deep breaks still warn without the benchmark',()=>{
 const bars=[...prior,...session([4,4,4,4,4,4,4,4,3.997,3.985])];
 const last=run('sh510300',bars).current!;
 const prev=run('sh510300',bars.slice(0,-1)).current!;
 const vector=Array(bars.length).fill(prev);
 vector[bars.length-1]=last;
 const check=()=>downside(bars,vector,bars.length-1,last.focus!);
 assert.equal(check(),null);
 last.bias='weak';last.focus!.benchmark=-.2;
 assert.match(check()!,/同步走弱/);
 last.relativeVolume=.8;
 assert.equal(check(),null);
 const deep=[...bars.slice(0,-2),...session([4,4,4,4,4,4,4,4,3.97,3.93]).slice(-2)];
 const market=context('sh510300',deep);
 delete market.technicals.sh510300.reference;
 assert.equal(run('sh510300',deep,market).risks.length,1);
});
test('513130 execution requires a fresh uncrossed one-tick book, valid IOPV and an acceptable ask',()=>{
 const t=stamps(date,6),now=Date.parse(t)+10000,q=book(t);
 assert.equal(executionCheck(q,now).blocked,false);
 for(const bad of [{iopv:null},{price:.450},{asks:[]},{bids:[]},{asks:[{price:.448,volume:1}]},
  {asks:[{price:.446,volume:1}]},{asks:[{price:.447,volume:0}]},{iopv:.4445},{time:stamps(date,5)}])
  assert.equal(executionCheck({...q,...bad},now).blocked,true);
 assert.equal(captureExecution(t,book(stamps(date,5)),now),undefined);
 assert.equal(captureExecution(t,book(stamps(date,7)),now+300000),undefined);
 assert.equal(captureExecution(t,q,now)?.blocked,false);
 const f=Array(79).fill('');
 Object.assign(f,{3:'.446',4:'.438',6:'200',30:'20261111103000',77:'-0.18',78:'.4468'});
 const parse=()=>parseTencentQuotes('v_sh513130="'+f.join('~')+'";')[0].iopv;
 assert.equal(parse(),.4468);
 f[77]='2';
 assert.equal(parse(),null);
});
test('513130 missing or blocked snapshots do not open a position, and a later book never qualifies an earlier bar',()=>{
 const bars=[...session(Array(48).fill(.445),'2026-11-10'),...session([.445,.444,.443,.442,.441,.440,.439,.446])];
 const last=bars.at(-1)!;
 const check=()=>run('sh513130',bars);
 assert.equal(check().observations.at(-1)?.kind,'candidate');
 const time=Date.parse(last.time);
 last.execution=captureExecution(last.time,{...book(last.time),iopv:null},time+3000);
 assert.equal(check().position,undefined);
 last.execution=captureExecution(last.time,book(last.time),time+3000);
 assert.equal(check().observations.at(-1)?.kind,'entry');
 assert.ok(check().position);
 const later=stamps(date,18);
 last.execution=captureExecution(later,book(later),Date.parse(later)+3000);
 assert.equal(check().position,undefined);
});
test('513130 bypasses neither lunch nor the afternoon cutoff, stale index rows cannot confirm',()=>{
 const bars=[...prior,...session(Array(48).fill(4))];
 for(const [slot,allowed] of [[22,true],[23,false],[24,false],[26,false],[27,true],[41,true],[42,false]] as const){
  const r=run('sh513130',bars.slice(0,49+slot)).current!;
  assert.equal(buyRestriction(r.focus!,r)===null,allowed);
 }
 const data={code:'HSTECH',market:124,klines:['bad','2026-11-11 09:35,4000,4002,4003,4000,10']};
 assert.equal(parseTechIndex({data:{...data,code:'HSI'}}).length,0);
 assert.equal(strategyReference('HSTECH',parseTechIndex({data}),[],Date.parse(stamps(date,0))+1000).points.length,0);
});
test('strategy signals use the latest confirmed candle only, survive storage, respect cooldown, freshness and user preferences',()=>{
 const bars=pullback(),symbol='sh510300',market=context(symbol,bars);
 const time=bars.at(-1)!.time,now=Date.parse(time)+15000;
 const envelope={mode:'live' as const,source:'test',sourceUrl:'',fetchedAt:time,warnings:[]};
 const technicals=Object.fromEntries(Object.entries(market.technicals).map(([s,t])=>[s,{...t,...envelope,rsi:50,bands:null}])) as Record<string,ChartData>;
 const quotes=[{...quoteSamples()[0],time}];
 const signals=collectSignals('live',{...envelope,quotes},technicals,[symbol],DEFAULT_RULES,[],now);
 assert.deepEqual(signals.map(s=>s.kind),['entry']);
 assert.deepEqual(normalizeHistory({live:signals}).live,signals);
 assert.equal(collectSignals('live',{...envelope,quotes},technicals,[symbol],DEFAULT_RULES,signals,now).length,0);
 assert.equal(collectSignals('live',{...envelope,quotes},technicals,[symbol],DEFAULT_RULES,[],now+180000).length,0);
 assert.equal(collectSignals('live',{...envelope,quotes},technicals,[symbol],{...DEFAULT_RULES,enabled:false},[],now).length,0);
});

test('513130 uses the verified ask and closes its intraday track at 14:50 even with a delayed index',()=>{
 const prices=[.445,.444,.443,.442,.441,.440,.439,.446];
 const bars=[...session(Array(48).fill(.445),'2026-11-10'),...session([...prices,...Array(38).fill(.447)])];
 const entry=bars[55];
 entry.execution=captureExecution(entry.time,book(entry.time),Date.parse(entry.time)+8000);
 assert.equal(run('sh513130',bars.slice(0,56)).position?.price,.447);
 const market=context('sh513130',bars);
 market.technicals.sh513130.reference!.points.pop();
 const outcome=run('sh513130',bars,market);
 assert.equal(outcome.position,undefined);
 assert.equal(outcome.observations.at(-1)?.kind,'exit');
 assert.match(outcome.observations.at(-1)!.reason,/14:50/);
});
test('the execution log freezes the first eligible book, reloads it and rejects malformed data',async t=>{
 const {mkdtemp,readFile,writeFile,rm}=await import('node:fs/promises');
 const {pathToFileURL}=await import('node:url');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {createExecutionHistory}=await import('../server/executionHistory.ts');
 const path=await mkdtemp(join(tmpdir(),'etf-book-'));
 t.after(()=>rm(path,{recursive:true,force:true}));
 const file=pathToFileURL(join(path,'sh513130.json'));
 const log=createExecutionHistory(file),time=stamps(date,8),now=Date.parse(time)+30000;
 await log.record(time,book(stamps(date,7)),now);
 assert.equal(log.checks.size,0);
 await log.record(time,book(time),now);
 await log.record(time,{...book(time),iopv:null},now+1000);
 const restored=createExecutionHistory(file);
 await restored.ready;
 assert.equal(restored.checks.get(time)?.blocked,false);
 assert.equal(restored.checks.get(time)?.checkedAt,now);
 const data=JSON.parse(await readFile(file,'utf8'));
 data[0].quote.asks[0].price='bad';
 await writeFile(file,JSON.stringify(data));
 const corrupt=createExecutionHistory(file);
 await corrupt.ready;
 assert.equal(corrupt.checks.size,0);
});
test('a T+1 risk notification and a subsequent sellable exit are distinct, and a skipped quote cannot send an entry',()=>{
 const symbol='sh510300';
 function collect(bars:Bar[],quoteTime?:string){
  const envelope={mode:'live' as const,source:'test',sourceUrl:'',fetchedAt:bars.at(-1)!.time,warnings:[]};
  const technicals=Object.fromEntries(Object.entries(context(symbol,bars).technicals).map(([s,t])=>[s,{...t,...envelope,rsi:50,bands:null}])) as Record<string,ChartData>;
  const quotes=[{...quoteSamples()[0],time:quoteTime??envelope.fetchedAt}];
  return collectSignals('live',{...envelope,quotes},technicals,[symbol],DEFAULT_RULES,[],Date.parse(envelope.fetchedAt)+5000);
 }
 const bars=[...pullback(),...session([...flat,...Array(40).fill(3.98)]).slice(flat.length)];
 assert.deepEqual(collect(bars.slice(0,57)).map(s=>s.kind),['risk']);
 assert.deepEqual(collect([...bars,...session([3.95],'2026-11-12')]).map(s=>s.kind),['exit']);
 const before=new Date(Date.parse(pullback().at(-1)!.time)-5000).toISOString();
 assert.equal(collect(pullback(),before).length,0);
});
test('a high executable premium needs two consecutive books before a 513130 reduction',()=>{
 const bars=[...session(Array(48).fill(.445),'2026-11-10'),...session([.445,.444,.443,.442,.441,.440,.439,.446,.447,.447])];
 for(const [i,b] of bars.slice(-3).entries()){
  const quote=book(b.time);
  if(i>0)quote.iopv=.44;
  b.execution=captureExecution(b.time,quote,Date.parse(b.time)+5000);
 }
 const first=run('sh513130',bars.slice(0,-1));
 assert.ok(first.position);
 assert.match(first.risks.at(-1)!.reason,/买一/);
 const second=run('sh513130',bars);
 assert.equal(second.position,undefined);
 assert.match(second.observations.at(-1)!.reason,/连续两根买一/);
 delete bars.at(-2)!.execution;
 assert.ok(run('sh513130',bars).position);
});
