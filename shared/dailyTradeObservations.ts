import {closedBars} from './indicators.ts';
import type {Bar} from './types.ts';

export const DAILY_TRADE_RULES = {
 volumeDays: 5,
 breakoutVolumeRatio: 1.5,
 profitActivation: 15,
 profitExit: 10,
 stopLoss: 5,
};

export interface DailyTradeObservation {
 kind: 'entry' | 'exit' | 'setup';
 time: string;
 price: number;
 reason: string;
}

// Keep equal values equal at the strategy boundaries despite floating-point rounding.
const tolerance = 1e-9;

function movingAverage(bars: Bar[], index: number, days: number): number | null {
 if (index + 1 < days) return null;
 return bars.slice(index + 1 - days, index + 1).reduce((sum, bar) => sum + bar.close, 0) / days;
}

function breaksAbove(previous: Bar, current: Bar, previousAverage: number | null, average: number | null): boolean {
 return previousAverage !== null && average !== null &&
  previous.close <= previousAverage + tolerance && current.close > average + tolerance;
}

function doubleVolumePullback(bars: Bar[], index: number): boolean {
 if (index < 3) return false;
 const [baseline, bullish, pullback, confirmation] = bars.slice(index - 3, index + 1);
 const bullishBody = bullish.close - bullish.open;
 const bearishBody = pullback.open - pullback.close;
 return baseline.volume > 0 && bullish.volume >= 2 * baseline.volume && bullish.close > baseline.close &&
  bearishBody > 0 && bullishBody > bearishBody && pullback.close < bullish.close &&
  pullback.volume > 0 && pullback.volume <= bullish.volume / 2 && pullback.low >= bullish.low &&
  confirmation.volume > 0 && confirmation.low >= bullish.low &&
  Math.abs(confirmation.close - confirmation.open) <= bullishBody / 2 + tolerance;
}

export function dailyTradeObservations(bars: Bar[], now: number, confirmedThrough: string | null): DailyTradeObservation[] {
 const cutoff = Date.parse(confirmedThrough ?? '');
 if (!Number.isFinite(cutoff)) return [];
 const completed = closedBars(bars, 'day', now).filter(bar => Date.parse(bar.time) <= cutoff);
 const {volumeDays, breakoutVolumeRatio, profitActivation, profitExit, stopLoss} = DAILY_TRADE_RULES;
 const points: DailyTradeObservation[] = [];
 // Undefined denotes an unknown state at the start of the chart window. Null is flat after an exit.
 let position: {entryPrice: number; profitArmed: boolean} | null | undefined;
 let breakoutVolume: number | null = null;

 for (let index = 1; index < completed.length; index++) {
  const bar = completed[index], previous = completed[index - 1];
  const ma20 = movingAverage(completed, index, 20), previousMA20 = movingAverage(completed, index - 1, 20);
  const belowMA20 = ma20 !== null && bar.close < ma20 - tolerance;
  const breaksBelowMA20 = belowMA20 && previousMA20 !== null && previous.close >= previousMA20 - tolerance;

  const volumeWindow = completed.slice(Math.max(0, index - volumeDays), index);
  const volumeRatio = bar.volume > 0 && volumeWindow.length === volumeDays && volumeWindow.every(day => day.volume > 0)
   ? bar.volume * volumeDays / volumeWindow.reduce((sum, day) => sum + day.volume, 0)
   : null;
  const highVolume = volumeRatio !== null && volumeRatio > breakoutVolumeRatio;
  if (belowMA20) breakoutVolume = null;
  const breakout = highVolume && breaksAbove(previous, bar, previousMA20, ma20);
  const pullback = breakoutVolume !== null && bar.close < previous.close &&
   volumeRatio !== null && volumeRatio < 1 && bar.volume < breakoutVolume;
  if (breakout) breakoutVolume = bar.volume;
  if (pullback) breakoutVolume = null;

  let exitReason = breaksBelowMA20 && position !== null ? `收盘跌破 MA20（${ma20!.toFixed(3)}）` : '';
  if (position) {
   const returnPct = (bar.close / position.entryPrice - 1) * 100;
   const reference = `参考成本 ${position.entryPrice.toFixed(3)}，收盘收益率 ${returnPct.toFixed(2)}%`;
   if (returnPct < -stopLoss - tolerance) {
    exitReason = `止损观察：收盘亏损超过 ${stopLoss}%（${reference}）`;
   } else if (position.profitArmed && returnPct <= profitExit + tolerance) {
    exitReason = `止盈观察：收盘盈利曾达 ${profitActivation}%，现已回落至 ${profitExit}% 或以下（${reference}）`;
   }
   if (returnPct >= profitActivation - tolerance) position.profitArmed = true;
  }
  if (exitReason) {
   points.push({kind: 'exit', time: bar.time, price: bar.close, reason: exitReason});
   position = null;
   continue;
  }

  const ratioText = volumeRatio === null ? '' : `量比约 ${volumeRatio.toFixed(3)}`;
  let reason = '';
  if (breakout) reason = `MA20 放量突破，收盘站上均线（${ratioText}）`;
  else if (pullback) reason = `MA20 突破后缩量回踩，收盘守住均线（${ratioText}）`;
  else if (doubleVolumePullback(completed, index)) reason = '倍阳缩倍阴，回调守住首根阳线低点，小实体收盘确认';
  else if (highVolume && breaksAbove(previous, bar, movingAverage(completed, index - 1, 5), movingAverage(completed, index, 5))) {
   reason = `MA5 放量突破，收盘站上均线（${ratioText}）`;
  }
  if (reason) {
   points.push({kind: position ? 'setup' : 'entry', time: bar.time, price: bar.close, reason});
   position ??= {entryPrice: bar.close, profitArmed: false};
  }
 }
 return points;
}
