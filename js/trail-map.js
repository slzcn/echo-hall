// The public tile server receives only normal viewport requests. All overlays are local.
(function(){
'use strict';
function sections(points){
  const result=[];
  points.forEach((point,i)=>{
    if(!i || point.segment!==points[i-1].segment) result.push([]);
    result[result.length-1].push([point.lat,point.lon]);
  });
  return result;
}
function createView(load,paint,failed){
  let revision=0;
  return {
    close(){revision++;},
    async show(points){
      const token=++revision;
      try{await load();if(token===revision) paint(points,()=>token===revision);}
      catch{if(token===revision) failed();}
    }
  };
}
if(typeof module!=='undefined' && module.exports){module.exports={sections,createView};return;}
let loading;
function load(){
  if(loading) return loading;
  function asset(css){
    return new Promise((resolve,reject)=>{
      const tag=document.createElement(css?'link':'script');
      const base='./js/vendor/leaflet/leaflet.';
      tag.onload=resolve;
      tag.onerror=()=>{tag.remove();reject(Error('leaflet'));};
      if(css){tag.rel='stylesheet';tag.href=base+'css';}else tag.src=base+'js';
      document.head.appendChild(tag);
    });
  }
  loading=Promise.all([asset(true),asset(false)]).catch(e=>{loading=null;throw e;});
  return loading;
}
const example=[[31.2363,121.48652],[31.2370,121.48637],[31.2378,121.48625],[31.2385,121.48616],[31.2393,121.48615],[31.2400,121.48620],[31.2408,121.48630],[31.2415,121.48645]]
  .map(([lat,lon],i)=>({lat,lon,accuracy:12,segment:'demo',time:new Date(2026,11,15,15,20+i).getTime()}));
const clock=p=>new Date(p.time).toLocaleTimeString('zh-CN',{hour12:false});
window.EhTrailMap=function(root){
  const el=s=>root.querySelector(s),box=el('[data-map]'),note=el('[data-map-note]'),
    button=el('[data-map-open]'),plot=el('canvas'),detail=el('[data-map-detail]'),
    toolbar=el('[data-map-tools]'),overview=el('[data-overview]');
  let preferMap=true;
  let map,layer,ring,marker,bounds,points=[],showing=false,demo=false,chosen=null,day='',timer;
  function destroy(){
    clearTimeout(timer);
    if(map) map.remove();
    map=layer=ring=marker=bounds=null;
    box.hidden=toolbar.hidden=detail.hidden=true;
    el('[data-last]').onclick=null;detail.textContent='';
  }
  function close(error=false){
    if(error) preferMap=false;
    view.close();destroy();showing=false;demo=false;chosen=null;
    plot.hidden=!points.length;
    button.textContent=points.length?'查看街道地图':'查看示例地图';
    note.textContent=error?'底图未加载，点上方按钮重试。':'打开后向 OpenStreetMap 请求可见区域底图。';
  }
  function select(p,move){
    if(!map) return;
    const loc=[p.lat,p.lon];
    if(ring) ring.remove();
    if(marker) marker.remove();
    const L=window.L;
    ring=L.circle(loc,{radius:p.accuracy,weight:1,color:'#2067ce',fillOpacity:.13,interactive:false}).addTo(map);
    marker=L.circleMarker(loc,{radius:8,color:'#fff',weight:3,fillColor:'#1468ff',fillOpacity:1,interactive:false}).addTo(map);
    chosen=p.time;
    detail.textContent=(demo?'上海 · 外滩示例':'选中位置')+'  '+clock(p)+'  ±'+p.accuracy+' 米';
    if(move) map.setView(loc,Math.max(17,map.getZoom()),{animate:false});
  }
  function fit(){if(map && bounds)map.fitBounds(bounds,{padding:[26,26],maxZoom:17,animate:false});}
  function paint(rows,current){
    const L=window.L,first=!map;
    if(first){
      box.hidden=toolbar.hidden=detail.hidden=false;plot.hidden=true;
      map=L.map(box,{maxZoom:19,minZoom:2,zoomControl:true,attributionControl:true});
      map.attributionControl.setPrefix(false);
      const owner=map;
      let success=false;
      const tiles=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
        maxZoom:19,updateWhenIdle:true,keepBuffer:1,
        attribution:'© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>'
      });
      tiles.on('tileload',()=>{if(owner===map){success=true;clearTimeout(timer);note.textContent='点击路线上的点查看时间 · 蓝圈表示精度';}});
      tiles.on('load',()=>queueMicrotask(()=>{if(owner===map && !success) close(true);}));
      timer=setTimeout(()=>{if(owner===map && !success)close(true);},15000);
      tiles.addTo(map);
    }
    if(layer) layer.remove();
    layer=L.layerGroup().addTo(map);
    bounds=L.latLngBounds(rows.map(p=>[p.lat,p.lon]));
    for(const line of sections(rows)){
      if(line.length<2) continue;
      L.polyline(line,{weight:7,color:'#fff',opacity:.9,interactive:false}).addTo(layer);
      L.polyline(line,{weight:4,color:'#007f77',interactive:false}).addTo(layer);
    }
    const stride=Math.max(1,Math.ceil(rows.length/180));
    rows.forEach((p,i)=>{
      if(i%stride && i!==rows.length-1) return;
      L.circleMarker([p.lat,p.lon],{radius:5,weight:2,color:'#fff',fillColor:'#007f77',fillOpacity:1})
        .on('click',()=>{if(current())select(p,false);}).addTo(layer);
    });
    if(first) fit();
    if(!map) return;
    const selected=rows.find(p=>p.time===chosen);
    select(selected||rows[rows.length-1],first && !!selected);
    el('[data-last]').onclick=()=>select(rows[rows.length-1],true);
  }
  const view=createView(load,paint,()=>close(true));
  function open(p){
    demo=!points.length;showing=true;chosen=p?.time;
    button.textContent='关闭地图';note.textContent='正在加载街道地图…';
    view.show(demo?example:points);
  }
  button.onclick=()=>{preferMap=demo || !showing;if(showing)close();else open();};
  overview.onclick=fit;
  close();
  return {
    close:()=>{points=[];day='';preferMap=true;close();},
    focus(p){
      if(!showing){preferMap=true;open(p);return;}
      select(p,true);
      box.scrollIntoView({block:'nearest'});
    },
    update(rows,date){
      const changed=day!==date;
      points=rows;day=date;
      if(changed || !showing){
        close();
        if(rows.length && preferMap) open();
        return;
      }
      plot.hidden=true;
      if(!demo) view.show(rows);
    }
  };
};
})();
