import {GlobalOutlined} from '@ant-design/icons';
import {GLOBAL_INSTRUMENTS,GLOBAL_MARKET_REFRESH_MS,globalMarketDate,marketBreadth,type GlobalMarket,type GlobalQuote} from '../../shared/globalMarket.ts';
import type {Quote} from '../../shared/types.ts';
import {clock,pct,tone} from '../format.ts';

function breadthText(breadth:ReturnType<typeof marketBreadth>){
 if(!breadth.date)return '行情待更新';
 const counts=`${breadth.up} 涨 · ${breadth.down} 跌${breadth.flat?` · ${breadth.flat} 平`:''}`;
 const coverage=breadth.count<breadth.total?` · 同日样本 ${breadth.count}/${breadth.total}`:'';
 return `${breadth.date} · ${counts}${coverage}`;
}

function marketReading(asia:ReturnType<typeof marketBreadth>,selected:Quote|undefined){
 if(!selected||!asia.date)return null;
 const date=globalMarketDate(Date.parse(selected.time),'asia');
 if(date!==asia.date)return `${selected.shortName} 与亚太样本的交易日期不同`;
 const direction=tone(selected.changePct);
 if(direction==='neutral')return `${selected.shortName} 较昨收持平`;
 if(asia.direction==='unknown')return '亚太样本数据不足，方向待确认';
 if(asia.direction==='mixed')return '亚太样本涨跌分化';
 return `${selected.shortName} ${pct(selected.changePct)}，${direction===asia.direction
  ?`与亚太样本多数同向${direction==='down'?'走弱':'走强'}`
  :`与亚太样本多数反向`}`;
}

export function GlobalMarketPanel({data,selected,loading,error}:{data:GlobalMarket|null;selected?:Quote;loading:boolean;error:string}){
 const quotes=data?.quotes??[];
 const byCode=new Map(quotes.map(quote=>[quote.code,quote]));
 const asia=marketBreadth(quotes,'asia'),us=marketBreadth(quotes,'us');
 const reading=error?null:marketReading(asia,selected);
 const quoteTime=(quote:GlobalQuote)=>{
  const date=globalMarketDate(Date.parse(quote.time),'asia').slice(5);
  const time=clock(quote.time);
  return `${date} ${quote.region==='us-futures'?time:time.slice(0,5)}`;
 };
 return <section className="panel global-market-panel" aria-label="外围市场">
  <div className="panel-header"><h3><GlobalOutlined/> 外围市场</h3><span className="global-market-caption">每 {GLOBAL_MARKET_REFRESH_MS/1000} 秒刷新 · 行情可能延迟</span></div>
  {reading&&<p className="global-market-reading">{reading}。</p>}
  {(error||(!quotes.length&&loading)||!!data?.warnings?.length)&&<p className="global-market-status" role="status">{
   error?(quotes.length?'更新失败，显示上次取得的行情。':error):data?.warnings?.join('；')||'正在读取外围市场行情…'
  }</p>}
  <div className="global-market-groups">
   {([{region:'asia',title:'亚太',breadth:asia},{region:'us',title:'美股指数与期货（含夜盘）',breadth:us},{region:'commodity',title:'贵金属',breadth:null}] as const).map(({region,title,breadth})=><section className="global-market-group" key={region}>
    <div className="global-market-group-heading"><h4>{title}</h4>{breadth&&<span>{region==='us'?'现货 · ':''}{breadthText(breadth)}</span>}</div>
    <div className="global-market-quotes">{GLOBAL_INSTRUMENTS.filter(instrument=>instrument.region===region||(region==='us'&&instrument.region==='us-futures')).map(instrument=>{
     const quote=byCode.get(instrument.code);
     const price=quote?.price.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
     const change=pct(quote?.changePct),color=tone(quote?.changePct);
     return <div className="global-market-quote" key={instrument.code}>
      <span>{instrument.name}</span>
      {instrument.region==='commodity'?<>
       <strong>{price??'—'}</strong>
       <small>{quote?<><span className={color}>{change}</span><time dateTime={quote.time}>{quoteTime(quote)}</time></>:'暂无行情'}</small>
      </>:<>
       <strong className={color}>{change}</strong>
       <small>{quote?<><span>{price}</span><time dateTime={quote.time}>{quoteTime(quote)}</time></>:'暂无行情'}</small>
      </>}
     </div>;
    })}</div>
   </section>)}
  </div>
  <div className="global-market-source"><span>报价时间为北京时间 · 美股现货涨跌统计按纽约交易日</span><a href="https://quote.eastmoney.com/center/gridlist.html#global_0" target="_blank" rel="noreferrer">东方财富</a></div>
 </section>;
}
