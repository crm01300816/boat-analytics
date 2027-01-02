import {features,picksFor,loadState,learn} from './forward-learning.mjs';
import {mkdir,readFile,writeFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {jstToday} from '../csv.js';
import {readDataCsv} from './local-data.mjs';
import {createRaceList,makePicks} from '../analytics.js';
import {deadlineFor} from '../evaluation.js';
import {execFileSync} from 'node:child_process';
const dir='data/forward-five', policy='five-v1-confidence40';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
await mkdir(dir,{recursive:true});
const state=await loadState();
const records=[];
for(const f of (await readdir(dir)).filter(f=>f.endsWith('.json'))){const {digest,...r}=JSON.parse(await readFile(`${dir}/${f}`,'utf8'));if(hash(r)!==digest)throw Error('Archive hash mismatch '+f);records.push({...r,digest});}
if(process.argv[2]==='capture'){
 const date=jstToday(), seen=new Set(records.map(r=>r.raceId));
 const [cards,titles,wakus]=await Promise.all([readDataCsv('programs/race_cards',date),readDataCsv('programs/title',date),readDataCsv('programs/waku10',date).catch(()=>[])]);
 const optional={}; for(const name of ['tkz','stt','sui','od3']) optional[name]=await readDataCsv(`previews/${name}`,date).catch(()=>null);
 const races=createRaceList(cards,titles,wakus,{});let added=0;
 for(const r of races){if(r.canceled||seen.has(r.id))continue;
 const es=[...r.entries].sort((a,b)=>Number(a.lane)-Number(b.lane));
 if(es.length!==6||es.some((e,i)=>Number(e.lane)!==i+1||['win','n2','localWin','l2','m2'].some(k=>e[k]==null||String(e[k]).trim()===''||!Number.isFinite(Number(e[k])))))continue;
 const clamp=x=>Math.max(0,Math.min(1,x));const s=es.map((e,i)=>Math.exp((.28*clamp(e.win/10)+.23*clamp(e.n2/100)+.18*clamp(e.localWin/10)+.15*clamp(e.l2/100)+.16*clamp(e.m2/100)-.5)*3.5)*[2.05,1.02,.94,.87,.81,.75][i]);
 const confidence=s[0]/s.reduce((a,b)=>a+b,0);if(confidence<.4)continue;
 const p=makePicks(r,null,{mode:'balance',count:5});if(p.picks.length!==5||p.total!==1000)continue;
 const vector=features(es); const picks=state.active?picksFor(vector,state.active.weights):p.picks.map(x=>({combo:x.combo,stake:x.stake}));if(new Set(picks.map(x=>x.combo)).size!==5||picks.some(x=>!/^([1-6])-([1-6])-([1-6])$/.test(x.combo)||new Set(x.combo.split('-')).size!==3||!Number.isInteger(x.stake)||x.stake<=0||x.stake%100)||picks.reduce((a,x)=>a+x.stake,0)!==1000)continue;
 let deadline;try{deadline=deadlineFor(r.id,r.deadline)}catch{continue} const recordedAt=new Date().toISOString();if(!Number.isFinite(Date.parse(deadline))||Date.parse(recordedAt)>=Date.parse(deadline)-60000)continue;
 const rec={raceId:r.id,date,deadline,recordedAt,policy:state.active?.id||policy,confidence,features:{vector,entries:es,deadline:r.deadline,previews:Object.fromEntries(Object.entries(optional).map(([k,v])=>[k,v===null?null:v.filter(x=>x['レースコード']===r.id)]))},trial:state.trial?{id:state.trial.id,picks:picksFor(vector,state.trial.weights)}:null,modelId:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),picks};const full={...rec,digest:hash(rec)};await writeFile(`${dir}/${hash(r.id)}.json`,JSON.stringify(full,null,2)+'\n',{flag:'wx'});records.push(full);seen.add(r.id);added++;
 }console.log(JSON.stringify({sourceRaces:races.length,added,total:records.length}));
}else if(process.argv[2]!=='score')throw Error('capture or score required');
const rows=[];const cache=new Map();
for(const r of records){if(!cache.has(r.date)){const [a,b]=await Promise.all([readDataCsv('results/realtime',r.date).catch(()=>[]),readDataCsv('results/payouts',r.date).catch(()=>[])]);cache.set(r.date,[new Map(a.map(x=>[x['レースコード'],x])),new Map(b.map(x=>[x['レースコード'],x]))]);}const [a,b]=cache.get(r.date),f=a.get(r.raceId),p=b.get(r.raceId);let status='結果待ち',paid=null,combo=null,payout100=null;
 if(f&&p){const finish=[1,2,3].map(i=>Number(f[i+'着_艇番']));combo=finish.join('-');const amount=Number(String(p['3連単_払戻金']||'').replaceAll(',',''));const special=[1,2,3,4,5,6].some(i=>String(f[i+'コース_F']||'').trim()&&!/^0$/.test(String(f[i+'コース_F']).trim()));if(special||finish.some(n=>!Number.isInteger(n)||n<1||n>6)||new Set(finish).size!==3||combo!==String(p['3連単_組番']||'').trim()||!Number.isInteger(amount)||amount<100){status='特殊精算・要確認';}else{payout100=amount;const hit=r.picks.find(x=>x.combo===combo);status=hit?'的中':'不的中';paid=hit?hit.stake/100*amount:0;}}
 rows.push({...r,status,combo,payout100,paid,profit:paid===null?null:paid-1000});}
const settled=rows.filter(r=>r.paid!==null),hits=settled.filter(r=>r.status==='的中').length,stake=settled.length*1000,payout=settled.reduce((a,r)=>a+r.paid,0);await mkdir('public',{recursive:true});await writeFile('public/forward-five.json',JSON.stringify({policy,updatedAt:new Date().toISOString(),total:rows.length,settled:settled.length,hits,stake,payout,rows},null,2)+'\n');

await learn(rows,state);
