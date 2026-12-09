import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createService,validateRequest} from '../server/service.ts';
import {CHINEXT_MOMENTUM_INSTRUMENTS,evaluateChinextMomentum} from '../shared/chinextMomentum.ts';
import type {Bar} from '../shared/types.ts';

const date='2026-03-31';
const baseline='2026-02-27';
const at=(time:string)=>`${date}T${time}:00+08:00`;
const bar=(time:string,close:number):Bar=>({time,open:close,close,high:close,low:close,volume:1,amount:null});
const series=(close:number)=>({
 minute:[bar(at('14:49'),2),bar(at('14:50'),close),bar(at('14:51'),7)],
 daily:[bar('2026-02-26',2),bar(baseline,5),bar('2026-03-02',3),bar(date,6)],
});

test('14:50 momentum compares exact snapshots with the common month-end trading baseline',()=>{
 const result=evaluateChinextMomentum(date,[series(5.1),series(5.05),series(4.99)]);
 assert.deepEqual(result,{date,state:'evaluated',time:at('14:50'),price:5.1,baselineDate:baseline,returns:[2,1,-0.2],triggered:true});
});

test('threshold and leading returns must both be strict',()=>{
 for(const [a,b,c] of [[5.005,5,5],[5.01,5.01,5],[5.01,5,5.01],[5.01,5.02,5]]){
  const result=evaluateChinextMomentum(date,[series(a),series(b),series(c)]);
  assert.equal(result.state,'evaluated');
  assert.ok(result.state==='evaluated'&&!result.triggered);
 }
});

test('missing, forming and mismatched snapshots and missing common baseline cannot signal',()=>{
 const data=series(5);
 for(const invalid of [
  {...data,minute:data.minute.filter(b=>b.time!==at('14:50'))},
  {...data,minute:data.minute.slice(0,2)},
  {...data,minute:data.minute.map(b=>({...b,time:b.time.replace(date,'2026-03-30')}))},
  {...data,daily:data.daily.filter(b=>b.time!==baseline)},
  {...data,daily:[...data.daily,bar('2026-04-01',5)]},
 ]){
  assert.deepEqual(evaluateChinextMomentum(date,[series(5.1),invalid,series(5)]),{date,state:'unavailable'});
 }
});

test('service waits for the next minute, then uses both benchmark feeds without changing the chart allowlist',async()=>{
 const closes=new Map(CHINEXT_MOMENTUM_INSTRUMENTS.map(({symbol},index)=>[String(symbol),[5.1,5.05,4.99][index]]));
 const requested:string[]=[];
 const service=createService(async source=>{
  const url=new URL(source);
  const symbol=url.searchParams.get('code')??url.searchParams.get('param')!.split(',')[0];
  requested.push(symbol);
  assert.ok(closes.has(symbol));
  const data=url.pathname.endsWith('/minute/query')
   ?{data:{date:'20260331',data:['1449 2 1',`1450 ${closes.get(symbol)} 2`,'1451 7 3']}}
   :{[symbol==='sh000001'?'day':'qfqday']:[[baseline,'5','5','5','5','1']]};
  return JSON.stringify({data:{[symbol]:data}});
 });
 assert.deepEqual(await service.chinextMomentum(Date.parse(at('14:50'))+3000),{date,state:'waiting'});
 assert.deepEqual(requested,['sz159915']);
 assert.deepEqual(await service.chinextMomentum(Date.parse(at('14:51'))+3000),{
  date,state:'evaluated',time:at('14:50'),price:5.1,baselineDate:baseline,returns:[2,1,-0.2],triggered:true,
 });
 assert.deepEqual(requested.sort(),['sh000001','sh000001','sh513100','sh513100','sz159915','sz159915']);
 assert.throws(()=>validateRequest('sh513100','minute'),/不支持/);
 assert.throws(()=>validateRequest('sh000001','day'),/不支持/);
});
