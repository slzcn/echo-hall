#!/usr/bin/env bash
# Echo 最小 CI 门禁
# 用法：
#   bash scripts/ci-check.sh
# 退出码：
#   0  全绿
#   1+ 有检查未过（详见输出）
#
# 检查项（P1 最小可行门禁，全部零依赖或只依赖 Node/Python 标准工具）：
#   1. 内联 <script> JavaScript 语法检查（用 node --check）
#   1b. 主聊天输入法行为回归（composition / Enter）
#   1b2. 匿名登录名字保留行为回归
#   1b3. 作曲进度与曲名行为回归
#   1b4. 匿名首次进站完整旅程（旧错误实现反证）
#   1b5. BGM 作曲完整旅程（中间态/禁重入/成功失败恢复）
#   1b6. 主聊天输入法完整旅程（尾随 Enter / 菜单协同 / 高度恢复）
#   1b7. 私密房历史触顶自动续载旅程
#   1b8. 公开房预取后自动补齐最近 500 条旅程
#   1c. BGM 鉴权行为回归（令牌门禁 / 401 单次刷新）
#   1d. Edge Function 安全不变量（鉴权 / 越权 / 输入边界）
#   2. BUILD_VER (index.html) == ver.txt 内容
#   3. SW_VERSION (sw.js) 与 BUILD_VER 一致
#   4. index.html / admin.html 里已知重复 DOM ID 数量没上涨（回归监控）
#   5. innerHTML= / setTimeout / addEventListener 数量没爆炸性增长（回归监控）
#   6. commit 范围检查（只在 CI 环境跑）：本次 diff 是否触碰 >2 个业务领域

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

FAIL=0
warn() { printf '  \033[33m⚠\033[0m %s\n' "$*"; }
pass() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
fail() { printf '  \033[31m✗\033[0m %s\n' "$*"; FAIL=$((FAIL+1)); }
section() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }

# ─────────────────────────────────────────
# 1. 内联 <script> 语法检查
# ─────────────────────────────────────────
section "1. 内联 <script> JavaScript 语法检查"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装（本地：brew install node；CI：actions/setup-node）"
else
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT

  python3 - "$TMP" <<'PY'
import re, sys, pathlib
outdir = pathlib.Path(sys.argv[1])
files = ['index.html', 'admin.html']
manifest = []
for html in files:
    p = pathlib.Path(html)
    if not p.exists():
        continue
    src = p.read_text(encoding='utf-8', errors='replace')
    # 只抓不带 src 的 <script>...</script>
    pat = re.compile(r'<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)</script>', re.IGNORECASE)
    idx = 0
    for m in pat.finditer(src):
        code = m.group(1).strip()
        if not code:
            continue
        # 跳过 application/json 或 module template 等非 JS
        head = src[max(0, m.start()-200):m.start()]
        if re.search(r'type=["\'](?!(text/javascript|module|application/javascript))', head):
            continue
        idx += 1
        # 用 IIFE 包一层，避免顶层 return / await 之类的假报错，同时保留原声明的报错行号
        wrapper = f'void async function _ci_wrap_{idx}(){{\n{code}\n}}();\n'
        out = outdir / f'{html.replace(".","_")}__{idx}.js'
        out.write_text(wrapper, encoding='utf-8')
        manifest.append(str(out))
(outdir / 'manifest.txt').write_text('\n'.join(manifest), encoding='utf-8')
print(f'extracted {len(manifest)} inline script blocks')
PY

  BAD=0
  while IFS= read -r js; do
    [ -z "$js" ] && continue
    if ! node --check "$js" 2>/tmp/echo-ci-node.err; then
      BAD=$((BAD+1))
      echo "  语法错误：$(basename "$js")"
      sed 's/^/    /' /tmp/echo-ci-node.err
    fi
  done < "$TMP/manifest.txt"

  while IFS= read -r js; do
    [ -z "$js" ] && continue
    if ! node --check "$js" 2>/tmp/echo-ci-node.err; then
      BAD=$((BAD+1))
      echo "  外部脚本语法错误：$js"
      sed 's/^/    /' /tmp/echo-ci-node.err
    fi
  done < <(find js -type f -name '*.js' 2>/dev/null | sort)

  if [ "$BAD" -eq 0 ]; then
    pass "所有内联与本地外部 JavaScript 语法检查通过"
  else
    fail "$BAD 个 JavaScript 语法错误"
  fi
fi

# ─────────────────────────────────────────
# 1a. Service Worker 版本脚本缓存生命周期
# ─────────────────────────────────────────
section "1a. Service Worker 版本脚本缓存生命周期"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行 Service Worker 缓存行为测试"
elif node scripts/test-sw-versioned-js-cache.js; then
  pass "换版保留版本脚本缓存 / 单路径旧指纹收敛 / 旧实现反证通过"
else
  fail "Service Worker 版本脚本缓存生命周期回归失败"
fi

# ─────────────────────────────────────────
# 1a2. 房间生命周期竞态旅程
# ─────────────────────────────────────────
section "1a2. 房间生命周期竞态旅程"
if node scripts/journey-room-lifecycle.js; then
  pass "旧房延迟清理 / 快速进新房 / 旧实现反证通过"
else
  fail "房间生命周期竞态旅程失败"
fi

section "1a3. 登录与房间操作防重复提交"
if node scripts/journey-submit-singleflight.js; then
  pass "登录 / 建房 / 邀请码 single-flight + 失败释放 + 旧实现反证通过"
else
  fail "登录与房间操作防重复提交旅程失败"
fi

section "1a3b. 下拉刷新失败结果聚合"
if node scripts/journey-refresh-resilience.js; then
  pass "下拉刷新任一关键任务失败返回 ok:false / 全部成功返回 ok:true / 旧实现反证通过"
else
  fail "下拉刷新失败结果聚合旅程失败"
fi

section "1a3c. Presence 与私信轮询 single-flight"
if node --test scripts/journey-private-location.js; then
  pass "本机足迹授权、后台暂停及身份切换"
else
  fail "本机足迹状态回归"
fi
if node --test scripts/journey-response-order.js; then
  pass "私信切换、乱序补偿与后台查询时序"
else
  fail "异步响应顺序回归"
fi

if node scripts/journey-poll-singleflight.js; then
  pass "慢网挂起不叠加 / 完成后恢复 / 旧 interval 反证通过"
else
  fail "Presence 与私信轮询 single-flight 旅程失败"
fi

section "1a3d. 消息流尺寸观察生命周期"
if node scripts/journey-stream-observer.js; then
  pass "忽略逐字 characterData / 结构与事后撑高复判 / 旧 observer 反证通过"
else
  fail "消息流尺寸观察旅程失败"
fi

section "1a3e. 离房快照轻量裁剪"
if node scripts/journey-room-snapshot.js; then
  pass "内存快照尾部裁剪 / 游标与回声状态保留 / 旧全量快照反证通过"
else
  fail "离房快照轻量裁剪旅程失败"
fi

section "1a3f. pagehide presence 尽力清理"
if node scripts/journey-presence-unload.js; then
  pass "带鉴权 keepalive REST DELETE / 正常离房路径保留 / 旧卸载 Promise 反证通过"
else
  fail "pagehide presence 清理旅程失败"
fi

section "1a4. 语音上传跨房与 Blob URL 生命周期"
if node scripts/journey-voice-room-race.js; then
  pass "切房拒绝旧语音 / 固定房间 ID / Blob URL 释放 / 旧实现反证通过"
else
  fail "语音上传跨房旅程失败"
fi

section "1a5. 数据刷新协调与历史状态"
if node scripts/journey-refresh-coordination.js; then
  pass "下拉 single-flight / 按房补拉 pending / 历史 busy-live / 旧实现反证通过"
else
  fail "数据刷新协调旅程失败"
fi

section "1a6. 消息发送失败恢复"
if node scripts/journey-message-send-failure.js; then
  pass "失败气泡 / 原文保留 / 原地重试 / 切房保护 / 旧实现反证通过"
else
  fail "消息发送失败恢复旅程失败"
fi

section "1a6b. 主聊天输入框焦点轮廓"
if node scripts/journey-composer-focus-outline.js; then
  pass "主聊天输入框仅保留外层焦点指示器 / 旧双边框实现反证通过"
else
  fail "主聊天输入框焦点轮廓旅程失败"
fi

section "1a6c. 聊天历史与实时消息重复显示竞态"
if node scripts/journey-chat-duplicate-history-race.js; then
  pass "历史 idle 批次当前 DOM 二次判重 / 批内去重 / 旧竞态实现反证通过"
else
  fail "聊天消息重复显示竞态旅程失败"
fi

section "1a6d. 进房最新内容定位"
if node scripts/journey-enter-room-latest-anchor.js; then
  pass "全聊天流（含游戏卡片）硬落底 / 异步高度稳定 / 旧滚动实现反证通过"
else
  fail "进房最新内容定位旅程失败"
fi

section "1a7. 弹窗键盘与读屏无障碍"
if node scripts/journey-dialog-a11y.js; then
  pass "dialog / focus trap / Esc / 焦点恢复 / live region / reduce-motion / 旧实现反证通过"
else
  fail "弹窗无障碍旅程失败"
fi

section "1a7b. 核心非原生控件键盘无障碍"
if node scripts/journey-core-controls-a11y.js; then
  pass "核心控件 role / tabindex / 可访问名称 / Enter+Space / 旧实现反证通过"
else
  fail "核心非原生控件无障碍旅程失败"
fi

section "1a7c. PWA 安装态屏幕方向"
if node scripts/journey-pwa-orientation.js; then
  pass "manifest 允许任意方向 / 旧 portrait 锁定反证通过"
else
  fail "PWA 屏幕方向契约失败"
fi

section "1a8. 混合设备键盘判断"
if node scripts/journey-kb-mixed-input.js; then
  pass "fine-pointer 真实几何 / 硬件键盘免误估 / coarse fallback / 旧实现反证通过"
else
  fail "混合设备键盘旅程失败"
fi

section "1a9. 联机牌局动作 pending"
if node scripts/journey-game-action-pending.js; then
  pass "三桌 guest 防重复动作 / 快照解锁 / 旧实现反证通过"
else
  fail "联机牌局动作 pending 旅程失败"
fi

section "1a10. 房间订阅代次"
if node scripts/journey-subscription-generation.js; then
  pass "消息 / presence / 牌桌旧调用失效 / 局部发布 / 旧实现反证通过"
else
  fail "房间订阅代次旅程失败"
fi

section "1a11. 光标拖尾生命周期"
if node scripts/journey-cursor-trail-lifecycle.js; then
  pass "空闲／后台停帧 + 移动按需恢复 + 旧永久循环反证通过"
else
  fail "光标拖尾生命周期旅程失败"
fi

section "1a12. 公共房尾刷新 DOM 索引"
if node scripts/journey-tail-dom-index.js; then
  pass "一次建 mid Map / 逐行 O(1) 判重 / 旧逐行 selector 反证通过"
else
  fail "公共房尾刷新 DOM 索引旅程失败"
fi

section "1a13. 音频持久缓存容量"
if node scripts/journey-audio-cache-limit.js; then
  pass "音频缓存串行写入 / 超限淘汰最旧 / 清理失败不影响播放 / 旧实现反证通过"
else
  fail "音频持久缓存容量旅程失败"
fi

section "1a14. 灵魂预取缓存生命周期"
if node scripts/journey-souls-cache-eviction.js; then
  pass "TTL 主动清理 / 数量上限 / pending 与当前房保护 / 旧实现反证通过"
else
  fail "灵魂预取缓存生命周期旅程失败"
fi

section "1a15. 回合提醒定时器生命周期"
if node scripts/journey-turn-alert-timer.js; then
  pass "牌桌活跃单例启动 / 收工离房停止 / 旧常驻轮询反证通过"
else
  fail "回合提醒定时器生命周期旅程失败"
fi

# ─────────────────────────────────────────
# 1b. 主聊天输入法行为回归
# ─────────────────────────────────────────
section "1b. 主聊天输入法行为回归"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行输入法行为测试"
elif node scripts/test-composer-ime.js; then
  pass "composition / Enter / 菜单抢键 7 项行为回归通过"
else
  fail "主聊天输入法行为回归失败"
fi

# ─────────────────────────────────────────
# 1b2. 匿名登录名字保留行为回归
# ─────────────────────────────────────────
section "1b2. 匿名登录名字保留行为回归"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行匿名名字行为测试"
elif node scripts/test-anon-identity.js; then
  pass "匿名登录保留名字 / 残留正式账号重掷 6 项行为回归通过"
else
  fail "匿名名字行为回归失败"
fi

# ─────────────────────────────────────────
# 1b3. 作曲进度与曲名行为回归
# ─────────────────────────────────────────
section "1b3. 作曲进度与曲名行为回归"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行作曲进度与曲名行为测试"
elif node scripts/test-bgm-progress-title.js; then
  pass "作曲进度状态 / 曲名规范 10 项行为回归通过"
else
  fail "作曲进度与曲名行为回归失败"
fi

# ─────────────────────────────────────────
# 1b3d. 斗地主牌型引擎 + 局状态机 + AI 自对弈
# ─────────────────────────────────────────
section "1b3c. 三层游戏策略生命周期"
if node scripts/journey-game-strategy.js; then
  pass "公开信息白名单 / 非空策略 / 降级 / 离桌跨局 / 节流全部通过"
else
  fail "三层游戏策略生命周期失败"
fi

section "1b3d. 斗地主游戏引擎"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行斗地主引擎测试"
elif node scripts/test-ddz-rules.js >/dev/null && node scripts/test-ddz-engine.js >/dev/null && node scripts/test-ddz-fuzz.js >/dev/null && node scripts/test-ddz-hint.js >/dev/null && node scripts/journey-ddz-play.js >/dev/null && node scripts/journey-ddz-online.js >/dev/null; then
  pass "斗地主牌型/比较 50 项 + 引擎/AI自对弈40局/回看重放 + 模糊压测400局6万项不变量(守恒/零和/重放/队友协作) + 提示智能21项(走完优先/不拆对子/炸弹垫底/残局对手报单甩大单憋他) + /斗地主完整旅程 全部通过"
else
  fail "斗地主回归失败（牌型识别 / 状态机 / AI合法性 / 模糊不变量 / replay一致性 / 命令旅程）"
fi

# ─────────────────────────────────────────
# 1b3e. 掼蛋游戏引擎(4 席 2 队 · 级牌/百搭 · 进贡)
# ─────────────────────────────────────────
section "1b3e. 掼蛋游戏引擎"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行掼蛋引擎测试"
elif node scripts/test-guandan-rules.js >/dev/null && node scripts/test-guandan-engine.js >/dev/null && node scripts/test-guandan-fuzz.js >/dev/null && node scripts/test-guandan-hint.js >/dev/null && node scripts/journey-guandan-play.js >/dev/null && node scripts/journey-guandan-online.js >/dev/null; then
  pass "掼蛋牌型/级牌抬权/逢人配/炸弹阶 37 项 + 引擎自对弈60局/进贡还贡抗贡/接风/回看重放 75 项 + 模糊压测140局2.8万项不变量 + 提示智能23项(走完优先/剩一对提整对/炸弹垫底/残局对手报单甩大单憋他) + /掼蛋完整旅程(升级延续/进贡/战绩卡) + 真人联机15项(host权威/脱敏快照无泄露·只给张数/客人凭伪状态算合法动作/私牌RLS隔离/非本人回合·牌不在手被拒/收敛一致/进贡明置) 全部通过"
else
  fail "掼蛋回归失败（牌型识别 / 级牌百搭 / 状态机 / 进贡 / 名次结算 / 模糊不变量 / replay一致性 / 命令旅程）"
fi

# ─────────────────────────────────────────
# 1b3e2. 德州扑克引擎(无限注 · 边池 · 全局意识 AI)
# ─────────────────────────────────────────
section "1b3e2. 德州扑克游戏引擎"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行德州扑克引擎测试"
elif node scripts/test-poker-eval.js >/dev/null && node scripts/test-poker-engine.js >/dev/null && node scripts/test-poker-ai.js >/dev/null && node scripts/test-poker-fuzz.js >/dev/null && node scripts/journey-poker-play.js >/dev/null && node scripts/journey-poker-online.js >/dev/null && node scripts/journey-game-table-sync.js >/dev/null; then
  pass "德州扑克成手牌评估34项(9档/破平/轮抽/7张取优) + 引擎47项(盲注/轮转/最小加注/短加不重开/边池分层/200手守恒/100手replay) + 全局意识AI21项(蒙特卡洛胜率贴牌理/Chen打分/强牌进攻弱牌弃/5性格松紧差异/决策确定性/300局全合法守恒) + 模糊压测1200局9484项不变量(守恒/账实相符/赢家资格/牌力最优) + 一整场轮庄旅程 + 真人联机11项(host权威/脱敏快照无泄露/客人凭伪状态算合法动作/私牌RLS隔离/收敛一致) + GameTableSync模块30项(座位防护/host选举/RPC行为/乐观发送/uid校验) 全部通过"
else
  fail "德州扑克回归失败（成手牌评估 / 下注状态机 / 边池 / AI合法性 / 模糊不变量 / replay一致性 / 轮庄旅程 / GameTableSync模块）"
fi

# ─────────────────────────────────────────
# 1b3f. 游戏卡/牌桌真实渲染布局回归(反"正则测不出显示不全")
# 用 playwright+Chrome 真的渲染到 390px 手机屏, 量横向溢出/裁切; 无 Chrome 时脚本自跳过
# ─────────────────────────────────────────
section "1b3f. 游戏卡/牌桌真实渲染布局"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行可视化回归"
elif node scripts/visual-check-cards.js; then
  pass "大厅卡 host/路人/进行中三视角无横向溢出 + 掼蛋手牌不溢出/不裁切/按钮完整（或无 Chrome 已跳过）"
else
  fail "游戏卡真实渲染布局回归失败（横向溢出 / 牌被裁切 / 按钮被切 —— 看上面哪张卡）"
fi

# ─────────────────────────────────────────
# 1b3h. 牌桌↔聊天室融合·折叠/展开旅程(反"返回即销毁牌局"回退)
# 真渲两桌, 点✕返回后断言牌桌仍在 DOM(未 room.remove)+活牌桌片浮现; 无 Chrome 自跳过
# ─────────────────────────────────────────
section "1b3h. 牌桌折叠/展开(返回不销毁牌局)"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行折叠/展开旅程"
elif node scripts/journey-table-fold.js; then
  pass "斗地主+掼蛋: ✕返回=折叠成右下角活牌桌片(牌局后台续跑, 牌桌不销毁) + 点片子展开回同一局 + 收工才真移除（或无 Chrome 已跳过）"
else
  fail "折叠/展开旅程失败（返回销毁了牌局 / 活牌桌片没浮现 / 展开没回到同一局 —— 看上面哪步红）"
fi

# ─────────────────────────────────────────
# 1b3i. 牌桌↔聊天室融合·边打边聊旅程(坞/弹幕真挂 + 收发真通 + 回声去重)
# 真渲两桌, 派发 onRoomMsg 验弹幕/列表/未读, 提交表单验 send 桥 + 去重; 无 Chrome 自跳过
# ─────────────────────────────────────────
section "1b3i. 牌桌边打边聊(内嵌聊天坞+弹幕)"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行边打边聊旅程"
elif node scripts/journey-table-chat.js; then
  pass "斗地主+掼蛋: 开桌挂出聊天坞+弹幕层 + 房间消息横掠绒面/进坞列表/亮未读 + 从坞发送走现有通道且乐观上屏 + 自发 realtime 回声去重 + 非聊天类不进桌（或无 Chrome 已跳过）"
else
  fail "边打边聊旅程失败（坞/弹幕没挂 / 来消息没进弹幕或列表 / 发送没走 send 桥 / 自发回声重复了 —— 看上面哪步红）"
fi

# ─────────────────────────────────────────
# 1b3j. 牌桌↔聊天室融合·牌局直播旅程(高光 beat 真发出 + 灵魂入戏 + 真人不配台词)
# 真渲两桌, applyMove 同步驱动整局到 over, 收 onBeat 断言战报契约; 无 Chrome 自跳过
# ─────────────────────────────────────────
section "1b3j. 牌桌牌局直播(高光进聊天室+灵魂入戏)"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行牌局直播旅程"
elif node scripts/journey-table-beat.js; then
  pass "斗地主+掼蛋: 一整局高光(定地主/炸弹/报单/头游/终局升级)经 onBeat 真发出 + 每条战报有文案 + 终局/定地主战报到位 + 真人动作绝不配台词/AI 灵魂对手入戏 + 炸弹标高光档（或无 Chrome 已跳过）"
else
  fail "牌局直播旅程失败（beat 没发出 / 缺终局或定地主战报 / 真人被误配台词 / 炸弹没标高光 —— 看上面哪步红）"
fi

# ─────────────────────────────────────────
# 1b3k. 游戏体验升级旅程(连接可见 / 房主离线 / 后台提醒 / 回看重建)
# 真实渲染德州+掼蛋 guest 牌桌；断言断线锁操作、非0座位、恢复在线；源码契约覆盖后台提醒和 replay。
# ─────────────────────────────────────────
section "1b3k. 游戏连接与回看体验"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行游戏体验旅程"
elif node scripts/journey-game-experience.js; then
  pass "德州+掼蛋连接状态可见/断线锁操作/房主离线/非0座位 + 后台提醒 + 三类战报 replay 回看全部通过"
else
  fail "游戏体验旅程失败（连接状态 / 断线锁操作 / 房主离线 / 后台提醒 / 回看重建 —— 看上面哪步红）"
fi

# ─────────────────────────────────────────
# 1b3k2. 三桌视觉一致性 + 融合升级验证
# 断言：字体链不落回 Arial Narrow / 卡牌背面不用斜条纹 / .ddz-felt+.gd-felt+.pk-felt 有绿绒毡 /
# title chip 化 / gd-tag ≥10.5px / 版本号 exp2 同步 / 真机复验斗地主生效。
# ─────────────────────────────────────────
section "1b3k2. 三桌视觉一致性 + 融合升级"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行视觉一致性旅程"
elif node scripts/journey-table-visual.js; then
  pass "三桌字体链修正 / 卡背换新 / 桌面绒毡 / 顶栏 chip / 掼蛋 tag 字号 + 真机复验通过"
else
  fail "三桌视觉一致性/融合升级旅程失败（看上面哪步红）"
fi

# ─────────────────────────────────────────
# 1b3g. 联机牌桌 host 权威同步(隐私隔离 + 收敛 + 权威校验 + 确定性)
# 内存总线跑 host+guest 完整一局, 断言别家手牌不泄漏 / 公共态收敛 / 非法动作被拒
# ─────────────────────────────────────────
section "1b3g. 联机牌桌 host 权威同步"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行联机同步旅程测试"
elif node scripts/journey-table-sync.js >/dev/null; then
  pass "斗地主8局+掼蛋6局全程走 host 权威同步通道: 脱敏快照(别家手牌只留张数,无 seed/log 泄漏) + 全席公共态收敛一致 + 非本人回合/终局后动作被拒 + 出牌只送id由host复原 + log重放确定性一致"
else
  fail "联机同步旅程失败（手牌隐私泄漏 / 公共态不收敛 / 越权动作被放行 / 同步后确定性受损）"
fi

# ─────────────────────────────────────────
# 1b4. 匿名首次进站完整旅程
# ─────────────────────────────────────────
section "1b4. 匿名首次进站完整旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行匿名首次进站旅程测试"
elif node scripts/journey-anon-first-time.js; then
  pass "匿名首次进站 6 步旅程 + 旧错误实现反证通过"
else
  fail "匿名首次进站旅程回归失败"
fi

# ─────────────────────────────────────────
# 1b4a. 公开房重复进房成员幂等旅程
# ─────────────────────────────────────────
section "1b4a. 公开房重复进房成员幂等旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行成员幂等旅程测试"
elif node scripts/journey-member-upsert.js; then
  pass "公开房重复进房 upsert + 私密房只读校验 + 旧错误实现反证通过"
else
  fail "公开房成员幂等旅程回归失败"
fi

# ─────────────────────────────────────────
# 1b5. BGM 作曲完整旅程
# ─────────────────────────────────────────
section "1b5. BGM 作曲完整旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行 BGM 作曲旅程测试"
elif node scripts/journey-bgm-compose.js; then
  pass "BGM 中间态 / 禁重入 / 成功失败恢复 + 旧错误实现反证通过"
else
  fail "BGM 作曲完整旅程回归失败"
fi

# ─────────────────────────────────────────
# 1b6. 主聊天输入法完整旅程
# ─────────────────────────────────────────
section "1b6. 主聊天输入法完整旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行输入法完整旅程测试"
elif node scripts/journey-composer-ime.js; then
  pass "输入法尾随 Enter / 菜单协同 / 高度恢复 + 旧错误实现反证通过"
else
  fail "主聊天输入法完整旅程回归失败"
fi

# ─────────────────────────────────────────
# 1b6b. /命令 与 @提及 菜单点选/滑动分离旅程
# ─────────────────────────────────────────
section "1b6b. /命令 · @提及 菜单点选/滑动分离旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行菜单点选/滑动旅程"
elif node scripts/journey-slash-menu-scroll.js; then
  pass "点选/滑动分离 + 防遮挡封顶 + 44px 触控目标 + 滑动不误选反证通过"
else
  fail "/命令 · @提及 菜单点选/滑动分离旅程失败"
fi

# ─────────────────────────────────────────
# 1b7. 私密房历史触顶自动续载旅程
# ─────────────────────────────────────────
section "1b7. 私密房历史触顶自动续载旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行历史触顶旅程测试"
elif node scripts/journey-history-scroll.js; then
  pass "历史触顶自动续载 / 防重入 + 旧点击-only 实现反证通过"
else
  fail "私密房历史触顶自动续载旅程失败"
fi

# ─────────────────────────────────────────
# 1b8. 公开房预取后自动补齐最近 500 条旅程
# ─────────────────────────────────────────
section "1b8. 公开房最近 500 条自动补齐旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行公开房历史补齐旅程"
elif node scripts/journey-public-history-cap.js; then
  pass "预取 48 条后补齐 500 条 / 幂等 / 锚点 / 防串房 + 旧实现反证通过"
else
  fail "公开房最近 500 条自动补齐旅程失败"
fi

# ─────────────────────────────────────────
# 1b8b. 恢复上次房间后首页骨架必须触发真实查询
# ─────────────────────────────────────────
section "1b8b. 首页骨架恢复旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行首页骨架恢复旅程"
elif node scripts/journey-lobby-skeleton.js; then
  pass "恢复房间时骨架不误判 / 真实卡保留 soft 快路径 + 旧实现反证通过"
else
  fail "首页骨架恢复旅程失败"
fi

# ─────────────────────────────────────────
# 1b9. 正式用户改名跟随历史旅程
# ─────────────────────────────────────────
section "1b9. 正式用户改名跟随历史旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行改名跟随旅程测试"
elif node scripts/journey-rename-follow.js; then
  pass "在场改名历史跟随 / 匿名-离场定格 / 灵魂链隔离 + 断回补反证通过"
else
  fail "正式用户改名跟随历史旅程失败"
fi

# ─────────────────────────────────────────
# 1b10. 后台自定义身份名单昵称/用户名旅程
# ─────────────────────────────────────────
section "1b10. 后台身份名单可识别成员旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行后台身份名单旅程"
elif node scripts/journey-admin-tier-members.js; then
  pass "后台身份名单 7 步旅程 + UID-only 旧实现反证通过"
else
  fail "后台身份名单可识别成员旅程失败"
fi

# ─────────────────────────────────────────
# 1b11. 键盘收起残留清零旅程
# ─────────────────────────────────────────
section "1b11. 覆盖式键盘收起 estimatedKbH 清零旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行键盘收起残留旅程"
elif node scripts/journey-kb-collapse.js; then
  pass "键盘收起残留旅程通过：当前实现绿、空实现必红"
else
  fail "键盘收起残留旅程失败"
fi

# ─────────────────────────────────────────
# 1b16. 覆盖式键盘空 resize 旅程
# ─────────────────────────────────────────
section "1b16. 覆盖式键盘空 resize 保留估算旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行覆盖式键盘空 resize 旅程"
elif node scripts/journey-kb-overlay-empty-resize.js; then
  pass "覆盖式键盘空 resize 保留估算、真实缩高切真值，旧实现必红"
else
  fail "覆盖式键盘空 resize 旅程失败"
fi

# ─────────────────────────────────────────
# 1b17. 安卓折叠屏无信号 IME 安全余量旅程
# ─────────────────────────────────────────
section "1b17. 安卓折叠屏无信号 IME 安全余量旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行无信号 IME 安全余量旅程"
elif node scripts/journey-kb-ime-visual-gap.js; then
  pass "聊天室 / 私信无信号键盘估算余量 + 真实信号路径回归通过"
else
  fail "安卓折叠屏无信号 IME 安全余量旅程失败"
fi

# ─────────────────────────────────────────
# 1b17a. 折叠屏展开态主聊天室真实 DOM 坐标旅程
# ─────────────────────────────────────────
section "1b17a. 折叠屏展开态输入框 / 键盘真实坐标"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行折叠屏真实 DOM 坐标旅程"
elif node scripts/journey-kb-foldable-dom.js; then
  pass "折叠屏展开态输入框不越过键盘顶沿、桌面布局不回归、旧宽度门反证通过"
else
  fail "折叠屏展开态真实 DOM 坐标旅程失败"
fi

# ─────────────────────────────────────────
# 1b12. 历史翻阅到顶终态旅程
# ─────────────────────────────────────────
section "1b12. 公开房封顶 / 私密房到最早终态旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行历史翻阅终态旅程"
elif node scripts/journey-history-end-state.js; then
  pass "公开房封顶 / 私密房到最早均有显式终态，旧静默实现必红"
else
  fail "历史翻阅终态旅程失败"
fi

# ─────────────────────────────────────────
# 1b13. 右侧抽屉无轨滚动旅程
# ─────────────────────────────────────────
section "1b13. 个人空间 / 房主设置 / 私信收件箱无轨滚动旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行抽屉滚动条旅程"
elif node scripts/journey-drawer-scrollbar.js; then
  pass "三个右侧抽屉仍可滚且跨浏览器隐藏轨道，旧实现必红"
else
  fail "右侧抽屉无轨滚动旅程失败"
fi

# ─────────────────────────────────────────
# 1b14. 横竖屏 VK 双减旅程
# ─────────────────────────────────────────
section "1b14. 键盘弹起中横竖屏切换 VK 双减旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行横竖屏 VK 双减旅程"
elif node scripts/journey-kb-orientation.js; then
  pass "未聚焦转屏 / 键盘弹起中转屏 / 收键盘刷新基线三场景通过，旧实现必红"
else
  fail "横竖屏 VK 双减旅程失败"
fi

# ─────────────────────────────────────────
# 1b15. 折叠屏键盘展开 / 收折旅程
# ─────────────────────────────────────────
section "1b15. 折叠屏键盘弹起时展开收折旅程"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行折叠屏键盘旅程"
elif node scripts/journey-kb-foldable.js; then
  pass "折叠屏展开重建基线、普通手机不污染、收折不双减、估算路径通过，旧实现必红"
else
  fail "折叠屏键盘展开收折旅程失败"
fi

# ─────────────────────────────────────────
# 1b18. 灵魂游戏交互生命周期
# ─────────────────────────────────────────
section "1b18. 灵魂游戏交互生命周期"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行灵魂游戏生命周期旅程"
elif node scripts/journey-soul-interact-lifecycle.js; then
  pass "灵魂游戏过期 / 记忆窗口 / 离线 / 空房 + 旧实现反证通过"
else
  fail "灵魂游戏交互生命周期旅程失败"
fi

# ─────────────────────────────────────────
# 1c. BGM 鉴权行为回归
# ─────────────────────────────────────────
section "1c. BGM 鉴权行为回归"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行 BGM 鉴权行为测试"
elif node scripts/test-bgm-auth.js; then
  pass "令牌门禁 / roomId / 401 单次刷新 7 项行为回归通过"
else
  fail "BGM 鉴权行为回归失败"
fi

# ─────────────────────────────────────────
# 1d. Edge Function 安全不变量
# ─────────────────────────────────────────
section "1d. Edge Function 安全不变量"

if ! command -v node >/dev/null 2>&1; then
  fail "node 未安装，无法运行 Edge 安全测试"
elif [ ! -f supabase/functions/eh-bgm-gen/index.ts ] || [ ! -f supabase/functions/eh-sing-cover/index.ts ]; then
  warn "私密 Edge Function 源码不在公开仓库；公开 CI 跳过，本地部署前必须运行 scripts/test-edge-auth.js"
elif node scripts/test-edge-auth.js; then
  pass "音频生成鉴权 / 越权 / 输入边界 11 项安全不变量通过"
else
  fail "Edge Function 安全不变量失败"
fi

# ─────────────────────────────────────────
# 2. BUILD_VER == ver.txt
# ─────────────────────────────────────────
section "2. BUILD_VER (index.html) == ver.txt"

if [ ! -f ver.txt ]; then
  fail "ver.txt 不存在"
else
  VER_TXT="$(tr -d '[:space:]' < ver.txt)"
  BUILD_VER="$(grep -oE 'BUILD_VER *= *["'\'']([^"'\'']+)' index.html | head -1 | sed -E 's/.*["'\'']//')"
  if [ -z "$BUILD_VER" ]; then
    fail "index.html 里没找到 BUILD_VER"
  elif [ "$BUILD_VER" = "$VER_TXT" ]; then
    pass "BUILD_VER=$BUILD_VER 与 ver.txt 一致"
  else
    fail "BUILD_VER=$BUILD_VER 与 ver.txt=$VER_TXT 不一致（提交前用一个脚本同步这两处）"
  fi
fi

# ─────────────────────────────────────────
# 3. SW_VERSION 与 BUILD_VER 一致
# ─────────────────────────────────────────
section "3. SW_VERSION (sw.js) 与 BUILD_VER 一致"

if [ ! -f sw.js ]; then
  warn "sw.js 不存在，跳过"
else
  SW_VERSION="$(grep -oE 'SW_VERSION *= *["'\'']([^"'\'']+)' sw.js | head -1 | sed -E 's/.*["'\'']//')"
  if [ -z "$SW_VERSION" ]; then
    fail "sw.js 里没找到 SW_VERSION"
  elif [ -z "${BUILD_VER:-}" ]; then
    warn "BUILD_VER 未知，跳过对比"
  elif printf '%s' "$SW_VERSION" | grep -qF "$BUILD_VER"; then
    pass "SW_VERSION=$SW_VERSION 已包含 BUILD_VER=$BUILD_VER 标记"
  else
    fail "SW_VERSION=$SW_VERSION 未包含 BUILD_VER=$BUILD_VER 标记（sw.js 发版时忘了跟 index.html 一起升 → 版本自愈死循环风险）"
  fi
fi

# ─────────────────────────────────────────
# 3b. app.js 自报版本 (__EH_APP_VER) == BUILD_VER == index.html 的 app.js?v=
#     治"仅主脚本字节漂移"：壳(BUILD_VER)与 ver.txt 都最新，但 app.js 若是旧字节，
#     ver.txt 比对发现不了。三处必须同步，版本自愈才能靠 __EH_APP_VER 交叉验出旧 app.js。
# ─────────────────────────────────────────
section "3b. app.js 自报版本 (__EH_APP_VER) 与 BUILD_VER / app.js?v= 一致"

if [ ! -f js/app.js ]; then
  warn "js/app.js 不存在，跳过"
elif [ -z "${BUILD_VER:-}" ]; then
  warn "BUILD_VER 未知，跳过对比"
else
  APP_VER="$(grep -oE '__EH_APP_VER *= *["'\'']([^"'\'']+)' js/app.js | head -1 | sed -E 's/.*["'\'']//')"
  APP_QV="$(grep -oE 'js/app\.js\?v=([^"'\'' ]+)' index.html | head -1 | sed -E 's/.*\?v=//')"
  if [ -z "$APP_VER" ]; then
    fail "js/app.js 里没找到 window.__EH_APP_VER 自报版本（版本自愈将漏掉'仅 app.js 字节漂移'）"
  elif [ "$APP_VER" != "$BUILD_VER" ]; then
    fail "__EH_APP_VER=$APP_VER 与 BUILD_VER=$BUILD_VER 不一致（改了 app.js 忘了同步自报版本 → 用户可能永远卡旧脚本）"
  elif [ -z "$APP_QV" ]; then
    warn "index.html 未找到 js/app.js?v= 引用，跳过指纹对比"
  elif [ "$APP_QV" != "$BUILD_VER" ]; then
    fail "index.html 的 app.js?v=$APP_QV 与 BUILD_VER=$BUILD_VER 不一致（SW 按 URL 指纹缓存 → 指纹没变则永久命中旧 app.js）"
  else
    pass "__EH_APP_VER=$APP_VER == BUILD_VER == app.js?v= 三处一致"
  fi
fi

# ─────────────────────────────────────────
# 4. 重复 DOM ID 数量回归监控
# ─────────────────────────────────────────
section "4. 重复 DOM ID 数量（回归监控）"

# 基线：7/29 审计时点。任一 id 数量 > 基线 = 报警
python3 - <<'PY'
import re, sys, pathlib
baselines = {
    ('index.html', 'cntLed'): 3,
    ('index.html', 'meEmail'): 3,
}
warned = 0
for (fname, idname), base in baselines.items():
    p = pathlib.Path(fname)
    sources = [p, *sorted(pathlib.Path('js').glob('*.js'))] if fname == 'index.html' else [p]
    src = '\n'.join(x.read_text(encoding='utf-8', errors='replace') for x in sources if x.exists())
    hits = len(re.findall(r'''id=['"]''' + re.escape(idname) + r'''['"]''', src))
    if hits > base:
        print(f'  ✗ #{idname} 在 {fname} 出现 {hits} 次（基线 {base}）— 又新增了重复 ID 生成点')
        warned += 1
    else:
        print(f'  ✓ #{idname}: {hits} 次（≤ 基线 {base}）')
sys.exit(warned)
PY
if [ $? -ne 0 ]; then FAIL=$((FAIL+1)); fi

# ─────────────────────────────────────────
# 5. 危险 API 使用密度监控（爆炸性增长报警）
# ─────────────────────────────────────────
section "5. 危险 API 使用密度（回归监控）"

python3 - <<'PY'
import re, pathlib, sys
# 基线：7/29 审计时点 index.html；8/7 私信模块 dm.js 上线后 rebase innerHTML/addEventListener。
# 9/30 v38 断线处理(心跳/away 条/踢出/视觉标记) + v39/v40 牌桌打磨后 re-audit —— 功能性增长, 非爆炸。
baselines = {
    r'\.innerHTML\s*=': ('innerHTML=', 135, 10),
    r'\bsetTimeout\s*\(': ('setTimeout', 200, 15),
    r'\baddEventListener\s*\(': ('addEventListener', 150, 10),
    r'\.style\.\w+\s*=': ('element.style=', 165, 15),
}
sources = [pathlib.Path('index.html'), *sorted(pathlib.Path('js').glob('*.js'))]
src = '\n'.join(p.read_text(encoding='utf-8', errors='replace') for p in sources if p.exists())
warned = 0
for pat, (name, base, allow) in baselines.items():
    raw_hits = len(re.findall(pat, src))
    hits = raw_hits
    note = ''
    # compositionstart/end 两个监听器由 scripts/test-composer-ime.js 做行为回归，
    # 从“无语义的危险 API 密度”中扣除；不是放宽总阈值。
    if name == 'addEventListener':
        approved = len(re.findall(r"cin\.addEventListener\('composition(?:start|end)'", src))
        if approved != 2:
            print(f'  ✗ composition 行为门禁预期 2 个监听器，实际 {approved} 个')
            warned += 1
        hits = raw_hits - approved
        note = f'（原始 {raw_hits}，扣除行为测试覆盖的 composition {approved} 处）'
    limit = base + allow
    if hits > limit:
        print(f'  ✗ {name}: {hits} 处{note}（基线 {base}，允许 +{allow}，超限 {hits - limit}）')
        warned += 1
    else:
        print(f'  ✓ {name}: {hits} 处{note}（基线 {base}，上限 {limit}）')
sys.exit(warned)
PY
if [ $? -ne 0 ]; then FAIL=$((FAIL+1)); fi

# ─────────────────────────────────────────
# 6. 提交范围检查（CI-only）
# ─────────────────────────────────────────
section "6. 提交范围检查"

if [ "${CI:-}" = "true" ] || [ -n "${GITHUB_ACTIONS:-}" ]; then
  # 找出本次 push 触碰的文件
  BASE="${GITHUB_BASE_SHA:-HEAD~1}"
  if git rev-parse --verify "$BASE" >/dev/null 2>&1; then
    CHANGED="$(git diff --name-only "$BASE" HEAD)"
    CHANGED_DIFF="$(git diff "$BASE" HEAD --unified=0 2>/dev/null || true)"
  else
    # 单 commit 仓库无父提交 → 无 diff 范围, 跳过领域判定
    CHANGED=""
    CHANGED_DIFF=""
  fi
  # 领域判定：版本同步只改 BUILD_VER / ADMIN_VER / SW_VERSION 时不算业务改动；
  # 一旦同一文件还包含真实业务行，仍按对应领域计数，避免用版本号掩盖混合提交。
  readarray -t DOMAINS < <(python3 - "$CHANGED_DIFF" <<'PY'
import re, sys

diff=sys.argv[1]
current=''
meaningful={}
for line in diff.splitlines():
    if line.startswith('+++ b/'):
        current=line[6:]
        meaningful.setdefault(current, False)
        continue
    if not current or line.startswith(('+++','---','@@')):
        continue
    if not line.startswith(('+','-')):
        continue
    text=line[1:].strip()
    if not text:
        continue
    if current=='index.html' and re.fullmatch(r"(?:var\s+)?BUILD_VER\s*=\s*['\"][^'\"]+['\"]\s*;?", text):
        continue
    if current=='admin.html' and re.fullmatch(r"(?:var\s+)?ADMIN_VER\s*=\s*['\"][^'\"]+['\"]\s*;?", text):
        continue
    if current=='sw.js' and re.fullmatch(r"(?:const\s+)?SW_VERSION\s*=\s*['\"][^'\"]+['\"]\s*;?", text):
        continue
    if current in ('ver.txt','ver-admin.txt'):
        continue
    meaningful[current]=True

domains=[]
if meaningful.get('index.html'): domains.append('index')
if meaningful.get('sw.js'): domains.append('sw')
if any(meaningful.get(f,False) for f in meaningful if f.startswith('sql/')): domains.append('sql')
if meaningful.get('admin.html'): domains.append('admin')
print('\n'.join(domains))
PY
)
  domains=${#DOMAINS[@]}
  if [ "$domains" -ge 3 ]; then
    fail "本次 diff 同时触碰 $domains 个业务领域（index/sw/sql/admin）— 拆分成原子提交"
  else
    pass "本次 diff 触碰 $domains 个业务领域（版本同步文件不计入业务领域）"
  fi
else
  pass "本地运行，跳过 diff 范围检查（CI 环境会启用）"
fi

# ─────────────────────────────────────────
# 7. 用户旅程门（生产代码命中状态/异步/身份维度时强制 journey 覆盖）
# ─────────────────────────────────────────
section "7. 用户旅程覆盖门"

if [ ! -f scripts/journey-gate.py ]; then
  fail "scripts/journey-gate.py 缺失；能力门禁不能静默放行"
else
  if [ "${CI:-}" = "true" ] || [ -n "${GITHUB_ACTIONS:-}" ]; then
    JOURNEY_BASE="${GITHUB_BASE_SHA:-HEAD~1}"
    if git rev-parse --verify "$JOURNEY_BASE" >/dev/null 2>&1; then
      JOURNEY_RANGE="${JOURNEY_BASE}..HEAD"
      if python3 scripts/journey-gate.py --repo . --diff-range "$JOURNEY_RANGE"; then
        pass "本次生产代码改动满足用户旅程覆盖要求"
      else
        fail "本次生产代码命中用户旅程维度，但缺 journey 测试或明确豁免"
      fi
    else
      pass "单 commit 仓库无父提交, 跳过旅程覆盖范围检查"
    fi
  else
    # 本地使用 staged/工作树 diff；没有 diff 时脚本会自行通过。
    if python3 scripts/journey-gate.py --repo .; then
      pass "本地改动满足用户旅程覆盖要求"
    else
      fail "本地改动命中用户旅程维度，但缺 journey 测试或明确豁免"
    fi
  fi
fi

# ─────────────────────────────────────────
section "结果"
if [ "$FAIL" -eq 0 ]; then
  printf '\033[32m全部检查通过 ✅\033[0m\n'
  exit 0
else
  printf '\033[31m有 %d 项检查未通过 ❌\033[0m\n' "$FAIL"
  printf '（本地：先修完再提交；CI：本次 push 被门禁挡下）\n'
  exit 1
fi
