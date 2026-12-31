const test=require('node:test');
const assert=require('node:assert/strict');
const {dailyStatus,quality,validSnapshot}=require('../quality.js');
const fs=require('node:fs'),vm=require('node:vm');
const snapshot={
  fetched_at:'2026-12-31T01:00:00Z',
  items:{jp2:{unit:'%',observed_at:'2026-12-29',value:1,previous:null,
    history:[{t:'2026-12-29',v:1}]}},
  statuses:{jp2:{state:'ok'}}
};
const clock=Date.parse('2026-12-31T01:30:00Z');
test('日本の年末年始、前営業日と公表時刻',()=>{
  const jp=(t)=>dailyStatus('jp2','2026-12-29',Date.parse(t));
  assert.equal(jp('2026-12-31T02:00:00Z').warn,false);
  assert.match(jp('2027-01-03T03:00:00Z').text,/休業日/);
  assert.equal(jp('2027-01-04T00:59:00Z').warn,false);
  assert.equal(jp('2027-01-04T01:00:00Z').warn,true);
  assert.equal(dailyStatus('jp2','2026-12-25',clock).warn,true);
});
test('米国の夏時間、冬時間、短縮取引日、休日',()=>{
  const us=(day,t)=>dailyStatus('us10',day,Date.parse(t)).warn;
  assert.equal(us('2026-12-30','2026-12-31T23:59:00Z'),false);
  assert.equal(us('2026-12-30','2027-01-01T00:00:00Z'),true);
  assert.equal(us('2026-12-31','2027-01-02T01:00:00Z'),false);
  assert.equal(us('2026-06-01','2026-06-02T23:01:00Z'),true);
  assert.equal(us('2026-06-01','2026-06-02T22:59:00Z'),false);
  assert.equal(us('2028-01-01','2028-02-01T01:00:00Z'),true);
});
test('旧形式と取得失敗を正常扱いしない',()=>{
  const sample=structuredClone(snapshot);
  delete sample.statuses;
  assert.match(quality(sample,'jp2',clock).text,/成否不明/);
  sample.statuses={jp2:{state:'error'}};
  assert.match(quality(sample,'jp2',clock).text,/失敗.*保存値/);
  assert.match(quality(sample,'jp10',clock).text,/未取得/);
});
test('配信停止と60分以上の経過を識別',()=>{
  const x={items:{vix:{observed_at:'2026-12-31T00:30:00Z'}},statuses:{vix:{state:'ok'}}};
  assert.equal(quality(x,'vix',clock-1).warn,false);
  assert.equal(quality(x,'vix',clock).warn,true);
  x.statuses.vix.state='paused';
  assert.match(quality(x,'vix',clock).text,/停止.*保存値/);
});
test('空、不正値、日時逆行と重複を拒否',()=>{
  assert.equal(validSnapshot(snapshot,{},clock),true);
  for(const bad of [null,{}, {...snapshot,items:{}}, {...snapshot,fetched_at:'2026-12-01T00:00:00Z'}]){
    assert.equal(validSnapshot(bad,snapshot,clock),false);
  }
  for(const patch of [{value:NaN},{unit:'bp'},{history:[]},{history:[null]},
      {history:[...snapshot.items.jp2.history,...snapshot.items.jp2.history]},
      {observed_at:'2026-02-30',history:[{t:'2026-02-30',v:1}]}]){
    const x=structuredClone(snapshot);
    Object.assign(x.items.jp2,patch);
    assert.equal(validSnapshot(x,snapshot,clock),false);
  }
});
test('日米金利差は最新共通日、共通日なしなら算出しない',()=>{
  const ctx={};
  const js=fs.readFileSync(require.resolve('../dashboard.js'),'utf8');
  vm.runInNewContext(js.split("el('refresh').onclick=load;")[0],ctx);
  const us={history:[{t:'2026-12-24',v:4.85},{t:'2026-12-30',v:4.83}]};
  const jp={history:[{t:'2026-12-24',v:1.892},{t:'2026-12-25',v:1.892}]};
  assert.equal(ctx.latestCommonSpread(us,jp).value,2.958);
  assert.equal(ctx.latestCommonSpread(us,jp).day,'2026-12-24');
  assert.equal(ctx.spreadPoints(us,jp).length,1);
  us.history.shift();
  assert.equal(ctx.latestCommonSpread(us,jp).day,undefined);
});
