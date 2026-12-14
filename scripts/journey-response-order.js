// Run with node --test scripts/journey-response-order.js
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const dm=fs.readFileSync('js/dm.js','utf8'), admin=fs.readFileSync('admin.html','utf8');
const noop=()=>{};
function element(){
  return {dataset:{},style:{},classList:{add:noop,remove:noop,contains:noop},children:[],
    set innerHTML(v){this.children=[]},
    querySelector(q){return q==='.dm-t'?{}:this.children.find(n=>q.includes('"'+n.dataset.dmid+'"'))},
    appendChild(n){this.children.push(n)},
    insertBefore(n,b){this.children=this.children.filter(x=>x!==n);this.children.splice(b?this.children.indexOf(b):this.children.length,0,n)}};
}
function setup(){
  const nodes={}, $=k=>nodes[k]??=element(), pending=[], sent=[];
  const request=()=>new Promise(resolve=>pending.push(resolve));
  const ctx={URLSearchParams,$,document:{createElement:element},myUid:'me',awaitSb:noop,isSoulTarget:noop,
    bindChatViewport:noop,unbindChatViewport:noop,refreshUnread:noop,ehArm:noop,
    _chatPrefetch:{},_dmOpenReq:request,esc:String,fmtTime:String,syncSendState:noop,
    setInterval:noop,clearInterval:noop,toast:noop,api:request,_userPageState:{pageSize:50},
    paintUsersTable:noop,paintUsersPager:noop,sb:{rpc:noop,from(){return this},
      insert(row){sent.push(row.thread_id);return this},single:request,select(){return this},
      eq(){return this},gt(k,v){this.cursor=v;return this},order:request}};
  vm.runInNewContext(dm.slice(dm.indexOf('let curThread'),dm.indexOf('// ---- 缓存'))+
    dm.slice(dm.indexOf('async function openChat'),dm.indexOf('async function subscribeDm'))+
    admin.slice(admin.indexOf('_userPageState = window.'),admin.indexOf('function paintUsersTable')).replace('window.',''),ctx);
  return Object.assign(ctx,{pending,sent,ids:()=>$('#dmChatStream').children.map(n=>Number(n.dataset.dmid))});
}
const tick=()=>new Promise(r=>setImmediate(r));
test('switch, close, retry and send',async()=>{
  const c=setup(),a=c.openChat('A','A');await tick();c.closeChat();
  const b=c.openChat('B','B');await tick();
  c.pending[1]({thread_id:'B'});await b;c.pending[0]({thread_id:'A'});await a;
  c.$('#dmChatInput').value='hello';const send=c.sendChat();
  assert.deepEqual(c.sent,['B']);c.pending[2]({data:{id:10}});await send;
  const stale=c.openChat('A','A');await tick();c.closeChat();c.pending[3]({thread_id:'A'});await stale;
  c.$('#dmChatInput').value='hidden';void c.sendChat();assert.equal(c.sent.length,1);
  const retry=c.openChat('B','B');await tick();c.pending[4]({thread_id:'B'});await retry;
  assert.equal(c.$('#dmChatTitle').textContent,'B');
});
test('reverse delivery, duplicate and poll recovery',async()=>{
  const c=setup(),a=c.openChat('A','A');await tick();
  c.pending[0]({thread_id:'A',messages:[{id:99}]});await a;
  for(const id of [102,101,102]) c.appendMsg({id});
  assert.deepEqual(c.ids(),[99,101,102]);
  const poll=c.pollTail();assert.ok(c.sb.cursor<100);c.pending[1]({data:null});await poll;
  const retry=c.pollTail();c.pending[2]({data:[{id:100},{id:102}]});await retry;
  assert.deepEqual(c.ids(),[99,100,101,102]);
});
test('late success and failure cannot overwrite current search',async()=>{
  const c=setup(),s=c._userPageState;
  const search=q=>{s.q=q;return c.loadUsersPage(true)};
  const a=search('old'),b=search('new');
  assert.equal(s.loading,true);
  c.pending[1]({ok:true,body:{users:['new']}});await b;
  c.pending[0]({ok:true,body:{users:['old']}});await a;
  assert.equal(s.items[0],'new');
  const x=search('x'),y=search('y');c.pending[2]({ok:false});await x;
  assert.equal(s.loading,true);c.pending[3]({ok:true,body:{users:['y']}});await y;
  assert.equal(s.items[0],'y');
});
