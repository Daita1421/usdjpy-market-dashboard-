'use strict';
// Calendar math stays in UTC. A date is an observation label, not a midnight quote.
const DailyChart = (() => {
  const periods = [['1d','1日'],['1w','1週'],['1m','1か月'],['3m','3か月'],
                   ['6m','6か月'],['12m','1年'],['all','全期間']];
  const iso = t => new Date(t).toISOString().slice(0,10);
  const clamp = (x,min,max) => Math.min(max,Math.max(min,x));
  const saved = new Map();

  function startOf(end,period) {
    if (period==='all') return '';
    if (period==='1d') return end;
    if (period==='1w') return iso(Date.parse(end)-6*86400000);
    const d = new Date(end);
    const y = d.getUTCFullYear(), m = d.getUTCMonth()-parseInt(period,10);
    const day = Math.min(d.getUTCDate(),new Date(Date.UTC(y,m+1,0)).getUTCDate());
    return iso(Date.UTC(y,m,day+1));
  }

  function combine(series) {
    const maps = series.map(s=>new Map(s.points.map(p=>[p.t,p.v])));
    const dates = [...new Set(maps.flatMap(m=>[...m.keys()]))].sort();
    return dates.map(day=>({day,time:Date.parse(day),values:maps.map(m=>m.get(day)??null)}));
  }

  function zoomRange(total,lo,hi,cursor,scale) {
    const count=hi-lo+1;
    const target=clamp(scale<1?Math.floor(count*scale):Math.ceil(count*scale),1,total);
    const fraction=count===1?0.5:(cursor-lo)/(count-1);
    const left=clamp(cursor-Math.round((target-1)*fraction),0,total-target);
    return [left,left+target-1];
  }

  function closest(rows,time) {
    let a=0,b=rows.length-1;
    while (a<b) {
      const m=(a+b)>>1;
      if (rows[m].time<time) a=m+1;
      else b=m;
    }
    return a && time-rows[a-1].time<rows[a].time-time?a-1:a;
  }

  function draw(root,key,series,unit,precision) {
    const rows=combine(series);
    if (!rows.length) {
      root.textContent='共通の観測データなし';
      return;
    }
    const last=rows.length-1, fmt=v=>v===null?'—':v.toFixed(precision)+unit;
    const state=saved.get(key)||{period:'all'};
    let period=state.period,lo,hi,cursor;
    function setPeriod(id) {
      period=id;
      const start=startOf(rows[last].day,id);
      lo=rows.findIndex(p=>p.day>=start);
      hi=cursor=last;
    }
    setPeriod(period);
    if (state.manual) {
      lo=closest(rows,state.left);
      hi=closest(rows,state.right);
    }
    if (state.at!==undefined) cursor=clamp(closest(rows,state.at),lo,hi);
    root.classList.add('daily');
    root.innerHTML='<div class="periods" role="group" aria-label="日次の期間">'+
      periods.map(([id,label])=>'<button type="button" data-period="'+id+'">'+label+'</button>').join('')+
      '</div><div class="readout" aria-live="polite"></div>'+
      '<div class="graph"></div><div class="tools">'+
      '<button data-action="prev" aria-label="前の観測日">‹</button>'+
      '<input type="range" aria-label="観測日" min="0" step="1">'+
      '<button data-action="next" aria-label="次の観測日">›</button>'+
      '<button data-action="out" aria-label="縮小">−</button>'+
      '<button data-action="in" aria-label="拡大">＋</button>'+
      '<button data-action="reset" aria-label="選択期間に戻す">戻す</button></div>'+
      '<p class="coverage small"></p>';
    const q=s=>root.querySelector(s);
    const buttons=Object.fromEntries([...root.querySelectorAll('[data-action]')].map(b=>[b.dataset.action,b]));
    const plot=q('.graph'), slider=q('input'), readout=q('.readout');
    const colors=['#78bcff','#5fe3c1'];
    let x,y,visible,w,left,right,shape;
    function remember(){
      saved.set(key,{period,manual:shape,left:rows[lo].time,right:rows[hi].time,
        at:cursor===last&&!shape?undefined:rows[cursor].time});
    }
    function select(index) {
      cursor=clamp(index,lo,hi);
      const row=rows[cursor];
      readout.innerHTML='<time>'+row.day+'</time>'+series.map((s,i)=>
        '<span style="color:'+colors[i]+'">'+s.label+' <b>'+fmt(row.values[i])+'</b></span>').join('');
      const cx=x(row);
      q('.marker').innerHTML='<path stroke="#9bb5d4" stroke-dasharray="3 4" d="M'+cx+' 14V184"/>'+
        row.values.map((v,i)=>v===null?'':'<circle cx="'+cx+'" cy="'+y(v)+'" r="4" fill="'+colors[i]+'" stroke="#102238" stroke-width="1.5"/>').join('');
      slider.value=cursor;
      slider.setAttribute('aria-valuetext',readout.innerText);
      buttons.prev.disabled=cursor===lo;
      buttons.next.disabled=cursor===hi;
      remember();
    }
    function paint(manual) {
      shape=manual;
      visible=rows.slice(lo,hi+1);
      const values=visible.flatMap(r=>r.values).filter(v=>v!==null);
      const min=Math.min(...values),max=Math.max(...values);
      const pad=Math.max(.015,(max-min)*.1);
      w=clamp(Math.round(plot.clientWidth||340),285,950);
      left=precision===3?57:51;
      right=w-9;
      const span=rows[hi].time-rows[lo].time;
      x=r=>span?left+(r.time-rows[lo].time)*(right-left)/span:(left+right)/2;
      y=v=>14+170*(max+pad-v)/(max-min+2*pad);
      const grid=Array.from({length:5},(_,i)=>{
        const v=max+pad-(max-min+2*pad)*i/4;
        return '<path d="M'+left+' '+y(v)+'H'+right+'" stroke="#28405b"/>'+
          '<text x="1" y="'+(y(v)+4)+'">'+v.toFixed(precision)+'</text>';
      }).join('');
      const lines=series.map((s,i)=>{
        let line='',dots='',prior;
        for(const r of visible){
          const v=r.values[i];
          if(v===null){prior=null;continue;}
          const connect=prior && r.time-prior.time<=7*86400000;
          line+=(connect?'L':'M')+x(r).toFixed(2)+' '+y(v).toFixed(2);
          if(visible.length<40||!connect||r===rows[hi]) {
            dots+='<circle cx="'+x(r)+'" cy="'+y(v)+'" r="2.5" fill="'+colors[i]+'"/>';
          }
          prior=r;
        }
        return '<path d="'+line+'" fill="none" stroke="'+colors[i]+'" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'+dots;
      }).join('');
      const labels=lo===hi?'<text x="'+x(rows[lo])+'" text-anchor="middle" y="204">'+rows[lo].day+'</text>':
        '<text x="'+left+'" y="204">'+rows[lo].day+'</text><text text-anchor="end" x="'+right+'" y="204">'+rows[hi].day+'</text>';
      plot.innerHTML='<svg viewBox="0 0 '+w+' 212" role="img" aria-label="日次推移（'+unit.trim()+'） '+rows[lo].day+' ～ '+rows[hi].day+'">'+
        grid+lines+labels+'<g class="marker"></g></svg>';
      slider.min=lo;
      slider.max=hi;
      slider.disabled=lo===hi;
      buttons.in.disabled=lo===hi;
      buttons.out.disabled=lo===0 && hi===last;
      buttons.reset.disabled=!manual;
      root.querySelectorAll('[data-period]').forEach(b=>b.setAttribute('aria-pressed',String(!manual&&b.dataset.period===period)));
      const limited=!manual && startOf(rows[last].day,period)<rows[0].day && period!=='all';
      const coverage=series.map((s,i)=>s.label+' '+visible.filter(r=>r.values[i]!==null).length+'件').join(' ／ ');
      q('.coverage').textContent=(manual?'範囲調整中　':'')+coverage+
        (limited?' ｜ 保存期間のみ':'')+(lo===hi?' ｜ 観測点は1件':' ｜ タップで観測日を選択');
      select(cursor);
    }
    function zoom(scale) {
      [lo,hi]=zoomRange(rows.length,lo,hi,cursor,scale);
      paint(true);
    }
    root.querySelectorAll('[data-period]').forEach(b=>b.onclick=()=>{setPeriod(b.dataset.period);paint(false);});
    slider.oninput=()=>select(+slider.value);
    buttons.prev.onclick=()=>select(cursor-1);
    buttons.next.onclick=()=>select(cursor+1);
    buttons.in.onclick=()=>zoom(.5);
    buttons.out.onclick=()=>zoom(2);
    buttons.reset.onclick=()=>{setPeriod(period);paint(false);};
    function point(event){
      const rect=plot.querySelector('svg').getBoundingClientRect();
      const fraction=clamp(((event.clientX-rect.left)*w/rect.width-left)/(right-left),0,1);
      select(lo+closest(visible,rows[lo].time+fraction*(rows[hi].time-rows[lo].time)));
    }
    plot.onpointerdown=e=>{
      if(!e.isPrimary || e.button!==0) return;
      plot.setPointerCapture(e.pointerId);
      point(e);
    };
    plot.onpointermove=e=>{if(plot.hasPointerCapture(e.pointerId)) point(e);};
    paint(!!state.manual);
  }
  return {draw,combine,startOf,zoomRange,closest};
})();
if (typeof module!=='undefined') module.exports=DailyChart;
