// Local only. A generation guards both permission promises and watch callbacks.
(function(){
'use strict';
const prefix='eh.trail.v1.', week=7*86400000;
function tracker(render){
  let uid=null,watch=null,epoch=0,mode='',status='等待身份就绪',permission=null;
  const key=()=>prefix+uid;
  const autoKey=()=>key()+'.auto';
  function rows(){
    if(!uid) return [];
    const raw=localStorage.getItem(key());
    if(!raw) return [];
    const all=JSON.parse(raw);
    const kept=all.filter(p=>p.time>Date.now()-week).slice(-3000);
    if(kept.length!==all.length) localStorage.setItem(key(),JSON.stringify(kept));
    return kept;
  }
  function cancel(){
    epoch++;
    if(watch!==null) navigator.geolocation.clearWatch(watch);
    watch=null;
    if(permission) permission.onchange=null;
    permission=null;
  }
  function stop(message='已停止'){
    cancel();mode='';status=message;
    try{ if(uid) localStorage.removeItem(autoKey()); }
    catch{ status='已停止，请检查浏览器存储权限'; }
    render();
  }
  function clear(){
    stop();
    try{ if(uid) localStorage.removeItem(key());status='记录已清空'; }
    catch{ status='清空失败，请检查浏览器存储权限'; }
    render();
  }
  function pause(){
    cancel();
    if(mode){status='后台暂停中';render();}
  }
  function observe(state,id){
    permission=state;
    function remember(){
      if(epoch!==id || mode!=='auto' || state.state!=='granted') return;
      try{localStorage.setItem(autoKey(),'1');}
      catch{stop('无法保存自动记录设置');}
    }
    state.onchange=()=>{
      if(epoch!==id) return;
      if(state.state==='granted') remember();
      else stop('定位权限已失效');
    };
    remember();
  }
  function begin(){
    if(!uid || !mode || document.hidden || watch!==null) return;
    if(!navigator.geolocation) return stop('当前环境不支持定位，请使用 HTTPS');
    const id=epoch,segment=Date.now()+'-'+Math.random().toString(36).slice(2);
    let last=null;
    status='正在获取位置…';
    try{
      watch=navigator.geolocation.watchPosition(pos=>{
        if(epoch!==id || document.hidden || !mode) return;
        const {latitude:lat,longitude:lon,accuracy}=pos.coords,time=pos.timestamp;
        if(![lat,lon,accuracy,time].every(Number.isFinite) || accuracy>150 ||
           Date.now()-time>60000 || time>Date.now()+5000){
          status='等待更准确的位置';render();return;
        }
        if(last){
          const dt=time-last.time;
          const meters=Math.hypot(lat-last.lat,(lon-last.lon)*Math.cos(lat*Math.PI/180))*111320;
          if(dt<10000 || (dt<300000 && meters<Math.max(30,accuracy,last.accuracy))){
            if(status!=='记录中'){status='记录中';render();}
            return;
          }
        }
        try{
          const list=rows();
          last={lat,lon,time,accuracy:Math.round(accuracy),segment};
          list.push(last);
          localStorage.setItem(key(),JSON.stringify(list.slice(-3000)));
          if(mode==='auto') localStorage.setItem(autoKey(),'1');
        }catch{ return stop('存储失败，已停止记录'); }
        status='记录中';render();
      },err=>{
        if(epoch!==id) return;
        if(err.code===1) return stop('未获定位权限，请在浏览器设置中允许后重试');
        status='暂时无法定位，等待恢复';render();
      },{enableHighAccuracy:true,maximumAge:0,timeout:30000});
      render();
    }catch{stop('无法开启定位，请检查系统权限');}
  }
  function start(auto){
    if(!uid || document.hidden) return;
    cancel();
    try{localStorage.removeItem(autoKey());}
    catch{return stop('无法访问本机存储');}
    mode=auto?'auto':'once';
    begin();
    const id=epoch;
    Promise.resolve().then(()=>navigator.permissions.query({name:'geolocation'})).then(p=>{
      if(epoch===id && mode) observe(p,id);
    }).catch(()=>{}); // Browsers without permission queries rely on watch errors.
  }
  async function resume(){
    if(!uid || !mode || document.hidden || watch!==null) return;
    const id=++epoch;
    let p;
    try{p=await navigator.permissions.query({name:'geolocation'});}catch{}
    if(epoch!==id || document.hidden) return;
    if(!p){
      status='暂时无法确认权限，已暂停';
      render();return;
    }
    if(p.state!=='granted') return stop('需要重新确认定位权限');
    observe(p,id);begin();
  }
  function identity(next){
    if(next===uid) return;
    cancel();uid=next;mode='';status=uid?'未开启':'等待身份就绪';
    try{
      if(uid){
        // Purge expired points for signed-out identities as well, without displaying them.
        for(const k of Object.keys(localStorage)){
          if(!k.startsWith(prefix) || k.endsWith('.auto') || k===key()) continue;
          try{
            const before=JSON.parse(localStorage.getItem(k));
            const kept=before.filter(p=>p.time>Date.now()-week);
            if(!kept.length) localStorage.removeItem(k);
            else if(kept.length!==before.length) localStorage.setItem(k,JSON.stringify(kept));
          }catch{ /* A malformed store for another identity cannot block this one. */ }
        }
        rows();
        if(localStorage.getItem(autoKey())==='1') mode='auto';
      }
    }catch{status='无法读取本机记录';}
    render();
    return resume();
  }
  return {identity,start,stop,clear,pause,resume,rows,
    state:()=>({uid,mode,status,active:watch!==null}),
    changed(k,v){
      if(mode && !v && (k===null || k===autoKey() || k===key())){
        cancel();mode='';status='已在其他页面停止';
      }
      render();
    }};
}
if(typeof module!=='undefined' && module.exports){module.exports=tracker;return;}

const dialog=document.createElement('dialog');
dialog.id='ehTrail';
dialog.setAttribute('aria-label','我的足迹');
dialog.innerHTML=`
<style>
#ehTrail{box-sizing:border-box;width:min(92vw,400px);max-height:85dvh;margin:auto;padding:20px;border-radius:22px;
 background:#101827;color:#eef5ff;border:1px solid #355369;box-shadow:0 12px 60px #0008;font:14px/1.6 system-ui;overflow:auto}
#ehTrail::backdrop{background:#030817aa}
#ehTrail header,#ehTrail footer{display:flex;align-items:center;justify-content:space-between;gap:12px}
#ehTrail strong{font-size:19px}#ehTrail p{margin:10px 0;color:#b5c5d8}
#ehTrail button,#ehTrailDay{cursor:pointer;font:inherit;border:0;border-radius:12px;padding:10px 14px;background:#243147;color:#deedfc}
#ehTrailDay{width:100%;margin-top:12px}
#ehTrail [data-action]{background:#65e5d4;color:#0b2128;font-weight:700;flex:1}
#ehTrail button:disabled{opacity:.45}#ehTrail label{display:block;padding:12px 0}
#ehTrail input{accent-color:#56decc;margin-right:8px}
#ehTrail output{display:block;color:#75e8d7;margin:10px 0}
#ehTrail canvas[data-plot]{width:100%;display:block;border-radius:12px;background:#0a1220}
#ehTrail ol{list-style:none;padding:0;max-height:140px;overflow:auto;font:12px/1.9 monospace;color:#c5d6e9}
body[data-eh-recording] .me-avatar::after{
  content:"";position:absolute;bottom:0;left:0;width:14px;height:14px;pointer-events:none;
  border-radius:50%;background:#0b3635 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%2377ffe3' fill-rule='evenodd' d='M12 23S3 14 3 10a9 9 0 1 1 18 0c0 4-9 13-9 13ZM12 6a4 4 0 1 0 0 8a4 4 0 1 0 0-8Z'/%3E%3C/svg%3E") center/12px no-repeat}
#ehTrailStop{color:var(--cyan);margin-top:6px}
#ehTrail [hidden],#ehTrailStop[hidden]{display:none!important}
#ehTrail [data-map-open]{width:100%;background:#153a45;color:#8bfff0;margin-top:10px}
#ehTrail [data-map-note]{display:block;margin:6px auto 10px;text-align:center;color:#b5c5d8}
#ehTrail [data-map]{width:100%;height:clamp(225px,33dvh,315px);border-radius:14px;isolation:isolate;touch-action:none}
#ehTrail [data-map] a{color:#105484}
#ehTrail [data-map] .leaflet-control-attribution{font-size:10px}
#ehTrail [data-map-tools]{display:flex;gap:8px;margin-top:10px}
#ehTrail [data-map-tools] button{flex:1;padding:6px}
#ehTrail [data-map-detail]{padding-bottom:8px;font-size:13px;color:#82efdf;text-align:center}
#ehTrail ol button{width:100%;padding:7px 2px;background:none;color:inherit;border-bottom:1px solid #30445a;border-radius:0}
#ehTrail ol button:hover{background:#1e3046}

</style>
<header><strong>我的足迹</strong><button aria-label="关闭足迹">关闭</button></header>
<p>前台记录，后台暂停。足迹存本机，底图由 OpenStreetMap 提供。</p>
<output aria-live="polite"></output>
<label><input type="checkbox" checked>以后打开 EH 自动记录</label>
<footer><button data-action>开启记录</button><button data-clear>清空足迹</button></footer>
<select id="ehTrailDay" aria-label="记录日期"></select>
<section data-map-panel hidden>
<button data-map-open></button>
<small data-map-note></small>
<div data-map-detail hidden></div>
<div data-map hidden aria-label="足迹街道地图"></div>
<div data-map-tools hidden><button data-overview>全程</button><button data-last>最后位置</button></div>

</section>
<canvas data-plot width="640" height="320" aria-label="当天相对轨迹，北向上，断点不连线"></canvas>
<p data-total></p><ol></ol>
<p>本机最多保留近 7 天的 3000 个点，访问时清理过期记录。清除网站数据会删除足迹。停止记录会同时关闭自动开启。</p>`;
const badge=document.createElement('button');
badge.id='ehTrailStop';badge.hidden=true;
document.body.append(dialog);
const get=s=>dialog.querySelector(s),day=get('select'),auto=get('input'),action=get('[data-action]');
const trail=tracker(render);
const street=window.EhTrailMap?.(dialog);
get('[data-map-panel]').hidden=!street;
dialog.onclose=()=>{ if(!dialog.open) street?.close(); };
badge.type='button';badge.className='dbtn';badge.textContent='停止记录足迹';
const date=t=>new Date(t).toLocaleDateString('sv-SE');
function plot(points){
  const ctx=get('[data-plot]').getContext('2d');
  if(!ctx) return;
  ctx.clearRect(0,0,640,320);
  ctx.strokeStyle='#1b3041';ctx.beginPath();
  for(let i=0;i<640;i+=40){ctx.moveTo(i,0);ctx.lineTo(i,320);ctx.moveTo(0,i);ctx.lineTo(640,i);}
  ctx.stroke();
  const xs=points.map(p=>p.lon*Math.cos(points[0].lat*Math.PI/180)),ys=points.map(p=>p.lat);
  const range=a=>Math.max(...a)-Math.min(...a);
  const scale=Math.min(580/Math.max(range(xs),0.0001),260/Math.max(range(ys),0.0001));
  const center=a=>(Math.max(...a)+Math.min(...a))/2;
  const cx=center(xs),cy=center(ys);
  ctx.lineWidth=5;ctx.strokeStyle='#62ddcf';ctx.beginPath();
  const xy=points.map((p,i)=>[320+(xs[i]-cx)*scale,160-(ys[i]-cy)*scale]);
  xy.forEach(([x,y],i)=>{
    if(i && points[i].segment===points[i-1].segment) ctx.lineTo(x,y);
    else ctx.moveTo(x,y);
  });
  ctx.stroke();
  xy.forEach(([x,y],i)=>{
    const end=i===xy.length-1;
    ctx.fillStyle=end?'#ffca70':'#7deede';ctx.beginPath();ctx.arc(x,y,end?10:4,0,Math.PI*2);ctx.fill();
  });
}
function render(){
  const {uid,mode,status,active}=trail.state();
  document.body.toggleAttribute('data-eh-recording',active);
  for(const avatar of document.querySelectorAll('#meBtn,#meBtnHall')){
    if(active) avatar.setAttribute('aria-description','足迹定位已开启，点此可停止');
    else avatar.removeAttribute('aria-description');
  }
  badge.hidden=!mode;
  const entry=document.getElementById('meTrail');
  if(entry){
    entry.textContent='◎ 我的足迹 · 地图'+(mode?' · '+status:'');
    if(entry.nextElementSibling!==badge) entry.after(badge);
  }
  if(!dialog.open) return;
  const info=status+(mode==='auto'?' · 自动模式':mode?' · 仅本次':'');
  if(get('output').textContent!==info) get('output').textContent=info;
  action.textContent=mode?'停止记录':'开启记录';action.disabled=!uid;
  get('label').hidden=!!mode;
  let rows=[];
  try{rows=trail.rows();}catch{get('output').textContent='无法读取记录，可清空后重试';}
  const dates=[...new Set(rows.map(p=>date(p.time)))].reverse();
  const selected=dates.includes(day.value)?day.value:dates[0];
  day.replaceChildren(...dates.map(d=>new Option(d,d,false,d===selected)));
  day.hidden=get('[data-plot]').hidden=!rows.length;
  const points=rows.filter(p=>date(p.time)===selected);
  get('[data-total]').textContent=points.length?points.length+' 个点 · 列表显示最近 50 点':'暂无个人足迹';
  if(points.length) plot(points);else get('[data-plot]').width=640;
  street?.update(points,selected);
  const list=get('ol');list.replaceChildren();
  for(const p of points.slice(-50).reverse()){
    const li=document.createElement('li');
    const row=document.createElement('button');
    row.textContent=new Date(p.time).toLocaleTimeString('zh-CN',{hour12:false})+'  '+p.lat.toFixed(5)+', '+p.lon.toFixed(5)+' ±'+p.accuracy+'m';
    row.onclick=()=>street?.focus(p);
    li.append(row);list.append(li);
  }
}
get('header button').onclick=()=>dialog.close();
day.onchange=render;
action.onclick=()=>trail.state().mode?trail.stop():trail.start(auto.checked);
badge.onclick=()=>trail.stop();
get('[data-clear]').onclick=()=>{if(confirm('停止记录并清空此身份在本机的全部足迹？')) trail.clear();};
document.addEventListener('visibilitychange',()=>document.hidden?trail.pause():trail.resume());
window.addEventListener('pagehide',trail.pause);
window.addEventListener('pageshow',trail.resume);
window.addEventListener('storage',e=>{if(e.key===null || e.key.startsWith(prefix)) trail.changed(e.key,e.newValue);});
window.EhTrail={
  identity(uid){
    if(uid!==trail.state().uid){
      street?.close();
      if(trail.state().uid) dialog.close();
      get('ol').replaceChildren();day.replaceChildren();auto.checked=true;
      get('[data-plot]').width=640;
    }
    trail.identity(uid);
  },
  stop:()=>trail.stop(),
  open(){dialog.showModal();render();},
  render
};
})();
