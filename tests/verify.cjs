'use strict';
// Verify the exact published schema with the same validator used in the browser.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {validSnapshot}=require('../quality.js');
const snapshot=JSON.parse(fs.readFileSync(process.argv[2]||'data/latest.json','utf8'));
assert(validSnapshot(snapshot,{}),'表示できないデータのため公開を中止');
const {items,statuses}=snapshot;
for(const key of ['us2','us5','us10','jp2','jp10','real10','bei10','curve','vix','dxy','wti','brent']){
  assert(statuses[key],key+' の状態がありません');
  if(statuses[key].state==='ok'){
    assert(items[key]?.fetched_at,key+' の取得時刻がありません');
    console.log(key,items[key].observed_at,items[key].value,items[key].unit,items[key].history.length+'件');
  }
}
for (const [key,other] of [['bei10','real10'],['curve','us2']]){
  if(statuses[key].state!=='ok') continue;
  const map=k=>new Map(items[k].history.map(p=>[p.t,p.v]));
  const a=map('us10'),b=map(other);
  const common=[...a.keys()].filter(day=>b.has(day)).sort();
  assert.deepEqual(items[key].history.map(p=>p.t),common,key+' の観測日が不一致');
  for(const {t,v} of items[key].history){
    assert(Math.abs(a.get(t)-b.get(t)-v)<1e-6,key+' の計算が不一致 '+t);
  }
}
