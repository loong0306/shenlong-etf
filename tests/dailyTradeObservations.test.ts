import assert from 'node:assert/strict';
import {test} from 'node:test';
import {dailyTradeObservations} from '../shared/dailyTradeObservations.ts';
import type {Bar} from '../shared/types.ts';

type Candle = Pick<Bar, 'close'> & Partial<Pick<Bar, 'open' | 'low' | 'volume'>>;

function dailyBars(candles: (number | Candle)[]): Bar[] {
 return candles.map((value, index) => {
  const {close, open = close, low = Math.min(open, close), volume = 1000} =
   typeof value === 'number' ? {close: value} : value;
  const time = new Date(Date.UTC(2026, 9, index + 1)).toISOString().slice(0, 10);
  return {time, open, close, low, high: Math.max(open, close), volume, amount: null};
 });
}

const now = Date.parse('2026-11-10T16:00:00+08:00');
const flat = Array<number>(20).fill(1);

function observations(bars: Bar[]) {
 return dailyTradeObservations(bars, now, bars.at(-1)?.time ?? null);
}

test('MA5 breakout needs a newly crossed average and volume ratio strictly above 1.5', () => {
 const withoutVolume = dailyBars([1, 1, 1, 1, 1, {close: 1.01, volume: 1500}, {close: 1.02, volume: 1900}]);
 assert.deepEqual(observations(withoutVolume), []);

 const breakout = dailyBars([1, 1, 1, 1, 1, {close: 1.01, volume: 1501}]);
 const points = observations(breakout);
 assert.deepEqual(points.map(({kind, time, price}) => [kind, time, price]), [['entry', '2026-10-06', 1.01]]);
 assert.match(points[0].reason, /MA5/);
});

test('MA20 breakout tracks the first low-volume pullback and exits on a support break', () => {
 const bars = dailyBars([...flat, {close: 1.02, volume: 1600}, {close: 1.019, volume: 800},
  {close: 1.018, volume: 700}, 0.999]);
 const points = observations(bars);
 assert.deepEqual(points.map(({kind, time, price}) => [kind, time, price]), [
  ['entry', '2026-10-21', 1.02], ['setup', '2026-10-22', 1.019], ['exit', '2026-10-24', 0.999],
 ]);
 assert.match(points[0].reason, /MA20.*放量/);
 assert.match(points[1].reason, /缩量/);
 assert.match(points[2].reason, /跌破.*MA20/);
});

test('the first MA20 breakdown can be observed when a window starts without an entry', () => {
 const points = observations(dailyBars([...flat, 0.99, 1.01, 0.99]));
 assert.deepEqual(points.map(({kind, time}) => [kind, time]), [['exit', '2026-10-21']]);
 assert.match(points[0].reason, /跌破.*MA20/);
});

test('a pullback below the first bullish candle low invalidates the double-volume setup', () => {
 const pattern: (number | Candle)[] = [1, {open: 1, close: 1.06, low: 0.995, volume: 2000},
  {open: 1.05, close: 1.04, low: 1.005, volume: 1000}, {open: 1.04, close: 1.045}];
 const points = observations(dailyBars(pattern));
 assert.deepEqual(points.map(({kind, time}) => [kind, time]), [['entry', '2026-10-04']]);
 assert.match(points[0].reason, /倍阳缩倍阴/);
 assert.deepEqual(observations(dailyBars([...pattern.slice(0, -1), {close: 1.045, low: 0.994}])), []);
});

test('profit protection waits for a 15% closing gain, then exits at 10% after falling back', () => {
 const bars = dailyBars([...Array<number>(20).fill(0.9), {close: 1, volume: 1700}, 1.149, 1.1, 1.15, 1.13, 1.1]);
 const points = observations(bars);
 assert.deepEqual(points.map(({kind, time, price}) => [kind, time, price]), [
  ['entry', '2026-10-21', 1], ['setup', '2026-10-23', 1.1], ['exit', '2026-10-26', 1.1],
 ]);
 assert.match(points[2].reason, /止盈.*参考成本 1\.000/);
});

test('stop loss triggers once the closing loss exceeds 5% of the opening reference', () => {
 const bars = dailyBars([...Array<number>(20).fill(0.9), {close: 1, volume: 1700}, 0.95, 0.949, 0.93]);
 const points = observations(bars);
 assert.deepEqual(points.map(({kind, time, price}) => [kind, time, price]), [
  ['entry', '2026-10-21', 1], ['setup', '2026-10-22', 0.95], ['exit', '2026-10-23', 0.949],
 ]);
 assert.match(points[2].reason, /止损.*参考成本 1\.000/);
});

test('daily markers require the Shanghai close and confirmation in the received snapshot', () => {
 const bars = dailyBars([...flat, {close: 1.02, volume: 1600}]);
 assert.deepEqual(dailyTradeObservations(bars, Date.parse('2026-10-21T15:00:01+08:00'), bars[20].time), []);
 assert.deepEqual(dailyTradeObservations(bars, now, bars[19].time), []);
 assert.deepEqual(dailyTradeObservations(bars, now, null), []);
 assert.equal(observations(bars).length, 1);
});
