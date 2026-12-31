
const definitions=[['us2','米国2年債','%'],['us10','米国10年債','%'],['jp2','日本2年債','%'],['jp10','日本10年債','%'],['dxy','ドル指数 DXY',''],['real10','米10年実質金利','%'],['vix','VIX指数',''],['curve','米10年−2年','pt'],['wti','WTI原油','USD/bbl'],['brent','ブレント原油','USD/bbl']];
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
function renderSpreadChart() {
  const plot=document.getElementById('spread-chart');
  const series=spreadDefinitions.map(([us,jp])=>spreadPoints(data.items?.[us],data.items?.[jp]));
  const days=[...new Set(series.flatMap(s=>s.map(p=>p.day)))].sort();
  const values=series.flat().map(p=>p.value);
  if(!days.length){plot.textContent='共通の観測データなし';return;}
  const top=Math.max(...values),bottom=Math.min(...values),pad=Math.max((top-bottom)*.10,.02);
  const high=top+pad,low=bottom-pad;
  const coordX=day=>days.length===1?183:50+(Date.parse(day)-Date.parse(days[0]))*272/(Date.parse(days.at(-1))-Date.parse(days[0]));
  const coordY=v=>14+(high-v)/(high-low)*119;
  const colors=['#8cb8ff','#84dbbd'];
  const guides=[high,(high+low)/2,low].map(v=>'<path d="M50 '+coordY(v)+'H322" stroke="#3b506a"/><text x="3" y="'+(coordY(v)+4)+'">'+v.toFixed(2)+'</text>').join('');
  const marks=series.map((pts,i)=>{
    const line=pts.map(p=>coordX(p.day)+','+coordY(p.value)).join(' ');
    return (pts.length>1?'<polyline fill="none" stroke="'+colors[i]+'" stroke-width="2.5" points="'+line+'"/>':'')+
      pts.map(p=>'<circle cx="'+coordX(p.day)+'" cy="'+coordY(p.value)+'" r="'+(days.length>60?1:2.8)+'" fill="'+colors[i]+'"><title>'+p.day+' '+(i?'10年':'2年')+' '+p.value.toFixed(3)+' pt</title></circle>').join('');
  }).join('');
  const labels='<text x="50" y="155">'+days[0].slice(5).replace('-','/')+'</text>'+
    (days.length>1?'<text x="322" y="155" text-anchor="end">'+days.at(-1).slice(5).replace('-','/')+'</text>':'');
  const summary=series.map((pts,i)=>(i?'10年':'2年')+(pts.length?' '+pts.length+'日分':' 未取得')).join(' ／ ');
  plot.innerHTML='<svg viewBox="0 0 332 164" role="img" aria-label="日米金利差の推移（pt） '+summary+'">'+guides+marks+labels+'</svg><p class="small">'+days[0]+' ～ '+days.at(-1)+' ｜ '+summary+'</p>';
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
  renderSpreadChart();
  renderStatus();
  el('cards').innerHTML=definitions.map(([id,name,unit])=>{
    const x=data.items[id], status=quality(data,id);
    const d=x?.previous!=null?Math.round((x.value-x.previous)*1000)/1000:null;
    const label=unit==='%'||unit==='pt'?' pt':unit?' '+unit:'';
    const diff=d===null?'前回比なし':(d>0?'▲ +':d<0?'▼ ':'→ ')+d.toFixed(3)+label;
    return `<button class="card" data-id="${id}" aria-controls="detail" aria-pressed="${id===selected}">
      <span class="name">${name}</span>
      <span class="val">${fmt(x?.value,unit,id)}</span>
      <span class="small ${d>0?'up':d<0?'down':''}">${diff}</span>
      <span class="small">${hourly.has(id)?'参考・15分足':'公的日次'+(id==='curve'?'から算出':'')}</span>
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
  el('detail').innerHTML='<b>指標をタップすると履歴を表示</b>';
  document.querySelectorAll('.card').forEach(b=>b.setAttribute('aria-pressed','false'));
  el('spread-history').scrollIntoView({block:'nearest'});
}
function detail(id,scroll=false){
  selected=id;
  el('spread-history').hidden=true;
  document.querySelectorAll('.card').forEach(b=>b.setAttribute('aria-pressed',String(id===b.dataset.id)));
  const [,name,unit]=definitions.find(x=>x[0]===id),x=data.items[id],view=el('detail');
  const status=quality(data,id);
  const reason=data.statuses?.[id]?.reason;
  const messages={
    'input':'米国金利の取得失敗','network':'通信障害','missing timestamps':'時刻データなし',
    'latest field missing':'直近値なし','invalid value':'異常値','conflicting duplicate':'重複値が不一致',
    'no current rows':'当期データなし','observations regressed':'配信日時の逆行',
    'yield jump':'急変を検知','yield revision':'過去値に大幅修正','incomplete quote':'配信値の欠損'
  };
  const info=reason&&reason!=='permission'?'（'+escapeHTML(messages[reason]||reason)+'）':'';
  view.innerHTML=`<b>${name}</b>`+(status.text?`<p class="${status.warn?'warn':'muted'}">${status.text}${info}</p>`:'');
  if(x){
    const a=x.history,values=a.map(z=>z.v),lo=Math.min(...values),hi=Math.max(...values);
    const first=Date.parse(a[0].t),range=Date.parse(a.at(-1).t)-first;
    const points=a.map(z=>{
      const cx=range?12+(Date.parse(z.t)-first)*676/range:350;
      const cy=hi===lo?95:170-(z.v-lo)*145/(hi-lo);
      return cx+','+cy;
    }).join(' ');
    const legend=unit==='USD/bbl'?' USD/bbl':'';
    const link=safeLink(x.url)?`<a href="${escapeHTML(x.url)}" target="_blank" rel="noopener noreferrer">元データ</a>`:'';
    view.insertAdjacentHTML('beforeend',`<p>${fmt(x.value,unit,id)}${legend}</p>
      <div class="muted">観測${hourly.has(id)?'時刻':'日'}　${observed(x)} ／ ${escapeHTML(x.frequency)}</div>
      <div class="muted">最終${id==='curve'?'計算':'取得'}　${local(x.fetched_at)}</div>
      <svg viewBox="0 0 700 190" role="img" aria-label="${name}の推移">
        ${range?`<polyline fill="none" stroke="#77b6ff" stroke-width="3" points="${points}"/>`:'<circle cx="350" cy="95" r="5" fill="#77b6ff"/>'}
      </svg>
      <div class="muted">${observed({observed_at:a[0].t})} ～ ${observed(x)}（${a.length}件）</div>
      <div class="muted">表示範囲 ${fmt(lo,unit,id)} ～ ${fmt(hi,unit,id)}${legend}</div>
      <p class="muted">出典　${escapeHTML(x.source)} ${link}</p>`);
  }
  if(scroll) view.scrollIntoView({block:'nearest'});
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
