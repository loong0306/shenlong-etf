import type {Envelope} from './types.ts';

export const GLOBAL_MARKET_REFRESH_MS=15_000;

export const GLOBAL_INSTRUMENTS = [
 {code:'N225',market:100,name:'日经225',region:'asia'},
 {code:'KS11',market:100,name:'韩国KOSPI',region:'asia'},
 {code:'HSI',market:100,name:'恒生指数',region:'asia'},
 {code:'TWII',market:100,name:'台湾加权',region:'asia'},
 {code:'SPX',market:100,name:'标普500',region:'us'},
 {code:'NDX',market:100,name:'纳斯达克综合',region:'us'}, // 东方财富的 NDX 对应纳斯达克综合指数。
 {code:'ES00Y',market:103,name:'标普500期货',region:'us-futures'},
 {code:'NQ00Y',market:103,name:'纳指100期货',region:'us-futures'},
 {code:'XAU',market:122,name:'现货黄金',region:'commodity',unit:'美元/金衡盎司'},
] as const;

export type GlobalInstrument = typeof GLOBAL_INSTRUMENTS[number];
export type GlobalQuote = GlobalInstrument & {price:number;changePct:number;time:string;date:string;};
export interface GlobalMarket extends Envelope {quotes:GlobalQuote[];}

const shanghaiDate = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
const newYorkDate = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});

export function globalMarketDate(time:number,region:GlobalInstrument['region']):string {
 return (region==='us'?newYorkDate:shanghaiDate).format(time);
}

export function marketBreadth(quotes:GlobalQuote[],region:'asia'|'us'){
 const group=quotes.filter(quote=>quote.region===region);
 const date=group.map(quote=>quote.date).sort().at(-1);
 const sameDay=group.filter(quote=>quote.date===date);
 const up=sameDay.filter(quote=>quote.changePct>0).length;
 const down=sameDay.filter(quote=>quote.changePct<0).length;
 const flat=sameDay.length-up-down;
 const total=GLOBAL_INSTRUMENTS.filter(instrument=>instrument.region===region).length;
 const direction=up>total/2?'up':down>total/2?'down':sameDay.length===total?'mixed':'unknown';
 return {date,up,down,flat,count:sameDay.length,total,direction};
}
