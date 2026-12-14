import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import * as echarts from 'echarts/core';
import {LineChart,BarChart,CandlestickChart} from 'echarts/charts';
import {GridComponent,TooltipComponent,DataZoomComponent,MarkLineComponent,MarkPointComponent} from 'echarts/components';
import {CanvasRenderer} from 'echarts/renderers';
import {Checkbox,Empty,Spin} from 'antd';
import type {ChartData,Quote,Rules} from '../../shared/types.ts';
import {bandSeries,isFresh} from '../../shared/indicators.ts';
import {minuteSession,shanghaiMinute} from '../../shared/chartTimeline.ts';
import {CHINEXT_MOMENTUM_INSTRUMENTS,CHINEXT_MOMENTUM_SYMBOL,CHINEXT_MOMENTUM_TIME,type ChinextMomentum} from '../../shared/chinextMomentum.ts';
import {findEtf} from '../../shared/catalog.ts';
import type {IntradayReading} from '../../shared/intradayContext.ts';
import {analyzeIntraday,CONFIRM_BARS,type IntradayAlert,type IntradayResult,type TradeObservation} from '../../shared/tradeObservations.ts';
import {buyRestriction,executionCheck,profiles,protectionLine,type TrackedEntry} from '../../shared/focusStrategy.ts';
import {dailyTradeObservations,type DailyTradeObservation} from '../../shared/dailyTradeObservations.ts';

echarts.use([LineChart,BarChart,CandlestickChart,GridComponent,TooltipComponent,DataZoomComponent,MarkLineComponent,MarkPointComponent,CanvasRenderer]);

type ChartObservation = TradeObservation | DailyTradeObservation;
const markers = {
 risk: {name:'风险预警', label:'险', symbol:'roundRect', rotation:0, offset:[0,-13], position:'top', fill:'#c54a19', text:'#a73610'},
 candidate: {name:'暂缓开仓', label:'缓', symbol:'diamond', rotation:0, offset:[0,13], position:'bottom', fill:'#8793a5', text:'#66768b'},
 entry: {name:'开仓观察', label:'开', symbol:'triangle', rotation:0, offset:[0,13], position:'bottom', fill:'#d94a52', text:'#b73c43'},
 rebound: {name:'超卖反弹', label:'弹', symbol:'circle', rotation:0, offset:[0,13], position:'bottom', fill:'#5375af', text:'#3f608f'},
 setup: {name:'形态观察', label:'形', symbol:'diamond', rotation:0, offset:[0,13], position:'bottom', fill:'#bc831e', text:'#8b5b10'},
 cooling: {name:'动能降温', label:'降', symbol:'diamond', rotation:0, offset:[0,-13], position:'top', fill:'#bc831e', text:'#8b5b10'},
 exit: {name:'减仓观察', label:'减', symbol:'triangle', rotation:180, offset:[0,-13], position:'top', fill:'#138768', text:'#087354'},
};
const alertMarkers = {
 oversold: {name:'超卖预警', label:'超卖', color:'#286f83', position:'top', followUp:'先看 RSI 能否回升，再看收盘能否站上均价、成交量与参照走势能否配合。'},
 overbought: {name:'超买预警', label:'超买', color:'#a15537', position:'bottom', followUp:'超买可在强趋势中延续，留意后续量价、支撑与保护线。'},
} as const;
const momentumName='14:50 近月领涨';
const momentumColor='#6947a8';
const momentumPct=(value:number)=>`${value>0?'+':''}${value.toFixed(3)}%`;

function observationName(point: ChartObservation, daily: boolean) {
 return daily && point.kind==='exit' ? '卖出观察' : markers[point.kind].name;
}

function rsiChange(point: ChartObservation) {
 return 'rsi' in point ? `RSI ${point.previousRsi.toFixed(1)} → ${point.rsi.toFixed(1)}` : null;
}

function alertReading(point:IntradayAlert,rules:Rules) {
 return `RSI(14) ${point.rsi.toFixed(2)} ${point.kind==='oversold'?'低于':'高于'} ${rules[point.kind]}`;
}

export function PriceChart({analysis,data,technicals,quote,loading,switchingTo,bands,rules,now,momentum,momentumError}:{analysis?:IntradayResult;data:ChartData|null;technicals:Record<string,ChartData>;quote?:Quote;loading:boolean;switchingTo?:string;bands:boolean;rules:Rules;now:number;momentum:ChinextMomentum|null;momentumError:string}){
 const ref=useRef<HTMLDivElement>(null);
 const chartRef=useRef<echarts.EChartsType|null>(null);
 const hasBars=Boolean(data?.bars.length);
 const [showPoints,setShowPoints]=useState(true);
 const [showAlerts,setShowAlerts]=useState(true);
 const daily=data?.period==='day';
 const minute=data?.period==='minute';
 const technical=data?.period==='m5'?data:data?technicals[data.symbol]:undefined;
 const validTechnical=!daily&&technical?.symbol===data?.symbol&&technical?.period==='m5'?technical:undefined;
 const session=useMemo(()=>minuteSession(minute?data.bars:[]),[data,minute]);
 const minutePrices=useMemo(()=>{
  const prices=new Map<string,number>();
  for(const bar of session.bars)if(bar)prices.set(shanghaiMinute(bar.time),bar.close);
  return prices;
 },[session]);
 const showMomentum=minute&&data.symbol===CHINEXT_MOMENTUM_SYMBOL;
 const sessionMomentum=showMomentum&&momentum?.date===session.date?momentum:null;
 const comparison=sessionMomentum?.state==='evaluated'?sessionMomentum:null;
 const snapshot=session.bars[session.times.indexOf(CHINEXT_MOMENTUM_TIME)];
 const momentumPoint=comparison?.triggered&&snapshot?.close===comparison.price?comparison:null;
 const intraday=useMemo(()=>validTechnical
  ?analysis??analyzeIntraday(validTechnical.bars,rules,Date.now(),validTechnical.indicatorTime,{symbol:validTechnical.symbol,technicals})
  :null,[analysis,validTechnical,technicals,rules]);
 const reading=intraday?.current;
 const showReading=showPoints&&reading&&(!minute||minutePrices.has(shanghaiMinute(reading.time)));
 const liveReading=reading&&quote&&isFresh(quote.time,now)&&now>=Date.parse(reading.time)&&now-Date.parse(reading.time)<=420000;
 const visibleAlerts=useMemo(()=>minute&&intraday
  ?intraday.alerts.filter(point=>minutePrices.has(shanghaiMinute(point.time)))
  :[],[minute,intraday,minutePrices]);
 const visiblePoints=useMemo<ChartObservation[]>(()=>{
  if(!data)return [];
  if(data.period==='day')return dailyTradeObservations(data.bars,Date.now(),data.indicatorTime);
  if(!intraday)return [];
  const available=minute?minutePrices:new Set(data.bars.map(b=>shanghaiMinute(b.time)));
  return [...intraday.risks,...intraday.observations].filter(p=>available.has(shanghaiMinute(p.time)))
   .sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));
 },[data,intraday,minute,minutePrices]);
 const latestAlert=visibleAlerts.at(-1);
 const latest=visiblePoints.at(-1);
 const latestTrade=minute?visiblePoints.findLast(point=>point.kind==='entry'||point.kind==='exit'):undefined;
 const recent=!daily&&latest&&quote&&isFresh(quote.time,now)&&now-Date.parse(latest.time)>=0&&now-Date.parse(latest.time)<=420000;
 useLayoutEffect(()=>{
  const container=ref.current;
  if(!container||!hasBars)return;
  const chart=echarts.init(container,undefined,{renderer:'canvas'});
  chartRef.current=chart;
  const observer=new ResizeObserver(()=>chart.resize());
  observer.observe(container);
  return()=>{
   observer.disconnect();
   chart.dispose();
   chartRef.current=null;
  };
 },[hasBars]);
 useLayoutEffect(()=>{
  const chart=chartRef.current;
  if(!chart||!data?.bars.length)return;
  const bars=minute?session.bars:data.bars;
  const labels=minute?session.times:data.bars.map(b=>data.period==='day'?b.time.slice(0,10):shanghaiMinute(b.time));
  const bandValues=minute?[]:bandSeries(data.bars,data.period,Date.now());
  const line=(name:string,values:(number|null)[],color:string,dashed=false)=>({name,type:'line' as const,data:values,symbol:'none',lineStyle:{width:1.3,color,type:dashed?'dashed' as const:'solid' as const},itemStyle:{color},connectNulls:false});
  const priceSeries:any=minute?{name:'成交价',type:'line',data:bars.map(b=>b?.close??null),symbol:'none',connectNulls:false,lineStyle:{width:1.7,color:'#3478f6'},itemStyle:{color:'#3478f6'},areaStyle:{color:new echarts.graphic.LinearGradient(0,0,0,1,[{offset:0,color:'rgba(52,120,246,0.13)'},{offset:1,color:'rgba(52,120,246,0)'}])},markLine:quote?{symbol:'none',silent:true,label:{show:false},lineStyle:{color:'#c8cdd6',type:'dashed'},data:[{yAxis:quote.previousClose}]}:undefined}:{name:'价格',type:'candlestick',data:data.bars.map(b=>[b.open,b.close,b.low,b.high]),itemStyle:{color:'#ed5b5b',color0:'#1aa784',borderColor:'#ed5b5b',borderColor0:'#1aa784'}};
  if(showPoints&&visiblePoints.length)priceSeries.markPoint={
   symbolSize:14,
   data:visiblePoints.map(point=>{
    const marker=markers[point.kind], name=observationName(point,daily);
    const time=daily?point.time.slice(0,10):shanghaiMinute(point.time);
    return {
     name,coord:[minute?time.slice(-5):time,minutePrices.get(time)??point.price],value:point.price,
     symbol:marker.symbol,symbolRotate:marker.rotation,symbolOffset:point.kind==='risk'&&visiblePoints.some(p=>p.time===point.time&&p!==point)?[-17,-13]:marker.offset,
     itemStyle:{color:marker.fill,borderColor:'#fff',borderWidth:1},
     label:{show:true,formatter:daily&&point.kind==='exit'?'卖':marker.label,position:marker.position,color:marker.text,fontSize:10},
     tooltip:{trigger:'item',formatter:()=>[
      `<b>${name}</b>`,`${time} · ${daily?'日K':'5分钟'}已收盘`,
      `收盘参考价 ${point.price.toFixed(3)}`,rsiChange(point),point.reason,
      'reading' in point?readingSummary(point.reading):null,
      point.kind==='entry'||point.kind==='exit'?'收盘后确认，实际成交价可能不同':null,
     ].filter(Boolean).join('<br/>')},
    };
   }),
  };
  if(showAlerts&&visibleAlerts.length){
   priceSeries.markPoint??={symbolSize:14,data:[]};
   for(const point of visibleAlerts){
    const marker=alertMarkers[point.kind],time=shanghaiMinute(point.time);
    const coincident=showPoints&&visiblePoints.find(other=>shanghaiMinute(other.time)===time);
    const position=coincident&&markers[coincident.kind].position===marker.position
     ?(marker.position==='top'?'bottom':'top')
     :marker.position;
    priceSeries.markPoint.data.push({
     name:marker.name,coord:[time.slice(-5),minutePrices.get(time)],value:point.price,
     symbol:'circle',symbolSize:10,symbolOffset:[0,position==='top'?-13:13],
     itemStyle:{color:'#fff',borderColor:marker.color,borderWidth:2},
     label:{show:true,formatter:marker.label,position,color:marker.color,fontSize:10},
     tooltip:{trigger:'item',formatter:()=>[
      `<b>${marker.name}</b>`,`${time} · 5分钟已收盘`,
      `收盘参考价 ${point.price.toFixed(3)}`,alertReading(point,rules),
      point.continued?'延续上一交易日的 RSI 区间':null,marker.followUp,
     ].filter(Boolean).join('<br/>')},
    });
   }
  }
  if(showPoints&&momentumPoint){
   priceSeries.markPoint??={symbolSize:14,data:[]};
   priceSeries.markPoint.data.push({
    name:momentumName,coord:[CHINEXT_MOMENTUM_TIME,momentumPoint.price],value:momentumPoint.price,
    symbol:'roundRect',symbolSize:13,symbolOffset:[0,0],
    itemStyle:{color:momentumColor,borderColor:'#fff',borderWidth:1},
    label:{show:true,formatter:'强',position:'inside',color:'#fff',fontSize:9},
    tooltip:{trigger:'item',formatter:()=>[
     `<b>${momentumName}</b>`,`${shanghaiMinute(momentumPoint.time)} · 参考价 ${momentumPoint.price.toFixed(3)}`,
     ...CHINEXT_MOMENTUM_INSTRUMENTS.map(({name},index)=>`${name} ${momentumPct(momentumPoint.returns[index])}`),
     `基准收盘日 ${momentumPoint.baselineDate}`,
    ].join('<br/>')},
   });
  }
  const series:any[]=[priceSeries,{name:'成交量（份）',type:'bar',xAxisIndex:1,yAxisIndex:1,data:bars.map(b=>b?{value:b.volume,itemStyle:{color:b.close>=b.open?'rgba(237,91,91,.55)':'rgba(26,167,132,.55)'}}:null)}];
  if(minute)series.push(line('成交均价',bars.map(b=>b?.average??null),'#e5ad43'));
  else if(bands)series.push(line('BOLL 上轨',bandValues.map(b=>b?.upper??null),'#ad91de',true),line('BOLL 中轨',bandValues.map(b=>b?.middle??null),'#e5ad43'),line('BOLL 下轨',bandValues.map(b=>b?.lower??null),'#ad91de',true));
  chart.setOption({animation:false,textStyle:{fontFamily:'-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif',fontSize:11,color:'#8b94a6'},grid:[{left:64,right:32,top:32,height:'55%'},{left:64,right:32,top:'72%',height:'15%'}],tooltip:{trigger:'axis',axisPointer:{type:'cross'},backgroundColor:'rgba(255,255,255,.97)',borderColor:'#e9edf3',textStyle:{color:'#35425a',fontSize:12},confine:true,extraCssText:'max-width:min(320px, 74vw);white-space:normal;overflow-wrap:anywhere;'},axisPointer:{link:[{xAxisIndex:'all'}]},xAxis:[{type:'category',data:labels,boundaryGap:!minute,axisLine:{lineStyle:{color:'#e8edf3'}},axisTick:{show:false},axisLabel:{show:false}},{type:'category',data:labels,boundaryGap:!minute,gridIndex:1,axisLine:{lineStyle:{color:'#e8edf3'}},axisTick:{show:false},axisLabel:{color:'#98a1af',formatter:(v:string,index:number)=>minute?(index===120?'11:30 / 13:00':v):data.period==='day'?v.slice(5):v.slice(-5),interval:minute?(index:number)=>[0,60,120,181,241].includes(index):'auto',showMinLabel:true,showMaxLabel:true,hideOverlap:true}}],yAxis:[{scale:true,splitNumber:4,axisLabel:{formatter:(v:number)=>v.toFixed(3)},splitLine:{lineStyle:{color:'#f0f2f6',type:'dashed'}},axisLine:{show:false}},{scale:true,gridIndex:1,splitNumber:2,axisLabel:{formatter:(v:number)=>`${(v/10000).toFixed(0)}万`},splitLine:{show:false}}],dataZoom:minute?[]:[{type:'inside',xAxisIndex:[0,1],start:Math.max(0,100-80/bars.length*100),end:100}],series},{notMerge:true});
 },[data,minute,session,minutePrices,quote?.previousClose,bands,showPoints,showAlerts,visiblePoints,visibleAlerts,daily,momentumPoint,rules]);
 const pointCount=showPoints?visiblePoints.length+Number(Boolean(momentumPoint)):0;
 const alertCount=showAlerts?visibleAlerts.length:0;
 const insufficient=validTechnical&&validTechnical.rsi===null;
 const latestRsi=latest?rsiChange(latest):null;
 const dataStatus=daily
  ?(data.indicatorTime?'暂无确认的日线观察点':'已收盘日线暂未就绪')
  :(!validTechnical?'5分钟数据暂未就绪':insufficient?'5分钟样本不足':'暂无确认的买卖观察点');
 return <div className="chart-wrapper">
  <div className="trade-chart-toolbar">
   <div className="trade-chart-toggles">
    {minute&&<Checkbox checked={showAlerts} onChange={e=>setShowAlerts(e.target.checked)}>RSI 预警</Checkbox>}
    <Checkbox checked={showPoints} onChange={e=>setShowPoints(e.target.checked)}>买卖观察点</Checkbox>
   </div>
   <span className="trade-chart-legend">
    <span className="entry-color">▲ 开仓观察</span>
    {!daily&&<span className="rebound-color">● 超卖反弹</span>}
    <span className="exit-color">▼ {daily?'卖出观察':'减仓观察'}</span>
    <span className="setup-color">◆ {daily?'形态观察':'动能降温'}</span>
    {reading?.focus&&<span className="risk-color">■ 风险预警</span>}
    {reading?.focus?.symbol==='sh513130'&&<span>◆ 暂缓开仓</span>}
    {showMomentum&&<span className="momentum-color">■ {momentumName}</span>}
    {showPoints&&<span>{pointCount} 个观察点</span>}
    {minute&&showAlerts&&<>
     <span className="oversold-alert-color">○ 超卖预警</span>
     <span className="overbought-alert-color">○ 超买预警</span>
     <span>{alertCount} 个预警</span>
    </>}
   </span>
  </div>
  <div className="price-chart-viewport">
   <div className="price-chart" ref={ref} style={{display:data?'block':'none'}} role="img" aria-label={`${quote?.name??data?.symbol??''}价格及成交量图，${data?.bars.length??0}条数据${minute?'，完整交易时间09:30至15:00，午休压缩':''}，${pointCount}个买卖观察点${minute&&showAlerts?`，${alertCount}个 RSI 预警`:''}`}/>
   {!data&&<div className="chart-placeholder">{loading?<Spin tip="正在读取公开行情…"><div style={{width:200,height:40}}/></Spin>:<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂时没有图表数据"/>}</div>}
   {switchingTo&&<div className="chart-period-loading" role="status"><span><Spin size="small"/> 正在加载{switchingTo}…</span></div>}
  </div>
  {showReading&&<TradeStrategyNotes reading={reading} rules={rules} live={Boolean(liveReading)} waiting={intraday?.waiting}
   riskActive={intraday?.riskActive} position={intraday?.position} book={reading.focus?.symbol==='sh513130'?executionCheck(quote,now):undefined}/>}
  {showPoints&&validTechnical?.warnings?.map(warning=><div key={warning} className="trade-observation candidate">{warning}</div>)}
  {showAlerts&&latestAlert&&<div className={`trade-observation ${latestAlert.kind}-alert`} role="status">
   <strong>图中最近预警 · {alertMarkers[latestAlert.kind].name}</strong>
   <span>{shanghaiMinute(latestAlert.time)} · {alertReading(latestAlert,rules)}{latestAlert.continued&&' · 延续上一交易日的 RSI 区间'}</span>
   <span>{alertMarkers[latestAlert.kind].followUp}</span>
  </div>}
  {data&&<div className={`trade-observation ${showPoints&&latest?latest.kind:''}`} role="status">
   {showPoints&&latest?<>
    <strong>{daily?'最近日线观察':recent?'最新确认':'历史观察'} · {observationName(latest,daily)}</strong>
    <span>{daily?latest.time.slice(0,10):shanghaiMinute(latest.time)} · 收盘参考价 <b>{latest.price.toFixed(3)}</b>{latestRsi&&` · ${latestRsi}`}</span>
    <span>{latest.reason}。</span>
    {'reading' in latest&&<span>触发时 · {readingSummary(latest.reading)}</span>}
    {latestTrade&&latestTrade!==latest&&<span>最近买卖点 · {observationName(latestTrade,false)} · {shanghaiMinute(latestTrade.time)} · 收盘参考价 <b>{latestTrade.price.toFixed(3)}</b></span>}
   </>:<>
    <strong>{showPoints?dataStatus:'买卖观察点已隐藏'}</strong>
    {showPoints&&<span>{daily?'结合收盘价、均线与成交量确认。':reading?.focus?'查看上方规则了解趋势、量价及风险条件。':`RSI 回升至 ${rules.oversold} 后看量价和盘面能否确认，回落至 ${rules.overbought} 后看当日支撑能否守住。`}</span>}
   </>}
   <small>{daily?'按已收盘日 K 和图内开仓参考价演算。策略未经收益回测。':`仅按已收盘 5 分钟线观察，参考价不保证成交。${findEtf(data.symbol)?.category==='恒生科技'?'跨境 ETF 需留意折溢价。':'境内股票 ETF 当日新买份额不可当日卖出。'}`}{data.period==='minute'?'分时横轴固定至15:00，未来和缺失行情留空。':''}</small>
  </div>}
  {showPoints&&showMomentum&&<div className={`trade-observation momentum-observation${momentumPoint?' momentum-triggered':''}`} role="status">
   <strong>14:50 近月强弱 · {comparison?(comparison.triggered?'创业板领涨，条件成立':'条件未满足')
    :momentumError||sessionMomentum?.state==='unavailable'?'比较行情暂不可用':'等待 14:51 行情确认'}</strong>
   {comparison&&<>
    <div className="momentum-returns">{CHINEXT_MOMENTUM_INSTRUMENTS.map(({name,symbol},index)=><span key={symbol}>{name} <b>{momentumPct(comparison.returns[index])}</b></span>)}</div>
    <small>{comparison.date} 14:50（北京时间） · 基准收盘日 {comparison.baselineDate}</small>
   </>}
  </div>}
 </div>;
}

function biasLabel(reading:IntradayReading) {
 const {peers,bias,rising,falling,available}=reading;
 const label=peers.length===1?'恒科同类 ETF':'宽基 ETF';
 if(bias==='unknown')return `${label} 数据不全（${available}/${peers.length}）`;
 if(bias==='mixed')return `${label} 短线震荡`;
 const trend=bias==='strong'?'偏强':'偏弱';
 return peers.length===1?`${label} 短线${trend}`:`${label} 短线${trend}（${bias==='strong'?rising:falling}/${available}）`;
}

function readingSummary(reading:IntradayReading) {
 const {close,vwap,relativeVolume,atr,focus}=reading;
 const gap=vwap===null?null:(close/vwap-1)*100;
 const distance=gap===null?'':Math.abs(gap)<.005?'（持平）':`（收盘${gap>0?'高':'低'} ${Math.abs(gap).toFixed(2)}%）`;
 const index=focus?.symbol==='sh513130'?'恒科':'沪深300';
 const percent=(n:number|null)=>n===null?'—':(n>0?'+':'')+n.toFixed(2)+'%';
 return [biasLabel(reading),`估算 VWAP ${vwap?.toFixed(4)??'—'}${distance}`,`同时段量比 ${relativeVolume===null?'—':relativeVolume.toFixed(2)+'×'}`,`ATR ${atr?.toFixed(4)??'—'}`,
  focus&&`${index} 15 分钟 ${percent(focus.benchmark)}`,
  focus?.symbol==='sz159915'&&`相对强度 ${focus.relative===null?'—':focus.relative.toFixed(2)+' 个百分点'}`,
  focus&&focus.symbol!=='sh513130'&&`日线 ${focus.daily?{up:'偏强',down:'偏弱',mixed:'分化'}[focus.daily]:'—'}`,
  focus&&focus.symbol!=='sh510300'&&`ADX ${focus.adx?.toFixed(1)??'—'}`,
 ].filter(Boolean).join(' · ');
}

function TradeStrategyNotes({reading,rules,live,waiting,riskActive,position,book}:{reading:IntradayReading;rules:Rules;live:boolean;waiting?:string;riskActive?:boolean;position?:TrackedEntry;book?:ReturnType<typeof executionCheck>}){
 const {peers,bias,vwap,focus}=reading;
 const hk=focus?.symbol==='sh513130';
 const supportsHold=focus&&vwap!==null&&reading.close>vwap&&bias!=='weak'&&bias!=='unknown'&&
  (focus.symbol==='sh510300'||(focus.symbol==='sz159915'?focus.fast>focus.slow&&focus.positive:(focus.benchmark??0)>0&&bias==='strong'));
 const restriction=focus&&!position?buyRestriction(focus,reading):null;
 const note=waiting??(vwap===null?'当日 5 分钟量价不完整，暂不确认开仓':bias==='unknown'?'参照行情不全，暂不确认开仓':restriction);
 return <details className="trade-strategy-details">
  <summary>
   {focus&&<span className="focus-summary">
    <b>{profiles[focus.symbol]}</b>
    <span>{hk?'T+0':'T+1'}</span>
    {position?<span>{riskActive?'风险跟踪':supportsHold?'持有观察':'参考仓跟踪'} · {hk?'日内':position.overnight?'隔夜可卖':'今日新增，暂不可卖'} · {shanghaiMinute(position.time).slice(5)} 参考价 {position.price.toFixed(3)} · 保护线 {protectionLine(focus.symbol,position).toFixed(4)}</span>:<span>暂无跟踪仓位</span>}
   </span>}
   <span>{live?'盘面':'历史盘面'} {shanghaiMinute(reading.time).slice(5)} · {readingSummary(reading)}</span>
   <span className="trade-guide-label">查看规则</span>
   {book&&<span className={book.blocked?'trade-pending':'book-pass'}>当前盘口{book.blocked?'未通过':'通过'} · {book.text}</span>}
   {note&&<span className="trade-pending">{note}</span>}
  </summary>
  <dl>
   {focus&&<>
    <dt>{profiles[focus.symbol]}</dt>
    {!hk&&<dd>前收与 MA5 均低于 MA20 时暂停新增开仓。开仓后按图内参考价跟踪至下一交易日收盘，当天触及保护线只提示风险。无参考仓时，减仓仅针对已有可卖底仓。</dd>}
    {focus.symbol==='sh510300'?<dd>沪深300近 15 分钟不跌，缩量回踩均价后放量收复上一根高点，距 VWAP 不超过 1.5 倍 ATR。跟踪保护距离为开仓时 2 倍 ATR。</dd>:<>
     <dd>趋势开仓要求 EMA8 高于 EMA21、方向向上、ADX 至少 20。量比达 1.2 并突破前 6 根高点，或回踩后增量收复上一根高点且量比达 1。</dd>
     {hk?<dd>恒科指数近 15 分钟上涨且 513010 同步偏强。11:30 至 13:20 前、14:35 起不新增开仓。收线后两分钟内核验当时盘口，最新价和卖一相对 IOPV 偏差均不超过 0.5%，买卖价差 1 档。缺失或超限只标“缓”。跟踪期间，买一偏离 IOPV 超过 0.5% 时预警，连续两根买一溢价超过 0.5% 时观察减仓。回落保护为 1.5 倍入场 ATR（至少 2 档），止盈观察为 3 倍（至少 3 档），14:50 结束日内跟踪。</dd>
      :<dd>近 15 分钟上涨且跑赢沪深300。放量突破可在 RSI 超买时确认，14:50 近月领涨单独展示。跟踪保护距离为开仓时 2.5 倍 ATR。</dd>}
    </>}
    <dt>风险与持有观察</dt>
    <dd>连续两根收在 VWAP 下方，创近 15 分钟收盘新低并触及风险线，需放量且指数与参照同步走弱，或持续深跌。偏离均价至少达到 {hk?'2 档或 1.25 倍 ATR 的较大值':focus.symbol==='sh510300'?'0.25% 或 1.25 倍 ATR 的较大值':'0.5% 或 1.5 倍 ATR 的较大值'}。风险触发后至少等 6 根且连续两根站上均价才重新观察开仓。均价上方且参照未走弱时观察持有，创业板还需趋势向上，恒科需指数与同类 ETF 同步走强。参考仓按图内信号推算，未读取账户。</dd>
   </>}
   <dt>参照行情与成交量</dt>
   <dd>参照 {peers.map(s=>`${findEtf(s)?.shortName}（${s.slice(2)}）`).join('、')} 的同一根已收盘 5 分钟线。{peers.length===1?'同类 ETF 仅作参照，可能受折溢价影响。':'每类宽基只取一只，排除当前品种所属类别。'}收盘在估算均价上方且近 15 分钟上涨算偏强，反向算偏弱，未过半算震荡。开盘不足 15 分钟时与开盘价比。</dd>
   <dd>VWAP 用当日各根高、低、收盘价的均值按成交量加权估算，与分时成交均价可能略有差异。同时段量比对照此前 3 个交易日相同时刻的成交量中位数。ATR 取前 14 根真实波幅的均值，剔除隔夜跳空。</dd>
   <dt>超卖反弹 → 开仓观察</dt>
   <dd>RSI 从超卖区回到 {rules.oversold} 及以上后，等收盘上涨并站上 VWAP，量比至少 1。量比缺失时，收盘须突破上一根高点。参照偏弱、数据不全或收盘仍低于下行的 BOLL 中轨时，只标反弹。</dd>
   <dd>反弹后最多再看 {CONFIRM_BARS} 根。延后确认还要求收盘价距 VWAP 不超过 1 倍 ATR。RSI 再进超买或超卖区，或当日交易结束时取消等待。</dd>
   <dt>动能降温 → 减仓观察</dt>
   <dd>RSI 从超买区回落至 {rules.overbought} 及以下后，等后续收盘跌破当日已确认的回踩低点。{hk?'首次跌破须达到波动门槛且至少 2 档。':'参照偏弱时跌破即确认。'}参照偏强时需跌破 0.5 倍 ATR，其他情况需 0.25 倍 ATR。{focus&&'指数仍强时等待第二根确认。'}连续两根收在低点下方也确认。重回超买区或当日结束后取消等待。</dd>
  </dl>
 </details>;
}
