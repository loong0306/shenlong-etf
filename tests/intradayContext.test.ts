import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FIVE_MINUTES} from '../shared/comparison.ts';
import {DEFAULT_RULES,rsi} from '../shared/indicators.ts';
import {marketPeers,withRelativeVolume,intradayReadings,type IntradayMarket} from '../shared/intradayContext.ts';
import {analyzeIntraday} from '../shared/tradeObservations.ts';
import {createService} from '../server/service.ts';
import type {Bar} from '../shared/types.ts';

const now=Date.parse('2026-11-12T15:01:00+08:00');
// Isolate the common rules here. Focus profiles have dedicated tests with real reference shapes.
const symbol='sh510310';
function bars(prices:number[],date='2026-11-11'):Bar[]{
 return prices.map((close,i)=>({
  time:new Date(Date.parse(date+'T00:00:00+08:00')+FIVE_MINUTES[i]*60000).toISOString(),
  open:close,close,high:close+.1,low:close-.1,volume:100,amount:null,relativeVolume:1,
 }));
}
function market(slope:number,selected=symbol):IntradayMarket {
 const technicals:IntradayMarket['technicals']={};
 for(const peer of marketPeers(selected)){
  const series=bars(FIVE_MINUTES.map((_,i)=>100+slope*i));
  technicals[peer]={symbol:peer,bars:series,indicatorTime:series.at(-1)!.time,period:'m5'};
 }
 return {symbol:selected,technicals};
}
const analyze=(series:Bar[],context:IntradayMarket)=>analyzeIntraday(series,DEFAULT_RULES,now,series.at(-1)?.time,context);
const decline=Array.from({length:16},(_,i)=>100-i);
const dip=[...decline,88,92];
const cooling=[...Array.from({length:16},(_,i)=>100+i),114,117,119,121,117,116,114];

test('each A-share peer represents one other index family, and Hang Seng TECH uses only its peer',()=>{
 assert.deepEqual(marketPeers('sz159919'),['sh510050','sh510500','sz159915']);
 assert.deepEqual(marketPeers('sz159949'),['sh510300','sh510050','sh510500']);
 assert.deepEqual(marketPeers('sh513010'),['sh513130']);
 assert.deepEqual(marketPeers('sh513130'),['sh513010']);
 const result=analyze(bars([...dip,93]),market(-1,'sh513130'));
 assert.equal(result.current?.bias,'weak');
 assert.deepEqual(result.observations.map(p=>p.kind),['rebound']);
});

test('VWAP uses volume weights across lunch, resets each day, and never invents missing bars',()=>{
 const series=bars([...Array(24).fill(100),104]);
 series[24].volume=800;
 const next=bars([110],'2026-11-12');
 const result=intradayReadings([...series,...next],undefined,now);
 assert.equal(result[24].vwap,101);
 assert.equal(result[25].vwap,110);
 assert.ok(Math.abs(result[24].atr!-.2)<1e-8);
 assert.equal(intradayReadings(series.slice(1),undefined,now).at(-1)?.vwap,null);
 assert.equal(intradayReadings(series.filter((_,i)=>i!==12),undefined,now).at(-1)?.vwap,null);
});

test('time-matched volume uses only the previous three dates, tolerates an outlier and rejects a gap',()=>{
 const dates=['2026-11-09','2026-11-10','2026-11-11','2026-11-12'];
 const all=dates.flatMap((date,i)=>bars([1,2],date).map((b,j)=>({...b,volume:j?100:[100,9999,200,300][i]})));
 assert.deepEqual(withRelativeVolume(all).map(b=>b.relativeVolume),[null,null,null,null,null,null,1.5,1]);
 assert.equal(withRelativeVolume(all.filter((_,i)=>i!==2)).at(-2)?.relativeVolume,null);
 assert.equal(withRelativeVolume(all.slice(0,-1)).at(-1)?.relativeVolume,1.5);
});

test('the extra 5-minute history populates RVOL without changing the chart window or RSI seed',async()=>{
 const dates=['02','03','04','05','06','09','10'];
 const rows=dates.flatMap((day,i)=>FIVE_MINUTES.map((m,j)=>[
  '202611'+day+String(Math.floor(m/60)).padStart(2,'0')+String(m%60).padStart(2,'0'),
  100,100+(i===3?j:Math.sin(j)),150,99,100*(i+1),
 ])).slice(-320);
 const service=createService(async url=>{
  assert.match(url,/m5,,320$/);
  return JSON.stringify({data:{[symbol]:{m5:rows}}});
 });
 const data=await service.chart(symbol,'m5');
 assert.equal(data.bars.length,180);
 assert.equal(data.bars.at(-1)?.relativeVolume,7/5);
 assert.equal(data.rsi,rsi(rows.slice(-180).map(r=>Number(r[2]))));
});

test('bias requires same-time confirmed references and cannot use a newer quote or a cached forming candle',()=>{
 const series=bars([...dip,93]);
 const up=market(1),down=market(-1);
 up.technicals.sh510050=down.technicals.sh510050;
 const confirmed=analyze(series,up);
 assert.equal(confirmed.current?.bias,'strong');
 assert.equal(confirmed.current?.rising,2);
 assert.equal(confirmed.current?.falling,1);
 const source=up.technicals.sh510050;
 source.indicatorTime=source.bars[17].time;
 const missing=analyze(series,up);
 assert.equal(missing.current?.bias,'unknown');
 assert.equal(missing.current?.available,2);
 assert.deepEqual(missing.observations.map(p=>p.kind),['rebound']);
 assert.deepEqual(missing.alerts,confirmed.alerts);
 source.indicatorTime=null;
 assert.equal(analyze(series,up).current?.available,2);
 source.indicatorTime=source.bars.at(-1)!.time;
 source.bars.splice(18,1);
 assert.equal(analyze(series,up).current?.available,2);
});

test('a rebound can qualify later without changing the earlier point or reading future peer prices',()=>{
 const series=bars([...dip,93,94]);
 const up=market(1);
 const full=analyze(series,up);
 assert.deepEqual(full.observations.map(p=>[p.kind,p.price]),[['rebound',92],['entry',93]]);
 assert.match(full.observations[0].reason,/尚未站上估算 VWAP/);
 for(let n=15;n<=series.length;n++){
  const truncated=market(1);
  for(const source of Object.values(truncated.technicals))source.bars=source.bars.slice(0,n);
  const prefix=analyze(series.slice(0,n),truncated);
  assert.deepEqual(prefix.observations,full.observations.filter(p=>p.time<=series[n-1].time));
 }
 const weak=analyze(series,market(-1));
 assert.deepEqual(weak.observations.map(p=>p.kind),['rebound']);
 assert.match(weak.waiting!,/偏弱/);
});

test('low relative volume, extended moves and expired recoveries cannot confirm a delayed entry',()=>{
 const series=bars([...dip,93]);
 series.at(-1)!.relativeVolume=.9;
 assert.match(analyze(series,market(0)).waiting!,/量比低于 1/);
 assert.match(analyze(bars([...dip,96]),market(1)).waiting!,/超过 1 倍 ATR/);
 const late=analyze(bars([...dip,...Array(6).fill(92),92.4]),market(1));
 assert.deepEqual(late.observations.map(p=>p.kind),['rebound']);
 assert.equal(late.waiting,undefined);
 const overnight=analyze([...bars(dip),...bars([92,92.4],'2026-11-12')],market(1));
 assert.equal(overnight.waiting,undefined);
});

test('a shallow break triggers in a weak market, waits in a strong market and never carries overnight',()=>{
 const history=bars([...cooling,113.8]);
 const weak=analyze(history,market(-1));
 assert.deepEqual(weak.observations.map(p=>p.kind),['cooling','exit']);
 const strong=analyze(history,market(1));
 assert.deepEqual(strong.observations.map(p=>p.kind),['cooling']);
 assert.match(strong.waiting!,/初次跌破/);
 const twice=analyze(bars([...cooling,113.8,113.7]),market(1));
 assert.equal(twice.observations.at(-1)?.kind,'exit');
 assert.match(twice.observations.at(-1)!.reason,/连续两根/);
 const overnight=analyze([...history,...bars([108,109],'2026-11-12')],market(1));
 assert.deepEqual(overnight.observations.map(p=>p.kind),['cooling']);
 assert.equal(overnight.waiting,undefined);
});

test('a missing bar or a zero-volume price does not complete a pending reduction',()=>{
 const gapped=bars([...cooling,114,109]).filter((_,i)=>i!==cooling.length);
 const empty=bars([...cooling,109]);
 empty.at(-1)!.volume=0;
 for(const series of [gapped,empty]){
  const result=analyze(series,market(-1));
  assert.deepEqual(result.observations.map(p=>p.kind),['cooling']);
  assert.equal(result.waiting,undefined);
 }
});

test('missing relative volume requires a strict breakout and cannot be treated as normal volume',()=>{
 const series=bars([...decline,88,93]);
 series.at(-1)!.relativeVolume=null;
 series.at(-2)!.high=93;
 assert.deepEqual(analyze(series,market(1)).observations.map(p=>p.kind),['rebound']);
 series.at(-2)!.high=92.9;
 const entry=analyze(series,market(1)).observations.at(-1)!;
 assert.equal(entry.kind,'entry');
 assert.match(entry.reason,/量比缺失/);
});

test('a break between 0.25 and 0.5 ATR is filtered only when the reference trend is strong',()=>{
 const series=bars([...cooling,113.2]);
 const mixed=analyze(series,market(0));
 const strong=analyze(series,market(1));
 assert.equal(mixed.observations.at(-1)?.kind,'exit');
 assert.equal(strong.observations.at(-1)?.kind,'cooling');
 assert.match(strong.waiting!,/初次跌破/);
});
