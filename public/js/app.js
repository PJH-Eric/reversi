/* ===== app.js — 畫面流程、單機對局、線上對局、設定 =====
 * 規則一律走 Rules（與伺服器同一份），畫面一律走 Scene2D；這裡只負責把它們接起來。
 * 線上時局面以伺服器為準：自己下的棋也要等伺服器回 moved 才會動畫，不做樂觀更新。
 */
(function () {
  'use strict';
  const { h, Switch, Slider, Segmented, modal, confirmDialog, toast, icon, hydrateIcons } = UI;
  const R = Rules, BLACK = R.BLACK, WHITE = R.WHITE;
  const $ = id => document.getElementById(id);
  const app = $('app'), glEl = $('gl');
  const T = (k, p, f) => I18N.t(k, p, f);
  const COLOR_NAME = { get 1() { return T('color.black'); }, get 2() { return T('color.white'); } };
  /* 隨機暱稱屬於玩家資料（寫入後不翻譯） */
  const ADJ = ['開心', '勇敢', '機靈', '安靜', '閃亮', '溫柔', '神秘', '迷糊', '大方', '勤勞'];
  const ANI = ['小熊', '小貓', '柴犬', '企鵝', '狐狸', '海獺', '貓頭鷹', '小鹿', '兔子', '浣熊'];
  const randomName = () => {
    if (I18N.lang === 'en') return ['Cozy', 'Brave', 'Quick', 'Sunny'][(Math.random() * 4) | 0] + ' ' + ['Fox', 'Shiba', 'Bunny', 'Otter'][(Math.random() * 4) | 0];
    const adj = (Math.random() * ADJ.length) | 0, animal = (Math.random() * ANI.length) | 0;
    if (I18N.lang === 'zh-Hans') return T('nick.adj.' + adj) + T('nick.animal.' + animal);
    return ADJ[adj] + ANI[animal];
  };
  const phrases = () => [1, 2, 3, 4, 5].map(i => T('chat.p' + i));
  const LEVEL_STARS = { toddler: '★', easy: '★★', normal: '★★★', hard: '★★★★', myth: '★★★★★' };

  /* ---------- 全域狀態 ---------- */
  const G = {
    screen: 'home', mode: null, state: null, me: BLACK, names: { 1: T('color.black'), 2: T('color.white') },
    level: 'easy', busy: false, queue: [], applied: 0, gameId: 0, aiToken: 0, rng: RNG.create(RNG.newSeed()),
    hintOn: false, selected: -1, cursor: -1, waitingMove: false, localCfg: null,
    room: null, skew: 0, gameNo: -1, resultShown: false, resultDismissed: false, lobby: [], onlineCount: null, invite: null, inviteError: '',
    unread: 0, hist: [], draftLimit: 0, draftPrivate: false, roomBusy: false, scene: null
  };
  window.__rv = { G: G };

  /* ---------- 小工具 ---------- */
  const nick = () => { let n = Store.get('nickname'); if (!n) { n = randomName(); Store.set('nickname', n); } return n; };
  const discIco = (c, cls) => h('span', { class: 'disc-ico ' + (c === BLACK ? 'b' : 'w') + (cls ? ' ' + cls : '') });
  const wide = () => window.matchMedia('(min-width: 900px)').matches;
  const inGame = () => G.screen === 'game';
  const isLocal = () => G.mode === 'local';
  const isOnline = () => G.mode === 'online';
  const spectating = () => isOnline() && G.room && G.room.you.role !== 'player';

  const cname = c => T(c === BLACK ? 'color.black' : 'color.white');
  const limitOpts = () => [{ value: 0, label: T('lobby.noLimit') }, { value: 30, label: T('lobby.sec', { n: 30 }) }, { value: 60, label: T('lobby.sec', { n: 60 }) }];
  /* 伺服器只送代碼與參數（toast / error / result.code），這裡依語言翻譯；沒有名字時用「有人／玩家」 */
  const srvParams = p => { const o = Object.assign({}, p || {}); o.n = o.n == null ? T('srv.someone') : o.n; return o; };
  function srvToast(m) {
    if (!m || !m.code) return '';
    const p = m.params || {};
    if (m.code === 'timeout') return T('srv.timeout', { n: p.n == null ? T('srv.aPlayer') : p.n });
    return T('srv.' + m.code, srvParams(p)) + (p.invited ? T('srv.viaInvite') : '');
  }
  const srvError = m => (m && m.code) ? T('srv.err.' + m.code, null, T('srv.err.server')) : '';
  function resultText(res) { return res.reason === 'normal' || !res.code ? T('result.score', { b: res.black, w: res.white }) : T('srv.' + res.code, srvParams(res.params)); }
  /* 連線狀態文字（online.js 只提供狀態代碼與數字） */
  function netLabel() {
    const s = Net.status, n = Net.statusN;
    if (s === 'disabled') return T('net.disabled');
    if (s === 'failed') return T('net.failed');
    if (s === 'connecting') return T('net.connecting');
    if (s === 'waking') return n ? T('net.wakingN', { s: n }) : T('net.waking');
    if (s === 'retrying') return T('net.retrying', { n: n || 1 });
    return '';
  }
  function refreshNames() {
    if (isLocal() && G.state) { G.names = {}; G.names[G.me] = nick(); G.names[R.other(G.me)] = T('ai.name', { lv: T('lv.' + G.level + '.name') }); }
    else if (isOnline() && G.room) syncNames();
  }
  /* 延遲徽章（latency.js 內建中文）：每次重繪後補上翻譯 */
  function fixLat() {
    document.querySelectorAll('.lat:not(.hidden)').forEach(el => {
      const ms = Latency.ms;
      if (ms == null) { el.setAttribute('aria-label', T('lat.ariaConnecting')); const tx = el.querySelector('.ms-text'); if (tx) tx.textContent = T('lat.connecting'); }
      else el.setAttribute('aria-label', T('lat.aria', { ms: ms }));
      el.title = T('lat.title');
    });
  }
  ['set', 'off', 'refresh'].forEach(k => { const o = Latency[k]; Latency[k] = function () { const r = o.apply(this, arguments); fixLat(); return r; }; });
  function resolveQuality() { const q = Store.get('quality'); return q === 'auto' ? (window.matchMedia('(pointer: coarse)').matches ? 'mid' : 'high') : q; }

  /* ================= 棋盤畫面（Canvas 2D）================= */
  let scene = null;
  function initScene() {
    if (!Scene2D.supported()) return false;
    try {
      scene = Scene2D.create(glEl, {
        quality: resolveQuality(), coords: Store.get('showCoords'), colorAssist: Store.get('colorAssist'), reduceMotion: Store.get('reduceMotion'),
        onSound: n => Sound.play(n)
      });
    } catch (e) { console.error(e); return false; }
    G.scene = scene; window.__rv.scene = scene;
    scene.on('tap', onTap);
    scene.on('hover', onHover);
    return true;
  }
  function demoBoard() {
    const s = R.newGame(), rng = RNG.create('demo-board');
    for (let i = 0; i < 20 && !s.over; i++) R.play(s, AI.choose(s, 'easy', rng));
    return s.board;
  }

  /* ================= 畫面切換 ================= */
  function show(name) {
    if (name === 'lobby' && G.screen !== 'lobby') G.onlineCount = null;
    if (window.ServerOutage) window.ServerOutage.setScreen(name === 'game' && isOnline() && G.room && G.room.status === 'waiting' ? 'room' : name);
    G.screen = name;
    app.dataset.screen = name;
    app.dataset.inGame = name === 'game' ? '1' : '0';
    ['home', 'setup', 'lobby'].forEach(s => $('scr-' + s).classList.toggle('on', s === name));
    $('btn-home').hidden = name === 'home';
    $('btn-lobby').hidden = name !== 'home';
    $('screens').hidden = name === 'game';
    $('hud-bottom').hidden = !(name === 'game' && isLocal());
    if (name !== 'game') { scene.setLegal([]); scene.setHint(-1); scene.setSelected(-1); scene.setGhost(-1); scene.setLast(-1); scene.setCursor(-1); $('turn-chip').hidden = true; $('room-panel').hidden = true; $('result-layer').hidden = true; $('confirm-bar').hidden = true; }
    if (name === 'home' || name === 'setup' || name === 'lobby') scene.sync(demoBoard());
    if (name === 'game') setSide(wide()); else $('side-backdrop').hidden = true;
    if (name === 'home') renderHome();
    if (name === 'setup') renderSetup();
    if (name === 'lobby') renderLobby();
    scene.resize();
  }
  function setSide(open) {
    app.dataset.side = open ? 'open' : 'closed';
    $('side-toggle').setAttribute('aria-expanded', String(open));
    $('side-backdrop').hidden = !(open && !wide() && inGame());
    if (open) { G.unread = 0; renderBadge(); }
    setTimeout(() => scene && scene.resize(), 30);
  }
  function renderBadge() { const b = $('side-badge'); b.hidden = G.unread <= 0 || app.dataset.side === 'open'; b.textContent = G.unread > 9 ? '9+' : G.unread; }

  /* ---------- 首頁 ---------- */
  /* 可恢復的線上對局：分頁內記房號（與 clientId 同為 sessionStorage）；進房時寫入、離開／房間消失時清除，超過 30 分鐘視為失效 */
  const RESUME_KEY = 'reversi:resume';
  function resumeMark(room) { try { if (room) sessionStorage.setItem(RESUME_KEY, JSON.stringify({ room: room, t: Date.now() })); else sessionStorage.removeItem(RESUME_KEY); } catch (e) { /* ignore */ } }
  function canResume() { try { const m = JSON.parse(sessionStorage.getItem(RESUME_KEY) || 'null'); return !!(m && m.room && Date.now() - m.t < 30 * 60 * 1000); } catch (e) { return false; } }
  function renderHome() {
    const s = Store.get('stats'), box = $('scr-home');
    const online = Net.enabled, resume = online && canResume();
    box.replaceChildren(
      h('h1', { id: 'home-title' }, T('home.title1'), h('span', { class: 'b' }), h('span', { class: 'w' }), T('home.title2')),
      h('p', { class: 'sub' }, T('home.sub')),
      h('div', { class: 'menu' },
        h('button', { class: 'btn' + (resume ? '' : ' primary') + ' big', type: 'button', onclick: () => show('setup') }, T('home.solo')),
        h('button', { class: 'btn big' + (resume ? ' primary resume' : ''), type: 'button', disabled: !online, 'aria-disabled': String(!online), onclick: () => online && show('lobby') }, resume ? T('home.resume') : T('home.online')),
        h('button', { class: 'btn ghost big', type: 'button', onclick: openHow }, T('home.how'))),
      h('p', { class: 'foot-note' }, T(online ? 'home.statsOnline' : 'home.statsOffline', { w: s.wins, l: s.losses, d: s.draws })));
  }

  /* ---------- 單機設定 ---------- */
  function renderSetup() {
    const box = $('scr-setup');
    const cfg = G.localCfg = G.localCfg || { level: Store.get('lastLevel'), color: Store.get('lastColor'), hint: Store.get('hintOn') };
    const lv = Segmented(T('setup.level'), AI.LEVELS.map(l => ({ value: l.id, label: h('span', { class: 'lv' }, h('b', null, T('lv.' + l.id + '.name')), h('small', null, T('lv.' + l.id + '.desc')), h('span', { class: 'stars' }, LEVEL_STARS[l.id])) })), () => cfg.level, v => { cfg.level = v; Store.set('lastLevel', v); }, 'levels-seg');
    const col = Segmented(T('setup.colorAria'), [{ value: 'black', label: T('color.black'), sub: T('setup.first') }, { value: 'white', label: T('color.white'), sub: T('setup.second') }, { value: 'random', label: T('setup.random') }], () => cfg.color, v => { cfg.color = v; Store.set('lastColor', v); });
    const hint = Segmented(T('setup.hintAria'), [{ value: 'auto', label: T('common.auto'), sub: T('setup.autoSub') }, { value: 'on', label: T('common.on') }, { value: 'off', label: T('common.off') }], () => cfg.hint, v => { cfg.hint = v; Store.set('hintOn', v); });
    box.replaceChildren(
      h('h2', { class: 'title', id: 'setup-title' }, T('setup.title')),
      h('p', { class: 'sub', style: 'text-align:left;margin-top:0' }, T('setup.sub')),
      h('div', { class: 'sec-title' }, T('setup.level')), lv,
      h('div', { class: 'sec-title' }, T('setup.color')), col,
      h('div', { class: 'sec-title' }, T('setup.hintTitle')), hint,
      h('div', { class: 'menu', style: 'grid-template-columns:1fr 2fr;margin-top:20px' },
        h('button', { class: 'btn', type: 'button', onclick: () => show('home') }, T('common.back')),
        h('button', { class: 'btn primary', type: 'button', onclick: () => startLocal(cfg) }, T('setup.start'))));
  }

  /* ================= 單機流程 ================= */
  function startLocal(cfg) {
    GameAnalytics.start({ mode: 'ai', difficulty: cfg.level, players: 2 });
    leaveOnlineQuiet();
    G.mode = 'local'; G.gameId++; G.aiToken++; G.busy = false; G.queue = []; G.room = null; G.resultShown = false; G.resultDismissed = false;
    G.level = cfg.level; G.localCfg = cfg;
    const color = cfg.color === 'random' ? (Math.random() < 0.5 ? BLACK : WHITE) : cfg.color === 'white' ? WHITE : BLACK;
    G.me = color;
    G.names = {}; G.names[color] = nick(); G.names[R.other(color)] = T('ai.name', { lv: T('lv.' + G.level + '.name') });
    G.state = R.newGame(); G.hist = [];
    G.hintOn = cfg.hint === 'on' || (cfg.hint === 'auto' && G.level === 'toddler');
    $('btn-hint').setAttribute('aria-pressed', String(G.hintOn));
    $('chatbox').hidden = true;
    scene.setReduceMotion(Store.get('reduceMotion'));
    show('game');
    scene.sync(G.state.board); applyCameraSide(true);
    Sound.play('start');
    fullRefresh();
    maybeAI();
  }

  function maybeAI() {
    if (!isLocal() || !G.state || G.state.over || G.busy) return;
    if (G.state.turn === G.me) return;
    const token = ++G.aiToken, gid = G.gameId;
    const base = G.level === 'toddler' ? 900 : 520;
    setTimeout(() => {
      if (token !== G.aiToken || gid !== G.gameId || !isLocal() || G.state.over) return;
      if (G.paused) { G.aiWaiting = true; return; }
      const idx = AI.choose(G.state, G.level, G.rng);
      if (idx < 0) return;
      playMove(idx, G.state.turn);
    }, base + Math.random() * 380);
  }

  function playMove(idx, player) {
    const r = R.play(G.state, idx, player);
    if (!r.ok) return;
    animateMove({ idx: idx, player: player, flipped: r.flipped }, { passed: r.passed, over: r.over });
  }

  /** 播一步：先更新側欄紀錄，動畫結束後再更新比數與下一步 */
  function animateMove(m, meta) {
    G.busy = true; clearSelection(); scene.setLegal([]); scene.setHint(-1);
    G.hist.push({ p: m.player, i: m.idx, f: m.flipped.length });
    scene.setLast(Store.get('showLast') ? m.idx : -1);
    renderHistory(); setStatus();
    if (m.player === G.me) Sound.buzz(18);
    const gid = G.gameId;
    scene.applyMove(m).then(() => {
      if (gid !== G.gameId) return;
      G.busy = false;
      renderScores(m.flipped);
      afterMove(meta);
    });
  }

  function afterMove(meta) {
    if (meta.passed) {
      const who = G.names[meta.passed] || COLOR_NAME[meta.passed];
      toast(T('toast.pass', { who: who })); Sound.play('pass');
    }
    if (isOnline()) { pumpQueue(); }
    if (G.state.over && !G.busy && !G.queue.length) { onGameOver(); }
    fullRefresh();
    if (isLocal()) maybeAI();
    if (isOnline() && !G.busy && !G.queue.length) { reconcile(); }
  }

  /* ---------- 結束 ---------- */
  function onGameOver() {
    if (G.resultShown) return;
    const c = R.count(G.state.board);
    if (isLocal()) {
      G.resultShown = true;
      const win = G.state.winner === G.me, draw = G.state.winner === 0;
      Store.addStats({ games: 1, wins: win ? 1 : 0, losses: !win && !draw ? 1 : 0, draws: draw ? 1 : 0, bestMargin: win ? Math.abs(c.black - c.white) : 0 });
      setTimeout(() => showResult({ outcome: draw ? 'draw' : win ? 'win' : 'lose', why: () => T(c.empty ? 'result.scoreStuck' : 'result.score', { b: c.black, w: c.white }), black: c.black, white: c.white, winner: G.state.winner }), 900);
    } else if (isOnline() && G.room && G.room.status === 'finished') {
      showOnlineResult();
    }
  }

  function showResult(info, quiet) {
    if (window.ServerOutage) window.ServerOutage.setScreen('game');
    if (!isOnline() || G.me) GameAnalytics.end({ result: info.outcome });
    G.resInfo = info;
    const layer = $('result-layer');
    const online = isOnline(), spec = spectating();
    const names = G.names;
    let title = info.outcome === 'win' ? T('result.win') : info.outcome === 'lose' ? T('result.lose') : info.outcome === 'draw' ? T('result.draw') : ((info.title && info.title()) || T('result.over'));
    const waitingAgain = online && G.resAgain && !spec;
    if (!quiet) { Sound.play(info.outcome === 'win' ? 'win' : info.outcome === 'lose' ? 'lose' : 'draw'); Sound.buzz(info.outcome === 'win' ? [40, 40, 90] : 40); }
    const again = h('button', { class: 'btn primary', type: 'button', id: 'res-again', disabled: spec || waitingAgain, onclick: onAgain }, waitingAgain ? T('result.waiting') : T('result.again'));
    const card = h('div', { class: 'result-card ' + (info.outcome || ''), 'data-result-share': '', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'res-title' },
      h('h2', { id: 'res-title' }, title),
      h('p', { class: 'why' }, typeof info.why === 'function' ? info.why() : (info.why || '')),
      h('div', { class: 'final' },
        h('div', { class: 'side' + (info.winner === BLACK ? ' win' : '') }, discIco(BLACK), h('b', null, info.black), h('small', null, names[BLACK] || cname(BLACK))),
        h('span', { class: 'vs' }, T('result.vs')),
        h('div', { class: 'side' + (info.winner === WHITE ? ' win' : '') }, discIco(WHITE), h('b', null, info.white), h('small', null, names[WHITE] || cname(WHITE)))),
      h('div', { class: 'result-actions' }, again,
        h('div', { class: 'row2' },
          h('button', { class: 'btn', type: 'button', onclick: onBackRoom }, T('result.toRoom')),
          h('button', { class: 'btn', type: 'button', onclick: onBackHome }, T('result.toHome')))),
      h('p', { class: 'result-note', id: 'res-note' }, spec ? T('result.specNote') : (waitingAgain ? T('result.waitNote') : '')));
    layer.replaceChildren(card); layer.hidden = false;
    $('room-panel').hidden = true;
    setTimeout(() => { const b = $('res-again'); if (b && !b.disabled) b.focus(); }, 60);
  }
  function hideResult() { $('result-layer').hidden = true; G.resAgain = false; }
  function onAgain() {
    if (isLocal()) { hideResult(); startLocal(G.localCfg); return; }
    if (isOnline() && G.room) { Net.send({ type: 'ready', value: true }); G.resAgain = true; const b = $('res-again'); if (b) { b.disabled = true; b.textContent = T('result.waiting'); } const n = $('res-note'); if (n) n.textContent = T('result.waitNote'); }
  }
  function onBackRoom() {
    hideResult();
    if (isLocal()) { show('setup'); return; }
    G.resultDismissed = true; renderRoomPanel();
  }
  function onBackHome() {
    hideResult();
    if (isOnline()) { Net.send({ type: 'leave' }); leaveOnlineQuiet(); }
    goHome();
  }
  function goHome() {
    G.aiToken++; G.gameId++; G.mode = null; G.state = null;
    if (Net.status !== 'closed' && Net.status !== 'idle' && !G.room) Net.close();
    show('home');
  }

  /* ================= 盤面互動 ================= */
  function legalNow() { return G.state ? R.legalList(G.state.board, G.state.turn) : []; }
  function canIPlay() {
    if (!G.state || G.state.over || G.busy || G.queue.length || G.waitingMove) return false;
    if (G.me === 0 || G.state.turn !== G.me) return false;
    if (isOnline()) return !!(G.room && G.room.status === 'playing');
    return isLocal();
  }
  function needConfirm(pointerType) {
    const m = Store.get('confirmMove');
    return m === 'on' || (m === 'auto' && (pointerType === 'touch' || pointerType === 'pen'));
  }
  function clearSelection() { G.selected = -1; scene.setSelected(-1, null); scene.setGhost(-1); $('confirm-bar').hidden = true; renderHudCounts(); }

  // 預覽落子：提示「再點同格落子」、翻子數與上一手的橘圈說明
  function showConfirmBar(n) {
    const bar = $('confirm-bar'), last = G.state && G.state.lastMove >= 0 && Store.get('showLast');
    $('confirm-text').textContent = T('hud.confirmBar') + T('hud.confirmFlips', { n });
    $('confirm-last').hidden = !last;
    bar.hidden = false;
    renderHudCounts();
  }
  function onTap(e) {
    Sound.unlock();
    if (!inGame() || e.idx < 0) { return; }
    G.cursor = e.idx; scene.setCursor(-1);
    attempt(e.idx, e.pointerType);
  }
  function attempt(idx, pointerType) {
    if (!canIPlay()) { if (G.state && !G.state.over && G.me && G.state.turn !== G.me && !G.busy) { toast(T('toast.notYourTurn'), 'bad'); Sound.play('error'); } return; }
    const legal = legalNow();
    if (legal.indexOf(idx) < 0) { Sound.play('error'); toast(T('toast.illegal'), 'bad'); clearSelection(); return; }
    if (needConfirm(pointerType)) {
      if (G.selected === idx) { commit(idx); return; }
      G.selected = idx; const fl = R.flipsFor(G.state.board, idx, G.me); scene.setSelected(idx, fl); scene.setGhost(idx, G.me); showConfirmBar(fl.length); Sound.play('select');
      return;
    }
    commit(idx);
  }
  function commit(idx) {
    clearSelection();
    if (isLocal()) { playMove(idx, G.me); return; }
    G.waitingMove = true; scene.setGhost(idx, G.me); scene.setLegal([]); scene.setHint(-1);
    Net.send({ type: 'move', idx: idx });
    setTimeout(() => { if (G.waitingMove) { G.waitingMove = false; scene.setGhost(-1); refreshMarks(); } }, 2500);
  }
  function onHover(idx) {
    if (!inGame() || !canIPlay() || G.selected >= 0) { scene.setHover(-1); if (G.selected < 0) scene.setGhost(-1); return; }
    const legal = idx >= 0 && legalNow().indexOf(idx) >= 0;
    scene.setHover(idx >= 0 ? idx : -1);
    scene.setGhost(legal ? idx : -1, G.me);
    glEl.style.cursor = legal ? 'pointer' : 'default';
  }
  glEl.addEventListener('keydown', e => {
    if (!inGame()) return;
    const k = e.key;
    const flip = (Store.get('cameraSide') !== 'fixed' && G.me === WHITE) ? -1 : 1;
    let d = null;
    if (k === 'ArrowLeft') d = [-1 * flip, 0]; else if (k === 'ArrowRight') d = [1 * flip, 0]; else if (k === 'ArrowUp') d = [0, -1 * flip]; else if (k === 'ArrowDown') d = [0, 1 * flip];
    if (d) {
      e.preventDefault();
      if (G.cursor < 0) { const l = legalNow(); G.cursor = l.length ? l[0] : 27; }
      else { const c = Math.max(0, Math.min(7, (G.cursor % 8) + d[0])), r = Math.max(0, Math.min(7, ((G.cursor / 8) | 0) + d[1])); G.cursor = r * 8 + c; }
      scene.setCursor(G.cursor); announceCell(G.cursor);
    } else if (k === 'Enter' || k === ' ') { e.preventDefault(); if (G.cursor >= 0) attempt(G.cursor, 'keyboard'); }
    else if (k === 'Escape') { clearSelection(); }
    else if (k === 'h' || k === 'H') { if (isLocal()) toggleHint(); }
  });
  glEl.addEventListener('blur', () => scene && scene.setCursor(-1));
  glEl.addEventListener('focus', () => { if (G.cursor >= 0 && inGame()) scene.setCursor(G.cursor); });
  function announceCell(i) {
    const v = G.state ? G.state.board[i] : 0, legal = legalNow().indexOf(i) >= 0;
    $('status-line').setAttribute('aria-label', R.label(i) + (v ? T('cell.occupied', { c: COLOR_NAME[v] }) : T(legal ? 'cell.legal' : 'cell.empty')));
  }

  /* ---------- 提示 ---------- */
  function toggleHint() {
    G.hintOn = !G.hintOn; $('btn-hint').setAttribute('aria-pressed', String(G.hintOn));
    refreshMarks(); toast(T(G.hintOn ? 'toast.hintOn' : 'toast.hintOff'));
  }
  $('btn-hint').addEventListener('click', toggleHint);
  $('confirm-cancel').addEventListener('click', clearSelection);

  /* ================= 畫面同步 ================= */
  function fullRefresh() { refreshMarks(); renderScores(); renderHistory(); setStatus(); renderSideActions(); renderChip(); if (isOnline()) renderRoomPanel(); }

  function refreshMarks() {
    if (!inGame() || !G.state) return;
    const mine = canIPlay();
    scene.setLegal(mine && Store.get('showLegal') ? legalNow() : []);
    scene.setHint(mine && G.hintOn && isLocal() ? AI.hint(G.state) : -1);
    if (G.state.lastMove >= 0 && Store.get('showLast')) scene.setLast(G.state.lastMove); else scene.setLast(-1);
  }

  function renderScores() {
    if (!G.state) return;
    const c = R.count(G.state.board);
    // 動畫中的比數維持動畫前的數字，動畫結束才更新（避免先看到結果）
    const board = G.busy ? G.shownBoard || G.state.board : G.state.board;
    const cc = G.busy ? R.count(board) : c;
    G.shownBoard = G.state.board.slice();
    const sb = $('scoreboard');
    const seatInfo = c => {
      if (!isOnline() || !G.room) return null;
      return G.room.seats.find(s => s && s.color === c) || null;
    };
    const rows = [BLACK, WHITE].map(col => {
      const seat = seatInfo(col), turn = G.state.turn === col && !G.state.over;
      const youTag = (G.me === col) ? h('span', { class: 'tag' }, T('role.you')) : null;
      const sub = isOnline() ? (seat ? [h('span', { class: 'dot' + (seat.connected ? '' : ' off') }), seat.connected ? T(seat.id === G.room.hostId ? 'role.host' : 'role.player') : T('role.offline')] : T('role.waiting')) : T(col === G.me ? 'role.player' : 'role.computer');
      return h('div', { class: 'pl-row' + (turn ? ' turn' : '') }, discIco(col),
        h('div', { class: 'nm' }, h('b', null, G.names[col] || COLOR_NAME[col], youTag), h('small', null, COLOR_NAME[col] + ' · ', sub)),
        h('div', { class: 'cnt', 'aria-label': T('score.aria', { c: COLOR_NAME[col], n: col === BLACK ? cc.black : cc.white }) }, col === BLACK ? cc.black : cc.white));
    });
    sb.replaceChildren(rows[0], rows[1]);
    renderHudCounts(cc);
  }

  /* 棋盤下方的黑白子數；預覽落子時，在雙方旁邊標出落子後的增減 */
  function renderHudCounts(cc) {
    const box = $('hud-counts'); if (!box || !G.state) return;
    cc = cc || R.count(G.state.board);
    let dB = 0, dW = 0;
    if (G.selected >= 0 && !G.busy && G.me) {
      const n = R.flipsFor(G.state.board, G.selected, G.me).length;
      if (G.me === BLACK) { dB = n + 1; dW = -n; } else { dW = n + 1; dB = -n; }
    }
    const pill = (col, n, d) => h('span', { class: 'cnt-pill' + (G.state.turn === col && !G.state.over ? ' turn' : ''), 'aria-label': T('score.aria', { c: COLOR_NAME[col], n }) }, discIco(col, 'sm'), h('b', null, String(n)), d ? h('small', { class: d > 0 ? 'up' : 'down' }, (d > 0 ? '+' : '−') + Math.abs(d)) : null);
    box.replaceChildren(pill(BLACK, cc.black, dB), pill(WHITE, cc.white, dW));
  }

  function renderHistory() {
    const ol = $('history');
    ol.replaceChildren(...G.hist.map((m, i) => h('li', null, h('span', { class: 'n' }, (i + 1) + '.'), discIco(m.p, 'sm'), R.label(m.i), h('em', null, '+' + m.f))));
    ol.scrollTop = ol.scrollHeight;
  }

  function statusText() {
    if (!G.state) return '';
    if (isOnline() && G.room) {
      const st = G.room.status;
      if (st === 'waiting') return T(G.room.seats.filter(Boolean).length < 2 ? 'status.waitOpp' : 'status.waitReady');
      if (st === 'finished' || G.state.over) return G.room.game.result ? resultText(G.room.game.result) || T('status.over') : T('status.over');
    }
    if (G.state.over) { const c = R.count(G.state.board); return T('status.overScore', { b: c.black, w: c.white }); }
    const t = G.state.turn;
    if (G.busy) return '';
    if (G.me && t === G.me) return T('status.yourTurn', { c: COLOR_NAME[t] });
    if (isLocal()) return T('status.cpu');
    return T('status.turnOf', { n: G.names[t] || COLOR_NAME[t], c: COLOR_NAME[t] });
  }
  function setStatus() { const t = statusText(); $('status-line').textContent = t; $('status-line').removeAttribute('aria-label'); renderChip(); }

  /* 「輪到 對手名稱」：前綴固定、名稱過長時只縮名稱，維持一行 */
  function turnOfNode(name) {
    const parts = T('chip.turnOf', { n: '\u0001' }).split('\u0001');
    return [parts[0].replace(/ $/, '\u00a0'), h('span', { class: 'chip-n' }, name), parts[1] || ''];
  }
  function renderChip() {
    const chip = $('turn-chip');
    if (!inGame() || !G.state || G.state.over || (isOnline() && G.room && G.room.status !== 'playing')) { chip.hidden = true; return; }
    const t = G.state.turn, mine = G.me === t;
    chip.hidden = false; chip.className = 'turn-chip' + (mine ? ' mine' : '');
    // 單機開局第一手：把「你執哪色、誰先下」併進同一個提示，不再另跳吐司
    // 極窄螢幕放不下整句，直接顯示輪到誰（執子顏色看旁邊的棋子）
    const opening = isLocal() && !G.hist.length && innerWidth >= 350;
    chip.replaceChildren(discIco(t, 'sm'), h('span', { class: 'chip-t' }, opening ? T(G.me === BLACK ? 'chip.firstBlack' : 'chip.firstWhite') : mine ? T('chip.yourTurn') : (isLocal() ? T('chip.cpu') : (innerWidth < 420 ? T('chip.theirTurn') : turnOfNode(G.names[t] || COLOR_NAME[t])))));
  }

  function renderSideActions() {
    const box = $('side-actions'), btns = [];
    if (isLocal()) {
      btns.push(h('button', { class: 'btn small danger', type: 'button', onclick: resignLocal }, h('span', { html: icon('flag') }), T('act.resign')));
      btns.push(h('button', { class: 'btn small', type: 'button', onclick: restartLocal }, T('act.restart')));
      btns.push(h('button', { class: 'btn small ghost', type: 'button', onclick: askLeaveLocal }, h('span', { html: icon('exit') }), T('act.leave')));
    } else if (isOnline() && G.room) {
      const playing = G.room.status === 'playing';
      if (playing && G.room.you.role === 'player') btns.push(h('button', { class: 'btn small danger', type: 'button', onclick: askResign }, h('span', { html: icon('flag') }), T('act.resignOnline')));
      btns.push(h('button', { class: 'btn small ghost', type: 'button', onclick: askLeaveRoom }, h('span', { html: icon('exit') }), T('act.leaveRoom')));
    }
    box.replaceChildren(...btns);
  }
  /* 單機投降：算一場敗績，直接判電腦獲勝 */
  async function resignLocal() {
    if (!isLocal() || !G.state || G.state.over || G.resultShown) return;
    if (!(await confirmDialog(T('dlg.resignTitle'), T('dlg.resignText'), T('dlg.resignOk'), true))) return;
    if (!isLocal() || !G.state || G.state.over || G.resultShown) return;
    G.resultShown = true; G.aiToken++;
    const c = R.count(G.state.board), winner = R.other(G.me);
    Store.addStats({ games: 1, wins: 0, losses: 1, draws: 0, bestMargin: 0 });
    showResult({ outcome: 'lose', why: () => T('result.resigned', { b: c.black, w: c.white }), black: c.black, white: c.white, winner });
  }
  /* 暫停：電腦的下一手先等著；選單集中繼續／重新開始／投降／離開，投降不再緊鄰提示鈕 */
  function openPause() {
    if (!isLocal() || !G.state || G.state.over || G.resultShown || G.paused) return;
    G.paused = true;
    const run = fn => { m.close('act'); fn(); };
    const m = modal({
      title: T('pause.title'), cls: 'small',
      body: h('div', { class: 'pause-list' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => m.close('resume') }, T('pause.resume')),
        h('button', { class: 'btn', type: 'button', onclick: () => run(restartLocal) }, T('act.restart')),
        h('button', { class: 'btn danger', type: 'button', onclick: () => run(resignLocal) }, h('span', { html: icon('flag') }), T('act.resign')),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => run(askLeaveLocal) }, h('span', { html: icon('exit') }), T('act.leave'))),
      onClose: () => { G.paused = false; if (G.aiWaiting) { G.aiWaiting = false; maybeAI(); } }
    });
  }
  async function restartLocal() { if (G.state && !G.state.over && G.hist.length && !(await confirmDialog(T('dlg.restartTitle'), T('dlg.restartText'), T('dlg.restartOk'), true))) return; hideResult(); startLocal(G.localCfg); }
  async function askLeaveLocal() { if (G.state && !G.state.over && G.hist.length && !(await confirmDialog(T('dlg.leaveTitle'), T('dlg.leaveText'), T('dlg.leaveOk'), true))) return; goHome(); }
  async function askResign() { if (await confirmDialog(T('dlg.resignOnTitle'), T('dlg.resignOnText'), T('dlg.resignOnOk'), true)) Net.send({ type: 'resign' }); }
  async function askLeaveRoom() {
    const playing = G.room && G.room.status === 'playing' && G.room.you.role === 'player';
    if (playing && !(await confirmDialog(T('dlg.leaveRoomTitle'), T('dlg.leaveRoomText'), T('dlg.leaveOk'), true))) return;
    Net.send({ type: 'leave' }); hideResult();
  }

  /* ---------- 計時條 ---------- */
  setInterval(() => {
    const t = $('timer-line');
    if (!isOnline() || !G.room || G.room.status !== 'playing' || !G.room.game.deadline || !G.room.settings.limit) { t.hidden = true; return; }
    const total = G.room.settings.limit * 1000, left = G.room.game.deadline - (Date.now() + G.skew);
    const f = Math.max(0, Math.min(1, left / total));
    t.hidden = false; t.classList.toggle('low', left < 8000);
    t.firstElementChild.style.transform = 'scaleX(' + f + ')';
    t.setAttribute('aria-label', T('timer.aria', { s: Math.max(0, Math.ceil(left / 1000)) }));
  }, 250);
  $('timer-line').appendChild(h('i'));

  function applyCameraSide(instant) {
    const side = Store.get('cameraSide') === 'fixed' ? BLACK : (G.me || BLACK);
    scene.faceSide(side, instant);
  }

  /* ================= 線上：大廳 ================= */
  function renderLobby() {
    const box = $('scr-lobby');
    Net.connect(nick());
    const nameIn = h('input', { type: 'text', maxlength: '16', value: nick(), 'aria-label': T('lobby.nickAria'), id: 'nick-input' });
    nameIn.addEventListener('input', () => { const v = nameIn.value.trim(); Store.set('nickname', v); });
    nameIn.addEventListener('change', () => { if (!nameIn.value.trim()) { nameIn.value = randomName(); Store.set('nickname', nameIn.value); } Net.send({ type: 'name', name: nameIn.value.trim() }); });
    const roomList = h('ul', { class: 'room-list', id: 'room-list', 'aria-label': T('lobby.listAria') });
    const limitSeg = Segmented(T('lobby.limit'), limitOpts(), () => G.draftLimit, v => { G.draftLimit = v; });
    const privRow = Switch(T('lobby.private'), () => G.draftPrivate, v => { G.draftPrivate = v; }, T('lobby.privateHint'));
    const codeIn = h('input', { type: 'text', maxlength: '4', placeholder: T('lobby.codePh'), 'aria-label': T('lobby.codeAria'), id: 'code-input', style: 'text-transform:uppercase' });
    const joinCode = () => { const c = codeIn.value.trim().toUpperCase(); if (c.length < 4) { toast(T('toast.codeNeeded'), 'bad'); return; } Net.send({ type: 'join', roomId: c, want: 'player', name: nick() }); };
    codeIn.addEventListener('keydown', e => { if (e.key === 'Enter') joinCode(); });
    const shuffleBtn = h('button', { class: 'btn small ghost', type: 'button', onclick: () => { nameIn.value = randomName(); Store.set('nickname', nameIn.value); Net.send({ type: 'name', name: nameIn.value }); } }, T('lobby.shuffle'));
    const nickField = h('div', { class: 'field' }, h('label', { for: 'nick-input' }, T('lobby.nick')), h('div', { class: 'inline' }, nameIn, shuffleBtn));
    box.replaceChildren(...[
      h('div', { class: 'card-head' }, h('h2', { class: 'title', id: 'lobby-title' }, T('lobby.title')), h('button', { class: 'btn small ghost', type: 'button', onclick: () => { Net.close(); G.invite = null; show('home'); } }, T('common.back'))),
      h('div', { class: 'net-note', id: 'net-note' }),
      h('div', { class: 'sub', id: 'online-count', 'aria-live': 'polite' }),
      G.invite ? inviteCard(nickField) : null,
      h('div', { class: 'lobby-grid' },
        h('section', null,
          G.invite ? null : nickField,
          h('div', { class: 'sec-title' }, T('lobby.create')), limitSeg, privRow,
          h('button', { class: 'btn primary', type: 'button', style: 'width:100%;margin-top:10px', onclick: () => Net.send({ type: 'create', name: nick(), limit: G.draftLimit, isPrivate: G.draftPrivate }) }, T('lobby.create')),
          h('div', { class: 'sec-title' }, T('lobby.joinCode')), h('div', { class: 'field' }, h('div', { class: 'inline' }, codeIn, h('button', { class: 'btn small', type: 'button', onclick: joinCode }, T('common.join'))))),
        h('section', null, h('div', { class: 'sec-title', style: 'margin-top:0' }, T('lobby.public')), roomList))].filter(Boolean));
    renderNetNote(); renderOnlineCount(); renderRoomList();
    Net.send({ type: 'lobby' });
  }
  function inviteCard(nickField) {
    const inv = G.invite;
    return h('div', { class: 'invite-card', role: 'group', 'aria-label': T('invite.aria') },
      h('h3', null, T('invite.title', { r: inv.room })),
      nickField,
      h('p', { class: 'sub', style: 'text-align:left;margin:0 0 10px' }, T('invite.sub')),
      G.inviteError ? h('p', { class: 'toast bad', style: 'margin-bottom:10px' }, G.inviteError) : null,
      h('div', { class: 'room-actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => Net.send({ type: 'join', roomId: inv.room, token: inv.token, want: 'player', name: nick() }) }, T('invite.play')),
        h('button', { class: 'btn', type: 'button', onclick: () => Net.send({ type: 'join', roomId: inv.room, token: inv.token, want: 'spectator', name: nick() }) }, h('span', { html: icon('eye') }), T('invite.watch')),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => { G.invite = null; G.inviteError = ''; clearInviteParams(); renderLobby(); } }, T('invite.decline'))));
  }
  function clearInviteParams() { try { const u = new URL(location.href); u.searchParams.delete('room'); u.searchParams.delete('invite'); history.replaceState(null, '', u.toString()); } catch (e) { /* ignore */ } }
  function renderNetNote() {
    const n = $('net-note'); if (!n) return;
    const s = Net.status;
    n.className = 'net-note' + (s === 'failed' || s === 'disabled' ? ' bad' : '');
    n.textContent = s === 'open' ? T('net.open') : (netLabel() || T('net.connectingDots'));
  }
  function renderOnlineCount() {
    const el = $('online-count');
    if (el) el.textContent = Net.status === 'open' && Number.isInteger(G.onlineCount) ? T('lobby.onlineCount', { n: G.onlineCount }) : '';
  }
  function renderRoomList() {
    const ul = $('room-list'); if (!ul) return;
    if (!G.lobby.length) { ul.replaceChildren(h('li', { class: 'empty' }, T(Net.status === 'open' ? 'lobby.empty' : 'lobby.emptyConn'))); return; }
    ul.replaceChildren(...G.lobby.map(r => {
      const join = T(r.status === 'playing' ? 'lobby.playing' : r.players >= 2 ? 'lobby.full' : 'lobby.open');
      const canSit = r.players < 2 && r.status !== 'playing';
      return h('li', { class: 'room-item' }, h('span', { class: 'code' }, r.id),
        h('div', { class: 'meta' }, h('b', null, T('lobby.roomOf', { n: r.hostName })), T('lobby.people', { p: r.players, s: r.seats, st: join }) + (r.limit ? T('lobby.perMove', { n: r.limit }) : '') + (r.spectators ? T('lobby.watching', { n: r.spectators }) : '')),
        h('div', { class: 'acts' },
          canSit ? h('button', { class: 'btn small primary', type: 'button', onclick: () => Net.send({ type: 'join', roomId: r.id, want: 'player', name: nick() }) }, T('common.join')) : null,
          h('button', { class: 'btn small', type: 'button', disabled: r.specFull, onclick: () => Net.send({ type: 'join', roomId: r.id, want: 'spectator', name: nick() }) }, T('common.watch'))));
    }));
  }

  /* ================= 線上：房間與對局 ================= */
  function leaveOnlineQuiet() { resumeMark(null); G.room = null; G.queue = []; G.waitingMove = false; G.gameNo = -1; G.unread = 0; renderBadge(); $('chat-list').replaceChildren(); }

  function onRoom(room) {
    GameAnalytics.sync(room.status, room.id + '|' + room.game.number, { mode: 'online', players: 2, spectator: room.you.role !== 'player' });
    const first = !G.room || G.room.id !== room.id;
    G.room = room;
    if (window.ServerOutage) window.ServerOutage.setScreen(room.status === 'waiting' ? 'room' : 'game');
    if (room.serverNow) G.skew = room.serverNow - Date.now();
    clearInviteParams(); G.invite = null; G.inviteError = '';
    if (first) { enterOnline(room); return; }
    const newGame = room.game.number !== G.gameNo;
    G.me = room.you.color || 0;
    syncNames();
    if (newGame) { beginOnlineGame(room); }
    else { fullRefresh(); if (!G.busy && !G.queue.length) reconcile(); }
  }
  function syncNames() {
    G.names = { 1: T('seat.emptyBlack'), 2: T('seat.emptyWhite') };
    G.room.seats.forEach(s => { if (s) G.names[s.color] = s.name; });
  }
  function enterOnline(room) {
    resumeMark(room.id);
    G.mode = 'online'; G.gameId++; G.aiToken++; G.busy = false; G.queue = []; G.waitingMove = false; G.resultShown = false;
    G.resultDismissed = room.game.over; G.hist = [];
    G.me = room.you.color || 0; syncNames();
    $('chatbox').hidden = false; $('chat-list').replaceChildren(); $('chat-quick').replaceChildren(...phrases().map(p => h('button', { type: 'button', onclick: () => Net.send({ type: 'chat', text: p }) }, p)));
    room.chat.forEach(m => addChat(m, true));
    G.hintOn = false;
    show('game');
    $('hud-bottom').hidden = true;
    beginOnlineGame(room, true);
    toast(T(room.you.role === 'player' ? 'toast.entered' : 'toast.watching', { r: room.id }));
  }
  function beginOnlineGame(room, entering) {
    G.gameNo = room.game.number; G.resultShown = false; G.resultDismissed = entering ? room.game.over : false;
    G.queue = []; G.hist = []; G.waitingMove = false; clearSelection(); hideResult();
    rebuildFromRoom(room);
    applyCameraSide(!!entering);
    if (!entering && room.status === 'playing') { Sound.play('start'); }
    fullRefresh();
  }
  /** 依伺服器的步數重建局面（開局、重連、不同步時），不播動畫 */
  function rebuildFromRoom(room) {
    try { G.state = R.replay(room.game.moves); } catch (e) { G.state = R.newGame(); }
    G.applied = room.game.moves.length;
    G.hist = room.game.moves.map((m, i) => ({ p: m.p, i: m.i, f: 0 }));
    // 補上每步翻了幾顆（歷史用）
    const tmp = R.newGame(); G.hist.forEach((m, i) => { const r = R.play(tmp, m.i, m.p); m.f = r.ok ? r.flipped.length : 0; });
    scene.sync(G.state.board); G.shownBoard = G.state.board.slice();
    scene.setLast(G.state.lastMove >= 0 && Store.get('showLast') ? G.state.lastMove : -1);
    G.busy = false;
  }
  function reconcile() {
    if (!isOnline() || !G.room) return;
    if (G.busy || G.queue.length) return;
    if (G.room.game.moves.length !== G.applied || G.room.game.number !== G.gameNo) { rebuildFromRoom(G.room); fullRefresh(); }
    if (G.room.status === 'finished' && G.state.over) onGameOver();
    else if (G.room.status === 'finished' && !G.state.over) showOnlineResult();
  }
  function onMoved(m) {
    if (!G.room || m.roomId !== G.room.id) return;
    G.waitingMove = false; scene.setGhost(-1);
    if (m.n !== G.applied + G.queue.length + 1) { G.needResync = true; return; }   // 對不上就等 room 快照整盤重建
    G.queue.push(m); pumpQueue();
  }
  function pumpQueue() {
    if (G.busy || !G.queue.length) return;
    const m = G.queue.shift();
    const r = R.play(G.state, m.idx, m.player);
    if (!r.ok) { G.queue = []; reconcile(); return; }
    G.applied++;
    animateMove({ idx: m.idx, player: m.player, flipped: r.flipped }, { passed: r.passed, over: r.over });
  }
  function showOnlineResult() {
    if (G.resultShown || G.resultDismissed || !G.room || !G.room.game.result) return;
    const res = G.room.game.result, c = R.count(G.state.board);
    G.resultShown = true;
    const mine = G.me;
    const outcome = !mine ? 'spec' : res.winner === 0 ? 'draw' : res.winner === mine ? 'win' : 'lose';
    const why = () => resultText({ reason: res.reason, code: res.code, params: res.params, black: c.black, white: c.white });
    const title = outcome === 'spec' ? () => res.winner === 0 ? T('result.draw') : T('result.specWin', { n: G.names[res.winner] || COLOR_NAME[res.winner] }) : null;
    setTimeout(() => { if (G.room && G.room.status === 'finished' && !G.resultDismissed) showResult({ outcome: outcome, title: title, why: why, black: c.black, white: c.white, winner: res.winner }); }, res.reason === 'normal' ? 900 : 300);
  }

  /* ---------- 房間面板 ---------- */
  function inviteUrl() {
    const u = new URL(location.href);
    ['room', 'invite'].forEach(k => u.searchParams.delete(k));
    u.hash = ''; u.searchParams.set('room', G.room.id); u.searchParams.set('invite', G.room.invite.token);
    return Net.pinInvite(u).toString();
  }
  async function copyInvite() {
    const url = inviteUrl();
    try { await navigator.clipboard.writeText(url); toast(T('toast.copied'), 'good'); }
    catch (e) {
      const m = modal({ title: T('room.copyInvite'), cls: 'small', body: [h('p', { class: 'modal-text' }, T('copy.manual')), h('input', { type: 'text', value: url, readonly: true, id: 'inv-url', 'aria-label': T('copy.linkAria') })], actions: h('button', { class: 'btn primary', type: 'button', onclick: () => m.close() }, T('copy.ok')) });
      setTimeout(() => { const i = $('inv-url'); if (i) { i.focus(); i.select(); } }, 60);
    }
  }
  function renderRoomPanel() {
    const p = $('room-panel');
    const waitingRoom = isOnline() && G.room && inGame() && G.room.status !== 'playing' && $('result-layer').hidden;
    if (window.ServerOutage) window.ServerOutage.setScreen(waitingRoom ? 'room' : G.screen);
    if (!waitingRoom) { p.hidden = true; return; }
    const oldMore = p.querySelector('details.room-more'), moreOpen = !!(oldMore && oldMore.open);
    const room = G.room, you = room.you, host = you.host;
    const seats = room.seats.map((s, i) => s ?
      h('div', { class: 'seat taken' }, discIco(s.color), h('div', null, h('b', null, s.name, s.id === you.id ? h('span', { class: 'tag' }, T('room.tagYou')) : null, s.id === room.hostId ? h('span', { class: 'tag' }, T('room.tagHost')) : null),
        h('small', null, h('span', { class: 'dot' + (s.connected ? '' : ' off') }), s.connected ? T(s.ready ? 'room.ready' : 'room.notReady') : T('room.offline')),
        host && s.id !== you.id ? h('button', { class: 'btn small ghost', type: 'button', style: 'margin-left:8px', onclick: () => Net.send({ type: 'kick', target: s.id }) }, T('room.kick')) : null)) :
      h('div', { class: 'seat' }, h('span', { class: 'disc-ico', style: 'background:rgba(255,255,255,.07);box-shadow:none' }), h('div', null, h('b', null, T('room.seatEmpty')), h('small', null, T('room.seatWait')))));
    const me = room.seats.find(s => s && s.id === you.id);
    const actions = [];
    const full = room.seats.every(Boolean);
    if (you.role === 'player') actions.push(h('button', { class: 'btn primary', type: 'button', disabled: !full, onclick: () => Net.send({ type: 'ready', value: !(me && me.ready) }) }, T(me && me.ready ? 'room.cancelReady' : (full ? 'room.readyBtn' : 'room.waitOpp'))));
    else if (!full) actions.push(h('button', { class: 'btn primary', type: 'button', onclick: () => Net.send({ type: 'sit' }) }, T('room.sit')));
    if (host) actions.push(h('button', { class: 'btn', type: 'button', onclick: copyInvite }, h('span', { html: icon('link') }), T('room.copyInvite')));
    actions.push(h('button', { class: 'btn ghost', type: 'button', onclick: askLeaveRoom }, T('act.leaveRoom')));
    const inv = room.invite;
    const invText = !inv ? '' : inv.revoked ? T('room.inviteRevoked') : inv.expired ? T('room.inviteExpired') : T('room.inviteUntil', { t: new Date(inv.expiresAt).toLocaleTimeString(I18N.lang === 'en' ? 'en-US' : I18N.lang === 'zh-Hans' ? 'zh-CN' : 'zh-TW', { hour: '2-digit', minute: '2-digit' }) });
    const more = host ? h('details', { class: 'room-more' }, h('summary', null, T('room.more')),
      h('p', { class: 'spec-line' }, invText),
      h('div', { class: 'room-actions', style: 'margin:8px 0' },
        h('button', { class: 'btn small', type: 'button', onclick: () => Net.send({ type: 'invite_new' }) }, T('room.newLink')),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => Net.send({ type: 'invite_revoke' }) }, T('room.revoke'))),
      Segmented(T('lobby.limit'), limitOpts(), () => G.room.settings.limit, v => Net.send({ type: 'settings', limit: v })),
      Switch(T('lobby.private'), () => G.room.settings.isPrivate, v => Net.send({ type: 'settings', isPrivate: v }), T('room.privateHint2'))) : null;
    const specs = room.specs.length ? h('p', { class: 'spec-line' }, T('room.specs', { n: room.specs.length, names: room.specs.map(s => s.name).join(T('room.nameSep')) })) : null;
    p.replaceChildren(...[
      h('div', { class: 'room-head' }, h('span', { class: 'room-code', 'aria-label': T('room.codeAria', { c: room.id.split('').join(' ') }) }, room.id), h('span', { class: 'sub', style: 'margin:0;text-align:left' }, room.status === 'finished' ? T('room.finished') : T('room.waitStart') + (room.settings.limit ? T('lobby.perMove', { n: room.settings.limit }) : '') + (room.settings.isPrivate ? T('room.privateTag') : ''))),
      h('div', { class: 'seat-list' }, seats), h('div', { class: 'room-actions' }, actions), specs, more].filter(Boolean));
    const nm = p.querySelector('details.room-more'); if (nm && moreOpen) nm.open = true;
    p.hidden = false;
  }

  /* ---------- 聊天 ---------- */
  function addChat(m, silent) {
    const ul = $('chat-list');
    const li = h('li', { class: m.role === 'spectator' ? 'spec' : '' }, h('b', null, m.name + (m.role === 'spectator' ? T('chat.spec') : '')), m.text);
    ul.appendChild(li); while (ul.children.length > 80) ul.firstChild.remove();
    ul.scrollTop = ul.scrollHeight;
    if (!silent) { if (app.dataset.side !== 'open') { G.unread++; renderBadge(); } if (m.id !== (G.room && G.room.you.id)) Sound.play('chat'); }
  }
  function addSys(text) { const ul = $('chat-list'); ul.appendChild(h('li', { class: 'sys' }, text)); ul.scrollTop = ul.scrollHeight; }
  $('chat-form').addEventListener('submit', e => { e.preventDefault(); const i = $('chat-input'), t = i.value.trim(); if (!t) return; Net.send({ type: 'chat', text: t }); i.value = ''; });

  /* ---------- 網路事件 ---------- */
  Net.on('status', s => { if (s.status !== 'open') G.onlineCount = null; if (G.screen === 'lobby') { renderNetNote(); renderOnlineCount(); } if (G.mode === 'online' && s.status === 'retrying') toast(T('toast.reconnecting'), 'bad'); if (s.status === 'open' && G.screen === 'lobby') Net.send({ type: 'lobby' }); });
  /* ---------- 線上大廳聊天室（左下氣泡） ---------- */
  const LobbyChatUI = window.LobbyChat ? window.LobbyChat.create({
    game: 'reversi',
    watch: '#scr-lobby',
    getName: () => nick(),
    setName: n => { Store.set('nickname', n.slice(0, 12)); if (G.screen === 'lobby') renderLobby(); },
    join: name => Net.send({ type: 'lobbychat', op: 'join', name: name }),
    leave: () => Net.send({ type: 'lobbychat', op: 'leave' }),
    send: (text, name) => Net.send({ type: 'lobbychat', op: 'send', text: text, name: name }),
    joinRoom: code => Net.send({ type: 'join', roomId: code, want: 'player', name: nick() })
  }) : null;
  if (LobbyChatUI) {
    LobbyChatUI.setConnected(Net.status === 'open');
    Net.on('status', s => LobbyChatUI.setConnected(s.status === 'open'));
    Net.on('lobbychat', m => {
      if (m.op === 'history') LobbyChatUI.history(m.history, m.online);
      else if (m.op === 'msg') LobbyChatUI.add(m.msg);
      else if (m.op === 'online') LobbyChatUI.online(m.online);
      else if (m.op === 'error') LobbyChatUI.error(m.code);
    });
  }
  Net.on('lobby', m => { if (!G.room && canResume()) { resumeMark(null); if (G.screen === 'home') renderHome(); } G.lobby = m.rooms || []; G.onlineCount = Number.isInteger(m.online) && m.online >= 0 ? m.online : null; if (G.screen === 'lobby') { renderOnlineCount(); renderRoomList(); } });
  Net.on('room', m => onRoom(m.room));
  Net.on('moved', onMoved);
  Net.on('chat', m => addChat(m.msg));
  Net.on('toast', m => { const x = srvToast(m); if (!x) return; toast(x); if (isOnline()) addSys(x); });
  Net.on('left', () => { leaveOnlineQuiet(); G.mode = null; G.state = null; show('lobby'); });
  Net.on('closed', m => {
    const text = T(m.reason === 'kicked' ? 'closed.kicked' : 'closed.ended');
    leaveOnlineQuiet(); G.mode = null; G.state = null; hideResult(); show('lobby');
    const dlg = modal({ title: T('closed.title'), cls: 'small', alert: true, body: h('p', { class: 'modal-text' }, text), actions: h('button', { class: 'btn primary', type: 'button', onclick: () => dlg.close() }, T('closed.ok')) });
  });
  Net.on('error', m => {
    Sound.play('error'); G.waitingMove = false; scene.setGhost(-1);
    if (G.screen === 'lobby' && G.invite) { G.inviteError = srvError(m) || T('invite.failed'); renderLobby(); return; }
    toast(srvError(m) || T('toast.error'), 'bad'); if (inGame()) refreshMarks();
  });
  Net.on('dropped', () => { if (G.mode === 'online') toast(T('toast.dropped'), 'bad'); });

  /* ================= 設定 ================= */
  let settingsModal = null;
  function openSettings() {
    if (settingsModal && !settingsModal.closed) return;
    const rows = [];
    const sw = (label, key, hint) => { const r = Switch(label, () => Store.get(key), v => Store.set(key, v), hint); rows.push(r); return r; };
    const sl = (label, key) => { const r = Slider(label, () => Store.get(key), v => Store.set(key, v)); rows.push(r); return r; };
    const sg = (label, key, opts) => { const r = Segmented(label, opts, () => Store.get(key), v => Store.set(key, v)); rows.push(r); return r; };
    const body = h('div', null,
      h('div', { class: 'sec-title' }, T('set.sound')),
      sw(T('set.music'), 'musicOn'), sl(T('set.musicVol'), 'musicVol'), sw(T('set.sfx'), 'sfxOn'), sl(T('set.sfxVol'), 'sfxVol'), sw(T('set.vibrate'), 'vibrate', T('set.vibrateHint')),
      h('div', { class: 'sec-title' }, T('set.display')),
      h('div', { class: 'row' }, h('span', { class: 'row-label' }, T('set.quality'), h('small', null, T('set.qualityHint'))), sg(T('set.quality'), 'quality', [{ value: 'auto', label: T('common.auto') }, { value: 'high', label: T('set.qHigh') }, { value: 'mid', label: T('set.qMid') }, { value: 'low', label: T('set.qLow') }])),
      sw(T('set.reduce'), 'reduceMotion', T('set.reduceHint')), sw(T('set.assist'), 'colorAssist', T('set.assistHint')),
      sw(T('set.legal'), 'showLegal'), sw(T('set.last'), 'showLast'), sw(T('set.coords'), 'showCoords'),
      LobbyChatUI ? (() => { const r = Switch(LobbyChatUI.text('set'), () => LobbyChatUI.isEnabled(), v => LobbyChatUI.setEnabled(v), LobbyChatUI.text('setSub')); rows.push(r); return r; })() : null,
      h('div', { class: 'sec-title' }, T('set.controls')),
      h('div', { class: 'row' }, h('span', { class: 'row-label' }, T('set.confirm'), h('small', null, T('set.confirmHint'))), sg(T('set.confirm'), 'confirmMove', [{ value: 'auto', label: T('common.auto') }, { value: 'on', label: T('set.confirmOn') }, { value: 'off', label: T('set.confirmOff') }])),
      h('div', { class: 'row' }, h('span', { class: 'row-label' }, T('set.side'), h('small', null, T('set.sideHint'))), sg(T('set.side'), 'cameraSide', [{ value: 'auto', label: T('set.sideAuto') }, { value: 'fixed', label: T('set.sideFixed') }])));
    settingsModal = modal({
      title: T('set.title'), body: body, focus: '.sw',
      actions: [h('button', { class: 'btn ghost', type: 'button', onclick: () => { Store.reset(); if (LobbyChatUI) LobbyChatUI.setEnabled(true); rows.forEach(r => r.refresh && r.refresh()); toast(T('toast.reset')); } }, T('set.reset')), h('button', { class: 'btn primary', type: 'button', onclick: () => settingsModal.close() }, T('set.done'))]
    });
  }
  $('btn-settings').addEventListener('click', openSettings);

  function applySetting(k) {
    if (k === '*' || /^(musicOn|musicVol)$/.test(k)) Sound.setMusic(Store.get('musicOn'), Store.get('musicVol'));
    if (k === '*' || /^(sfxOn|sfxVol)$/.test(k)) Sound.setSfx(Store.get('sfxOn'), Store.get('sfxVol'));
    if (k === '*' || k === 'vibrate') Sound.setVibrate(Store.get('vibrate'));
    if (!scene) return;
    if (k === '*' || k === 'showCoords') scene.setCoords(Store.get('showCoords'));
    if (k === '*' || k === 'colorAssist') scene.setColorAssist(Store.get('colorAssist'));
    if (k === '*' || k === 'reduceMotion') { scene.setReduceMotion(Store.get('reduceMotion')); document.body.classList.toggle('reduce-motion', !!Store.get('reduceMotion')); }
    if (k === '*' || k === 'quality') scene.setQuality(resolveQuality());
    if (k === '*' || k === 'cameraSide') applyCameraSide(false);
    if (inGame() && (k === '*' || k === 'showLegal' || k === 'showLast')) refreshMarks();
  }
  Store.onChange(applySetting);

  /* ================= 怎麼玩 ================= */
  let howModal = null;
  function openHow() {
    const m = modal({
      title: T('how.title'), cls: 'how',
      body: h('div', { class: 'how' },
        h('h3', null, T('how.h1')), h('p', null, T('how.p1')),
        h('h3', null, T('how.h2')), h('p', null, T('how.p2')),
        h('p', null, T('how.p3')),
        h('h3', null, T('how.h3')), h('p', null, T('how.p4')),
        h('p', { class: 'muted' }, T('how.p5')),
        h('h3', null, T('how.h4')), h('p', null, T('how.p6')),
        h('h3', null, T('how.h5')), h('p', null, T('how.p7'))),
      actions: h('button', { class: 'btn primary', type: 'button', onclick: () => m.close() }, T('how.ok'))
    });
    howModal = m;
  }

  /* ================= 側欄／首頁按鈕 ================= */
  $('side-toggle').addEventListener('click', () => setSide(app.dataset.side !== 'open'));
  $('side-close').addEventListener('click', () => { setSide(false); $('side-toggle').focus(); });
  $('side-backdrop').addEventListener('click', () => setSide(false));
  $('btn-pause').addEventListener('click', openPause);
  $('btn-home').addEventListener('click', async () => {
    if (G.screen === 'game') { if (isLocal()) { askLeaveLocal(); } else { askLeaveRoom(); } return; }
    if (G.screen === 'lobby') { Net.close(); G.invite = null; }
    show('home');
  });

  /* 左上角「返回遊戲大廳」：只在首頁出現；網址 ?lobby= 優先，否則用與其他遊戲相同的大廳位置 */
  const lobbyHref = (window.LobbyLink && LobbyLink.url) || 'https://pjh-eric.github.io/game-lobby/';
  const setLobbyHref = () => { $('btn-lobby').href = I18N.withLang(lobbyHref); };
  setLobbyHref();

  /* ================= 啟動 ================= */
  function boot() {
    hydrateIcons(document);
    $('boot-text').textContent = T('boot.text');
    if (!initScene()) {
      $('boot').innerHTML = '';
      $('boot').append(h('div', { style: 'text-align:center;max-width:380px;padding:20px' }, h('h2', { style: 'font-family:var(--serif);color:var(--brass-hi);margin-bottom:10px' }, T('boot.failTitle')), h('p', { style: 'color:var(--muted);margin-bottom:16px' }, T('boot.failBody')), h('button', { class: 'btn primary', type: 'button', onclick: () => location.reload() }, T('boot.reload'))));
      return;
    }
    applySetting('*');
    document.body.classList.toggle('reduce-motion', !!Store.get('reduceMotion'));
    const params = new URLSearchParams(location.search);
    const room = (params.get('room') || '').toUpperCase(), token = params.get('invite');
    if (room && token && Net.enabled) { G.invite = { room: room, token: token }; show('lobby'); }
    else show('home');
    setTimeout(() => $('boot').classList.add('gone'), 250);
    setTimeout(() => { const b = $('boot'); if (b.classList.contains('gone')) b.hidden = true; }, 800);
    Latency.refresh();
  }
  boot();
  I18N.mountToggle({ after: $('btn-settings'), id: 'btn-lang' });

  /* ================= 多語系 ================= */
  I18N.onChange(() => {
    setLobbyHref(); refreshNames();
    if (G.selected >= 0 && G.state) showConfirmBar(R.flipsFor(G.state.board, G.selected, G.me).length);
    if (settingsModal && !settingsModal.closed) {
      const scroll = settingsModal.el.querySelector('.modal-body').scrollTop;
      settingsModal.close('language');
      openSettings();
      settingsModal.el.querySelector('.modal-body').scrollTop = scroll;
    }
    if (howModal && !howModal.closed) {
      const scroll = howModal.el.querySelector('.modal-body').scrollTop;
      howModal.close('language');
      openHow();
      howModal.el.querySelector('.modal-body').scrollTop = scroll;
    }
    if (G.screen === 'home') renderHome();
    else if (G.screen === 'setup') renderSetup();
    else if (G.screen === 'lobby') renderLobby();
    else if (inGame()) {
      renderScores(); renderHistory(); setStatus(); renderSideActions();
      $('chat-quick').replaceChildren(...phrases().map(p => h('button', { type: 'button', onclick: () => Net.send({ type: 'chat', text: p }) }, p)));
      if (isOnline()) renderRoomPanel();
      if (!$('result-layer').hidden && G.resInfo) showResult(G.resInfo, true);
    }
    Latency.refresh();
  });
})();
