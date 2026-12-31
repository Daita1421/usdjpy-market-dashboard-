'use strict';
// 公的日次系列用の目安。早引けは営業日。債券の休日を先物・指数には流用しない。
// https://www.boj.or.jp/en/about/outline/holi.htm
// https://www.sifma.org/resources/general/holiday-schedule
const holidays = {
  JP: {
    2026:'0101 0102 0103 0112 0211 0223 0320 0429 0503 0504 0505 0506 0720 0811 0921 0922 0923 1012 1103 1123 1231',
    2027:'0101 0102 0103 0111 0211 0223 0321 0322 0429 0503 0504 0505 0719 0811 0920 0923 1011 1103 1123 1231'
  },
  US: {
    2026:'0101 0119 0216 0525 0619 0703 0907 1012 1111 1126 1225',
    2027:'0101 0118 0215 0326 0531 0618 0705 0906 1011 1111 1125 1224'
  }
};
const hourly = new Set(['wti','brent','dxy','vix']);
const dateKey = d => d.toISOString().slice(0,10);
const dayMs = 86400000;

function dailyStatus(id, observed, now) {
  const jp = id.startsWith('jp'), calendar = holidays[jp?'JP':'US'];
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone:jp?'Asia/Tokyo':'America/New_York', hourCycle:'h23',
    year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit'
  }).formatToParts(now);
  const {year,month,day,hour,minute} = Object.fromEntries(parts.map(p=>[p.type,p.value]));
  const today = Date.UTC(+year,+month-1,+day);
  if (!calendar[year]) return {warn:true,text:'休日表の対象外・日付を確認'};
  function closed(t) {
    const d = new Date(t);
    return [0,6].includes(d.getUTCDay()) ||
      calendar[d.getUTCFullYear()]?.split(' ').includes(dateKey(d).slice(5).replace('-',''));
  }
  function previous(t) {
    do { t -= dayMs; } while(closed(t));
    return t;
  }
  // 余裕を持たせた確認時刻。公表時刻の保証ではない。
  const off = closed(today);
  const published = !off && +hour*60 + +minute >= (jp?600:1140);
  let expected = published ? today : previous(today);
  if (jp) expected = previous(expected);
  const late = observed < dateKey(new Date(expected));
  return {warn:late, text:[late?'更新待ち':'',off?'休業日目安':''].filter(Boolean).join(' / ')};
}

function quality(snapshot,id,now=Date.now()) {
  const state = snapshot.statuses?.[id]?.state;
  const item = snapshot.items[id];
  const messages = [];
  let warn = false;
  if (state==='paused') messages.push('取得停止・許諾確認中');
  else if (state==='error') messages.push(['curve','bei10'].includes(id)?'再計算失敗':'取得失敗');
  else if (state!=='ok') messages.push('取得成否不明');
  if (messages.length) warn = true;
  if (!item) return {warn:true,text:[...messages,'未取得'].join(' / ')};
  if (Object.values(item.input_dates||{}).some(t=>t!==item.observed_at)) {
    messages.push('直近日に差・共通日を使用');
    warn = true;
  }
  if (state==='paused'||state==='error') messages.push('保存値');
  if (hourly.has(id)) {
    const age = Math.floor((now-Date.parse(item.observed_at))/60000);
    if (age>=60 || age<0) warn = true;
    messages.push(age<0?'時刻要確認':age>=60?Math.floor(age/60)+'時間以上前':age+'分前');
  } else {
    const daily = dailyStatus(id,item.observed_at,now);
    warn ||= daily.warn;
    if (daily.text) messages.push(daily.text);
  }
  return {warn,text:messages.join(' / ')};
}

function validTime(t) {
  return typeof t==='string' && /^\d{4}-\d\d-\d\dT.+(Z|[+-]\d\d:\d\d)$/.test(t) && Number.isFinite(Date.parse(t));
}

function validSnapshot(next, previous, now=Date.now()) {
  if (!validTime(next?.fetched_at) || Date.parse(next.fetched_at)>now+300000 ||
      Date.parse(next.fetched_at)<Date.parse(previous?.fetched_at) ||
      !next.items || !Object.keys(next.items).length) return false;
  if (Object.keys(previous?.items||{}).some(k=>!next.items[k])) return false;
  if (next.statuses && Object.entries(next.statuses).some(([k,s])=>
      !['ok','error','paused'].includes(s?.state) || (s.state==='ok' && !next.items[k]))) return false;
  return Object.entries(next.items).every(([id,x])=>{
    const timed = hourly.has(id);
    const expected = timed ? (['wti','brent'].includes(id)?'USD/bbl':'指数') : id==='curve'?'ポイント':'%';
    if (!x || x.unit!==expected || !Array.isArray(x.history) || !x.history.length ||
        (x.fetched_at!=null && (!validTime(x.fetched_at)||Date.parse(x.fetched_at)>Date.parse(next.fetched_at))) ||
        x.observed_at < previous?.items?.[id]?.observed_at) return false;
    const tail = x.history.at(-1);
    const [lo,hi]=({dxy:[20,300],vix:[0,300],brent:[-200,500],wti:[-200,500]})[id]||[-15,40];
    return x.history.every((p,i)=>{
      if (!Number.isFinite(p?.v) || p.v<=lo || p.v>=hi || typeof p.t!=='string' ||
          (i && p.t<=x.history[i-1].t) || !(Date.parse(p.t)<=now+300000)) return false;
      return timed ? validTime(p.t) : dateKey(new Date(p.t))===p.t;
    }) && tail.t===x.observed_at && tail.v===x.value && (x.history.at(-2)?.v??null)===x.previous;
  });
}

if (typeof module!=='undefined') module.exports={dailyStatus,quality,validSnapshot};
