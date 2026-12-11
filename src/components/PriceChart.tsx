import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import * as echarts from 'echarts/core';
import {LineChart,BarChart,CandlestickChart} from 'echarts/charts';
import {GridComponent,TooltipComponent,DataZoomComponent,MarkLineComponent,MarkPointComponent} from 'echarts/components';
import {CanvasRenderer} from 'echarts/renderers';
import {Checkbox,Empty,Spin} from 'antd';
import type {ChartData,Quote,Rules} from '../../shared/types.ts';
import {bandSeries,isFresh} from '../../shared/indicators.ts';
import {minuteSession,shanghaiMinute} from '../../shared/chartTimeline.ts';
import {CHINEXT_MOMENTUM_INSTRUMENTS,CHINEXT_MOMENTUM_SYMBOL,CHINEXT_MOMENTUM_THRESHOLD,CHINEXT_MOMENTUM_TIME,type ChinextMomentum} from '../../shared/chinextMomentum.ts';
import {analyzeIntraday,type IntradayAlert,type TradeObservation} from '../../shared/tradeObservations.ts';
import {DAILY_TRADE_RULES,dailyTradeObservations,type DailyTradeObservation} from '../../shared/dailyTradeObservations.ts';

echarts.use([LineChart,BarChart,CandlestickChart,GridComponent,TooltipComponent,DataZoomComponent,MarkLineComponent,MarkPointComponent,CanvasRenderer]);

type ChartObservation = TradeObservation | DailyTradeObservation;
const markers = {
 entry: {name:'开仓观察', label:'开', symbol:'triangle', rotation:0, offset:[0,13], position:'bottom', fill:'#d94a52', text:'#b73c43'},
 rebound: {name:'超卖反弹', label:'弹', symbol:'circle', rotation:0, offset:[0,13], position:'bottom', fill:'#5375af', text:'#3f608f'},
 setup: {name:'形态观察', label:'形', symbol:'diamond', rotation:0, offset:[0,13], position:'bottom', fill:'#bc831e', text:'#8b5b10'},
 cooling: {name:'动能降温', label:'降', symbol:'diamond', rotation:0, offset:[0,-13], position:'top', fill:'#bc831e', text:'#8b5b10'},
 exit: {name:'减仓观察', label:'减', symbol:'triangle', rotation:180, offset:[0,-13], position:'top', fill:'#138768', text:'#087354'},
};
const alertMarkers = {
 oversold: {name:'超卖预警', label:'超卖', color:'#286f83', position:'top', followUp:'RSI 回到超卖阈值及以上、收盘上涨后，结合 BOLL 中轨判断开仓或超卖反弹。'},
 overbought: {name:'超买预警', label:'超买', color:'#a15537', position:'bottom', followUp:'RSI 回落至超买阈值及以下后观察降温，等后续收盘跌破参考回踩低点再确认减仓。'},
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

export function PriceChart({data,technical,quote,loading,switchingTo,bands,rules,now,momentum,momentumError}:{data:ChartData|null;technical?:ChartData;quote?:Quote;loading:boolean;switchingTo?:string;bands:boolean;rules:Rules;now:number;momentum:ChinextMomentum|null;momentumError:string}){
 const ref=useRef<HTMLDivElement>(null);
 const chartRef=useRef<echarts.EChartsType|null>(null);
 const hasBars=Boolean(data?.bars.length);
 const [showPoints,setShowPoints]=useState(true);
 const [showAlerts,setShowAlerts]=useState(true);
 const daily=data?.period==='day';
 const minute=data?.period==='minute';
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
  ?analyzeIntraday(validTechnical.bars,rules,Date.now(),validTechnical.indicatorTime)
  :null,[validTechnical,rules]);
 const visibleAlerts=useMemo(()=>minute&&intraday
  ?intraday.alerts.filter(point=>minutePrices.has(shanghaiMinute(point.time)))
  :[],[minute,intraday,minutePrices]);
 const visiblePoints=useMemo<ChartObservation[]>(()=>{
  if(!data)return [];
  if(data.period==='day')return dailyTradeObservations(data.bars,Date.now(),data.indicatorTime);
  if(!intraday)return [];
  const available=minute?minutePrices:new Set(data.bars.map(b=>shanghaiMinute(b.time)));
  return intraday.observations.filter(p=>available.has(shanghaiMinute(p.time)));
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
     symbol:marker.symbol,symbolRotate:marker.rotation,symbolOffset:marker.offset,
     itemStyle:{color:marker.fill,borderColor:'#fff',borderWidth:1},
     label:{show:true,formatter:daily&&point.kind==='exit'?'卖':marker.label,position:marker.position,color:marker.text,fontSize:10},
     tooltip:{trigger:'item',formatter:()=>[
      `<b>${name}</b>`,`${time} · ${daily?'日K':'5分钟'}已收盘`,
      `收盘参考价 ${point.price.toFixed(3)}`,rsiChange(point),point.reason,point.kind==='cooling'||point.kind==='rebound'?null:'收盘后确认，实际成交价可能不同',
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
  chart.setOption({animation:false,textStyle:{fontFamily:'-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif',fontSize:11,color:'#8b94a6'},grid:[{left:64,right:32,top:32,height:'55%'},{left:64,right:32,top:'72%',height:'15%'}],tooltip:{trigger:'axis',axisPointer:{type:'cross'},backgroundColor:'rgba(255,255,255,.97)',borderColor:'#e9edf3',textStyle:{color:'#35425a',fontSize:12},confine:true},axisPointer:{link:[{xAxisIndex:'all'}]},xAxis:[{type:'category',data:labels,boundaryGap:!minute,axisLine:{lineStyle:{color:'#e8edf3'}},axisTick:{show:false},axisLabel:{show:false}},{type:'category',data:labels,boundaryGap:!minute,gridIndex:1,axisLine:{lineStyle:{color:'#e8edf3'}},axisTick:{show:false},axisLabel:{color:'#98a1af',formatter:(v:string,index:number)=>minute?(index===120?'11:30 / 13:00':v):data.period==='day'?v.slice(5):v.slice(-5),interval:minute?(index:number)=>[0,60,120,181,241].includes(index):'auto',showMinLabel:true,showMaxLabel:true,hideOverlap:true}}],yAxis:[{scale:true,splitNumber:4,axisLabel:{formatter:(v:number)=>v.toFixed(3)},splitLine:{lineStyle:{color:'#f0f2f6',type:'dashed'}},axisLine:{show:false}},{scale:true,gridIndex:1,splitNumber:2,axisLabel:{formatter:(v:number)=>`${(v/10000).toFixed(0)}万`},splitLine:{show:false}}],dataZoom:minute?[]:[{type:'inside',xAxisIndex:[0,1],start:Math.max(0,100-80/bars.length*100),end:100}],series},{notMerge:true});
 },[data,minute,session,minutePrices,quote?.previousClose,bands,showPoints,showAlerts,visiblePoints,visibleAlerts,daily,momentumPoint,rules]);
 const pointCount=showPoints?visiblePoints.length+Number(Boolean(momentumPoint)):0;
 const alertCount=showAlerts?visibleAlerts.length:0;
 const insufficient=validTechnical&&validTechnical.rsi===null;
 const latestRsi=latest?rsiChange(latest):null;
 const dataStatus=daily
  ?(data.indicatorTime?'暂无确认的日线观察点':'已收盘日线暂未就绪')
  :(!validTechnical?'5分钟数据暂未就绪':insufficient?'5分钟样本不足':showMomentum?'暂无确认的 RSI 观察点':'暂无确认的买卖观察点');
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
  {showAlerts&&latestAlert&&<div className={`trade-observation ${latestAlert.kind}-alert`} role="status">
   <strong>图中最近预警 · {alertMarkers[latestAlert.kind].name}</strong>
   <span>{shanghaiMinute(latestAlert.time)} · {alertReading(latestAlert,rules)}{latestAlert.continued&&' · 延续上一交易日的 RSI 区间'}</span>
   <span>{alertMarkers[latestAlert.kind].followUp}</span>
  </div>}
  {data&&<div className={`trade-observation ${showPoints&&latest?latest.kind:''}`} role="status">
   {showPoints&&latest?<>
    <strong>{daily?'最近日线观察':recent?'最新确认':'历史观察'} · {observationName(latest,daily)}</strong>
    <span>{daily?latest.time.slice(0,10):shanghaiMinute(latest.time)} · 收盘参考价 <b>{latest.price.toFixed(3)}</b>{latestRsi&&` · ${latestRsi}`}</span>
    <span>{latest.reason}。{!daily&&(recent?'请结合日线趋势与仓位判断。':'此为历史触发点。')}</span>
    {latestTrade&&latestTrade!==latest&&<span>最近买卖点 · {observationName(latestTrade,false)} · {shanghaiMinute(latestTrade.time)} · 收盘参考价 <b>{latestTrade.price.toFixed(3)}</b></span>}
   </>:<>
    <strong>{showPoints?dataStatus:'买卖观察点已隐藏'}</strong>
    <span>{daily?'结合收盘价、均线与成交量确认，触发条件见下方策略。':`RSI 从超卖区回到 ${rules.oversold} 及以上且收盘上涨时观察开仓。若收盘仍低于下行的 BOLL 中轨，标记为超卖反弹。`}</span>
   </>}
   <small>{daily?'按已收盘日 K 和图内开仓参考价演算。策略未经收益回测。':'5分钟K线收盘后确认，点位为收盘参考价，实际成交价可能不同。规则未经收益回测。'}{data.period==='minute'?'分时横轴固定至15:00，未来和缺失行情留空。':''}</small>
  </div>}
  {showPoints&&showMomentum&&<div className={`trade-observation momentum-observation${momentumPoint?' momentum-triggered':''}`} role="status">
   <strong>14:50 近月强弱 · {comparison?(comparison.triggered?'创业板领涨，条件成立':'条件未满足')
    :momentumError||sessionMomentum?.state==='unavailable'?'比较行情暂不可用':'等待 14:50 行情确认'}</strong>
   {comparison&&<>
    <div className="momentum-returns">{CHINEXT_MOMENTUM_INSTRUMENTS.map(({name,symbol},index)=><span key={symbol}>{name} <b>{momentumPct(comparison.returns[index])}</b></span>)}</div>
    <small>{comparison.date} 14:50（北京时间） · 基准收盘日 {comparison.baselineDate}</small>
   </>}
  </div>}
  {/*<TradeStrategyNotes rules={rules} showMomentum={showMomentum}/>*/}
 </div>;
}

function TradeStrategyNotes({rules,showMomentum}:{rules:Rules;showMomentum:boolean}){
 const {volumeDays,breakoutVolumeRatio,profitActivation,profitExit,stopLoss}=DAILY_TRADE_RULES;
 return <details className="trade-strategy-details">
  <summary>买卖点策略</summary>
  <dl>
   <dt>分时／5分钟 · RSI</dt>
   <dd>已收盘的 5 分钟 RSI(14) 从低于 {rules.oversold} 回到阈值及以上且收盘上涨时观察开仓。RSI 从高于 {rules.overbought} 回到阈值及以下时标记动能降温。</dd>
   <dd>收盘低于下行的 BOLL(20,2) 中轨时，RSI 的超卖回升记为超卖反弹，图内参考仓位继续沿用原状态。中轨方向按相邻两根已收盘 K 线判断。</dd>
   <dd>参考低点取降温前最近已确认且收盘仍守住的回踩低点。该低点不高于前一根 K 线的低点，并由后一根 K 线抬高低点确认。降温后，后续收盘跌破参考低点时标记减仓。RSI 重回超买区时取消这次等待。</dd>
   {showMomentum&&<>
    <dt>创业板 ETF 分时 · 14:50 近月强弱</dt>
    <dd>用北京时间 14:50 的分时成交价比较创业板 ETF（159915）、国泰纳指 ETF（513100）和上证指数（000001）的近月涨幅。基准取上月同日或之前最近的交易日收盘价，月底按上月最后一日对齐。ETF 历史收盘价取前复权口径。</dd>
    <dd>159915 涨幅严格高于另外两项且大于 {CHINEXT_MOMENTUM_THRESHOLD}% 时标记领涨。行情缺失时跳过当次判断。</dd>
   </>}
   <dt>日 K · 开仓与形态</dt>
   <dd>收盘向上穿过 MA5 或 MA20 且量比大于 {breakoutVolumeRatio} 时观察开仓。量比用当日成交量除以前 {volumeDays} 个交易日日均成交量。</dd>
   <dd>MA20 放量突破后，首次收盘回落但守住 MA20、量比低于 1 且成交量少于突破日时，标记缩量回踩。</dd>
   <dd>倍阳缩倍阴以连续三根日 K 确认。首日上涨收阳、成交量达前一日 2 倍，次日收跌且阴线实体较小、量不超过阳线一半，第三日实体不超过首根一半。后两日低点守住首日低点。</dd>
   <dt>日 K · 卖出</dt>
   <dd>收盘跌破 MA20，或按图中开仓点收盘价计算的亏损超过 {stopLoss}% 时观察卖出。收盘盈利曾达 {profitActivation}% 后，回落至 {profitExit}% 或以下时观察止盈。开仓后的同向信号显示为形态观察，沿用原参考成本。</dd>
   <dt>盘面复核</dt>
   <dd>留意量比低于 0.5 的明显缩量、缩量创新高、放量滞涨和缩量止跌。结合情绪冰点、早盘急跌后的承接、尾盘急拉后的回撤风险，以及消息、题材、资金和走势持续性复核。</dd>
   <dd>原帖的个股经验包括涨停时量比低于 1、强势股日涨幅高于 5% 且换手约 5%–30%。持仓数量、弱势补仓和分歧转一致也需结合盘面与实际持仓判断。</dd>
  </dl>
 </details>;
}
