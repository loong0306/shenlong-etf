import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyzeIntraday,tradeObservations} from '../shared/tradeObservations.ts';
import {DEFAULT_RULES,rsi} from '../shared/indicators.ts';
import {FIVE_MINUTES} from '../shared/comparison.ts';
import type {Bar} from '../shared/types.ts';
const prices=[...Array.from({length:18},(_,i)=>100-i),100,101,102];
const bars=(values=prices):Bar[]=>values.map((close,i)=>({time:new Date(Date.parse('2026-11-11T00:00:00+08:00')+FIVE_MINUTES[i]*60000).toISOString(),open:close,close,high:close+.1,low:close-.1,volume:100,amount:400}));
const now=Date.parse('2026-11-11T15:01:00+08:00');

test('entry confirms recovery from oversold on a rising closed candle, at its actual close',()=>{
 const result=tradeObservations(bars(),DEFAULT_RULES,now);
 assert.equal(result.length,1);assert.equal(result[0].kind,'entry');assert.equal(result[0].time,bars()[18].time);
 assert.equal(result[0].price,100);assert.equal(result[0].previousRsi,0);
 assert.ok(result[0].rsi>=30);assert.ok(result[0].reason.includes('30'));
 assert.equal(result[0].rsi,rsi(prices.slice(0,19)));
});
test('an overbought recovery alone marks cooling without a reduction',()=>{
 const result=tradeObservations(bars(prices.map(p=>200-p)),DEFAULT_RULES,now);
 assert.equal(result.length,1);assert.equal(result[0].kind,'cooling');assert.ok(result[0].rsi<=70);
 assert.equal(tradeObservations(bars(prices.slice(0,18)),DEFAULT_RULES,now).length,0);
});
test('a single alert marks each continuous RSI extreme before the corresponding strategy observation',()=>{
 for(const [values,alertKind,observationKind] of [
  [prices,'oversold','entry'],
  [prices.map(price=>200-price),'overbought','cooling'],
 ] as const){
  const history=bars(values);
  const alert={kind:alertKind,time:history[14].time,price:history[14].close,rsi:rsi(values.slice(0,15)),continued:false};
  const beforeAlert=analyzeIntraday(history,DEFAULT_RULES,now,history[13].time);
  assert.deepEqual(beforeAlert.alerts,[]);assert.deepEqual(beforeAlert.observations,[]);
  assert.equal(beforeAlert.current?.time,history[13].time);
  const inAlert=analyzeIntraday(history,DEFAULT_RULES,now,history[17].time);
  assert.deepEqual(inAlert.alerts,[alert]);assert.deepEqual(inAlert.observations,[]);
  const afterAlert=analyzeIntraday(history,DEFAULT_RULES,now,history[18].time);
  assert.deepEqual(afterAlert.alerts,[alert]);
  assert.deepEqual(afterAlert.observations.map(({kind,time})=>[kind,time]),[[observationKind,history[18].time]]);
 }
});

test('an extreme that carries into a new Shanghai trading date gets one continuation alert',()=>{
 const history=bars(prices).slice(0,18);
 history[15].time='2026-11-12T01:35:00Z';
 history[16].time='2026-11-12T09:40:00+08:00';
 history[17].time='2026-11-12T09:45:00+08:00';
 const result=analyzeIntraday(history,DEFAULT_RULES,Date.parse('2026-11-12T10:00:00+08:00'));
 assert.deepEqual(result.alerts.map(({time,continued})=>[time,continued]),[
  [history[14].time,false],[history[15].time,true],
 ]);
 assert.deepEqual(result.observations,[]);
});
test('forming candles and the two-second close guard cannot create early points',()=>{
 const time=Date.parse(bars()[18].time);
 assert.equal(tradeObservations(bars(),DEFAULT_RULES,time+1000).length,0);
 assert.equal(tradeObservations(bars(),DEFAULT_RULES,time+3000).length,1);
});
test('cached forming snapshots never become confirmed just because the client clock advances',()=>{
 const snapshot=bars().slice(0,19),confirmedThrough=snapshot[17].time;
 assert.equal(tradeObservations(snapshot,DEFAULT_RULES,now,confirmedThrough).length,0);
 assert.equal(tradeObservations(snapshot,DEFAULT_RULES,now,null).length,0);
 assert.equal(tradeObservations(snapshot,DEFAULT_RULES,now,'invalid').length,0);
 assert.equal(tradeObservations(snapshot,DEFAULT_RULES,now,snapshot[18].time).length,1);
});
test('later candles never rewrite previously confirmed points (no future lookahead)',()=>{
 const full=tradeObservations(bars(),DEFAULT_RULES,now);
 for(let length=15;length<=prices.length;length++){
  const prefix=bars().slice(0,length);
  assert.deepEqual(tradeObservations(prefix,DEFAULT_RULES,now),full.filter(p=>Date.parse(p.time)<=Date.parse(prefix.at(-1)!.time)));
 }
});
test('thresholds follow configured rules, independently of notification preference',()=>{
 assert.equal(tradeObservations(bars(),{...DEFAULT_RULES,oversold:80,overbought:90},now).length,0);
 assert.equal(tradeObservations(bars(),{...DEFAULT_RULES,enabled:false},now).length,1);
 assert.equal(tradeObservations(bars().slice(0,14),DEFAULT_RULES,now).length,0);
 assert.equal(tradeObservations(bars(),{...DEFAULT_RULES,oversold:80,overbought:20},now).length,0);
});
const decline=Array.from({length:16},(_,i)=>100-i);
test('one position at a time: a second oversold recovery does not add another entry',()=>{
 // 跌至超卖 → 反弹穿越30 → 再跌回超卖 → 再次反弹穿越30
 const values=[...decline,88,93,95,90,86,82,80,84,88,92];
 const result=tradeObservations(bars(values),DEFAULT_RULES,now);
 assert.equal(result.length,1);
 assert.equal(result[0].kind,'entry');
 assert.equal(result[0].time,bars(values)[17].time);
});
test('entry and exit keep alternating so each point is a position change',()=>{
 const roundTrip=bars([...decline,88,93,96,100,104,108,112,116,120,117,121,125,122,118,114,110,106,102,98,94,90,86,80,74,68,62,56,60,66,100]);
 const result=tradeObservations(roundTrip,DEFAULT_RULES,now);
 assert.deepEqual(result.map(p=>p.kind),['entry','cooling','exit','entry']);
});

test('an oversold rebound below the falling middle band does not open a position',()=>{
 const history=bars([...Array.from({length:22},(_,i)=>100-i),85,80,76,72,92]);
 const result=tradeObservations(history,DEFAULT_RULES,now);
 assert.deepEqual(result.map(({kind,price})=>({kind,price})),[{kind:'rebound',price:85},{kind:'entry',price:92}]);
 assert.match(result[0].reason,/下行的 5 分钟 BOLL 中轨 87\.850/);
 assert.deepEqual(tradeObservations(history,DEFAULT_RULES,now,history[22].time),result.slice(0,1));
});

const rally=Array.from({length:16},(_,index)=>100+index);
const coolingRally=[...rally,114,117,119,121,117,116,114];

test('a small break needs a second close strictly below the reference low',()=>{
 const history=bars([...coolingRally,113.9,113.8,104]);
 const points=tradeObservations(history,DEFAULT_RULES,now);
 assert.deepEqual(points.map(({kind,time,price})=>[kind,time,price]),[
  ['cooling',history[22].time,114],['exit',history[25].time,104],
 ]);
 assert.match(points[1].reason,/113\.900/);
 const cachedPoints=tradeObservations(history,DEFAULT_RULES,now,history[24].time);
 assert.deepEqual(cachedPoints,points.slice(0,1));
});

test('even a breakdown on the cooling candle needs a later close before marking a reduction',()=>{
 const history=bars([...rally,114,117,119,121,111,110]);
 assert.deepEqual(tradeObservations(history,DEFAULT_RULES,now).map(({kind,price})=>[kind,price]),[
  ['cooling',111],['exit',110],
 ]);
});

test('a pivot confirmed after the cooling signal cannot become its reference',()=>{
 const history=bars([...rally,100,104,98]);
 assert.deepEqual(tradeObservations(history,DEFAULT_RULES,now).map(({kind,price})=>[kind,price]),[['cooling',100]]);
});

test('recovering into overbought cancels the pending reduction before a new cooling signal',()=>{
 const history=bars([...coolingRally,130,129,112,111]);
 assert.deepEqual(tradeObservations(history,DEFAULT_RULES,now).map(({kind,price})=>[kind,price]),[
  ['cooling',114],['cooling',112],['exit',111],
 ]);
});
