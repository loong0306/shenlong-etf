import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {captureExecution,type Book} from '../shared/focusStrategy.ts';
import type {Quote,ExecutionSnapshot} from '../shared/types.ts';

export const bookFile=new URL('../data/execution/sh513130.json',import.meta.url);
interface RecordRow {time:string;checkedAt:number;quote:Book}

// Store public prices, not a cached verdict. Reapply the current filters when
// reopening the dashboard or replaying a saved session.
export function createExecutionHistory(file?:URL){
 const records=new Map<string,RecordRow>();
 const checks=new Map<string,ExecutionSnapshot>();
 function insert(row:RecordRow){
  const q=row?.quote;
  if(!q||typeof q.time!=='string'||typeof row.time!=='string'||checks.has(row.time)||
     !Number.isFinite(row.checkedAt)||!Number.isFinite(q.price)||q.price<=0||
     (q.iopv!==null&&!Number.isFinite(q.iopv))||![q.asks,q.bids].every(side=>Array.isArray(side)&&
     side.every(v=>v&&Number.isFinite(v.price)&&Number.isFinite(v.volume))))return false;
  const check=captureExecution(row.time,q,row.checkedAt);
  if(!check)return false;
  records.set(row.time,row);
  checks.set(row.time,check);
  if(records.size>48*90){
   const first=records.keys().next().value!;
   checks.delete(first);
   records.delete(first);
  }
  return true;
 }
 let failed=false;
 let pending=Promise.resolve();
 const ready=(async()=>{
  if(!file)return;
  try{
   const rows=JSON.parse(await readFile(file,'utf8'));
   if(!Array.isArray(rows))throw new Error('Invalid quote history');
   for(const row of rows)insert(row);
  }catch(error){
   if((error as NodeJS.ErrnoException).code!=='ENOENT')failed=true;
  }
 })();
 return {
  ready,checks,
  get failed(){return failed;},
  async record(time:string,quote:Quote,checkedAt:number){
   await ready;
   const {symbol,time:stamp,price,iopv,asks,bids}=quote;
   if(!insert({time,checkedAt,quote:{symbol,time:stamp,price,iopv,asks:asks.slice(0,1),bids:bids.slice(0,1)}})||!file||failed)return;
   pending=pending.then(async()=>{
    const temp=new URL(file.href+'.tmp');
    await mkdir(new URL('.',file),{recursive:true});
    await writeFile(temp,JSON.stringify([...records.values()]));
    await rename(temp,file);
   }).catch(()=>{failed=true;});
   await pending;
  },
 };
}
