import {HOLDER_HISTORY_NOTE} from '../shared/disclosure.ts';
import {ETFS,INSTRUMENTS,findEtf} from '../shared/catalog.ts';
import {minuteSession,shanghaiMinute} from '../shared/chartTimeline.ts';
import {CHINEXT_MOMENTUM_INSTRUMENTS,CHINEXT_MOMENTUM_SYMBOL,CHINEXT_MOMENTUM_TIME,evaluateChinextMomentum,type ChinextMomentum} from '../shared/chinextMomentum.ts';
import {GLOBAL_INSTRUMENTS,GLOBAL_MARKET_REFRESH_MS,type GlobalMarket} from '../shared/globalMarket.ts';
import {bollinger,rsi,closedBars} from '../shared/indicators.ts';
import {parseTechIndex,strategyReference,techIndexUrl} from './strategyReference.ts';
import {createExecutionHistory} from './executionHistory.ts';
import {CHECK_WINDOW} from '../shared/focusStrategy.ts';
import {withRelativeVolume} from '../shared/intradayContext.ts';
import type {Mode,Period,MarketData,ChartData,HolderData,Envelope} from '../shared/types.ts';
import {parseTencentQuotes,parseBars,parseMinute,parseHolders,parseGlobalQuotes,number} from './parsers.ts';
export function validateRequest(symbol:string,period:string,mode:string='live'):void{
 if(!findEtf(symbol))throw new Error('不支持的ETF代码');
 if(!['minute','m5','day'].includes(period))throw new Error('不支持的时间周期');
 if(mode!=='live')throw new Error('无效数据模式');
}
export function createService(fetchText:(url:string,encoding?:string)=>Promise<string>,executionFile?:URL){
 const cache=new Map<string,{until:number;value:unknown}>();const pending=new Map<string,Promise<any>>();
 async function cached<T>(key:string,ttl:number|((value:T)=>number),fn:()=>Promise<T>):Promise<T>{
  const hit=cache.get(key);if(hit&&hit.until>Date.now())return hit.value as T;
  const running=pending.get(key);if(running)return running;
  const task=fn().then(value=>{cache.set(key,{value,until:Date.now()+(typeof ttl==='number'?ttl:ttl(value))});return value;}).finally(()=>pending.delete(key));
  pending.set(key,task);return task;
 }
 function meta(mode:Mode,source:string,sourceUrl:string):Envelope{return {mode,source,sourceUrl,fetchedAt:new Date().toISOString(),warnings:[]};}
 function readChart(symbol:string,period:Period,mode:Mode='live'):Promise<ChartData>{
  return cached(`chart:${mode}:${symbol}:${period}`,45000,async()=>{
   const sourceUrl=period==='minute'?`https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=${symbol}`:period==='m5'?`https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${symbol},m5,,320`:`https://ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,,,120,qfq`;
   const data=JSON.parse(await fetchText(sourceUrl));
   const parsed=period==='minute'?parseMinute(data,symbol):parseBars(data,symbol,period);
   const bars=period==='m5'?withRelativeVolume(parsed).slice(-180):parsed;
   if(!bars.length)throw new Error('暂无可用图表数据');
   const completed=closedBars(bars,period);const prices=completed.map(b=>b.close);
   return {...meta(mode,'腾讯财经 · 公开K线',sourceUrl),symbol,period,bars,rsi:rsi(prices),bands:bollinger(prices),indicatorTime:completed.at(-1)?.time??null};
  });
 }
 async function referenceFor(symbol:string){
  if(symbol==='sh513130'){
   return cached('reference:HSTECH',45000,async()=>{
    const bars=parseTechIndex(JSON.parse(await fetchText(techIndexUrl(320))));
    if(!bars.length)throw new Error('恒生科技指数缺失');
    return strategyReference('HSTECH',bars);
   });
  }
  const [benchmark,daily]=await Promise.all([
   readChart('sh000300','m5'),readChart(symbol,'day'),
  ]);
  const confirmed=(data:ChartData)=>data.bars.filter(b=>data.indicatorTime&&b.time<=data.indicatorTime);
  return strategyReference('sh000300',confirmed(benchmark),confirmed(daily));
 }
 async function market(mode:Mode='live'):Promise<MarketData>{
   if(mode!=='live')throw new Error('无效数据模式');
   return cached('market:'+mode,800,async()=>{
    const sourceUrl='https://qt.gtimg.cn/q='+INSTRUMENTS.map(e=>e.symbol).join(',');
    const quotes=parseTencentQuotes(await fetchText(sourceUrl,'gb18030'));
    if(!quotes.length)throw new Error('公开数据源暂未返回有效行情，请稍后重试');
    const result={...meta(mode,'腾讯财经 · 公开行情',sourceUrl),quotes};
    if(quotes.length<INSTRUMENTS.length)result.warnings.push(`仅获取到${quotes.length}/${INSTRUMENTS.length}个标的行情，缺失标的不参与统计`);
    return result;
   });
  }
 const executions=createExecutionHistory(executionFile);
 async function attachExecutions(data:ChartData):Promise<ChartData>{
  await executions.ready;
  const end=data.indicatorTime;
  if(end&&!executions.checks.has(end)&&Date.now()-Date.parse(end)<=CHECK_WINDOW){
   const quotes=await market().catch(()=>null);
   const quote=quotes?.quotes.find(q=>q.symbol==='sh513130');
   if(quote)await executions.record(end,quote,Date.now());
  }
  const warnings=executions.failed?[...data.warnings,'盘口记录不可用，重启后可能丢失']:data.warnings;
  return {...data,warnings,bars:data.bars.map(bar=>{
   const execution=executions.checks.get(bar.time);
   return execution?{...bar,execution}:bar;
  })};
 }
 return {
  market,
  async globalMarket():Promise<GlobalMarket>{
   return cached('global-market',GLOBAL_MARKET_REFRESH_MS,async()=>{
    const codes=GLOBAL_INSTRUMENTS.map(instrument=>`${instrument.market}.${instrument.code}`).join(',');
    const sourceUrl=`https://push2.eastmoney.com/api/qt/ulist.np/get?secids=${codes}&fields=f2,f3,f12,f13,f124&fltt=2`;
    const quotes=parseGlobalQuotes(JSON.parse(await fetchText(sourceUrl)));
    if(!quotes.length)throw new Error('未取得有效的外围行情');
    const result={...meta('live','东方财富 · 外围行情',sourceUrl),quotes};
    if(quotes.length<GLOBAL_INSTRUMENTS.length)result.warnings.push(`已取得 ${quotes.length}/${GLOBAL_INSTRUMENTS.length} 个标的行情，缺失数据未纳入比较`);
    return result;
   });
  },
  async chart(symbol:string,period:Period,mode:Mode='live'):Promise<ChartData>{
   validateRequest(symbol,period,mode);
   const chart=readChart(symbol,period,mode);
   if(period!=='m5'||!['sh510300','sz159915','sh513130'].includes(symbol))return chart;
   const [data,reference]=await Promise.all([symbol==='sh513130'?chart.then(attachExecutions):chart,referenceFor(symbol).catch(()=>undefined)]);
   return reference?{...data,reference}:{...data,warnings:[...data.warnings,'参照行情不全，暂停新增买点']};
  },
  async chinextMomentum(now=Date.now()):Promise<ChinextMomentum>{
   const minute=await readChart(CHINEXT_MOMENTUM_SYMBOL,'minute');
   const {date,times,bars}=minuteSession(closedBars(minute.bars,'minute',now));
   const today=shanghaiMinute(new Date(now).toISOString()).slice(0,10);
   if(!date)return {date:today,state:'waiting'};
   const index=times.indexOf(CHINEXT_MOMENTUM_TIME);
   const snapshot=bars[index];
   const hasLaterMinute=bars.slice(index+1).some(Boolean);
   if(!snapshot||!hasLaterMinute){
    const waiting=date===today&&now<Date.parse(`${date}T15:00:00+08:00`)&&!hasLaterMinute;
    return {date,state:waiting?'waiting':'unavailable'};
   }
   return cached<ChinextMomentum>(`chinext-momentum:${date}:${snapshot.close}`,value=>value.state==='evaluated'?5*60000:45000,async()=>{
    const load=async(symbol:string)=>{
     const [intraday,daily]=await Promise.all([
      symbol===CHINEXT_MOMENTUM_SYMBOL?minute:readChart(symbol,'minute'),readChart(symbol,'day'),
     ]);
     return {minute:intraday.bars,daily:daily.bars};
    };
    const [chinext,nasdaq,shanghai]=await Promise.all(CHINEXT_MOMENTUM_INSTRUMENTS.map(({symbol})=>load(symbol)));
    return evaluateChinextMomentum(date,[chinext,nasdaq,shanghai]);
   });
  },
  async holders(symbol:string,mode:Mode='live'):Promise<HolderData>{
   validateRequest(symbol,'day',mode);
   return cached(`holders:${mode}:${symbol}`,21600000,async()=>{
    const code=findEtf(symbol)!.code,sourceUrl=`https://stock.finance.sina.com.cn/fundInfo/view/FundInfo_JJCYR.php?symbol=${code}`;
    const info=meta(mode,'新浪财经 · 十大持有人（转载披露）',sourceUrl);
    const data=parseHolders(await fetchText(sourceUrl,'gb18030'));
    if(data.previousReportDate){
     try {
      const url=`https://stock.finance.sina.com.cn/fundInfo/api/openapi.php/CaihuiFundInfoService.getFundHolder?symbol=${code}&date=${data.previousReportDate}`;
      const previous=JSON.parse(await fetchText(url));const rows=previous?.result?.data;
      if(Array.isArray(rows)&&rows.length){for(const holder of data.holders){const old=rows.find((r:any)=>r.cyrmc===holder.name);const shares=number(old?.cyfe);if(shares!==null)holder.delta=holder.shares-shares;}}
      else info.warnings.push('上期持有人数据不可用，份额变化暂不计算');
     }catch {info.warnings.push('上期持有人数据不可用，份额变化暂不计算');}
    }
    info.warnings.push(HOLDER_HISTORY_NOTE,'转载数据请以基金管理人正式报告核验；历史份额变化不等于期间买卖成交量');
    return {...info,symbol,...data};
   });
  }
 };
}
