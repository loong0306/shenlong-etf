import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createService,validateRequest} from '../server/service.ts';
import {marketBreadth} from '../shared/globalMarket.ts';
test('request validates allowlisted ETF, period and explicit mode',()=>{
 assert.throws(()=>validateRequest('../../etc/passwd','m5','live'));
 assert.throws(()=>validateRequest('sh510300','week','live'));
 assert.throws(()=>validateRequest('sh510300','m5','fake'));
 assert.throws(()=>validateRequest('sh510300','minute','demo'));
 assert.doesNotThrow(()=>validateRequest('sh510300','minute','live'));
});
test('live failure is explicit, never an automatic demo fallback',async()=>{
 const service=createService(async()=>{throw new Error('offline');});
 await assert.rejects(()=>service.market('live'),/offline/);
 await assert.rejects(()=>service.market(),/offline/);
});
test('live response does not label partial symbol coverage complete',async()=>{
 const service=createService(async()=> 'v_pv_none_match="1";');
 await assert.rejects(()=>service.market('live'),/有效行情/);
});

test('global quotes order Hang Seng TECH after Hang Seng, keep only US futures and report partial coverage',async()=>{
 const time=(date:string)=>Date.parse(date)/1000;
 const currentAsia=time('2026-11-11T12:00:00+08:00');
 const previousAsia=time('2026-11-10T15:00:00+08:00');
 const usClose=time('2026-11-11T05:00:00+08:00');
 const service=createService(async url=>{
  const params=new URL(url).searchParams;
  assert.equal(params.get('fltt'),'2');
  assert.deepEqual(params.get('secids')?.split(','),[
   '100.N225','100.KS11','100.HSI','124.HSTECH','100.TWII','103.ES00Y','103.NQ00Y','122.XAU',
  ]);
  return JSON.stringify({data:{diff:[
   {f13:100,f12:'N225',f2:60000.12,f3:-2,f124:currentAsia},
   {f13:100,f12:'KS11',f2:5000,f3:-1,f124:currentAsia},
   {f13:124,f12:'HSTECH',f2:5400.23,f3:-.75,f124:currentAsia},
   {f13:100,f12:'HSI',f2:22000,f3:1,f124:previousAsia},
   {f13:100,f12:'TWII',f2:40000,f3:'-',f124:currentAsia},
   {f13:100,f12:'AS51',f2:9120,f3:0,f124:currentAsia},
   {f13:100,f12:'SPX',f2:7400,f3:.06,f124:usClose},
   {f13:100,f12:'NDX',f2:24773.02,f3:.34,f124:usClose},
   {f13:103,f12:'ES00Y',f2:7332.5,f3:-1.25,f124:currentAsia},
   {f13:103,f12:'NQ00Y',f2:27043.75,f3:-2.2,f124:currentAsia},
   {f13:100,f12:'XAU',f2:1,f3:0,f124:currentAsia},
   {f13:122,f12:'XAU',f2:3650.15,f3:-1.26,f124:usClose},
  ]}});
 });
 const market=await service.globalMarket();
 assert.deepEqual(market.quotes.map(quote=>quote.code),['N225','KS11','HSI','HSTECH','ES00Y','NQ00Y','XAU']);
 assert.match(market.warnings[0],/7\/8/);
 assert.equal(market.quotes[0].price,60000.12);
 assert.equal(market.quotes[3].price,5400.23);
 assert.deepEqual(market.quotes.filter(quote=>quote.region==='us-futures').map(({code,date})=>[code,date]),[
  ['ES00Y','2026-11-11'],['NQ00Y','2026-11-11'],
 ]);
 const gold=market.quotes.at(-1);
 assert.equal(gold?.name,'现货黄金');
 assert.equal(gold?.price,3650.15);
 assert.equal(gold?.date,'2026-11-11');
 assert.deepEqual(marketBreadth(market.quotes),{date:'2026-11-11',up:0,down:3,flat:0,count:3,total:5,direction:'down'});
});
