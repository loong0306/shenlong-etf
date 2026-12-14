import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright';
import {quoteSamples} from '../tests/fixtures.ts';
import {FIVE_MINUTES} from '../shared/comparison.ts';
import {rsi} from '../shared/indicators.ts';
const base=process.env.APP_URL??'http://127.0.0.1:5173';
const artifacts=process.env.ARTIFACT_DIR??'artifacts';
const now=Date.parse('2026-11-11T14:11:00+08:00');
const values=[...Array.from({length:18},(_,i)=>4-i*.001),4,...Array.from({length:11},(_,i)=>4.001+i*.001),4.020,4.018,4.024,4.027,4.019,4.017,4.015,4.012];
const stamp=minute=>`2026-11-11T${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}:00+08:00`;
const candles=values.map((close,i)=>{
 const open=values[i-1]??close;
 return {time:stamp(FIVE_MINUTES[i]),open,close,high:+(Math.max(open,close)+.001).toFixed(3),low:+(Math.min(open,close)-.001).toFixed(3),volume:10000,amount:40000,relativeVolume:1.25};
});
const withPrior=[{...candles[0],time:'2026-11-10T15:00:00+08:00'},...candles];
const reference={index:'sh000300',daily:Array.from({length:20},(_,i)=>({time:new Date(Date.UTC(2026,10,i-9)).toISOString().slice(0,10),close:4})),
 points:candles.map(b=>({time:b.time,close:4000}))};
const dailyCandles=[...Array(20).fill(4),4.06,4.05,3.99].map((close,i)=>({
 time:`2026-10-${String(i+1).padStart(2,'0')}`,open:close,close,high:close+.005,low:close-.005,
 volume:i===20?16000:i===21?8000:10000,amount:null,
}));
const minuteBar=(m,i)=>({time:stamp(m),open:4,close:4+Math.sin(i/12)*.004,high:4.01,low:3.99,volume:1000,amount:4000,average:4});
const minutes=Array.from({length:282},(_,i)=>570+i).filter(m=>m<=690||m>=780).map(minuteBar);
const momentumBar={time:stamp(890),open:4,close:4.01,high:4.01,low:4,volume:1000,amount:4010,average:4};
const chinextMinutes=[...minutes,...Array.from({length:40},(_,i)=>i+852).map((m,i)=>m===890?momentumBar:minuteBar(m,minutes.length+i))];
let momentumState='waiting';
let missingAlertMinute=false;
let technicalCutoff=null;
let peerLag=false;
let hkBook=false;
const hkTimes=FIVE_MINUTES.map(stamp);
const hkBars=[...Array(48).fill(.445),.445,.444,.443,.442,.441,.440,.439,.446].map((close,i)=>({
 time:i<48?hkTimes[i].replace('11-11','11-10'):hkTimes[i-48],close,open:close,high:close+.001,low:close-.001,amount:null,volume:100,relativeVolume:1.5,
}));
const hkReference={index:'HSTECH',daily:[],points:hkBars.map((b,i)=>({time:b.time,close:4000+i}))};
const envelope={mode:'live',source:'受控图表测试数据',sourceUrl:'https://example.com',fetchedAt:new Date(now).toISOString(),warnings:[]};
fs.mkdirSync(artifacts,{recursive:true});
const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_EXECUTABLE_PATH??'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
const page=await browser.newPage({viewport:{width:1512,height:1080}});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.clock.install({time:new Date(now)});
await page.route('**/api/**',async route=>{
 const url=new URL(route.request().url()),symbol=url.pathname.split('/').at(-1);
 if(url.pathname==='/api/market')return route.fulfill({json:{...envelope,quotes:quoteSamples().map(q=>({...q,time:new Date(now).toISOString()}))}});
 if(url.pathname==='/api/chinext-momentum'){
  const date='2026-11-11';
  return route.fulfill({json:momentumState==='waiting'?{date,state:'waiting'}:{
   date,state:'evaluated',time:momentumBar.time,price:momentumBar.close,baselineDate:'2026-10-09',
   returns:momentumState==='triggered'?[1.25,.55,-.35]:[.55,1.25,-.35],triggered:momentumState==='triggered',
  }});
 }
 if(url.pathname.startsWith('/api/chart/')){
  const period=url.searchParams.get('period');
  if(period==='m5'&&['sh513130','sh513010'].includes(symbol)){
   const bars=hkBars.map((b,i)=>symbol==='sh513130'?{...b}:{...b,close:.44+i*.001});
   const last=bars.at(-1);
   if(hkBook&&symbol==='sh513130')last.execution={quoteTime:last.time,checkedAt:Date.parse(last.time)+5000,ask:.447,blocked:false,text:'IOPV 0.4468'};
   return route.fulfill({json:{...envelope,symbol,period,bars,rsi:50,bands:null,indicatorTime:last.time,reference:hkReference}});
  }
  const bars=period==='minute'?(symbol==='sz159915'&&momentumState!=='waiting'?chinextMinutes:
   missingAlertMinute?minutes.filter(bar=>bar.time!==stamp(800)):minutes):period==='day'
   ?(symbol==='sh510300'?dailyCandles:dailyCandles.slice(0,20))
   :(symbol==='sh510300'?withPrior:candles.map(b=>({...b,close:4})));
  const indicatorTime=period==='m5'&&symbol==='sh510500'&&peerLag?stamp(660):
   (period==='m5'&&symbol==='sh510300'?technicalCutoff:null)??bars.at(-1).time;
  const value=period==='m5'?rsi(bars.filter(bar=>bar.time<=indicatorTime).map(bar=>bar.close)):50;
  return route.fulfill({json:{...envelope,symbol,period,bars,rsi:value,bands:null,indicatorTime,reference:period==='m5'&&symbol==='sh510300'?reference:undefined}});
 }
 if(url.pathname.startsWith('/api/holders/'))return route.fulfill({json:{...envelope,symbol,reportDate:'2025-12-31',previousReportDate:null,holders:[{name:'受控测试机构',shares:100,ratio:1,national:false,delta:null}]}});
 if(url.pathname.startsWith('/api/turnover/'))return route.fulfill({json:{...envelope,symbol,today:'2026-11-11',days:[],sampleCount:0,baselineDates:[],average:[]}});
 if(url.pathname.startsWith('/api/shares/'))return route.fulfill({json:{...envelope,symbol,points:[{date:'2026-11-10',shares:1000}],change:null,changePct:null}});
 return route.fulfill({json:[]});
});
const chartState=()=>page.evaluate(async()=>{
 const ec=await import('/node_modules/.vite/deps/echarts_core.js');
 const chart=ec.getInstanceByDom(document.querySelector('.price-chart'));
 if(!chart)return null;
 const option=chart.getOption();
 return {axis:option.xAxis[0].data,prices:option.series[0].data,volumes:option.series[1].data,points:option.series[0].markPoint?.data??[]};
});
const waitForChart=name=>page.getByRole('img',{name}).locator('canvas').first().waitFor();
const refreshDashboard=()=>page.locator('.heading-actions').getByRole('button').last().click();
const markerPosition=(index=0)=>page.evaluate(async index=>{
 const ec=await import('/node_modules/.vite/deps/echarts_core.js');
 const chart=ec.getInstanceByDom(document.querySelector('.price-chart'));
 const point=chart.getOption().series[0].markPoint.data[index];
 const pixel=chart.convertToPixel({seriesIndex:0},point.coord);
 const rect=chart.getDom().getBoundingClientRect();
 return {x:rect.left+pixel[0]+point.symbolOffset[0],y:rect.top+pixel[1]+point.symbolOffset[1]};
},index);
try{
 await page.goto(base,{waitUntil:'networkidle'});
 await page.locator('.price-chart canvas').waitFor();
 await page.getByRole('status').filter({hasText:'最新确认'}).waitFor();
 const minute=await chartState();
 assert.equal(minute.axis.length,242);assert.equal(minute.axis[0],'09:30');assert.equal(minute.axis.at(-1),'15:00');
 assert.equal(minute.prices.at(-1),null);assert.equal(minute.volumes.at(-1),null);
 assert.deepEqual(minute.points.map(p=>[p.name,p.coord[0]]),[
  ['开仓观察','11:05'],['动能降温','13:55'],['风险预警','14:05'],
  ['超卖预警','10:40'],['超买预警','13:20'],
 ]);
 for(const point of minute.points)assert.equal(point.coord[1],minute.prices[minute.axis.indexOf(point.coord[0])]);
 assert.equal(minute.points[3].value,3.987,'the tooltip reference price comes from the closed 5-minute candle');
 await page.locator('.trade-observation').getByText('图中最近预警 · 超买预警',{exact:true}).waitFor();
 const context=page.locator('.trade-strategy-details');
 assert.match(await context.locator('summary').innerText(),/14:10.*宽基 ETF 短线震荡.*VWAP.*量比 1.25×.*ATR/);
 assert.match(await page.locator('.trade-observation.risk').innerText(),/触发时.*VWAP.*量比 1.25×/);
 assert.match(await context.locator('summary').innerText(),/今日新增，暂不可卖/);
 await context.locator('summary').click();
 assert.match(await context.locator('dl').innerText(),/510050.*510500.*159915/);
 assert.doesNotMatch(await context.locator('dl').innerText(),/510300/);
 await context.locator('summary').click();
 await page.locator('.chart-panel').screenshot({path:`${artifacts}/chart-minute-observations.png`});
 const alertMarker=await markerPosition(3);
 await page.mouse.move(alertMarker.x,alertMarker.y);
 await page.locator('.price-chart').getByText('RSI(14) 0.00 低于 30',{exact:false}).waitFor();
 await page.getByRole('checkbox',{name:'RSI 预警'}).uncheck();
 assert.equal((await chartState()).points.length,3);
 await page.getByRole('checkbox',{name:'买卖观察点'}).uncheck();
 assert.equal(await context.count(),0);
 assert.equal((await chartState()).points.length,0);
 await page.getByRole('checkbox',{name:'RSI 预警'}).check();
 assert.deepEqual((await chartState()).points.map(point=>point.name),['超卖预警','超买预警']);
 await page.getByRole('checkbox',{name:'买卖观察点'}).check();
 console.log('PASS minute chart anchors RSI alerts and later trade confirmations at the corresponding minute, with independent toggles');

 technicalCutoff=stamp(845);
 await refreshDashboard();
 await page.locator('.strategy-card').filter({hasText:'风险预警'}).waitFor();
 await page.getByRole('menuitem').filter({hasText:'预警中心'}).click();
 await page.locator('.alerts-toolbar').getByText('风险',{exact:true}).click();
 await page.locator('.ant-table-row').filter({hasText:'风险预警'}).getByRole('button',{name:'沪深300ETF华泰柏瑞'}).click();
 await context.getByText(/今日新增，暂不可卖/).waitFor();
 technicalCutoff=null;
 console.log('PASS a fresh T+1 risk is visible on the radar and links back from filtered history');

 peerLag=true;
 await refreshDashboard();
 await context.getByText(/参照行情不全，暂不确认开仓/).waitFor();
 assert.deepEqual((await chartState()).points.map(p=>p.name),['超卖反弹','动能降温','减仓观察','超卖预警','超买预警']);
 peerLag=false;
 await refreshDashboard();
 await context.getByText(/宽基 ETF 短线震荡/).waitFor();
 assert.equal((await chartState()).points[0].name,'开仓观察');
 console.log('PASS delayed peer data blocks entry while RSI alerts and the protective exit remain visible');

 missingAlertMinute=true;
 await refreshDashboard();
 await waitForChart(/3个买卖观察点，1个 RSI 预警/);
 assert.equal((await chartState()).prices[minute.axis.indexOf('13:20')],null);
 missingAlertMinute=false;
 await refreshDashboard();
 await waitForChart(/3个买卖观察点，2个 RSI 预警/);
 await page.getByRole('button',{name:'设置预警规则'}).click();
 await page.getByRole('spinbutton',{name:'超买阈值'}).fill('98');
 await page.getByRole('button',{name:'保存规则'}).click();
 await waitForChart(/1个买卖观察点，1个 RSI 预警/);
 assert.deepEqual((await chartState()).points.map(point=>point.name),['开仓观察','超卖预警']);
 await page.getByRole('button',{name:'设置预警规则'}).click();
 await page.getByRole('spinbutton',{name:'超买阈值'}).fill('70');
 await page.getByRole('button',{name:'保存规则'}).click();
 await waitForChart(/3个买卖观察点，2个 RSI 预警/);
 console.log('PASS missing minute leaves a gap, and thresholds recalculate warnings and confirmations together');

 await page.locator('.chart-controls').getByText('5分钟',{exact:true}).click();
 await waitForChart(/39条数据/);
 assert.equal((await chartState()).points.length,3);
 const marker=await markerPosition();
 await page.mouse.move(marker.x,marker.y);
 await page.getByText('收盘后确认，实际成交价可能不同',{exact:false}).last().waitFor({timeout:5000});
 const coolingMarker=await markerPosition(1);
 await page.mouse.move(coolingMarker.x,coolingMarker.y);
 await page.getByText('参考回踩低点 4.017',{exact:false}).last().waitFor({timeout:5000});
 await page.locator('.chart-panel').screenshot({path:`${artifacts}/chart-m5-observations.png`});
 await page.getByRole('checkbox',{name:'买卖观察点'}).uncheck();assert.equal((await chartState()).points.length,0);
 await page.getByRole('checkbox',{name:'买卖观察点'}).check();assert.equal((await chartState()).points.length,3);
 console.log('PASS 5-minute markers, hover explanation and show/hide toggle');
 await page.locator('.chart-controls').getByText('日K',{exact:true}).click();
 await waitForChart(/23条数据/);
 const daily=await chartState();
 assert.equal(await context.count(),0);
 assert.deepEqual(daily.points.map(p=>[p.name,...p.coord]),[
  ['开仓观察','2026-10-21',4.06],['形态观察','2026-10-22',4.05],['卖出观察','2026-10-23',3.99],
 ]);
 await page.locator('.trade-observation').getByText('收盘跌破 MA20',{exact:false}).waitFor();
 await page.locator('.price-chart').scrollIntoViewIfNeeded();
 const dailyMarker=await markerPosition();
 await page.mouse.move(dailyMarker.x,dailyMarker.y);
 await page.getByText('MA20 放量突破，收盘站上均线',{exact:false}).last().waitFor({timeout:5000});
 await page.getByRole('checkbox',{name:'买卖观察点'}).uncheck();assert.equal((await chartState()).points.length,0);
 await page.getByRole('checkbox',{name:'买卖观察点'}).check();assert.equal((await chartState()).points.length,3);
 await page.locator('.chart-panel').screenshot({path:`${artifacts}/chart-daily-observations.png`});
 await page.getByRole('row',{name:'选择创业板ETF易方达'}).click();
 await waitForChart(/创业板ETF易方达.*20条数据/);
 assert.equal((await chartState()).points.length,0);
 console.log('PASS daily markers, tooltips and ETF switching');
 await page.locator('.chart-controls').getByText('分时',{exact:true}).click();
 await waitForChart(/创业板ETF易方达.*完整交易时间/);
 assert.equal((await chartState()).points.length,0);
 await page.getByText(/^14:50 近月强弱 · 等待 \d{2}:\d{2} 行情确认$/).waitFor();
 await page.getByRole('row',{name:'选择沪深300ETF华泰柏瑞'}).click();
 await waitForChart(/沪深300ETF华泰柏瑞.*完整交易时间/);
 await page.clock.fastForward(8*60000);
 await page.getByText('历史观察 · 风险预警',{exact:true}).waitFor();
 console.log('PASS stale observation is explicitly historical');
 await page.setViewportSize({width:390,height:844});await page.waitForTimeout(400);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 const mobile=await chartState();assert.equal(mobile.axis.at(-1),'15:00');assert.equal(mobile.points.length,5);
 await page.locator('.chart-panel').screenshot({path:`${artifacts}/chart-mobile-observations.png`});
 await context.locator('summary').click();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await context.locator('summary').click();
 await page.locator('.chart-controls').getByText('日K',{exact:true}).click();
 await waitForChart(/23条数据/);
 assert.equal((await chartState()).points.length,3);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.locator('.chart-panel').screenshot({path:`${artifacts}/chart-mobile-daily-observations.png`});

 await page.setViewportSize({width:1512,height:1080});
 technicalCutoff=stamp(815);
 await refreshDashboard();
 await page.locator('.signal-card').filter({hasText:'超买观察'}).click();
 await waitForChart(/沪深300ETF华泰柏瑞.*1个买卖观察点，2个 RSI 预警/);
 assert.deepEqual((await chartState()).points.map(point=>point.name),['开仓观察','超卖预警','超买预警']);
 console.log('PASS the signal radar opens the minute chart, and a cached forming snapshot adds no confirmation');

 await page.clock.setSystemTime(new Date(stamp(892)));
 momentumState='triggered';
 await page.getByRole('row',{name:'选择创业板ETF易方达'}).click();
 await page.getByText('14:50 近月强弱 · 创业板领涨，条件成立',{exact:true}).waitFor();
 await waitForChart(/创业板ETF易方达.*1个买卖观察点/);
 const momentum=(await chartState()).points;
 assert.deepEqual(momentum.map(p=>[p.name,...p.coord]),[['14:50 近月领涨','14:50',4.01]]);
 await page.locator('.price-chart').scrollIntoViewIfNeeded();
 const momentumPosition=await markerPosition();
 await page.mouse.move(momentumPosition.x,momentumPosition.y);
 await page.locator('.price-chart').getByText('基准收盘日 2026-10-09').waitFor({timeout:5000});
 await page.locator('.chart-panel').screenshot({path:`${artifacts}/chart-chinext-momentum.png`});
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.getByRole('checkbox',{name:'买卖观察点'}).uncheck();
 assert.equal((await chartState()).points.length,0);
 await page.getByRole('checkbox',{name:'买卖观察点'}).check();
 momentumState='below';
 await page.clock.fastForward(61000);
 await page.getByText('14:50 近月强弱 · 条件未满足',{exact:true}).waitFor();
 assert.equal((await chartState()).points.length,0);
 await page.locator('.chart-controls').getByText('5分钟',{exact:true}).click();
 await waitForChart(/创业板ETF易方达.*38条数据/);
 assert.equal(await page.locator('.momentum-observation').count(),0);
 console.log('PASS 159915 momentum waits for 14:50, plots only qualifying comparisons, and stays on the minute chart');
 await page.getByRole('row',{name:'选择恒生科技ETF华泰柏瑞'}).click();
 await page.locator('.chart-controls').getByText('分时',{exact:true}).click();
 await context.locator('summary').getByText(/恒生科技 · 跨市联动/).waitFor();
 await page.locator('.trade-observation.candidate').filter({hasText:'未取得该时点有效盘口'}).waitFor();
 assert.ok(!(await chartState()).points.some(p=>p.name==='开仓观察'));
 hkBook=true;
 await refreshDashboard();
 await context.getByText(/日内.*0.447/).waitFor();
 assert.ok((await chartState()).points.some(p=>p.name==='开仓观察'));
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 console.log('PASS a missing 513130 book suppresses entry, the captured ask anchors the confirmed position');
 assert.deepEqual(errors,[]);
 console.log('PASS mobile full axis and markers; no horizontal page overflow or runtime errors');
}catch(error){console.log('BROWSER_DIAGNOSTIC',JSON.stringify({errors,body:(await page.locator('body').innerText()).slice(0,2000)}));await page.screenshot({path:`${artifacts}/chart-check-failure.png`,fullPage:true});throw error;}finally{await browser.close();}
