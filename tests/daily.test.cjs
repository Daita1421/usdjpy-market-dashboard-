const test=require('node:test');
const assert=require('node:assert/strict');
const {combine,startOf,zoomRange,closest}=require('../daily.js');
const {quality}=require('../quality.js');

test('期間の終端は最終観測日。週は7暦日、月末は実在日へ丸める',()=>{
  const end='2027-01-04';
  assert.equal(startOf(end,'1d'),end);
  assert.equal(startOf(end,'1w'),'2026-12-29');
  assert.equal(startOf(end,'1m'),'2026-12-05');
  assert.equal(startOf(end,'3m'),'2026-10-05');
  assert.equal(startOf(end,'6m'),'2026-07-05');
  assert.equal(startOf(end,'12m'),'2026-01-05');
  assert.equal(startOf('2024-02-29','12m'),'2023-03-01');
  assert.equal(startOf('2027-03-31','1m'),'2027-03-01');
  assert.equal(startOf(end,'all'),'');
});
test('年限ごとの日付が異なる場合に値を補間しない',()=>{
  const a=combine([{points:[{t:'2026-12-01',v:2},{t:'2026-12-07',v:1}]},
                   {points:[{t:'2026-12-02',v:-.2},{t:'2026-12-07',v:0}]}]);
  assert.deepEqual(a.map(r=>r.values),[[2,null],[null,-.2],[1,0]]);
  assert.equal(closest(a,Date.parse('2026-12-03')),1);
  assert.equal(closest(a,Date.parse('2026-12-06')),2);
  assert.equal(closest(a,0),0);
  assert.equal(closest(a,Date.parse('2027-01-01')),2);
  assert.deepEqual(combine([{points:[]}]),[]);
});
test('ズーム後の範囲に選択日を含め、端と1件表示で範囲外に出ない',()=>{
  for(const count of [1,2,3,9,32,259,280]){
    for(let cursor=0;cursor<count;cursor++){
      let lo=0,hi=count-1;
      for(const scale of [...Array(10).fill(.5),...Array(10).fill(2)]){
        [lo,hi]=zoomRange(count,lo,hi,cursor,scale);
        assert(lo>=0&&hi<count&&lo<=cursor&&cursor<=hi);
      }
      assert.deepEqual([lo,hi],[0,count-1]);
    }
  }
});
test('BEIは入力日のずれ、再計算失敗を表示',()=>{
  const snapshot={statuses:{bei10:{state:'ok'}},items:{bei10:{
    observed_at:'2026-12-29', input_dates:{us10:'2026-12-30',real10:'2026-12-29'}}}};
  const now=Date.parse('2026-12-31T02:00:00Z');
  assert.match(quality(snapshot,'bei10',now).text,/共通日/);
  snapshot.statuses.bei10.state='error';
  assert.match(quality(snapshot,'bei10',now).text,/再計算失敗.*保存値/);
});
