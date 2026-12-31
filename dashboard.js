'use strict';
const definitions=[
  ['us2','米国2年債','%'],['us5','米国5年債','%'],['us10','米国10年債','%'],['curve','米10年−2年','pt'],
  ['jp2','日本2年債','%'],['jp10','日本10年債','%'],['real10','米10年実質金利','%'],['bei10','米10年BEI','%'],
  ['dxy','ドル指数 DXY',''],['vix','VIX指数',''],['wti','WTI原油','USD/bbl'],['brent','ブレント原油','USD/bbl']
];
const derived={curve:['us10','us2'],bei10:['us10','real10']};
let data={items:{}};
const fmt=(v,unit,id)=>v==null?'—':v.toFixed(unit==='pt'||id?.startsWith('jp')||id==='dxy'?3:2)+(unit==='%'?'%':unit==='pt'?' pt':'');
const local=t=>t?new Date(t).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',hour12:false}):'不明';
const observed=x=>x.observed_at.includes('T')?local(x.observed_at):x.observed_at;
const escapeHTML=value=>String(value).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const safeLink=url=>/^https:\/\/(home\.treasury\.gov|www\.mof\.go\.jp|query1\.finance\.yahoo\.com)\//.test(url||'');
const spreadDefinitions=[['us2','jp2','2年債の金利差'],['us10','jp10','10年債の金利差']];
function datedYields(item) {
  const dated=new Map();
  function add(t,v) {
    if(typeof t==='string' && /^\d{4}-\d{2}-\d{2}$/.test(t) && Number.isFinite(v)) dated.set(t,v);
  }
  if(Array.isArray(item?.history)) for(const point of item.history) add(point?.t,point?.v);
  add(item?.observed_at,item?.value);
  return dated;
}
function latestCommonSpread(usItem,jpItem) {
  const us=datedYields(usItem),jp=datedYields(jpItem);
  if(!us.size || !jp.size) return {reason:'米国・日本のいずれかが未取得'};
  const day=[...us.keys()].filter(t=>jp.has(t)).sort().pop();
  if(!day) return {reason:'共通の観測日なし'};
  const value=Math.round((us.get(day)-jp.get(day))*1000)/1000;
  return {day,value,us:us.get(day),jp:jp.get(day)};
}
function renderSpreads() {
  document.getElementById('spreads').innerHTML=spreadDefinitions.map(([us,jp,name])=>{
    const x=latestCommonSpread(data.items?.[us],data.items?.[jp]);
    const older=x.day && [us,jp].some(k=>x.day!==data.items[k].observed_at);
    const warning=[us,jp].filter(k=>quality(data,k).warn).map(k=>k===us?'米国':'日本').join('・');
    return '<button type="button" class="spread-card" aria-controls="spread-history"><span class="spread-name">'+name+'</span>'+
      (x.day ? '<p class="spread-value">'+(x.value>0?'+':x.value<0?'−':'')+Math.abs(x.value).toFixed(3)+' pt</p>'+
       '<div class="small">観測日：'+x.day+'</div><div class="small">米 '+x.us.toFixed(3)+'% ／ 日 '+x.jp.toFixed(3)+'%</div>'+
       (older?'<div class="small">直近日に差あり・共通日を使用</div>':'')+
       (warning?'<div class="small warn">'+warning+'のデータを確認</div>':'')
       : '<p class="spread-value">—</p><div class="small">'+x.reason+'</div>')+'</button>';
  }).join('');
}
function spreadPoints(usItem,jpItem) {
  const us=datedYields(usItem),jp=datedYields(jpItem);
  return [...us.keys()].filter(day=>jp.has(day)).sort().map(day=>({
    day,value:Math.round((us.get(day)-jp.get(day))*1000)/1000
  }));
}
function renderSpreadChart(){
  const series=spreadDefinitions.map(([us,jp],i)=>({
    label:i?'10年':'2年',
    points:spreadPoints(data.items[us],data.items[jp]).map(p=>({t:p.day,v:p.value}))
  }));
  DailyChart.draw(el('spread-chart'),'spreads',series,' pt',3);
}
let selected=null, busy=false, failed=false;
const el=id=>document.getElementById(id);
function renderStatus() {
  const age=Math.floor((Date.now()-Date.parse(data.fetched_at))/60000);
  const errors=Object.values(data.statuses||{}).filter(s=>s.state==='error').length;
  const paused=Object.values(data.statuses||{}).filter(s=>s.state==='paused').length;
  const parts=[];
  if(failed) parts.push(data.fetched_at?'再読込失敗・前回の表示を保持':'読込失敗・表示できるデータなし');
  if(data.fetched_at) parts.push('取得処理 '+local(data.fetched_at)+' JST');
  if(age>=60) parts.push('処理から'+Math.floor(age/60)+'時間以上経過');
  if(errors) parts.push(errors+'件失敗');
  if(paused) parts.push(paused+'件停止');
  if(data.warnings?.length) parts.push('一部履歴の取得に失敗');
  el('updated').classList.toggle('warn',failed||age>=60||errors>0||paused>0||!!data.warnings?.length);
  el('updated').textContent=parts.join(' ｜ ')||'読込中';
}
function render(){
  renderSpreads();
  if(!selected) renderSpreadChart();
  renderStatus();
  el('cards').innerHTML=definitions.map(([id,name,unit])=>{
    const group={us2:'米国金利',jp2:'日本金利・米国の実質金利と期待インフレ',dxy:'市場参考値'}[id];
    const x=data.items[id], status=quality(data,id);
    const d=x?.previous!=null?Math.round((x.value-x.previous)*1000)/1000:null;
    const label=unit==='%'||unit==='pt'?' pt':unit?' '+unit:'';
    const diff=d===null?'前回比なし':(d>0?'▲ +':d<0?'▼ ':'→ ')+d.toFixed(3)+label;
    const heading=group?'<h2 class="category">'+group+'</h2>':'';
    return heading+`<button class="card" data-id="${id}" aria-controls="detail" aria-pressed="${id===selected}">
      <span class="name">${name}</span>
      <span class="val">${fmt(x?.value,unit,id)}</span>
      <span class="small ${d>0?'up':d<0?'down':''}">${diff}</span>
      <span class="small">${hourly.has(id)?'参考・15分足':'公的日次'+(derived[id]?'から算出':'')}</span>
      <span class="small">${x?observed(x):'—'}</span>
      ${status.text?'<span class="small '+(status.warn?'warn':'')+'">'+status.text+'</span>':''}
    </button>`;
  }).join('');
  document.querySelectorAll('.card').forEach(b=>b.onclick=()=>detail(b.dataset.id,true));
  document.querySelectorAll('.spread-card').forEach(b=>b.onclick=showSpreadHistory);
  if(selected) detail(selected);
}
function showSpreadHistory(){
  selected=null;
  el('spread-history').hidden=false;
  el('detail').hidden=true;
  renderSpreadChart();
  el('detail').innerHTML='<b>指標をタップすると履歴を表示</b>';
  document.querySelectorAll('.card').forEach(b=>b.setAttribute('aria-pressed','false'));
  el('spread-history').scrollIntoView({block:'nearest'});
}
function detail(id,scroll=false){
  selected=id;
  el('spread-history').hidden=true;
  document.querySelectorAll('.card').forEach(b=>b.setAttribute('aria-pressed',String(id===b.dataset.id)));
  const [,name,unit]=definitions.find(x=>x[0]===id),x=data.items[id],view=el('detail');
  view.hidden=false;
  const status=quality(data,id);
  const reason=data.statuses?.[id]?.reason;
  const messages={
    'no common date':'共通日なし、または観測日の逆行','input':'米国金利の取得失敗','network':'通信障害','missing timestamps':'時刻データなし',
    'latest field missing':'直近値なし','invalid value':'異常値','conflicting duplicate':'重複値が不一致',
    'no current rows':'当期データなし','observations regressed':'配信日時の逆行',
    'yield jump':'急変を検知','yield revision':'過去値に大幅修正','incomplete quote':'配信値の欠損'
  };
  const info=reason&&reason!=='permission'?'（'+escapeHTML(messages[reason]||reason)+'）':'';
  view.innerHTML='<div class="detail-title"><h2>'+name+'</h2><button class="back">金利差に戻る</button></div>'+(status.text?`<p class="${status.warn?'warn':'muted'}">${status.text}${info}</p>`:'');
  view.querySelector('.back').onclick=showSpreadHistory;
  if (x) {
    const legend=unit==='USD/bbl'?' USD/bbl':'';
    const link=safeLink(x.url)?`<a href="${escapeHTML(x.url)}" target="_blank" rel="noopener noreferrer">元データ</a>`:'';
    const explanation=id==='bei10'?'米10年名目金利 − 米10年実質金利。期待インフレのほかリスクや流動性の影響も受けます。':
      id==='curve'?'米10年名目金利 − 米2年名目金利。':'';
    const formula=derived[id]?.map(k=>data.items[k]?.history.find(p=>p.t===x.observed_at)?.v);
    const equation=formula?.every(Number.isFinite)&&Math.abs(formula[0]-formula[1]-x.value)<1e-6?
      formula[0].toFixed(2)+'% − '+formula[1].toFixed(2)+'% ＝ '+fmt(x.value,unit,id):'';
    view.insertAdjacentHTML('beforeend',`<p class="large">${equation||fmt(x.value,unit,id)+legend}</p>
      ${explanation?'<p class="muted">'+explanation+'</p>':''}
      <div class="muted">最終観測${hourly.has(id)?'時刻':'日'}　${observed(x)} ／ ${escapeHTML(x.frequency)}</div>
      <div class="muted">最終${derived[id]?'計算':'取得'}　${local(x.fetched_at)}</div>
      <div class="plot-host"></div>
      <p class="muted">出典　${escapeHTML(x.source)} ${link}</p>`);
    const host=view.querySelector('.plot-host');
    if(!hourly.has(id)){
      DailyChart.draw(host,id,[{label:name,points:x.history}],unit==='pt'?' pt':'%',
        id.startsWith('jp')||id==='curve'?3:2);
    } else {
      const a=x.history,values=a.map(z=>z.v),lo=Math.min(...values),hi=Math.max(...values);
      const first=Date.parse(a[0].t),range=Date.parse(a.at(-1).t)-first;
      const points=a.map(z=>{
        const cx=range?12+(Date.parse(z.t)-first)*676/range:350;
        const cy=hi===lo?95:170-(z.v-lo)*145/(hi-lo);
        return cx+','+cy;
      }).join(' ');
      host.innerHTML=`<svg viewBox="0 0 700 190" role="img" aria-label="${name}の推移">
        ${range?`<polyline fill="none" stroke="#77b6ff" stroke-width="3" points="${points}"/>`:'<circle cx="350" cy="95" r="5" fill="#77b6ff"/>'}
      </svg>
      <div class="muted">${observed({observed_at:a[0].t})} ～ ${observed(x)}（${a.length}件）</div>
      <div class="muted">表示範囲 ${fmt(lo,unit,id)} ～ ${fmt(hi,unit,id)}${legend}</div>`;
    }
  }
  if(scroll) view.scrollIntoView({block:'start'});
}
async function load(){
  if(busy) return;
  busy=true;
  el('refresh').disabled=true;
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),12000);
  try {
    const response=await fetch('./data/latest.json?ts='+Date.now(),{cache:'no-store',signal:controller.signal});
    if(!response.ok) throw Error('HTTP '+response.status);
    const next=await response.json();
    if(!validSnapshot(next,data)) throw Error('データ形式または時刻が不正です');
    data=next;
    failed=false;
  } catch(error) {
    failed=true;
    console.warn('再読込失敗',error);
  } finally {
    clearTimeout(timer);
    busy=false;
    el('refresh').disabled=false;
    render();
  }
}
el('refresh').onclick=load;
load();
setInterval(load,15*60*1000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden) load();});


let resizeTimer;
window.addEventListener('resize',()=>{
  clearTimeout(resizeTimer);
  resizeTimer=setTimeout(()=>{
    if(!selected) renderSpreadChart();
    else if(!hourly.has(selected)) detail(selected);
  },160);
});
