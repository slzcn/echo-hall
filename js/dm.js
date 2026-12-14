/* ============ 私信系统 (DM) — 前端 ============
   脱离房间的持久 1v1 会话。后端: eh_dm_threads / eh_dm_messages + RPC
   (eh_dm_open[取线+最近消息一跳] / eh_dm_mark_read / eh_dm_inbox)。
   实时: 订阅 eh_dm_messages INSERT, 靠 RLS 只投递"我参与的线"的行。
   依赖 app.js 的全局(经典 <script> 共享词法作用域, 本文件在 app.js 之后加载):
     sb, me, myUid, esc, toast, awaitSb, safeColor, safeEmoji, ehArm, EhSfx。
   方案B: 匿名也能收发(在场即可发起), 正式账号享持久化。
   ★性能(对齐聊天室 loadHistory 那套): 1) 收件箱缓存→秒显旧列表, 后台刷新覆盖(不再冷"加载中");
     2) 会话打开走单跳 eh_dm_open(取线+最近消息), 替代原 get_or_create+select+mark_read 三次串行往返;
     3) hover/按下会话行时预取该会话(prefetch), 点开命中缓存瞬开。 */
(function(){
  'use strict';
  const $ = s => document.querySelector(s);

  let dmChan = null;             // 全局实时通道
  let curThread = null;          // 当前打开的会话 {id, otherUid, otherName, otherEmoji, otherColor}
  let _totalUnread = 0;
  let _tailPoll = null;          // 会话窗兜底轮询
  const _tailPollFlights = new Map();
  let chatGeneration=0;

  // ---- 缓存(对齐聊天室 prefetchCache/快照): 让打开瞬时, 网络回来再覆盖 ----
  const DM_PREFETCH_TTL = 60000;   // 预取有效期 60s(同房间 prefetchTtlMs)
  let _inboxCache = null;          // { at, list } —— 上次收件箱结果, 打开先秒显
  const _chatPrefetch = {};        // otherUid → { at, p:Promise<{thread_id,messages}> } 会话预取
  function _dmOpenReq(otherUid){   // 单跳 RPC: 取线+最近消息(不 mark_read, 供预取安全复用)
    return sb.rpc('eh_dm_open',{ p_other:otherUid, p_limit:200 }).then(({data,error})=>{ if(error) throw error; return data; });
  }
  function prefetchChat(otherUid){
    if(!sb || !myUid || !otherUid || otherUid===myUid) return;
    try{ if(isSoulTarget(otherUid)) return; }catch(_){}
    const hit=_chatPrefetch[otherUid];
    if(hit && Date.now()-hit.at < DM_PREFETCH_TTL) return;   // 命中未过期, 不重复打
    const p=_dmOpenReq(otherUid).catch(()=>null);            // 预取失败静默, openChat 会现拉兜底
    _chatPrefetch[otherUid]={ at:Date.now(), p };
  }

  // ---- 键盘协同: 会话窗是独立 position:fixed 抽屉, keyboard.js 只管 #hall 不管它。
  //   机制只有一句: 抽屉高度 = 键盘上方可视高(通过 CSS 变量 --dm-vh 喂给 CSS)。
  //   抽屉是 flex 竖列, .dm-stream(flex:1) 顶 + .dm-composer(flex-shrink:0) 底 → 抽屉高钉成可视高后,
  //   composer 作为列底自然落在键盘顶沿, 永不被遮。CSS 那头永远就这一行, 复杂只在"怎么算可视高"。
  //   ★可视高怎么算——直接读设备真实收缩后的视口(不做减法估算, 能拿到真值就不估算):
  //     核心: 键盘上方可视高 = min(window.innerHeight, visualViewport.height)。两平台各吃一条, 取更小者通吃——
  //     · 安卓浏览器/Chrome(viewport meta 有 interactive-widget=resizes-content): 键盘顶起会收缩【layout viewport】
  //       → window.innerHeight 直接缩成键盘上方可视高。这就是主人说的"安卓浏览器怎么拿高度"——读 innerHeight。
  //       (旧版只读 vv 收缩量+0.38估算, 从不读 innerHeight → 折叠屏 vv 缩不足/估算偏小 → 抽屉偏高被键盘盖。)
  //     · iOS PWA: navigator.virtualKeyboard 不存在, layout viewport 不缩, 但 visualViewport.height 会缩 → 读它。
  //     · 覆盖式键盘(某些安卓上 innerHeight/vv 都不缩)但上报 VK.boundingRect: 从全高扣键盘高。只【读】不【改】
  //       overlaysContent(血泪教训: 强切覆盖式会关掉 vv 收缩这唯一真值, 真机更糟)。
  //     · 三信号全哑(极少数 standalone WebView): 聚焦 320ms 后 0.38×高估算兜底, 保证"留缝" ≫ "被盖住"。
  const _vv = window.visualViewport;
  const _vk = navigator.virtualKeyboard || null;
  let _baseH=0, _kbEst=0;
  let _baseStableAt=0, _baseStableH=0;   // ★V62：无键盘态候选全高 + 起始时刻，稳定超过 300ms 才认作 _baseH（防折叠浏览器地址栏收展的 innerHeight 波动把中间态当新全高）
  // ★PC(非触屏)不跑键盘避让: 桌面聚焦输入框【不】弹软键盘, 视口不该收缩。旧版无条件跑 → PC 上聚焦后
  //   320ms 估算兜底把抽屉压到 0.38h="弹起", 输入框凭空跳上来。桌面就该原位不动 → 门禁掉整套逻辑。
  function _isSoftKb(){ try{ return window.matchMedia('(hover:none) and (pointer:coarse)').matches; }catch(e){ return true; } }
  // 从设备真信号测到的键盘高(0=没测到, 三信号全哑)。可视高 = min(innerHeight, vv.height), 键盘高 = 全高 - 可视高。
  function _kbHeightRaw(){
    try{ const r=_vk&&_vk.boundingRect; if(r&&r.height>0) return Math.round(r.height); }catch(e){}
    const full=_baseH||window.innerHeight;
    let vis=window.innerHeight;
    if(_vv&&_vv.height) vis=Math.min(vis,_vv.height);   // 安卓靠 innerHeight 缩, iOS 靠 vv 缩, 取更紧者
    if(full-vis>60) return Math.round(full-vis);
    return 0;
  }
  function _syncVH(){
    const d=$('#dmChatDrawer'); if(!d || !d.classList.contains('on')) return;
    if(window.scrollY!==0){ try{ window.scrollTo(0,0); }catch(e){} }   // 文档滚回顶, 免 fixed 抽屉相对可视区漂移
    let kb=_kbHeightRaw();
    // ★V62：无键盘态(kb=0 且没在估算)才有资格校准 _baseH，但折叠浏览器地址栏收展会让 innerHeight
    //   短暂波动 → 不能立刻把中间态当真全高。要求同一候选高稳定 ≥300ms 才落地为 _baseH，杜绝污染。
    if(kb===0 && _kbEst===0){
      const cur=window.innerHeight;
      if(!_baseH){ _baseH=cur; _baseStableH=cur; _baseStableAt=Date.now(); }   // 首次直接建基线
      else if(Math.abs(cur-_baseStableH)>2){ _baseStableH=cur; _baseStableAt=Date.now(); }   // 候选变了→重新计时
      else if(cur>_baseH && Date.now()-_baseStableAt>=300){ _baseH=cur; }       // 只在“稳定的更大全高”上抬升(展开/收地址栏后真全高变大)
    }
    if(kb===0 && _kbEst>0) kb=_kbEst;                                  // 真信号哑 → 用估算兜底
    const h = Math.max(160, (_baseH||window.innerHeight) - kb);
    d.style.setProperty('--dm-vh', Math.round(h)+'px');
    d.classList.toggle('dm-kb-up', kb>0);
    scrollBottom();                                                    // 抽屉变矮把 stream 挤扁后重新贴底
  }
  function _onFocus(){
    // 聚焦瞬间键盘还没起, 真正时机是随后的 geometrychange / vv.resize / window.resize; 320ms 后若仍无真值就估算兜底。
    setTimeout(()=>{
      if(document.activeElement===$('#dmChatInput') && _kbHeightRaw()===0){
        // 安卓折叠屏 PWA 的覆盖式 IME 无几何信号时，38% 会让输入框仍落进键盘边缘；
        // 只增加 1 个百分点的安全余量。真实 vv/innerH/VK 信号路径不走这里。
        _kbEst=Math.round((_baseH||window.innerHeight)*0.39);
      }
      _syncVH();
    }, 320);
  }
  function _onBlur(){
    // 折叠屏收键盘时 innerHeight、visualViewport 与 VK.geometrychange 不一定同帧到达。
    // 立即同步一次，再覆盖几个常见延迟窗口，避免 60ms 时读到旧的键盘高度后卡住。
    _kbEst=0;
    _syncVH();
    // journey-exempt: 现有 cdp-foldable-kb-probe.py / keyboard journey 已覆盖收键盘回位；这里只补延迟窗口。
    [120,300,600].forEach(ms=>setTimeout(_syncVH,ms));
  }   // 收键盘: 清估算并复位
  function bindChatViewport(){
    if(!_isSoftKb()) return;   // ★PC 不跑键盘避让, 抽屉保持 100dvh 原位(见 _isSoftKb)
    _baseH=window.innerHeight;
    _kbEst=0;
    if(_vk){ try{ _vk.addEventListener('geometrychange', _syncVH); }catch(e){} }   // 只读, 不改 overlaysContent
    if(_vv){ _vv.addEventListener('resize', _syncVH); }   // iOS/浏览器键盘起落信号
    // ★window.resize: 安卓 interactive-widget=resizes-content 下键盘起落收缩 layout viewport 的主信号(折叠屏关键)。
    //   部分安卓 PWA 只发 window.resize 不发 vv.resize, 不监听它折叠屏抽屉就不跟着收 → 输入框被盖。
    window.addEventListener('resize', _syncVH);
    const inp=$('#dmChatInput'); if(inp){ inp.addEventListener('focus', _onFocus); inp.addEventListener('blur', _onBlur); }
    _syncVH();
  }
  function unbindChatViewport(){
    if(_vk){ try{ _vk.removeEventListener('geometrychange', _syncVH); }catch(e){} }
    if(_vv){ _vv.removeEventListener('resize', _syncVH); }
    window.removeEventListener('resize', _syncVH);
    const inp=$('#dmChatInput'); if(inp){ inp.removeEventListener('focus', _onFocus); inp.removeEventListener('blur', _onBlur); }
    const d=$('#dmChatDrawer'); if(d){ d.style.removeProperty('--dm-vh'); d.classList.remove('dm-kb-up'); }
    _baseH=0; _kbEst=0;
  }

  // 仅键盘诊断页开放内部链路给 CDP 自动化；普通页面不挂任何测试接口。
  try{
    if(new URLSearchParams(location.search).has('kbdebug')){
      window.__ehDmKbDebug={
        bind:bindChatViewport,
        unbind:unbindChatViewport,
        snapshot:()=>({baseH:_baseH,kbEst:_kbEst,kbRaw:_kbHeightRaw()})
      };
    }
  }catch(e){}

  // 时间显示与聊天室一致(app.js fmtTime): 今天只显时分, 昨天/今年/跨年逐级补日期。
  //   优先复用 app.js 的全局 fmtTime(经典 <script> 同作用域), 保证两处逻辑永远同源;
  //   万一取不到再本地兜底(同样带日期, 别退回"只有时分"漏了历史私信的日期)。
  function fmtTime(iso){
    try{ if(typeof window!=='undefined' && typeof window.fmtTime==='function') return window.fmtTime(iso); }catch(e){}
    try{
      const d=iso?new Date(iso):new Date(); const now=new Date();
      const hm=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
      const dayStart=t=>new Date(t.getFullYear(),t.getMonth(),t.getDate()).getTime();
      const diffDays=Math.round((dayStart(now)-dayStart(d))/86400000);
      if(diffDays<=0) return hm;
      if(diffDays===1) return '昨天 '+hm;
      if(d.getFullYear()===now.getFullYear()) return (d.getMonth()+1)+'/'+d.getDate()+' '+hm;
      return d.getFullYear()+'/'+(d.getMonth()+1)+'/'+d.getDate()+' '+hm;
    }catch(e){ return ''; }
  }

  // ---- 未读红点 ----
  // 入口已收进个人空间: 红点跟到个人空间入口头像(#meBtn/#meBtnHall)的角标 + 面板内私信行的徽标。
  function paintUnread(){
    const txt = _totalUnread>9?'9+':String(_totalUnread);
    [['#meBtn','#dmDotMe'],['#meBtnHall','#dmDotMeHall']].forEach(([btn,dot])=>{
      const b=$(btn); if(b) b.classList.toggle('has-unread', _totalUnread>0);
      const d=$(dot); if(d) d.textContent=txt;
    });
    const entry=$('#meDmEntry'), badge=$('#meDmBadge');   // 个人空间面板内的私信行(打开时才在)
    if(entry) entry.classList.toggle('has-unread', _totalUnread>0);
    if(badge) badge.textContent=txt;
  }
  // 新私信【到达瞬间】的一次性弹跳提示: 给个人空间头像挂 .dm-arrive, 动画结束即摘, 保证下条可重放。
  //   稳态只有柔和的 has-unread 呼吸, 容易被无视 —— 到达那一下让它当场炸一圈光环 + 轻抖。
  function pingUnread(){
    ['#meBtn','#meBtnHall'].forEach(sel=>{
      const b=$(sel); if(!b) return;
      b.classList.remove('dm-arrive');       // 先摘, 强制重排以便同名动画能重新触发
      void b.offsetWidth;                     // reflow: 让浏览器认下"移除→再加"是一次新动画
      b.classList.add('dm-arrive');
      b.addEventListener('animationend', ()=>b.classList.remove('dm-arrive'), {once:true});
    });
  }
  async function refreshUnread(){
    if(!sb || !myUid) return;
    try{
      const {data,error}=await sb.rpc('eh_dm_inbox');
      if(error) return;
      _totalUnread=(data||[]).reduce((s,t)=>s+(t.unread||0),0);
      paintUnread();
      if($('#dmInboxMask')?.classList.contains('on')) renderInbox(data);
    }catch(e){}
  }

  // ---- 收件箱(会话列表) ----
  //   对齐聊天室: 有缓存先秒显旧列表, 再后台刷新覆盖 → 不再每次冷"加载中"。
  async function openInbox(){
    try{ await awaitSb(); }catch(e){}
    if(!myUid){ toast('身份加载中，请稍后再试'); return; }
    $('#dmInboxMask').classList.add('on'); $('#dmInboxDrawer').classList.add('on');
    try{ ehArm(); }catch(e){}
    // 有缓存(哪怕稍旧)先立即渲染, 用户秒见列表; 无缓存才显加载态
    if(_inboxCache && Array.isArray(_inboxCache.list)){ renderInbox(_inboxCache.list); }
    else { $('#dmInboxBody').innerHTML='<div class="empty-hint">加载中…</div>'; }
    try{
      const {data,error}=await sb.rpc('eh_dm_inbox');
      if(error) throw error;
      _inboxCache={ at:Date.now(), list:data||[] };
      renderInbox(data);
      _totalUnread=(data||[]).reduce((s,t)=>s+(t.unread||0),0); paintUnread();
    }catch(e){
      if(!_inboxCache) $('#dmInboxBody').innerHTML='<div class="empty-hint">加载失败，稍后重试</div>';  // 有缓存则保留旧列表, 不覆盖成报错
    }
  }
  function closeInbox(){
    try{ if($('#dmInboxMask').classList.contains('on')) EhSfx.play('back'); }catch(e){}
    $('#dmInboxMask').classList.remove('on'); $('#dmInboxDrawer').classList.remove('on');
  }
  function renderInbox(list){
    const body=$('#dmInboxBody'); if(!body) return;
    // 灵魂线不进列表(AI 不在私信闭环; 可能是拦截上线前误建的历史线)
    list=(list||[]).filter(t=>!isSoulTarget(t.other_uid, t.other_name));
    if(!list.length){ body.innerHTML='<div class="empty-hint">还没有私信。长按某人头像即可发起私信 ✉️</div>'; return; }
    body.innerHTML=list.map(t=>{
      const c=safeColor(t.other_color);
      const preview=t.last_text ? (t.last_from===myUid?'我: ':'')+t.last_text : '（暂无消息）';
      return `<div class="dm-thread${t.unread>0?' unread':''}" data-uid="${esc(t.other_uid)}" data-nm="${esc(t.other_name||'')}" data-em="${esc(t.other_emoji||'')}" data-c="${esc(t.other_color||'')}" style="--dt-c:${c}">
        <div class="dt-av">${safeEmoji(t.other_emoji)}</div>
        <div class="dt-mid"><div class="dt-nm">${esc(t.other_name||'某人')}</div><div class="dt-last">${esc(preview)}</div></div>
        <span class="dt-badge">${t.unread>9?'9+':t.unread}</span>
      </div>`;
    }).join('');
    body.querySelectorAll('.dm-thread').forEach(el=>{
      const uid=el.dataset.uid;
      // hover(桌面)/按下(移动)即预取该会话, 点开命中缓存瞬开(同聊天室房间卡)
      const pf=()=>prefetchChat(uid);
      el.addEventListener('pointerenter', pf);
      el.addEventListener('touchstart', pf, {passive:true});
      el.onclick=()=>{ openChat(uid, el.dataset.nm, el.dataset.em, el.dataset.c); };
    });
  }

  // ---- 会话窗 ----
  // 灵魂(AI)暂不在私信闭环里(那端没人接), 任何入口打开跟灵魂的会话都拦掉——含收件箱里的历史灵魂线。
  function isSoulTarget(uid, name){ try{ return typeof isSoulUser==='function' && isSoulUser(uid, name); }catch(e){ return false; } }
  // 层级固定两级: 收件箱(列表) → 会话(单聊)。会话返回【一定回列表】(不论从列表点进还是长按头像直接进),
  //   列表返回则回"调出私信的上一页"(大厅/房间/个人空间)。见 backChat/closeInbox。
  async function openChat(otherUid, otherName, otherEmoji, otherColor){
    const generation=++chatGeneration;
    try{ await awaitSb(); }catch(e){}
    if(generation!==chatGeneration) return;
    if(!myUid){ toast('身份加载中，请稍后再试'); return; }
    if(otherUid===myUid){ toast('不能给自己发私信'); return; }
    if(isSoulTarget(otherUid, otherName)){ toast('灵魂暂不支持私信哦'); return; }
    curThread=null;
    stopTailPoll();
    $('#dmChatTitle').textContent=otherName||'私信';
    $('#dmChatMask').classList.add('on'); $('#dmChatDrawer').classList.add('on');
    try{ ehArm(); }catch(e){}
    bindChatViewport();
    // 命中预取(hover/按下时已开始拉)→ 复用其 promise 瞬开; 否则现拉。都走单跳 eh_dm_open。
    const hit=_chatPrefetch[otherUid];
    let req;
    if(hit && Date.now()-hit.at < DM_PREFETCH_TTL){ req=hit.p.then(d=>d||_dmOpenReq(otherUid)); }
    else { req=_dmOpenReq(otherUid); }
    delete _chatPrefetch[otherUid];
    // 无缓存首帧才显"加载中"(命中缓存的话 req 已 resolve, 下面 await 立即返回, 不闪加载态)
    $('#dmChatStream').innerHTML='<div class="empty-hint">加载中…</div>';
    try{
      const res=await req;
      if(generation!==chatGeneration) return;
      if(!res || !res.thread_id) throw new Error('bad response');
      // 轮询游标只由快照与轮询推进，实时事件和发送回执可能乱序。
      const rows=res.messages||[];
      curThread={ id:res.thread_id, cursor:Math.max(0,(rows[0]?.id||1)-1), otherUid, otherName, otherEmoji, otherColor };
      renderMessages(rows);
      markRead();                 // fire-and-forget: 标已读不阻塞首屏(RPC 里没做, 这里补)
      startTailPoll();
      // 不再自动 focus 输入框: 打开即聚焦会触发 :focus-within 让 composer padding 变化闪一下
      //   (且 iOS 程序化 focus 多半弹不出键盘, 纯闪无收益)。让用户主动点输入框才聚焦。
    }catch(e){
      if(generation!==chatGeneration) return;
      console.warn('openChat',e);
      $('#dmChatStream').innerHTML='<div class="empty-hint">打开会话失败：'+esc(String(e.message||e))+'</div>';
    }
  }
  function closeChat(){
    ++chatGeneration;
    try{ if($('#dmChatMask').classList.contains('on')) EhSfx.play('back'); }catch(e){}
    unbindChatViewport();
    const inp=$('#dmChatInput'); if(inp){ try{ inp.blur(); }catch(e){} }   // 收键盘, 免关窗后 vv 仍缩着
    $('#dmChatMask').classList.remove('on'); $('#dmChatDrawer').classList.remove('on');
    curThread=null; stopTailPoll();
    refreshUnread();
  }
  // 把一批消息行渲染进会话流(供 openChat 首屏用; eh_dm_open 已按 id 升序返回)
  function renderMessages(rows){
    const stream=$('#dmChatStream'); if(!stream) return;
    stream.innerHTML='';
    (rows||[]).forEach(m=>appendMsg(m));
    scrollBottom();
  }
  function appendMsg(m){
    const stream=$('#dmChatStream'); if(!stream) return;
    if(m.id && stream.querySelector(`[data-dmid="${m.id}"]`)) return;
    const mine=m.from_uid===myUid;
    const div=document.createElement('div');
    div.className='dm-msg '+(mine?'me':'them'); if(m.id) div.dataset.dmid=m.id;
    div.innerHTML=`${esc(m.text)}<span class="dm-t">${fmtTime(m.created_at)}</span>`;
    placeMessage(stream,div,m.id);
    return true;
  }
  function placeMessage(stream,div,id){
    const next=Array.from(stream.children).find(n=>n!==div &&
      (!n.dataset.dmid || Number(n.dataset.dmid)>Number(id)));
    stream.insertBefore(div,next||null);
  }
  function scrollBottom(){ const s=$('#dmChatStream'); if(s) s.scrollTop=s.scrollHeight; }

  async function sendChat(){
    if(!curThread || !myUid) return;
    const thread=curThread;
    const inp=$('#dmChatInput'); const text=(inp.value||'').trim();
    if(!text) return;
    inp.value=''; syncSendState();
    try{ inp.focus(); }catch(e){}                       // 保持聚焦: 键盘不收, 连发更顺
    const stream=$('#dmChatStream');
    const div=document.createElement('div'); div.className='dm-msg me';   // 乐观渲染
    div.innerHTML=`${esc(text)}<span class="dm-t">刚刚</span>`;
    stream.appendChild(div); scrollBottom();
    try{
      const {data,error}=await sb.from('eh_dm_messages')
        .insert({thread_id:curThread.id, from_uid:myUid, text})
        .select('id,created_at').single();
      if(error) throw error;
      if(thread!==curThread) return;
      if(data){
        if(stream.querySelector(`[data-dmid="${data.id}"]`)){ div.remove(); return; }
        div.dataset.dmid=data.id;
        placeMessage(stream,div,data.id);
        div.querySelector('.dm-t').textContent=fmtTime(data.created_at); }
    }catch(e){
      if(thread!==curThread) return;
      console.warn('sendChat',e); div.style.opacity='.4';
      div.querySelector('.dm-t').textContent='发送失败'; toast('私信发送失败');
    }
  }
  async function markRead(){
    if(!curThread) return;
    try{ await sb.rpc('eh_dm_mark_read',{p_thread:curThread.id}); }catch(e){}
    refreshUnread();
  }

  // ---- 兜底轮询(实时丢事件时自愈, 仅会话窗开着时) ----
  function pollTail(){
    if(!curThread) return Promise.resolve();
    const thread=curThread, tid=thread.id, active=_tailPollFlights.get(thread);
    if(active) return active;
    const flight=(async()=>{
      try{
        const {data}=await sb.from('eh_dm_messages').select('id,from_uid,text,created_at')
          .eq('thread_id',tid).gt('id',thread.cursor).order('id',{ascending:true});
        if(curThread!==thread) return;
        if(data && data.length){ let hadOther=false;
          let added=false;
          for(const m of data){
            if(!appendMsg(m)) continue;
            added=true;
            if(m.from_uid!==myUid) hadOther=true;
          }
          // 保留最近 20 条的重叠区，补偿延迟提交。
          if(data.length>20) thread.cursor=data[data.length-21].id;
          if(added) scrollBottom();
          if(hadOther) markRead();
        }
      }catch(e){}
    })().finally(()=>{ if(_tailPollFlights.get(thread)===flight) _tailPollFlights.delete(thread); });
    _tailPollFlights.set(thread,flight);
    return flight;
  }
  function startTailPoll(){
    stopTailPoll();
    _tailPoll=setInterval(()=>{ pollTail(); }, 15000);
  }
  function stopTailPoll(){ if(_tailPoll){ clearInterval(_tailPoll); _tailPoll=null; } }

  // ---- 全局实时订阅(所有我参与的会话新消息) ----
  async function subscribeDm(){
    if(!sb || !myUid) return;
    try{ if(dmChan) await sb.removeChannel(dmChan); }catch(e){}
    dmChan=sb.channel('dm:'+myUid)
      .on('postgres_changes',{event:'INSERT',schema:'public',table:'eh_dm_messages'}, ({new:m})=>{
        if(!m) return;
        if(m.from_uid===myUid) return;  // 自己发的忽略(乐观渲染已处理)
        if(curThread && m.thread_id===curThread.id){
          if(appendMsg(m)){ scrollBottom(); markRead(); }
        } else {
          _totalUnread++; paintUnread(); pingUnread();
          if($('#dmInboxMask')?.classList.contains('on')) refreshUnread();
          try{ EhSfx.play('pop'); }catch(e){}
        }
      })
      .subscribe();
  }

  // ---- 对外入口: 供 app.js 长按菜单/返回键接管调用 ----
  //   backChat: 会话窗返回(= ‹) —— 【一定回列表】。不论从列表点进还是长按头像直接进, 层级都是 列表→会话,
  //   返回退一级到列表; 再从列表返回才回大厅/房间(见 closeInbox)。
  function backChat(){ closeChat(); openInbox(); }
  // paintNow: 用【已知的】_totalUnread 立刻把角标/面板徽标画上, 不发网络请求。
  //   给 openMe 用: 个人空间面板是 innerHTML 现渲染出 #meDmBadge 空 span, 而未读数房间列表/聊天室
  //   早已算好存在 _totalUnread 里 —— 渲染后立即 paintNow() 即秒显, 不必空等下一次 refreshUnread。
  window.EhDM = { open: openChat, openInbox, closeInbox, closeChat, backChat, refreshUnread, subscribe: subscribeDm, paintNow: paintUnread };

  // ---- 绑定 ----
  function bind(){
    // 私信入口现在收在个人空间面板内(#meDmEntry, openMe 渲染时由 app.js 绑定); 这里只绑会话窗/收件箱自身控件。
    // 收件箱(顶层): ✕ / 点遮罩 = 关闭私信。
    $('#dmInboxDx')&&($('#dmInboxDx').onclick=closeInbox);
    $('#dmInboxMask')&&($('#dmInboxMask').onclick=closeInbox);
    // 会话窗: 只有 ‹ 返回(回到来处), 点遮罩同义; 已去掉右上 ✕。
    $('#dmChatBack')&&($('#dmChatBack').onclick=backChat);
    $('#dmChatMask')&&($('#dmChatMask').onclick=backChat);
    $('#dmChatSend')&&($('#dmChatSend').onclick=sendChat);
    const inp=$('#dmChatInput');
    if(inp){
      // ★输入法协同: 中文拼音候选期(compositionstart→end)按空格/回车是"选字/确认", 不是发送。
      //   用 isComposing + 自维护 _composing 双保险(部分安卓 IME 不给 isComposing), 候选期回车一律不发。
      let _composing=false;
      inp.addEventListener('compositionstart',()=>{ _composing=true; });
      inp.addEventListener('compositionend',()=>{ _composing=false; syncSendState(); });
      inp.addEventListener('keydown',e=>{
        if(e.key==='Enter' && !e.shiftKey){
          if(_composing || e.isComposing || e.keyCode===229){ return; }  // 229=IME 合成中的通用 keyCode
          e.preventDefault(); sendChat();
        }
      });
      inp.addEventListener('input', syncSendState);
      syncSendState();
    }
  }
  // 空文本时禁用发送按钮(灰态), 有内容才亮; compositionend/input 时刷新
  function syncSendState(){
    const inp=$('#dmChatInput'), btn=$('#dmChatSend'); if(!inp||!btn) return;
    const empty=!(inp.value||'').trim();
    btn.disabled=empty; btn.classList.toggle('is-disabled', empty);
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',bind); else bind();

  // 身份就绪后订阅 + 拉未读。myUid 可能晚于本脚本 → 轮询等待。
  let _initTries=0;
  const _init=setInterval(()=>{
    _initTries++;
    if(typeof sb!=='undefined' && sb && typeof myUid!=='undefined' && myUid){ clearInterval(_init); subscribeDm(); refreshUnread(); }
    else if(_initTries>60){ clearInterval(_init); }   // 30s 放弃
  }, 500);
})();
