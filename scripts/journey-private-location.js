const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('js/location.js','utf8');
function setup(data=new Map()){
  const calls=[],active=new Set(), permission={state:'granted'};
  const env={module:{exports:{}},document:{hidden:false},navigator:{
    permissions:{query:async()=>permission},
    geolocation:{watchPosition(ok,err){const id=calls.length;calls.push({ok,err});active.add(id);return id},
      clearWatch(id){active.delete(id)}}},
    localStorage:{getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}};
  vm.runInNewContext(code,env);
  const track=env.module.exports(()=>{});
  const point=(i,accuracy=10)=>calls[i].ok({timestamp:Date.now(),coords:{latitude:31,longitude:121,accuracy}});
  return {env,track,calls,point,permission,data,active,doc:env.document};
}
test('first visit, denial, retry, pause, resume, stop and stale events',async()=>{
  const {track:t,calls,point,doc,active,data}=setup();
  await t.identity('a'); assert.equal(calls.length,0);
  t.start(true);calls[0].err({code:1});assert.equal(active.size,0);
  t.start(true);point(1,400);assert.equal(t.rows().length,0);
  point(1);point(1);assert.equal(t.rows().length,1);
  doc.hidden=true;t.pause();point(1);assert.equal(active.size,0);
  doc.hidden=false;await Promise.all([t.resume(),t.resume()]);
  assert.equal(active.size,1);point(2);assert.equal(t.rows().length,2);
  assert.notEqual(t.rows()[0].segment,t.rows()[1].segment);
  t.stop();point(2);assert.equal(t.rows().length,2);
  const next=setup(data);await next.track.identity('a');assert.equal(next.calls.length,0);
  t.clear();assert.equal(t.rows().length,0);
});
test('auto requires consent and grant, never leaks across identities',async()=>{
  const a=setup();await a.track.identity('a');a.track.start(true);a.point(0);
  const b=setup(a.data);await b.track.identity('a');assert.equal(b.calls.length,1);
  await b.track.identity('b');b.point(0);assert.equal(b.track.rows().length,0);
  assert.equal(b.active.size,0);
  const c=setup(a.data);c.permission.state='prompt';await c.track.identity('a');
  assert.equal(c.calls.length,0);
  c.track.start(false);c.point(0);
  const d=setup(c.data);await d.track.identity('a');assert.equal(d.calls.length,0);
});
test('stop invalidates a pending permission check',async()=>{
  const a=setup();await a.track.identity('a');a.track.start(true);a.point(0);
  const b=setup(a.data);const pending=b.track.identity('a');b.track.stop();await pending;
  assert.equal(b.calls.length,0);
});
test('revocation clears automatic mode and rejects late callbacks',async()=>{
  const a=setup();await a.track.identity('a');a.track.start(true);a.point(0);
  await Promise.resolve();await new Promise(r=>setImmediate(r));
  a.permission.state='denied';a.permission.onchange();
  assert.equal(a.active.size,0);a.point(0);
  const b=setup(a.data);await b.track.identity('a');assert.equal(b.calls.length,0);
  assert.equal(b.track.rows().length,1);
});
test('expired points are removed when reading local history',async()=>{
  const data=new Map([['eh.trail.v1.a',JSON.stringify([{time:Date.now()-8*86400000}])]]);
  const a=setup(data);await a.track.identity('a');assert.equal(a.track.rows().length,0);
});

for(const source of ['INITIAL_SESSION','fallback']){
  test('lobby restores trail identity through '+source,async()=>{
    const boot=fs.readFileSync('js/boot.js','utf8');
    const end=boot.indexOf('// defer 脚本在 DOMContentLoaded');
    const a=setup(),session={user:{id:'restored'}};
    let event,resolve;
    const client={auth:{onAuthStateChange:fn=>{event=fn}}};
    const noop=()=>{};
    const ctx={window:{supabase:{createClient:()=>client},EhTrail:a.track},myUid:null,sb:null,
      me:null,SB_URL:'',SB_ANON:'',subscribeWorld:noop,resyncMsgOwnership:noop,setTimeout:noop,
      document:{},console,authHandled:true,resolveSession:()=>new Promise(r=>{resolve=r})};
    vm.runInNewContext(boot.slice(boot.indexOf('function bootSupabase(){'),end)+'\nbootSupabase()',ctx);
    assert.equal(a.track.state().uid,null);
    if(source==='INITIAL_SESSION')event(source,session);
    resolve(session);await new Promise(r=>setImmediate(r));
    assert.equal(a.track.state().uid,'restored');
    assert.equal(a.calls.length,0);
    a.track.start(false);a.point(0);
    event('SIGNED_IN',session);assert.equal(a.active.size,1);
    event('SIGNED_OUT',null);assert.equal(a.active.size,0);
    event('SIGNED_IN',session);assert.equal(a.track.state().uid,'restored');
    assert.equal(a.active.size,0);
  });
}
test('map never bridges a pause and ignores late loads after close',async()=>{
  const src=fs.readFileSync('js/trail-map.js','utf8');
  const ctx={module:{exports:{}}};
  vm.runInNewContext(src,ctx);
  const {sections,createView}=ctx.module.exports;
  const points=['a','a','b','b','c'].map((segment,i)=>({segment,lat:31,lon:121+i/1000}));
  assert.deepEqual(Array.from(sections(points),s=>s.length),[2,2,1]);
  let finish,painted=0,errors=0;
  const view=createView(()=>new Promise(r=>{finish=r}),()=>{painted++},()=>{errors++});
  const pending=view.show(points);view.close();finish();await pending;
  assert.equal(painted,0);
  const retry=view.show(points);finish();await retry;
  assert.equal(painted,1);
  const broken=createView(()=>Promise.reject(Error('offline')),()=>{},()=>{errors++});
  await broken.show(points);assert.equal(errors,1);
});

test('automatic choice survives low accuracy and transient permission query failure',async()=>{
  const a=setup();await a.track.identity('a');a.track.start(true);
  a.point(0,500);await new Promise(r=>setImmediate(r));
  assert.equal(a.track.rows().length,0);
  const b=setup(a.data);
  const api=b.env.navigator.permissions;
  b.env.navigator.permissions={query:async()=>{throw Error('temporarily unavailable')}};
  await b.track.identity('a');assert.equal(b.calls.length,0);
  b.env.navigator.permissions=api;
  await b.track.resume();await b.track.resume();
  assert.equal(b.calls.length,1);
  b.track.stop();await b.track.resume();assert.equal(b.active.size,0);
  const c=setup(b.data);await c.track.identity('a');assert.equal(c.calls.length,0);
});
test('permission granted after stop cannot re-enable automatic recording',async()=>{
  const a=setup();await a.track.identity('a');
  a.permission.state='prompt';a.track.start(true);await new Promise(r=>setImmediate(r));
  const late=a.permission.onchange;a.track.stop();a.permission.state='granted';late();
  const b=setup(a.data);await b.track.identity('a');assert.equal(b.calls.length,0);
});
