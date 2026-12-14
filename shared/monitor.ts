import type {ChartData,MarketData,Mode,Rules,Signal} from './types.ts';
import {isFresh,makeSignal,shouldNotify} from './indicators.ts';
import {CHECK_WINDOW,executionCheck,isFocus} from './focusStrategy.ts';
import {analyzeIntraday,type IntradayResult} from './tradeObservations.ts';

export const signalNames:Record<Signal['kind'],string>={
 oversold:'超卖观察',overbought:'超买观察',risk:'风险预警',entry:'开仓观察',exit:'减仓观察',
};

// Recalculate on a new technical snapshot, not on every order-book tick.
export function focusAnalyses(technicals:Record<string,ChartData>,rules:Rules,now=Date.now()){
 const results:Record<string,IntradayResult>={};
 for(const [symbol,t] of Object.entries(technicals)){
  if(isFocus(symbol)&&t.symbol===symbol&&t.period==='m5'&&t.mode==='live'&&t.indicatorTime)
   results[symbol]=analyzeIntraday(t.bars,rules,now,t.indicatorTime,{symbol,technicals});
 }
 return results;
}

export function collectSignals(mode:Mode,market:MarketData|null,technicals:Record<string,ChartData>,favorites:string[],rules:Rules,history:Signal[],now=Date.now(),analyses=focusAnalyses(technicals,rules,now)):Signal[]{
 if(!rules.enabled||!market||market.mode!==mode)return [];
 const result:Signal[]=[];
 for(const symbol of favorites){
  const technical=technicals[symbol],quote=market.quotes.find(q=>q.symbol===symbol);
  if(!technical?.indicatorTime||technical.symbol!==symbol||technical.mode!==mode||technical.period!=='m5')continue;
  const time=technical.indicatorTime,barAge=now-Date.parse(time);
  if(!quote||!isFresh(quote.time,now)||!Number.isFinite(barAge)||barAge<0||barAge>420000)continue;
  const analysis=analyses[symbol];
  if(analysis&&analysis.current?.time===time&&Date.parse(quote.time)>=Date.parse(time)){
   const risk=analysis.risks.at(-1),point=analysis.observations.at(-1);
   // One actionable event per candle. An eligible exit takes priority.
   const event=point?.time===time&&point.kind==='exit'?point:risk?.time===time?risk:point;
   if(event?.time===time&&(event.kind==='risk'||event.kind==='exit'||event.kind==='entry')){
    const kind=event.kind;
    const blocked=kind==='entry'&&symbol==='sh513130'&&(barAge>CHECK_WINDOW||executionCheck(quote,now).blocked);
    const signal:Signal={id:`${symbol}-${kind}-${time}`,symbol,kind,value:event.rsi,reason:event.reason,time,createdAt:now,read:false,mode};
    if(!blocked&&shouldNotify(signal,history,now))result.push(signal);
   }
  }
  const signal=makeSignal(symbol,technical.rsi,time,rules);
  if(!signal)continue;
  signal.mode=mode;
  signal.createdAt=now;
  if(shouldNotify(signal,history,now))result.push(signal);
 }
 return result;
}
