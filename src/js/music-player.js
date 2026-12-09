// ===== 功能：音乐（音乐库 / 歌单 / 听歌记录 / TA 互动 / 悬浮播放小框） =====
// 仿星言简约版【星音陪伴】：本地音频上传、网易云链接添加、批量导入、
// 歌单、听歌记录、TA 按概率请求一起听歌、歌曲结束 TA 可能接动作、悬浮小框可拖动
(function () {
  // v3.9.x：音乐数据全局共享——所有桌面共用同一份音乐库/歌单/历史/收藏/设置，
  // 固定读写 default 桌面命名空间（xy-home-v2:default:music-*）。各桌面原先独立
  // 的音乐数据由 mergeDesksMusic() 一次性合并迁移到 default（合并后清除源桌面的
  // 库/歌单键，见该函数注释；已上传的本地音频文件 IDB 仍保留作备份）。
  // 本地音频文件 IDB 键固定用 default 前缀。
  const MUSIC_PREFIX = 'xy-home-v2:default';
  const store = window.storeFor('default');
  function toast(msg) {
    let t = document.getElementById('cc-toast');
    if (!t) { t = document.createElement('div'); t.id = 'cc-toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.className = 'cc-toast'; void t.offsetWidth; t.className = 'cc-toast show';
    // v3.10.x：不设内联 opacity——内联 style.opacity 优先级高于 CSS 规则，
    // 本模块 toast 设 '1' 后若被其他模块 toast 打断（clearTimeout 清掉本
    // 回调），其他模块的 timer 回调只移除 show class、不清内联，残留的
    // opacity:1 会让 #cc-toast 永久可见（用户反馈"黑色弹窗不消失"）。
    // 统一只操作 className，靠 CSS 动画 ccToastAutoHide + JS timer 双兜底。
    t.style.opacity = '';
    clearTimeout(t._timer);
    t._timer = setTimeout(() => { t.className = 'cc-toast'; }, 2000);
  }

  // ================= 数据 =================
  let library = [];          // {id,name,artist,url,source,duration,playlistId,addedAt}
  let playlists = [];        // {id,name,createdAt}
  let history = [];          // {id,trackId,trackName,triggerType,ts} —— TA 邀请听歌记录
  let myHistory = [];        // {id,trackId,trackName,ts} —— 我的听歌记录（自己点击播放）
  let hisSubTab = 'ta';      // 听歌记录二级子 tab：ta（TA 邀请）/ mine（我的）；默认 ta 与原 tab 语义一致
  // v3.14.x：梦角主动控制概率可调——taNextProb/taRandProb/taModeProb=歌曲播完时
  // 梦角接动作（切下一首/随机挑一首/换播放模式）的概率；taFavProb=我播放歌曲时
  // 联系人把歌收进「TA的收藏」的概率。默认值与原硬编码行为一致（15/10/5）。
  // 2026-10-30：taLyricMin/taLyricMax＝他每次从歌词里挑的连续句数范围（默认 1~4，范围 1~4）
  const DEF_SETTINGS = { floatEn: true, reqProb: 5, cooldownMs: 600000, widgetCoverMode: 'song', taNextProb: 15, taRandProb: 10, taModeProb: 5, taFavProb: 20, taReserveProb: 6, taPauseProb: 3, taPauseEn: true, taLyricProb: 35, taLyricMin: 1, taLyricMax: 4 };
  let settings = Object.assign({}, DEF_SETTINGS);
  // 概率取值兜底：非数字/越界时回退默认值并夹在 0~100
  function probOf(v, def) { const n = (typeof v === 'number' && !isNaN(v)) ? v : def; return Math.max(0, Math.min(100, n)); }
  let currentId = null;
  let lastPlayAttempt = null; // #1680：诊断单用它测「你正在听的那首」，而不是固定测试曲
  let mode = 'list';         // list / shuffle / single
  let audio = null;
  let progressTimer = null;
  let floatClosed = false;   // 悬浮小框手动收起
  let floatMin = false;      // 悬浮小框是否处于最小（最初版最小单行小框）状态
  let floatHideByWidget = false; // 桌面小组件触发播放时抑制悬浮小框自动唤出（小组件本身就是控制器，避免重复弹出）
  let taActive = false;      // TA 请求过一起听歌后置 true，歌曲结束 TA 可能接动作
  let cooldownAt = 0;        // TA 音乐请求冷却时间戳
  let reqData = null;        // 待确认的 TA 请求 {trackId}
  let curTab = 'lib';
  let playQueue = [];        // 播放队列：用户点「下一首播放」加入的歌曲 id 列表，播完当前手动/自动切歌时优先按序播放
  let localPlId = 'default'; // 本地上传的目标播放列表（歌单），单选歌曲时由弹窗决定
  let failMap = {};          // 连续播放失败计数（songId→次数），每次成功播放清零；用于区分临时/网络失败与真坏链
  // v3.29.x：本地音频内存缓存——uploadFiles 时把 Blob/dataURL 存这里，playTrack 本地
  // 分支优先同步查缓存，保留用户手势上下文（idbGet 异步会丢手势→play() 被 NotAllowedError
  // 拒→muted 解锁失败后 armAutoResume retry 用 m.url='' 必失败→本地歌播不出→TA 互动全失效）
  const localBlobCache = {};

  function loadArr(k) { try { const v = JSON.parse(store.get(k) || 'null'); return Array.isArray(v) ? v : []; } catch(e){ return []; } }
  function saveArr(k, a) { store.set(k, JSON.stringify(a)); }

  function partnerName() { return window.activeStore().get('lbl-partner') || '他'; }
  function findTrack(id) { return library.find(m => m.id === id) || null; }
  function fmtDur(sec) {
    if (isNaN(sec) || sec < 0) return '00:00';
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return (m < 10 ? '0' + m : '' + m) + ':' + (s < 10 ? '0' + s : '' + s);
  }
  function fmtDT(ts) {
    const d = new Date(ts);
    const p = (n) => (n < 10 ? '0' + n : '' + n);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  // v3.6.x：完整 HTML 转义（只转 < 可被 `&lt;…&gt;` 实体绕过注入）
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

  // ================= 歌词（自动拉取 + 手动兜底 / 歌词传情） =================
  // 自动来源：LRCLIB（公开歌词库，CORS 开放，支持中文歌）。拉不到时由用户粘贴 / 导入 .lrc。
  // 缓存：IndexedDB 单曲一键，正文很小；内存里同时留一份解析结果，避免每次进页重解析。
  const LYRIC_KEY_PREFIX = MUSIC_PREFIX + ':music-lyric:';
  const LYRIC_API = 'https://lrclib.net';
  let lyricStore = {};          // id -> { raw, source, at, parsed? }
  let lyricFetching = {};       // id -> true（同一首歌只允许一发在飞）
  let lyricFetchCbs = {};       // id -> [回调]
  let lyricToken = {};          // id -> 代际号：手动保存/清除/重拉时让在飞的旧请求作废
  let lyricState = { trackId: null, lines: [], synced: false, cur: -1, selSet: [], loading: false, source: '', empty: false, transient: false };
  let lyricFrom = 'phone';      // 歌词页返回目标：phone=桌面小框进入 / music=音乐页菜单进入
  let lyricUserScrollAt = 0;
  let lyricAutoScrollAt = 0;    // 程序滚动的保护窗：避免 smooth 滚动的 scroll 事件被当成用户手动翻动
  function lyricKey(id) { return LYRIC_KEY_PREFIX + id; }
  function lyricPageVisible() {
    const p = document.getElementById('page-music-lyric');
    return !!p && !p.hidden;
  }
  // LRC 解析：支持 [mm:ss.xx] / [mm:ss.xxx]，一行多时间戳；没有时间戳时按纯文本逐行展示。
  // 返回 { lines:[{t,text}], synced }；t=-1 表示无时间轴。
  function parseLyric(raw) {
    const text = String(raw == null ? '' : raw);
    const all = [];
    let synced = false;
    text.split(/\r?\n/).forEach(function (ln) {
      const stamps = [];
      const re = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
      let m;
      while ((m = re.exec(ln))) {
        const mm = parseInt(m[1], 10) || 0;
        const ss = parseInt(m[2], 10) || 0;
        let frac = 0;
        if (m[3]) {
          frac = parseInt(m[3], 10) || 0;
          if (m[3].length === 2) frac *= 10;
          else if (m[3].length === 1) frac *= 100;
        }
        stamps.push(mm * 60 + ss + frac / 1000);
      }
      const body = ln.replace(/\[[^\]]*\]/g, '').trim();
      if (!stamps.length) {
        if (body) all.push({ t: -1, text: body });
        return;
      }
      synced = true;
      if (!body) return;
      stamps.forEach(function (t) { all.push({ t: t, text: body }); });
    });
    if (synced) {
      const timed = all.filter(function (x) { return x.t >= 0; }).sort(function (a, b) { return a.t - b.t; });
      if (timed.length) return { lines: timed, synced: true };
    }
    const plain = text.split(/\r?\n/).map(function (s) {
      // 纯文本兜底时去掉 [ti:] / [ar:] / [by:] 这类元信息行内容
      return s.replace(/\[[a-zA-Z]+:[^\]]*\]/g, '').trim();
    }).filter(Boolean);
    return { lines: plain.map(function (s) { return { t: -1, text: s }; }), synced: false };
  }
  function lyricSet(id, raw, source) {
    if (lyricState.trackId !== id) return;
    const parsed = parseLyric(raw);
    lyricState.lines = parsed.lines;
    lyricState.synced = parsed.synced;
    lyricState.cur = -1;
    lyricState.selSet = [];
    lyricState.loading = false;
    lyricState.source = source || '';
    lyricState.empty = !parsed.lines.length;
    lyricState.transient = false;
    const bar = document.getElementById('lyric-select-bar');
    if (bar) bar.hidden = true;
  }
  function lyricFetchJson(url, cb) {
    let done = false;
    let ctrl = null;
    try { if (typeof AbortController !== 'undefined') ctrl = new AbortController(); } catch (e) {}
    const finish = function (data, meta) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cb(data, meta || null);
    };
    const timer = setTimeout(function () {
      try { if (ctrl) ctrl.abort(); } catch (e) {}
      finish(null, { transient: true, reason: 'timeout' });
    }, 9000);
    try {
      fetch(url, ctrl ? { signal: ctrl.signal } : undefined).then(function (r) {
        if (!r.ok) {
          // 404＝这首歌确实没有条目；5xx/429＝歌词库临时不可用，允许以后重试
          finish(null, { status: r.status, transient: r.status >= 500 || r.status === 429 });
          return null;
        }
        return r.json();
      }).then(function (j) {
        if (j === null) return;
        finish(j, null);
      }).catch(function () {
        finish(null, { transient: true, reason: 'network' });
      });
    } catch (e) {
      finish(null, { transient: true, reason: 'fetch' });
    }
  }
  function lyricPickResult(list, m) {
    if (!Array.isArray(list) || !list.length) return null;
    const name = String(m.name || '').toLowerCase();
    const artist = String(m.artist || '').toLowerCase();
    let best = null, bestScore = -1;
    list.forEach(function (it) {
      if (!it) return;
      const raw = it.syncedLyrics || it.plainLyrics || '';
      if (!raw) return;
      let score = it.syncedLyrics ? 6 : 0;
      if (String(it.trackName || '').toLowerCase() === name) score += 4;
      if (artist && String(it.artistName || '').toLowerCase().indexOf(artist) >= 0) score += 3;
      if (m.duration && it.duration) score += Math.max(0, 3 - Math.min(3, Math.abs(it.duration - m.duration) / 5));
      if (!best || score > bestScore) {
        best = { raw: raw, source: it.syncedLyrics ? 'lrclib-sync' : 'lrclib-plain' };
        bestScore = score;
      }
    });
    return best;
  }
  // 网易云官方歌词（走用户自建后端 /lyric）：漫游/歌单里的 neteaseId 曲目优先用它，
  // 覆盖率明显高于第三方歌词库；后端没配或失败时回落 LRCLIB。
  function fetchLyricFromNetease(m, cb) {
    if (!m || !m.neteaseId || !neaBase()) { cb(null, false); return; }
    neaFetch('/lyric?id=' + encodeURIComponent(String(m.neteaseId)), function (j, err) {
      if (err || !j) { cb(null, true); return; }
      const lrc = j && j.lrc && typeof j.lrc.lyric === 'string' ? j.lrc.lyric : '';
      // nolyric/uncollected＝网易明确说没有词；空壳（只有时间轴标签）也按没有处理
      if (!lrc || j.nolyric || j.uncollected || !lrc.replace(/\[[^\]]*\]/g, '').trim()) { cb(null, false); return; }
      cb({ raw: lrc, source: 'netease' }, false);
    }, 6000);
  }
  function fetchLyricFromApi(m, cb) {
    const name = String(m.name || '').trim();
    if (!name || /^网易云音乐-/.test(name)) { cb(null, false); return; }
    const artist = String(m.artist || '').trim();
    const dur = Math.round(Number(m.duration) || 0);
    const enc = function (s) { return encodeURIComponent(String(s || '')); };
    let transient = false;
    const done = function (hit) { cb(hit, hit ? false : transient); };
    const searchOnce = function (q, skipExtra) {
      lyricFetchJson(LYRIC_API + '/api/search?' + q, function (list, meta) {
        if (meta && meta.transient) transient = true;
        const hit = lyricPickResult(Array.isArray(list) ? list : [], m);
        if (hit) { done(hit); return; }
        if (skipExtra) { done(null); return; }
        // 歌手未知时再放宽成纯歌名关键词搜一次
        lyricFetchJson(LYRIC_API + '/api/search?q=' + enc(name), function (list2, meta2) {
          if (meta2 && meta2.transient) transient = true;
          done(lyricPickResult(Array.isArray(list2) ? list2 : [], m));
        });
      });
    };
    const queryArtist = artist ? ('track_name=' + enc(name) + '&artist_name=' + enc(artist)) : ('track_name=' + enc(name));
    if (artist && dur) {
      lyricFetchJson(LYRIC_API + '/api/get?artist_name=' + enc(artist) + '&track_name=' + enc(name) + '&duration=' + dur, function (res, meta) {
        if (meta && meta.transient) transient = true;
        if (res && (res.syncedLyrics || res.plainLyrics)) {
          cb({ raw: res.syncedLyrics || res.plainLyrics, source: res.syncedLyrics ? 'lrclib-sync' : 'lrclib-plain' }, false);
        } else {
          searchOnce(queryArtist, !artist);
        }
      });
    } else {
      searchOnce(queryArtist, !artist);
    }
  }
  function lyricNotify(id) {
    const cbs = lyricFetchCbs[id] || [];
    delete lyricFetchCbs[id];
    cbs.forEach(function (fn) { try { fn(); } catch (e) {} });
  }
  function lyricReadCache(id, cb) {
    if (!window.idbGet) { cb(null); return; }
    try {
      window.idbGet(lyricKey(id)).then(function (v) { cb(v || null); }).catch(function () { cb(null); });
    } catch (e) { cb(null); }
  }
  // 内存/IDB 有缓存就直接用；force=true 跳过缓存重新拉（歌词页「重新获取」）
  function ensureLyric(m, force, cb) {
    if (!m || !m.id) { if (cb) cb(); return; }
    const id = m.id;
    const hit = lyricStore[id];
    if (!force && hit) {
      if (lyricState.trackId === id && !lyricState.lines.length && !lyricState.empty) lyricSet(id, hit.raw || '', hit.source || '');
      if (cb) cb();
      return;
    }
    if (lyricFetching[id]) {
      (lyricFetchCbs[id] = lyricFetchCbs[id] || []).push(cb);
      return;
    }
    lyricFetching[id] = true;
    lyricFetchCbs[id] = cb ? [cb] : [];
    const myToken = (lyricToken[id] = (lyricToken[id] || 0) + 1);
    const finish = function (obj, transient) {
      if (lyricToken[id] !== myToken) return; // 期间手动保存/清除/重拉过，这一发作废
      lyricFetching[id] = false;
      if (obj && obj.raw) {
        lyricStore[id] = obj;
      } else if (transient) {
        // 网络超时/5xx/429 只是「这次没拿到」，不写死成「无歌词」——下次进歌词页/重播会重试
        delete lyricStore[id];
      } else {
        lyricStore[id] = { raw: '', source: 'none', at: Date.now() };
      }
      if (currentId === id) {
        lyricState.loading = false;
        if (obj && obj.raw) lyricSet(id, obj.raw, obj.source || '');
        else {
          lyricState.lines = [];
          lyricState.synced = false;
          lyricState.cur = -1;
          lyricState.selSet = [];
          lyricState.empty = !transient;
          lyricState.transient = !!transient;
          lyricState.source = transient ? 'transient' : 'none';
        }
      }
      if (currentId === id) renderWidgetLyric();
      lyricNotify(id);
    };
    const loadNetwork = function () {
      if (lyricToken[id] !== myToken) return;
      if (currentId === id) {
        lyricState.loading = true;
        if (lyricPageVisible()) renderLyricPage();
        else renderWidgetLyric();
      }
      const saveResult = function (res) {
        const obj = { raw: res.raw, source: res.source || 'lrclib', at: Date.now() };
        try { if (window.idbSet) window.idbSet(lyricKey(id), obj).catch(function () {}); } catch (e) {}
        finish(obj, false);
      };
      const runLrclib = function () {
        if (lyricToken[id] !== myToken) return;
        fetchLyricFromApi(m, function (res, transient) {
          if (res && res.raw) saveResult(res);
          else finish(null, !!transient);
        });
      };
      // 先走网易云后端官方歌词（漫游/歌单曲目覆盖最好），拿不到再回落 LRCLIB
      fetchLyricFromNetease(m, function (resN) {
        if (lyricToken[id] !== myToken) return;
        if (resN && resN.raw) saveResult(resN);
        else runLrclib();
      });
    };
    if (currentId === id && !lyricState.lines.length) {
      lyricState.loading = true;
      if (lyricPageVisible()) renderLyricPage();
      else renderWidgetLyric();
    }
    lyricReadCache(id, function (v) {
      if (lyricToken[id] !== myToken) return;
      if (!force && v && typeof v === 'object' && typeof v.raw === 'string' && v.raw) {
        lyricStore[id] = v;
        lyricFetching[id] = false;
        if (currentId === id) {
          lyricState.loading = false;
          lyricSet(id, v.raw, v.source || 'cache');
          renderWidgetLyric();
        }
        lyricNotify(id);
        return;
      }
      loadNetwork();
    });
  }
  // 当前歌曲/歌词状态切换：换歌清空旧状态，再异步接歌词
  function syncLyricTrack(m) {
    const id = m && m.id ? m.id : null;
    if (taLyricSession.trackId !== id) taLyricBegin(id); // 换歌/停止时取消上一首待发的歌词
    if (lyricState.trackId !== id) {
      lyricState = { trackId: id, lines: [], synced: false, cur: -1, selSet: [], loading: false, source: '', empty: false, transient: false };
      const bar = document.getElementById('lyric-select-bar');
      if (bar) bar.hidden = true;
      renderWidgetLyric();
      if (lyricPageVisible()) renderLyricPage();
    }
    if (!id) return;
    // 已有结果 / 正在加载就不再重复触发，避免每次播放条刷新都重建歌词页、冲掉用户选中的句子
    if (lyricState.lines.length || lyricState.empty || lyricState.loading) return;
    ensureLyric(m, false, function () {
      if (currentId !== id) return;
      renderWidgetLyric();
      if (lyricPageVisible()) renderLyricPage();
      taLyricMaybeSchedule(m);
    });
  }
  function lyricCalcCur() {
    if (!lyricState.synced || !lyricState.lines.length || !audio) return -1;
    const t = audio.currentTime + 0.12;
    let lo = 0, hi = lyricState.lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lyricState.lines[mid].t <= t) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }
  function lyricTick() {
    if (!lyricState.synced || !lyricState.lines.length || !lyricState.trackId || lyricState.trackId !== currentId) return;
    const cur = lyricCalcCur();
    if (cur === lyricState.cur) return;
    lyricState.cur = cur;
    if (lyricPageVisible()) lyricPaintCurrent(true);
    renderWidgetLyric();
  }
  function lyricPaintCurrent(scroll) {
    const list = document.getElementById('lyric-list');
    if (!list) return;
    const rows = list.querySelectorAll('.lyric-line');
    for (let i = 0; i < rows.length; i++) rows[i].classList.toggle('on', i === lyricState.cur);
    if (!scroll || lyricState.cur < 0 || !rows[lyricState.cur]) return;
    if (Date.now() - lyricUserScrollAt < 3500) return; // 用户刚手动翻过，先别抢滚动
    const box = document.getElementById('lyric-scroll');
    if (!box) return;
    const r = rows[lyricState.cur].getBoundingClientRect();
    const br = box.getBoundingClientRect();
    if (r.top < br.top + 48 || r.bottom > br.bottom - 48) {
      lyricAutoScrollAt = Date.now() + 1500;
      try { rows[lyricState.cur].scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { try { rows[lyricState.cur].scrollIntoView(); } catch (e2) {} }
    }
  }
  // 2026-10-30：我这边挑歌词改多选——lyricState.selSet 存选中的行下标（升序取用，
  // 发送时按歌词顺序合并多句；点行＝加选/取消，不再「一选就顶掉上一句」）。
  function lyricSelIndexes() {
    return (lyricState.selSet || []).filter(function (i) { return lyricState.lines[i]; }).sort(function (a, b) { return a - b; });
  }
  function lyricPaintSel() {
    const list = document.getElementById('lyric-list');
    const idxs = lyricSelIndexes();
    if (list) {
      const rows = list.querySelectorAll('.lyric-line');
      for (let i = 0; i < rows.length; i++) rows[i].classList.toggle('sel', idxs.indexOf(i) >= 0);
    }
    const bar = document.getElementById('lyric-select-bar');
    if (!bar) return;
    bar.hidden = !idxs.length;
    if (idxs.length) {
      const lineEl = document.getElementById('lyric-select-line');
      if (lineEl) {
        const texts = idxs.map(function (i) { return '「' + lyricState.lines[i].text + '」'; });
        lineEl.textContent = '已选 ' + idxs.length + ' 句：' + texts.slice(0, 2).join(' ') + (texts.length > 2 ? ' 等' : '');
      }
    }
  }
  function clearLyricSelection() {
    lyricState.selSet = [];
    lyricPaintSel();
  }
  function renderWidgetLyric() {
    const el = document.getElementById('mw-lyric');
    if (!el) return;
    const m = findTrack(currentId);
    if (!m || lyricState.trackId !== m.id) { el.hidden = true; el.textContent = ''; return; }
    if (!lyricState.lines.length && !lyricState.loading) { el.hidden = true; el.textContent = ''; return; }
    if (lyricState.synced && lyricState.cur < 0) lyricState.cur = lyricCalcCur();
    if (lyricState.loading && !lyricState.lines.length) {
      el.textContent = '正在找歌词…';
    } else if (lyricState.synced && lyricState.cur >= 0 && lyricState.lines[lyricState.cur]) {
      el.textContent = lyricState.lines[lyricState.cur].text;
    } else {
      el.textContent = '歌词';
    }
    el.hidden = false;
  }
  function renderLyricPage() {
    const m = findTrack(currentId);
    const title = document.getElementById('lyric-title');
    const sub = document.getElementById('lyric-sub');
    const cov = document.getElementById('lyric-cover');
    const list = document.getElementById('lyric-list');
    const empty = document.getElementById('lyric-empty');
    const emptyText = document.getElementById('lyric-empty-text');
    if (!list || !empty) return;
    if (title) title.textContent = m ? (m.name || '未知歌曲') : '未在播放';
    if (sub) sub.textContent = m ? (m.artist || '') : '';
    if (cov) {
      if (m && m.cover) {
        cov.textContent = '';
        cov.style.backgroundImage = 'url("' + m.cover.replace(/"/g, '%22') + '")';
      } else {
        cov.style.backgroundImage = '';
        cov.textContent = '♪';
      }
    }
    if (lyricState.loading && !lyricState.lines.length) {
      list.innerHTML = '<div class="lyric-loading">正在找这首歌的歌词…</div>';
      empty.hidden = true;
      return;
    }
    if (!lyricState.lines.length) {
      list.innerHTML = '';
      empty.hidden = false;
      if (emptyText) {
        emptyText.textContent = m
          ? (lyricState.transient ? '歌词服务暂时没响应，可以点「重新获取」再试，或粘贴 / 导入 .lrc' : '还没找到这首歌的歌词，可以粘贴或导入 .lrc 文件')
          : '先播放一首歌，再来这里看歌词';
      }
      return;
    }
    empty.hidden = true;
    if (lyricState.synced && lyricState.cur < 0) lyricState.cur = lyricCalcCur();
    let html = '';
    lyricState.lines.forEach(function (x, i) {
      const cls = 'lyric-line' + (i === lyricState.cur ? ' on' : '') + ((lyricState.selSet || []).indexOf(i) >= 0 ? ' sel' : '');
      html += '<div class="' + cls + '" data-li="' + i + '">' + esc(x.text) + '</div>';
    });
    list.innerHTML = html;
    lyricPaintCurrent(false);
  }
  function openLyricPage(from) {
    const m = findTrack(currentId);
    if (!m) { toast('先播放一首歌'); return; }
    lyricFrom = from === 'music' ? 'music' : 'phone';
    syncLyricTrack(m);
    const pg = document.getElementById('page-music-lyric');
    if (!pg) return;
    document.querySelectorAll('.page').forEach(function (p) { p.hidden = true; });
    pg.hidden = false;
    lyricUserScrollAt = 0;
    const box = document.getElementById('lyric-scroll');
    if (box) box.scrollTop = 0;
    renderLyricPage();
    setTimeout(function () { try { lyricPaintCurrent(true); } catch (e) {} }, 60);
  }
  function closeLyricPage() {
    const pg = document.getElementById('page-music-lyric');
    if (!pg || pg.hidden) return;
    document.querySelectorAll('.page').forEach(function (p) { p.hidden = true; });
    const target = document.getElementById(lyricFrom === 'music' ? 'page-music' : 'page-phone') || document.getElementById('page-phone');
    if (target) target.hidden = false;
  }
  function saveManualLyric(m, raw) {
    if (!m || !m.id) return false;
    const text = String(raw == null ? '' : raw).trim();
    if (!text) return false;
    const obj = { raw: text, source: 'manual', at: Date.now() };
    // 手动保存优先：让还在飞的自动拉取作废，避免它回来把手工歌词盖掉
    lyricToken[m.id] = (lyricToken[m.id] || 0) + 1;
    lyricFetching[m.id] = false;
    delete lyricFetchCbs[m.id];
    lyricStore[m.id] = obj;
    try { if (window.idbSet) window.idbSet(lyricKey(m.id), obj).catch(function () {}); } catch (e) {}
    if (lyricState.trackId === m.id) {
      lyricSet(m.id, text, 'manual');
      renderWidgetLyric();
      if (lyricPageVisible()) renderLyricPage();
      taLyricMaybeSchedule(m); // 刚补完词且正在播这首歌时，重新起一轮挑句判定
    }
    return true;
  }
  function clearLyric(m) {
    if (!m || !m.id) return;
    lyricToken[m.id] = (lyricToken[m.id] || 0) + 1;
    lyricFetching[m.id] = false;
    delete lyricFetchCbs[m.id];
    delete lyricStore[m.id];
    try { if (window.idbDelete) window.idbDelete(lyricKey(m.id)); } catch (e) {}
    if (lyricState.trackId === m.id) {
      lyricState.lines = [];
      lyricState.synced = false;
      lyricState.cur = -1;
      lyricState.selSet = [];
      lyricState.loading = false;
      lyricState.source = '';
      lyricState.empty = true;
      lyricState.transient = false;
      clearLyricSelection();
      renderWidgetLyric();
      if (lyricPageVisible()) renderLyricPage();
    }
  }
  function openLyricEditor(m) {
    if (!m || !window.openTCPanel) return;
    const cached = lyricStore[m.id];
    const raw = cached && cached.raw ? cached.raw : '';
    window.openTCPanel('导入歌词', '' +
      '<div class="sm-fld-hint">支持 LRC 时间轴，也支持纯文本逐行歌词。保存后只作用于《' + esc(m.name || '这首歌') + '》，并缓存在本机。</div>' +
      '<div class="sm-fld"><label>歌词内容</label><textarea class="tc-input" id="lyric-edit-text" rows="8" placeholder="[00:12.00]第一句歌词&#10;[00:16.00]第二句歌词">' + esc(raw) + '</textarea></div>' +
      '<div class="sm-fld"><button class="cc-tool" id="lyric-edit-pick" type="button">选择 .lrc / .txt 文件</button></div>' +
      '<div class="mail-actions">' +
        '<button class="cc-tool" id="lyric-edit-clear" type="button">清除歌词</button>' +
        '<button class="cc-tool" id="lyric-edit-cancel" type="button">取消</button>' +
        '<button class="cc-tool" id="lyric-edit-ok" type="button">保存</button>' +
      '</div>');
    const closePanel = function () { const mask = document.getElementById('tc-mask'); if (mask) mask.hidden = true; };
    const ta = document.getElementById('lyric-edit-text');
    const setText = function (txt) { if (ta) { try { ta.value = txt; } catch (e) {} } };
    // 本会话还没播放过这首歌时，词可能只躺在 IDB 里——打开编辑面板补读一次，别让用户以为歌词丢了
    if (!raw) {
      lyricReadCache(m.id, function (v) {
        if (!v || typeof v.raw !== 'string' || !v.raw) return;
        if (readCeInput('lyric-edit-text')) return; // 用户已经动过输入框
        setText(v.raw);
      });
    }
    // 本地 .lrc 常见 UTF-8 / GBK 两种编码：先按 UTF-8 读，出现替换符再按 GBK 读一次
    const readFileText = function (file, cb) {
      try {
        const fr = new FileReader();
        fr.onload = function () {
          const t = String(fr.result || '');
          if (t.indexOf('\uFFFD') < 0) { cb(t); return; }
          try {
            const fr2 = new FileReader();
            fr2.onload = function () { cb(String(fr2.result || '')); };
            fr2.onerror = function () { cb(t); };
            fr2.readAsText(file, 'gbk');
          } catch (e) { cb(t); }
        };
        fr.onerror = function () { cb(''); };
        fr.readAsText(file, 'utf-8');
      } catch (e) { cb(''); }
    };
    if (window.mochiFilePick) {
      try {
        window.mochiFilePick({
          id: 'lyric-edit-file', accept: '.lrc,.txt,text/plain', noClick: true,
          onFiles: function (files) {
            const f = files && files[0];
            if (!f) return;
            readFileText(f, function (txt) {
              if (!txt) { toast('没有读到歌词内容'); return; }
              setText(txt);
              toast('已读入 ' + f.name);
            });
          }
        });
      } catch (e) {}
    }
    const pickBtn = document.getElementById('lyric-edit-pick');
    if (pickBtn) {
      if (window.mochiFilePickLabel) window.mochiFilePickLabel(pickBtn, document.getElementById('lyric-edit-file'));
      pickBtn.addEventListener('click', function () {
        const input = document.getElementById('lyric-edit-file');
        const pick = function () { try { window.mochiFilePick({ id: 'lyric-edit-file', accept: '.lrc,.txt,text/plain', onFiles: function (files) {
          const f = files && files[0];
          if (!f) return;
          readFileText(f, function (txt) { if (txt) { setText(txt); toast('已读入 ' + f.name); } });
        } }); } catch (e) {} };
        if (input && window.mochiFilePickGuard) window.mochiFilePickGuard(input, pick);
        else pick();
      });
    }
    const ok = document.getElementById('lyric-edit-ok');
    if (ok) ok.addEventListener('click', function () {
      const val = readCeInput('lyric-edit-text');
      if (!val) { toast('请先粘贴歌词或选择文件'); return; }
      if (!saveManualLyric(m, val)) { toast('歌词保存失败'); return; }
      closePanel();
      toast('歌词已保存');
    });
    const cancel = document.getElementById('lyric-edit-cancel');
    if (cancel) cancel.addEventListener('click', closePanel);
    const clr = document.getElementById('lyric-edit-clear');
    if (clr) clr.addEventListener('click', function () {
      clearLyric(m);
      closePanel();
      toast('已清除这首歌的歌词');
    });
  }
  function sendLyricToChat() {
    const m = findTrack(currentId);
    // 2026-10-30：多选——按歌词顺序合并选中句（换行），聊天歌词卡支持多句换行渲染
    const line = lyricSelIndexes().map(function (i) { return lyricState.lines[i].text; }).join('\n');
    if (!m || !line) return;
    if (!window.chatAddLyricCard) { toast('聊天还没准备好，稍后再试'); return; }
    // 封面只带 http(s) 外链：自定义封面是 dataURL，直接内联进聊天记录会撑大主键
    const cover = m.cover && /^https?:\/\//i.test(m.cover) ? m.cover : '';
    const r = window.chatAddLyricCard({ line: line, song: m.name || '', artist: m.artist || '', cover: cover });
    if (!r) { toast('发送失败，请重试'); return; }
    toast('已发给 ' + partnerName());
    clearLyricSelection();
  }
  function sendLyricToFeed() {
    const m = findTrack(currentId);
    // 2026-10-30：多选——按歌词顺序合并选中句（换行）发到朋友圈
    const line = lyricSelIndexes().map(function (i) { return lyricState.lines[i].text; }).join('\n');
    if (!m || !line) return;
    if (!window.feedAddPost) { toast('朋友圈还没准备好，稍后再试'); return; }
    const song = String(m.name || '');
    const artist = String(m.artist || '');
    const content = '「' + line + '」' + '——《' + song + '》' + (artist ? ' ' + artist : '');
    // 封面只带 https 外链：自定义封面是 dataURL，直接进朋友圈主键会撑大存储
    const imgs = m.cover && /^https?:\/\//i.test(m.cover) ? [m.cover] : [];
    const id = window.feedAddPost(content, imgs);
    if (!id) { toast('发布失败，请重试'); return; }
    toast('已发到朋友圈');
    clearLyricSelection();
  }

  // ================= 他主动从正在听的歌里挑几句发来 =================
  // 口径（2026-10-27 用户确认）：按概率触发；每次随机挑连续 1~4 句；避开制作信息行；
  // 以左气泡歌词卡发进聊天，正常提醒；手动「发给 TA / 朋友圈」继续保留。
  // #1658（用户实报「愿与愁」把编曲/吉他/弦乐名单当成歌词发来）：LRC 的制作信息经常中英混排、
  // 还会被折行——实测原文是「编曲 MUSIC」/「ARRANGEMENT: 林俊杰 JJ LIN」/「/ 吴庆隆 Goh Kheng Long」/
  // 「吉他 GUITAR: 黄冠龙 ALEX.D」/「弦乐 STRINGS: 李琪弦乐团」/「和声编写 BACKGROUND」/
  // 「VOCAL ARRANGEMENT: Billy」/「Koh / 林俊杰 JJ LIN」。
  // 旧规则只认「中文角色 + 冒号」，这一整块都漏过去；新规则认中英角色、无冒号折行、续行与版权声明。
  const TA_LYRIC_CREDIT_RE = /^\s*(作词|作曲|编曲|制作人?|出品人?|监制|混音|录音|母带|和声|合声|吉他|贝斯|鼓|键盘|弦乐|词|曲|演唱|原唱|翻唱|人声|配唱|制作统筹|制作助理|企划|发行|录音师|混音师|母带师|OP|SP)\s*[:：]/i;
  const TA_LYRIC_CN_ROLE_RE = /(作词|作曲|编曲|制作人|出品人|监制|混音|录音|母带|和声编写|和声|合声|吉他|贝斯|鼓|键盘|弦乐|演唱|原唱|翻唱|人声|配唱|制作统筹|制作助理|企划|发行|录音师|混音师|母带师|词曲)/;
  const TA_LYRIC_EN_ROLE_RE = /\b(lyrics?|lyricist|composers?|composed by|arrangements?|arranger|producers?|produced by|executive producer|mixing|mix(?:ed)? by|recording|recorded by|mastering|mastered by|guitars?|bass|drums?|keyboards?|pianos?|strings?|vocals?|chorus|harmony|background vocals?|vocal arrangement|a&r)\b/i;
  function taLyricIsCredit(t) {
    const s = String(t == null ? '' : t).trim();
    if (!s) return true;
    if (/^[/／]/.test(s)) return true; // 折行后的续行（「/ 吴庆隆 Goh Kheng Long」）
    if (TA_LYRIC_CREDIT_RE.test(s)) return true;
    // 「中文角色 + 空白 + 英文标签」——没有冒号的折行形态（「编曲 MUSIC」「和声编写 BACKGROUND」）
    if (TA_LYRIC_CN_ROLE_RE.test(s) && /^[\u4e00-\u9fff]{2,6}[\s\u3000]+[A-Za-z]/.test(s)) return true;
    // 英文角色标签（可带前缀，如 BACKGROUND VOCAL ARRANGEMENT:）
    if (TA_LYRIC_EN_ROLE_RE.test(s) && /[:：]/.test(s)) return true;
    if (/^\s*(OP|SP)\s*[:：]/i.test(s)) return true;
    if (/未经许可|不得翻唱|版权|制作发行|录音制作者|©|℗/.test(s)) return true;
    return false;
  }
  let taLyricSession = { trackId: null, scheduled: false, fired: false, timer: null, retry: 0 };
  function taLyricBegin(id) {
    if (taLyricSession.timer) { try { clearTimeout(taLyricSession.timer); } catch (e) {} }
    taLyricSession = { trackId: id || null, scheduled: false, fired: false, timer: null, retry: 0 };
  }
  function taLyricPickLines() {
    const src = (lyricState.lines || []).map(function (x) { return String(x.text || '').trim(); });
    // #1658：顶部的制作信息是连续一块——整块跳过，连被折行的**纯人名续行**
    //（「Koh / 林俊杰 JJ LIN」这种不含角色关键字的行）也一起跳过；
    // 整首都是制作名单时 pool 为空＝这张卡干脆不发，绝不把名单当歌词。
    let from = 0, inTop = false;
    while (from < src.length) {
      const t = src[from];
      if (!t) { from++; continue; }
      const credit = taLyricIsCredit(t);
      const cont = inTop && /[/／]/.test(t) && !/[，。！？；]/.test(t);
      if (credit || cont) { inTop = true; from++; continue; }
      break;
    }
    const pool = [];
    for (let i = from; i < src.length; i++) {
      const t = src[i];
      if (!t) continue;
      if (taLyricIsCredit(t)) continue;
      if (!/[\u4e00-\u9fffA-Za-z0-9]/.test(t)) continue; // 纯标点/符号行不发
      pool.push(t);
    }
    if (pool.length < 1) return '';
    // 2026-10-30：句数范围改由音乐设置「每次挑几句」控制（默认 1~4）；
    // 配置越界/脏值时按 1~4 夹紧，最少大于最多时以最少为准。
    const minN = Math.max(1, Math.min(4, Number(settings.taLyricMin) || 1));
    const maxN = Math.max(minN, Math.min(4, Number(settings.taLyricMax) || 4));
    const n = Math.min(pool.length, minN + Math.floor(Math.random() * (maxN - minN + 1)));
    const start = Math.floor(Math.random() * (pool.length - n + 1));
    return pool.slice(start, start + n).join('\n');
  }
  function taLyricMaybeSchedule(m) {
    if (!m || !m.id || currentId !== m.id) return;
    if (taLyricSession.trackId !== m.id) taLyricBegin(m.id);
    const s = taLyricSession;
    if (s.scheduled || s.fired) return;
    if (lyricState.trackId !== m.id || !lyricState.lines.length) return; // 歌词未就绪，等加载回调
    s.scheduled = true;
    const prob = probOf(settings.taLyricProb, 35);
    if (!prob || Math.random() * 100 >= prob) return;
    const cur = audio ? (audio.currentTime || 0) : 0;
    const dur = (audio && isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (Number(m.duration) || 0);
    let delay;
    if (dur > 0) {
      const remain = dur - cur;
      if (remain < 18) { s.fired = true; return; } // 临近结尾不再发
      let target = dur * (0.2 + Math.random() * 0.5);
      delay = target - cur;
      if (delay < 6) delay = 6;
      if (delay > remain - 8) delay = Math.max(4, remain - 8);
      if (delay < 4) { s.fired = true; return; }
    } else {
      delay = 12 + Math.random() * 18;
    }
    s.timer = setTimeout(function () { taLyricFire(m.id); }, Math.round(delay * 1000));
  }
  function taLyricFire(id) {
    const s = taLyricSession;
    if (!s || s.trackId !== id || s.fired) return;
    if (currentId !== id) return;
    s.timer = null;
    // 暂停/缓冲期先等一等；连续 3 次仍不在播就不发（不打扰停下来的用户）
    if (!audio || audio.paused) {
      if (s.retry < 3) {
        s.retry++;
        s.timer = setTimeout(function () { taLyricFire(id); }, 8000);
      } else {
        s.fired = true;
      }
      return;
    }
    s.fired = true;
    if (!probOf(settings.taLyricProb, 35)) return; // 用户中途把概率调成 0，立即生效
    if (lyricState.trackId !== id || !lyricState.lines.length) return;
    const m = findTrack(id);
    if (!m) return;
    const line = taLyricPickLines();
    if (!line) return;
    if (!window.chatAddLyricCard) return;
    const cover = m.cover && /^https?:\/\//i.test(m.cover) ? m.cover : '';
    try {
      window.chatAddLyricCard({ side: 'in', line: line, song: m.name || '', artist: m.artist || '', cover: cover, nightAllow: true, rateAllow: true });
    } catch (e) {}
  }


  // ================= 自定义歌曲封面 =================
  // 封面存在时渲染圆形/圆角缩略图（背景图），否则渲染音符图标
  function songIcoHtml(m, icon) {
    if (m && m.cover) {
      return '<span class="sm-song-ico has-cov" style="background-image:url(\'' + esc(m.cover) + '\')"></span>';
    }
    return '<span class="sm-song-ico"><svg viewBox="0 0 24 24" fill="currentColor">' + (icon || '<path d="M8 5.5v13l11-6.5z"/>') + '</svg></span>';
  }
  // 封面图片压缩到最长边 512px JPEG（几十 KB，不撑爆存储）
  function compressCover(file, cb) {
    // FIX 2026-09-25 #1270：旧写法①拿不到 objectURL 时把整张原图 base64 直接回投给调用方（＝几 MB
    // 图片进歌单库，还会被写进 music-playlists 主键）；②解码没有像素预算（48MP 照片＝192MB 位图）。
    // 两条都交给统一解码闸，契约一字不变：成功给 dataURL，没导入成功给 ''（提示仍归调用方）。
    if (!window.mochiImgIngest) { cb(''); return; }
    window.mochiImgIngest(file, { maxSide: 512, quality: 0.82, mime: 'image/jpeg', opaque: true, tag: 'pl-cover' }).then((r) => {
      cb(r && r.st === 'ok' && r.data ? r.data : '');
    });
  }

  // ================= 存储 =================
  function saveLibrary() { saveArr('music-library', library); }
  // v3.10.x：批量补时长/封面时逐条 saveLibrary 是 O(n) 次全量序列化（大歌单卡顿），
  // 1.5s 内合并为一次；中途退出最多丢最后一批，下次打开对仍缺时长的歌会重新探测
  let _saveLibTimer = null;
  function saveLibrarySoon() {
    if (_saveLibTimer) return;
    _saveLibTimer = setTimeout(function () { _saveLibTimer = null; saveLibrary(); }, 1500);
  }
  function savePlaylists() { saveArr('music-playlists', playlists); }
  function saveHistory() { saveArr('music-history', history); }
  function saveMyHistory() { saveArr('music-my-history', myHistory); }
  function saveSettings() { store.set('music-global', JSON.stringify(settings)); }
  function loadAll() {
    library = loadArr('music-library');
    playlists = loadArr('music-playlists');
    history = loadArr('music-history');
    myHistory = loadArr('music-my-history');
    // v3.9.x：旧版本把"我自己点击听歌"也写进了 music-history（triggerType==='' 且非 mode/rejected），
    // 与 TA 邀请听歌记录混在一起。这里一次性迁移到 music-my-history 并从 music-history 删除，
    // 老用户的历史不丢且自动分开。迁移幂等：已迁移过的记录在 myHistory 里，music-history 里不再有。
    {
      let migrated = false;
      const mine = [];
      history = history.filter(h => {
        if (h && !h.mode && !h.rejected && !h.triggerType) {
          mine.push(h); migrated = true; return false;
        }
        return true;
      });
      if (mine.length) {
        const existIds = new Set(myHistory.map(h => h && h.id));
        mine.forEach(h => { if (!existIds.has(h.id)) { myHistory.push(h); existIds.add(h.id); } });
        if (myHistory.length > 500) myHistory = myHistory.slice(-500);
      }
      if (migrated) { saveHistory(); saveMyHistory(); }
    }
    try { settings = Object.assign({}, DEF_SETTINGS, JSON.parse(store.get('music-global') || '{}')); } catch(e) {}
    // 旧字段兼容：url 歌曲标记 source
    library.forEach(m => { if (!m.source) m.source = m.url ? 'url' : 'local'; });
    // 首次运行：内置默认歌单
    if (!playlists.length && !store.get('music-default-done')) {
      playlists.push({ id: 'spl_default', name: '默认歌单', createdAt: Date.now() });
      store.set('music-default-done', '1');
    }
    if (!playlists.some(p => p.id === 'spl_default')) {
      playlists.unshift({ id: 'spl_default', name: '默认歌单', createdAt: Date.now() });
    }
    // v3.9.x：不再自动放入内置示例歌曲（原「首次运行往默认歌单放 2 首种子歌」逻辑已移除）——
    // 音乐库由用户自行上传/导入，默认歌单不预置任何歌曲
    // v3.5.112：网易云外链已恢复可用（302 → 真实 CDN mp3，无需请求头）。
    // 旧版本曾把种子歌曲强制替换成本地 14 秒旋律并清空 url——检测这类旧数据，
    // 自动恢复网易云外链（source:'url'），让默认歌曲回到完整版；
    // 本地旋律仅在外链播放失败时兜底（见 setupHandlers / playTrack）。
    // v3.6.x：种子歌 url 直接用 meting API（api.injahow.cn/meting 302 → https CDN），
    // 不经 music.163.com/song/media/outer/url（302 → http CDN，HTTPS 页面下被
    // 混合内容拦截）。旧数据/备份恢复后自动规范成 meting URL，不管数据怎么来的
    // v3.7.x：加强自愈——
    // ① 检测所有 url 含 outer/url 旧格式的歌（不只种子歌），替换成 meting URL
    //    （旧版导入的歌也可能是 outer/url，HTTPS 下全被混合内容拦截）
    // ② 种子歌额外强制 source='url'，避免旧数据 source='local' 导致 playTrack
    //    走本地路径（IDB 无数据 → 兜底内置旋律，用户听不到原曲）
    library.forEach(m => {
      if (!m || !m.neteaseId) return;
      const seedId = String(m.neteaseId);
      const isSeed = (seedId === '2613048732' || seedId === '27538343');
      const target = neteaseMetingUrl(seedId);
      const hasOldOuterUrl = m.url && /music\.163\.com\/song\/media\/outer\/url/i.test(m.url);
      if (hasOldOuterUrl || (isSeed && (m.url !== target || m.source !== 'url'))) {
        m.url = target;
        m.source = 'url';
        saveLibrary();
        if (isSeed) { try { if (window.idbDelete) window.idbDelete(MUSIC_PREFIX + ':music-file:' + m.id); } catch (e) {} }
      }
    });
    // FIX 2026-09-22 #1036：存量自愈——所有非网易云的 http:// 直链升级为 https。
    // https 页面（GitHub Pages）下 http 音频被混合内容拦截＝「上传的歌曲会自己失效」
    // 的主因（诊断包实锤 q4.v2i.cc / c1.zhuanwenzi.com 的 http 直链全部加载失败）；
    // 导入侧已同口径收口，这里负责旧库/备份恢复后的存量清洗。
    {
      let httpsUpgraded = false;
      library.forEach(m => {
        if (!m || m.neteaseId || m.source !== 'url' || !m.url) return;
        if (/^http:\/\//i.test(m.url)) { m.url = m.url.replace(/^http:\/\//i, 'https://'); httpsUpgraded = true; }
      });
      if (httpsUpgraded) saveLibrary();
    }
    // v3.9.x：移除内置种子歌——旧版本自动放入的默认歌曲（id 以 sm_seed_ 开头）在
    // 升级后自动删除；原「种子歌自愈补回」逻辑同步移除，默认歌单不再自动补任何歌曲
    {
      const before = library.length;
      library = library.filter(m => !(m && m.id && m.id.indexOf('sm_seed_') === 0));
      if (library.length !== before) {
        saveLibrary();
        // 清理种子歌可能残留的本地音频文件（IDB）
        try {
          if (window.idbGetAllKeys) {
            window.idbGetAllKeys().then(keys => {
              keys.filter(k => k.indexOf(MUSIC_PREFIX + ':music-file:sm_seed_') === 0)
                .forEach(k => { if (window.idbDelete) window.idbDelete(k); });
            });
          }
        } catch (e) {}
      }
    }
    mergeDesksMusic();
  }

  // v3.9.x：多桌面音乐合并——把所有非 default 桌面的音乐库/歌单/历史合并到 default
  // 共享库（按 id 去重），本地音频文件从各桌面 IDB 拷贝到 default IDB（已存在则跳过）。
  // v3.14.x：一次性迁移——合并完成即置 music-merge-done 标记并清除源桌面 music-* 键。
  // 原实现「不删除原桌面数据、每次启动重复合并」导致用户在共享库里删除的歌曲，重启后
  // 又被旧桌面备份合并回来（用户反馈「音乐里能播放已删除的歌曲」）。现在首次合并后
  // 源键已清 + 标记挡住后续合并，即使旧备份导入把源桌面键恢复回来也不会再合并。
  function loadArrFrom(s, k) { try { const v = JSON.parse(s.get(k) || 'null'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  function mergeDesksMusic() {
    let contacts = [];
    try { contacts = window.getContacts() || []; } catch (e) {}
    const otherCids = contacts.map(c => c.id).filter(id => id && id !== 'default');
    if (store.get('music-merge-done')) return;
    if (!otherCids.length) { store.set('music-merge-done', '1'); return; }
    const libIds = new Set(library.map(m => m && m.id));
    const plIds = new Set(playlists.map(p => p && p.id));
    const histIds = new Set(history.map(h => h && h.id));
    const myHistIds = new Set(myHistory.map(h => h && h.id));
    let changed = false;
    let myChanged = false;
    otherCids.forEach(cid => {
      let s; try { s = window.storeFor(cid); } catch (e) { return; }
      loadArrFrom(s, 'music-library').forEach(m => {
        if (!m || !m.id || libIds.has(m.id)) return;
        library.push(m); libIds.add(m.id); changed = true;
      });
      loadArrFrom(s, 'music-playlists').forEach(p => {
        if (!p || !p.id || plIds.has(p.id)) return;
        playlists.push(p); plIds.add(p.id); changed = true;
      });
      loadArrFrom(s, 'music-history').forEach(h => {
        if (!h || !h.id || histIds.has(h.id)) return;
        history.push(h); histIds.add(h.id); changed = true;
      });
      loadArrFrom(s, 'music-my-history').forEach(h => {
        if (!h || !h.id || myHistIds.has(h.id)) return;
        myHistory.push(h); myHistIds.add(h.id); myChanged = true;
      });
    });
    if (changed) { saveLibrary(); savePlaylists(); saveHistory(); }
    if (myChanged) { saveMyHistory(); }
    // v3.14.x：源桌面键清理 + 一次性迁移标记——音乐全局共享后，各非 default 桌面的
    // music-* 键只是迁移前的陈旧副本。不清理的话，用户在共享库里删除的歌曲会在下次
    // 启动被旧副本重新合并回来（用户反馈「音乐里能播放已删除的歌曲」）。这里清掉源
    // 桌面 4 个键并置 music-merge-done，后续启动直接跳过合并；IDB 里已拷贝的本地
    // 音频文件保留作数据兜底，不影响。
    otherCids.forEach(cid => {
      let s; try { s = window.storeFor(cid); } catch (e) { return; }
      if (!s || typeof s.remove !== 'function') return;
      try { s.remove('music-library'); } catch (e) {}
      try { s.remove('music-playlists'); } catch (e) {}
      try { s.remove('music-history'); } catch (e) {}
      try { s.remove('music-my-history'); } catch (e) {}
    });
    store.set('music-merge-done', '1');
    // 拷贝本地音频文件 IDB（异步，不阻塞 UI）：各桌面 music-file:<id> → default music-file:<id>
    if (window.idbGet && window.idbSet && window.idbGetAllKeys) {
      const localIds = library.filter(m => m && (m.source === 'local' || (!m.url && m.source !== 'url'))).map(m => m.id);
      if (!localIds.length) return;
      window.idbGetAllKeys().then(keys => {
        const have = new Set(keys || []);
        otherCids.forEach(cid => {
          const srcPrefix = 'xy-home-v2:' + cid + ':music-file:';
          localIds.forEach(id => {
            const srcKey = srcPrefix + id;
            const dstKey = MUSIC_PREFIX + ':music-file:' + id;
            if (have.has(srcKey) && !have.has(dstKey)) {
              window.idbGet(srcKey).then(v => {
                if (v !== undefined && v !== null) window.idbSet(dstKey, v).catch(() => {});
              }).catch(() => {});
            }
          });
        });
      }).catch(() => {});
    }
  }


  // ================= 内置示例旋律：本地合成（无版权、不联网、永不失效） =================
  // 主路径用 Web Audio 离线渲染一小段钢琴音色旋律（22050Hz），编码为 WAV dataURL；
  // v3.6.x：任何失败路径（OfflineAudioContext 不可用/渲染失败/btoa 异常）都降级到
  //   genDemoWavJS 纯 JS 生成——保证默认歌单外链失败时兜底旋律一定可播，不再出现
  //   「已改用内置示例旋律」后仍提示「播放失败」。
  // 两段旋律（第一首小星星式上行，第二首欢快式）
  const DEMO_NOTES = [
    [523,523,587,587,659,659,587,523,523,587,587,659,659,587,659,698,784,784,698,698,659,659,587],
    [659,659,698,784,784,698,659,587,523,523,587,659,659,587,587,659,784,784,880,880,784,659,587]
  ];
  // 纯 JS 合成：正弦波 + 包络 → 16bit WAV dataURL（不依赖 WebAudio / btoa 大串分段安全）
  function genDemoWavJS(idx) {
    try {
      const sr = 8000, dur = 0.42;
      const notes = DEMO_NOTES[idx === 0 ? 0 : 1] || DEMO_NOTES[0];
      const total = sr * 14;
      const pcm = new Int16Array(total);
      let t = 0;
      notes.forEach((f) => {
        const nStart = Math.floor(t * sr);
        const nEnd = Math.min(Math.floor((t + dur) * sr), total);
        for (let i = nStart; i < nEnd; i++) {
          const tt = (i / sr) - t;
          // 20ms 起音 + 指数衰减包络
          const env = Math.min(1, tt / 0.02) * Math.pow(0.001, Math.max(0, tt - 0.02) / (dur - 0.02));
          pcm[i] = Math.max(-1, Math.min(1, Math.sin(2 * Math.PI * f * tt) * env * 0.5)) * 32767;
        }
        t += dur * 0.9;
      });
      const n = total;
      const wav = new DataView(new ArrayBuffer(44 + n * 2));
      const ws = (o, s) => { for (let i = 0; i < s.length; i++) wav.setUint8(o + i, s.charCodeAt(i)); };
      ws(0, 'RIFF'); wav.setUint32(4, 36 + n * 2, true); ws(8, 'WAVE');
      ws(12, 'fmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
      wav.setUint32(24, sr, true); wav.setUint32(28, sr * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
      ws(36, 'data'); wav.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) wav.setInt16(44 + i * 2, pcm[i], true);
      const bytes = new Uint8Array(wav.buffer);
      let bin = '';
      // 分块拼接：String.fromCharCode.apply 有参数上限，8KB 块安全
      for (let i = 0; i < bytes.length; i += 8192) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
      }
      return 'data:audio/wav;base64,' + btoa(bin);
    } catch (e) { return ''; }
  }
  function genDemoAudio(idx) {
    return new Promise((resolve) => {
      // v3.6.x：OfflineAudioContext 不可用 → 直接纯 JS 合成，兜底必播
      const fallback = () => { try { resolve(genDemoWavJS(idx) || ''); } catch (e) { resolve(''); } };
      try {
        const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        if (!AC) { fallback(); return; }
        const sr = 22050;
        const ctx = new AC(1, sr * 14, sr);
        const notes = DEMO_NOTES[idx === 0 ? 0 : 1] || DEMO_NOTES[0];
        let t = ctx.currentTime;
        const dur = 0.42;
        notes.forEach((f) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = f;
          g.gain.setValueAtTime(0, t);
          g.gain.linearRampToValueAtTime(0.5, t + 0.02);
          g.gain.exponentialRampToValueAtTime(0.001, t + dur);
          osc.connect(g);
          g.connect(ctx.destination);
          osc.start(t);
          osc.stop(t + dur + 0.05);
          t += dur * 0.9;
        });
        // v3.6.x：startRendering 兼容——老 WebKit/低端安卓内核返回 undefined（不返回
        // Promise），直接 .then 会抛错导致合成失败、种子歌"不能播放"；先设 oncomplete
        // 回调再调用（Promise 内核同样走 then），事件不会丢。渲染/btoa 任何异常都降级。
        let cbDone = false;
        const finishRender = (buf) => {
          if (cbDone) return; cbDone = true;
          try {
            const ch = buf.getChannelData(0);
            const n = ch.length;
            const wav = new DataView(new ArrayBuffer(44 + n * 2));
            const writeStr = (o, s) => { for (let i = 0; i < s.length; i++) wav.setUint8(o + i, s.charCodeAt(i)); };
            writeStr(0, 'RIFF'); wav.setUint32(4, 36 + n * 2, true); writeStr(8, 'WAVE');
            writeStr(12, 'fmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
            wav.setUint32(24, sr, true); wav.setUint32(28, sr * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
            writeStr(36, 'data'); wav.setUint32(40, n * 2, true);
            for (let i = 0; i < n; i++) wav.setInt16(44 + i * 2, Math.max(-1, Math.min(1, ch[i])) * 32767, true);
            const bytes = new Uint8Array(wav.buffer);
            let bin = '';
            for (let i = 0; i < bytes.length; i += 8192) {
              bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
            }
            resolve('data:audio/wav;base64,' + btoa(bin));
          } catch (e) { fallback(); }
        };
        try {
          const hasPromise = typeof ctx.startRendering === 'function' && ctx.startRendering.length === 0 && 'Promise' in window;
          if (hasPromise) {
            const rp = ctx.startRendering();
            if (rp && typeof rp.then === 'function') rp.then(finishRender).catch(fallback);
            else { ctx.oncomplete = (ev) => { try { finishRender(ev.renderedBuffer); } catch (e) { fallback(); } }; }
          } else {
            ctx.oncomplete = (ev) => { try { finishRender(ev.renderedBuffer); } catch (e) { fallback(); } };
            ctx.startRendering();
          }
        } catch (e) { fallback(); }
      } catch (e) { fallback(); }
    });
  }

  // ================= 网易云歌名/封面识别（多源兜底） =================
  // v3.5.117：内置已知歌曲（默认歌单这两首的元数据代理源已失效，命中直接返回，
  // 不再发起请求，避免控制台报错/加载失败）
  const KNOWN_NETEASE = {
    '27538343': { name: 'Baby', artist: 'EXO-K' },
    '2613048732': { name: 'Moonlit Dream', artist: 'DLSS / shell' }
  };
  // v3.6.x：解析网易云歌曲页面 HTML <title> 提取歌名/歌手
  // 页面标题格式："歌曲名 - 歌手名 - 单曲 - 网易云音乐" 或 "歌曲名 - 歌手名 - 网易云音乐"
  function parseNeteasePageTitle(html) {
    if (!html || typeof html !== 'string') return null;
    let m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (!m) return null;
    let title = m[1].trim().replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ');
    // v3.9.x：歌曲页 <meta property="music:duration" content="秒数"> 提取时长（零额外请求）
    let duration = 0;
    const dm = html.match(/property=["']music:duration["'][^>]*content=["'](\d+)["']/i) || html.match(/content=["'](\d+)["'][^>]*property=["']music:duration["']/i);
    if (dm) duration = parseInt(dm[1], 10) || 0;
    // 去掉末尾 " - 单曲 - 网易云音乐" 或 " - 网易云音乐"
    title = title.replace(/\s*[-－]\s*单曲\s*[-－]\s*网易云音乐\s*$/i, '');
    title = title.replace(/\s*[-－]\s*网易云音乐\s*$/i, '');
    // 剩余格式："歌曲名 - 歌手名"
    const parts = title.split(/\s*[-－]\s*/);
    if (parts.length >= 2) {
      return { name: parts[0].trim(), artist: parts.slice(1).join(' - ').trim(), pic: '', duration: duration };
    }
    if (parts.length === 1 && parts[0]) {
      return { name: parts[0].trim(), artist: '', pic: '', duration: duration };
    }
    return null;
  }
  function fetchNeteaseInfo(id, cb) {
    const known = KNOWN_NETEASE[String(id)];
    if (known) { cb({ name: known.name, artist: known.artist, pic: '' }); return; }
    // v3.6.x：原 type=netease 不是有效 meting 类型（返回空），网易云 API 需 Cookie
    // 返回 400——4 个 API 全失效。改用网易云歌曲页面 HTML <title> 解析歌名/歌手
    //（页面标题格式："歌曲名 - 歌手名 - 单曲 - 网易云音乐"），多 CORS 代理兜底
    const songPageUrl = 'https://music.163.com/song?id=' + id;
    const apis = [
      // #700：meting song 接口作首选——与播放/封面同源的 api.injahow.cn（CORS 开放、
      // 大陆可直连，2026-09-17 实测存活），返回 JSON [{name,artist,pic,...}]。此前的歌名
      // 识别全押在公共 CORS 代理抓歌曲页上，而 proxy.cors.sh 域名已失联、allorigins 超时
      // （荣耀X50i/Edge 诊断「网络失败」实证）→ 所有链接导入的歌名都停在「网易云音乐-数字」。
      { url: 'https://api.injahow.cn/meting/?server=netease&type=song&id=' + encodeURIComponent(String(id)), isText: true, parse(t) {
          let d; try { d = JSON.parse(t); } catch (e) { return null; }
          const s = d && d[0];
          return s && s.name ? { name: s.name, artist: s.artist || '', pic: s.pic || '' } : null; } },
      // v3.9.x：proxy.cors.sh（Cloudflare Workers，稳定可用）放首位；allorigins/corsproxy 兜底
      { url: 'https://proxy.cors.sh/' + songPageUrl, isText: true, parse(t) {
          return parseNeteasePageTitle(t); } },
      // 1-2：CORS 代理抓歌曲页面 HTML，解析 <title>
      { url: 'https://api.allorigins.win/raw?url=' + encodeURIComponent(songPageUrl), isText: true, parse(t) {
          return parseNeteasePageTitle(t); } },
      // v3.26.x：corsproxy.io 已整体 401（改为要求注册 API key，无 key 一律拒绝），
      // 留着只会刷「网络失败 401」日志（vivo Y35+Edge 诊断实证），移除。
      // 3：原网易云 API 直链（需 Cookie，多数返回 400，仅作兜底）
      { url: 'https://api.allorigins.win/raw?url=' + encodeURIComponent('https://music.163.com/api/song/detail/?ids=' + id), isText: true, parse(t) {
          let d; try { d = typeof t === 'string' ? JSON.parse(t) : t; } catch(e) { return null; }
          if (d && d.songs && d.songs[0]) {
            const s = d.songs[0];
            const artist = (s.artists || []).map(a => a.name).join('/');
            return { name: s.name, artist: artist, pic: (s.album && s.album.picUrl) || '', duration: s.dt ? Math.round(s.dt / 1000) : 0 };
          }
          return null; } }
    ];
    let idx = 0;
    function tryNext() {
      if (idx >= apis.length) { cb(null); return; }
      const api = apis[idx++];
      let controller;
      try { controller = new AbortController(); } catch(e) { controller = null; }
      const timer = setTimeout(() => { try { controller && controller.abort(); } catch(e){} }, 8000);
      fetch(api.url, controller ? { signal: controller.signal } : undefined)
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return api.isText ? r.text() : r.json(); })
        .then(data => {
          clearTimeout(timer);
          try {
            const res = api.parse(data);
            if (res && res.name) cb(res); else tryNext();
          } catch (e) { tryNext(); }
        })
        .catch(() => { clearTimeout(timer); tryNext(); });
    }
    tryNext();
  }
  // ================= 网易云歌曲封面拉取（meting type=song） =================
  // v3.9.x：链接添加/批量导入的网易云单曲不带封面（只有歌单导入才带 pic），而
  // fetchNeteaseInfo 的 pic 字段依赖失效的 CORS 代理拿不到。改用 meting type=song
  // 接口（与播放同源的 api.injahow.cn，大陆直连、无 CORS、移动端同样可用）返回的
  // pic 代理 URL（302 → https 图片 CDN），img 直接引用即可显示。
  // v3.26.x #216：封面 URL 归一——网易 CDN 直链去掉旧 param 统一 ?param=300y300
  //（300px 对列表图标/正在播放封面/小组件都够用，原图 1~2MB 太重）；仅网易域名收
  // https+param，其余域名原样返回（混合内容场景下 http 输入本来就走不到重定向）。
  // FIX 2026-09-10 #284：取消读流必须「拒绝安全」——r.body.cancel() 返回 Promise，
  // 流已被 abort 打断（超时 abort / 8s 计时器）时 cancel() 必然 reject，外层
  // try/catch 只拦同步异常拦不住 → 变成「BodyStreamBuffer was aborted」未处理
  // rejection 刷诊断错误环（vivo X200s+Edge150 实测 ×10/×11 突发，page-music
  // 最密；一加Ace3+Edge 同族）。此前 #216 只把 abort 挪到 setTimeout(0) 异步，
  // cancel() 的拒绝仍然裸奔——本 helper 给 cancel() 挂空 catch，三处调用点统一
  // 走这里。清理语义不变（该断照断），仅吞掉预期内的拒绝。
  function mochiSafeCancelBody(r) {
    try {
      var p = r && r.body && r.body.cancel && r.body.cancel();
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {}
  }

  function normNeteaseCoverUrl(u) {
    var s = String(u || '');
    if (!/^https?:\/\/([^/]+\.)?music\.126\.net\//i.test(s)) return s;
    return s.replace(/^http:\/\//i, 'https://').replace(/\?.*$/, '') + '?param=300y300';
  }
  // v3.26.x #216：把封面 URL（meting 图片代理或网易直链）解析成最终直链。
  // 代理 URL 是 302 → 网易 CDN，两跳都有 CORS（ACAO:* 实测），fetch 的 r.url 即
  // 最终直链；解析失败原样回退入参（宁用代理也不空着）。收到响应头即落地，
  // 异步 abort+cancel body（同 resolveNeteaseDirectUrl 口径，防 BodyStreamBuffer
  // was aborted 未处理 rejection 刷诊断错误环——一加Ace3+Edge 音乐页实测 3 条）。
  function resolveCoverDirect(url, cb) {
    var controller;
    try { controller = new AbortController(); } catch (e) { controller = null; }
    var timer = setTimeout(function () { try { controller && controller.abort(); } catch (e) {} }, 8000);
    fetch(url, controller ? { signal: controller.signal } : undefined)
      .then(function (r) {
        clearTimeout(timer);
        var finalUrl = (r.ok || r.redirected) ? (r.url || '') : '';
        setTimeout(function () {
          try { controller && controller.abort(); } catch (e) {}
          mochiSafeCancelBody(r); // #284：cancel() 拒绝安全（见函数头注释）
          cb(finalUrl ? normNeteaseCoverUrl(finalUrl) : String(url));
        }, 0);
      })
      .catch(function () { clearTimeout(timer); cb(String(url)); });
  }
  function fetchNeteaseCover(id, cb) {
    let controller;
    try { controller = new AbortController(); } catch (e) { controller = null; }
    const timer = setTimeout(() => { try { controller && controller.abort(); } catch (e) {} }, 8000);
    fetch('https://api.injahow.cn/meting/?type=song&id=' + encodeURIComponent(String(id)), controller ? { signal: controller.signal } : undefined)
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(txt => {
        clearTimeout(timer);
        try {
          const j = JSON.parse(txt);
          const pic = (j && j[0] && j[0].pic) || '';
          // v3.26.x #216：pic 是 meting 图片代理 URL（第三方单点，代理响应慢/挂时新旧
          // 封面一起丢——一加Ace3+Edge 实测）——解析成网易 CDN 直链再入库。
          if (pic) { resolveCoverDirect(String(pic), cb); return; }
        } catch (e) {}
        cb(null);
      })
      .catch(() => { clearTimeout(timer); fetchNeteaseCoverFallback(id, cb); });
  }
  // v3.26.x #216：meting 主源失败（超时/挂/被拦）的第二封面源——fetchNeteaseInfo
  // 的多代理链里 song/detail 接口带 album.picUrl（网易 CDN 直链）；拿不到才认输。
  function fetchNeteaseCoverFallback(id, cb) {
    fetchNeteaseInfo(id, function (info) {
      cb(info && info.pic ? normNeteaseCoverUrl(info.pic) : null);
    });
  }

  // ================= 网易云歌单导入 =================
  // v3.8.x：直接导入网易云歌单（粘贴歌单分享链接 / 链接添加里填歌单 ID）。
  // #263：改为「多源并发 + 取最长」（见 fetchNeteasePlaylist）——网易官方 playlist/detail
  // 的 tracks 对用户自建歌单只给首屏 10 首（trackIds/trackCount 才是全量），只读 tracks 的
  // meting 实例必然回 10 首，旧「第一个非空源即返回」= 全机型只能导入 10 首。
  // 识别歌单链接：music.163.com/playlist?id=xxx / y.music.163.com/m/playlist?id=xxx /
  // #/playlist?id=xxx / 移动端网页复制的 m/playlist#!?id=xxx
  function extractPlaylistId(line) {
    if (!line || typeof line !== 'string') return '';
    if (/\.mp3/i.test(line)) return '';
    // 分隔符类含 # ! &（m/playlist#!?id=xxx）；不含 = 故 playlist=123 仍不当歌单（与旧行为一致）
    const m = line.match(/playlist[\/?#&!\s]*(?:id=)?(\d+)/i);
    return m ? m[1] : '';
  }
  // v3.9.x：从任意输入中提取网易云歌曲数字 ID——纯数字、song?id=xxx、#/song?id=xxx
  //（hash 路由分享链接）、song/media/outer/url?id=xxx.mp3（官方外链）、/song/xxx 路径、
  // 分享文本混排（「分享…《歌名》https://music.163.com/song?id=xxx @QQ音乐」）都能识别；
  // 提取后统一转成 meting 播放直链（见 neteaseMetingUrl），用户不用手动抠数字。
  function extractNeteaseSongId(line) {
    if (!line || typeof line !== 'string') return '';
    const s = String(line).trim();
    if (/^\d+$/.test(s)) return s;
    let m = s.match(/[?&]id=(\d+)/);
    if (m) return m[1];
    m = s.match(/\/(?:song|playlist)\/(\d+)/i);
    if (m) return m[1];
    m = s.match(/\/(\d{5,})(?:\.mp3)?(?:\?|#|$)/);
    if (m) return m[1];
    return '';
  }
  // 网易云分享短链（163cn.tv/xxx）识别：#报障「导网易云免费音乐链接全部播放失败」——
  // 分享短链 URL 里根本没有歌曲数字 ID，数字藏在 302 重定向后的 music.163.com 页面里，
  // extractNeteaseSongId 认不出，整条被当普通直链入库 → audio.src 指向 HTML 跳转页
  // 而非音频 → 全部"播放失败"。这里只认网易云官方短链宿主（163cn.tv），用 CORS 代理
  // 跟随跳转取回最终页面，再正则抠出歌曲 ID。best-effort：任何一步失败都保持现有路径
  // 不变（短链原样入库、由播放兜底提示），绝不因解析失败而误删/误改已有可播链接。
  function isNetShortLink(line) {
    if (!line || typeof line !== 'string') return false;
    return /(?:^|[\s/])163cn\.tv\/[\w-]+/i.test(String(line).trim());
  }
  function resolveNetShortLink(ln, cb) {
    if (typeof cb !== 'function') return;
    const target = String(ln).trim().replace(/^http:\/\//i, 'https://');
    let called = false;
    const done = (id) => {
      if (called) return;
      called = true;
      clearTimeout(hardTimer);
      cb(id || '');
    };
    // 与 fetchV6Durations 同款 CORS 代理链（跟随 302 拿到最终页面 HTML）
    const prox = [
      { p: 'https://proxy.cors.sh/', enc: false },
      { p: 'https://api.allorigins.win/raw?url=', enc: true }
    ];
    let pending = prox.length;
    const hardTimer = setTimeout(done, 8000);
    prox.forEach((pr) => {
      let controller;
      try { controller = new AbortController(); } catch (e) { controller = null; }
      const timer = setTimeout(() => { try { controller && controller.abort(); } catch (e) {} }, 7000);
      fetch(pr.p + (pr.enc ? encodeURIComponent(target) : target), controller ? { signal: controller.signal } : undefined)
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
        .then(txt => {
          clearTimeout(timer);
          // 最终页面里找网易云歌曲页/ID：?id=12345、#/song?id=12345、/song/12345、og:url
          let m = String(txt || '').match(/music\.163\.com[^"'<>]*?\/song[^"'<>]*?(?:id=)?(\d{5,})/i);
          if (!m) m = String(txt || '').match(/(?:song[\/?#]+id=|song\/)[^"'<>]{0,40}?(\d{5,})/i);
          if (m && m[1]) { done(m[1]); }
          else if (--pending <= 0) { done(''); }
        })
        .catch(() => { clearTimeout(timer); if (--pending <= 0) { done(''); } });
    });
  }
  // 网易云 meting 播放直链固定走 injahow（neteaseMetingUrl），封面同理归一到 injahow
  // 图片代理：#216 的 COVER_PROXY_RE 迁移链只认这个域名，会把代理 URL 解析成网易 CDN
  // 直链入库。各列表实例（qijieya/i-meto）自带的 pic 代理 URL 不改写就成了新的第三方
  // 单点——该实例哪天挂了这批封面一起丢（#254 同族教训）。
  function canonicalMetingPicUrl(pic) {
    const s = String(pic || '');
    if (!s) return '';
    const idm = /[?&]type=pic\b/i.test(s) && s.match(/[?&]id=(\d+)/);
    if (idm) return 'https://api.injahow.cn/meting/?server=netease&type=pic&id=' + idm[1];
    return s.replace(/^http:\/\//i, 'https://');
  }
  // meting 系源统一解析：各实例返回同一份 JSON 数组（字段 name/artist 或 title/author，
  // url 内含 type=url&id=<网易云ID>）。{"error":"unknown playlist id"} 等非数组回 null。
  function parseMetingPlaylist(txt) {
    let j; try { j = JSON.parse(txt); } catch (e) { return null; }
    if (!Array.isArray(j) || !j.length) return null;
    const list = [];
    j.forEach(t => {
      if (!t) return;
      const mid = String(t.url || '').match(/type=url&id=(\d+)/);
      const url = mid ? neteaseMetingUrl(mid[1]) : (t.url || '');
      if (!url) return;
      list.push({
        neteaseId: mid ? mid[1] : '',
        name: t.name || t.title || '',
        artist: t.artist || t.author || '',
        cover: canonicalMetingPicUrl(t.pic),
        url: url,
        duration: 0
      });
    });
    return list.length ? { list: list } : null;
  }
  // 网易官方 v6 详情解析：tracks 带 fee/时长（VIP 前置过滤与时长一次到位），
  // trackCount 是全量曲目数——tracks 被截断时据此如实报告缺口。
  function parseOfficialPlaylist(txt) {
    let j; try { j = JSON.parse(txt); } catch (e) { return null; }
    const pl = j && j.playlist;
    if (!pl || !Array.isArray(pl.tracks) || !pl.tracks.length) return null;
    const list = [];
    pl.tracks.forEach(s => {
      if (!s || !s.id) return;
      list.push({
        neteaseId: String(s.id),
        name: s.name || '',
        artist: ((s.ar || []).map(a => a.name).filter(Boolean).join('/')),
        cover: String((s.al && s.al.picUrl) || '').replace(/^http:\/\//i, 'https://'),
        url: neteaseMetingUrl(s.id),
        duration: s.dt ? Math.round(s.dt / 1000) : 0,
        fee: s.fee
      });
    });
    return list.length ? { list: list, total: parseInt(pl.trackCount, 10) || 0 } : null;
  }
  // 歌单曲目数 = 10 是网易 detail 的 tracks 首屏截断特征（同请求的 trackCount 常远大于 10），
  // 见到它就说明这一路很可能只拿到了首屏，不能当完整歌单收口。
  var NETEASE_TRACKS_TRUNC = 10;
  function fetchNeteasePlaylist(id, cb) {
    const apiUrl = 'https://music.163.com/api/v6/playlist/detail?id=' + encodeURIComponent(String(id)) + '&n=1000&s=8';
    const pid = encodeURIComponent(String(id));
    const sources = [
      // #263：按 trackIds 批量补歌曲详情的 meting 实例——用户自建歌单也给全量。
      // 实测 2026-09-10 同一张歌单 18366934337（共 62 首）：本源 62 / injahow 10；
      // 官方榜 3778678 两源各 200。CORS 头 ACAO:*，iOS Safari/安卓/桌面同通道
      { url: 'https://api.qijieya.cn/meting/?server=netease&type=playlist&id=' + pid, parse: parseMetingPlaylist },
      // 与播放同源的 meting 主实例（官方榜单全量；用户自建歌单只有 detail 首屏 10 首）
      { url: 'https://api.injahow.cn/meting/?type=playlist&id=' + pid, parse: parseMetingPlaylist },
      // #709：原第三路 meting 镜像 api.i-meto.com 已死（2026-09-17 实测整体 401，与
      // corsproxy.io 401 同族），留着只会给每次歌单导入刷一条「网络失败」日志，移除。
      // 兜底：网易官方 v6 详情（tracks 带 fee/时长，trackCount 是全量曲目数，供缺口如实
      // 提示）。公共代理是持续死亡的消耗品（#254：cors.sh 域名注销、allorigins 522、
      // corsproxy.io 401），排在 meting 之后＝同源数时不抢 meting 那条既有链路，只有给出
      // 更长列表（代理活着且 tracks 没被截断）时才胜出，顺带自动用上导入时 VIP 前置过滤
      { url: 'https://proxy.cors.sh/' + apiUrl, parse: parseOfficialPlaylist },
      { url: 'https://api.allorigins.win/raw?url=' + encodeURIComponent(apiUrl), parse: parseOfficialPlaylist }
    ];
    const results = [];
    let pending = sources.length, knownTotal = 0, settled = false, graceTimer = 0, hardTimer = 0;
    function bestList() {
      let best = null;
      results.forEach(r => {
        if (!best || r.list.length > best.list.length ||
          (r.list.length === best.list.length && r.pri < best.pri)) best = r;
      });
      return best && best.list;
    }
    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer); clearTimeout(graceTimer);
      const best = bestList();
      cb(best && best.length ? best : null, knownTotal);
    }
    hardTimer = setTimeout(finish, 8000);
    sources.forEach((src, pri) => {
      let controller;
      try { controller = new AbortController(); } catch (e) { controller = null; }
      const timer = setTimeout(() => { try { controller && controller.abort(); } catch (e) {} }, 7000);
      let called = false;
      // 每路源落定一次（成功/失败/超时都算），全部落定即收口
      const done = () => { if (called) return; called = true; clearTimeout(timer); if (--pending <= 0) finish(); };
      fetch(src.url, controller ? { signal: controller.signal } : undefined)
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
        .then(txt => {
          let res = null;
          try { res = src.parse(txt); } catch (e) { res = null; }
          if (res && res.list && res.list.length) {
            res.pri = pri;
            results.push(res);
            if (res.total) knownTotal = Math.max(knownTotal, res.total);
            const n = bestList().length;
            if (knownTotal && n >= knownTotal) { done(); finish(); return; }
            if (n !== NETEASE_TRACKS_TRUNC && !graceTimer) graceTimer = setTimeout(finish, 1500);
          }
          done();
        })
        .catch(() => { done(); });
    });
  }
  // 导入单个歌单：去重（网易云 ID 已存在则跳过），只入内存，由调用方统一 saveLibrary
  // v3.10.x：VIP/付费歌曲前置过滤——数据源自带 fee 时（官方 v6 源）直接不入库；
  // meting 源不带 fee，由 enrichImportedDurations 拿到 v6 详情后再移除本批 VIP
  function importNeteasePlaylist(id, done, targetPl) {
    fetchNeteasePlaylist(id, function (tracks, totalKnown) {
      if (!tracks || !tracks.length) { done({ ok: false }); return; }
      let added = 0, skipped = 0, vip = 0;
      const now = Date.now();
      const addedIds = [];
      const plId = targetPl || 'default';
      tracks.forEach((t, i) => {
        if (t.neteaseId && library.some(m => m.neteaseId === t.neteaseId)) { skipped++; return; }
        // v3.33.x：开了「保留会员歌曲」开关就不剔除（播放改由用户自己后端取直链）；
        // 关着＝旧行为（VIP 专属/需购买专辑，网页外链播不了，直接不入库）
        if (!neaKeepVip() && (t.fee === 1 || t.fee === 4)) { vip++; return; }
        const nid = 'sm_pl_' + now + '_' + i + '_' + Math.random().toString(36).substr(2, 4);
        library.push({ id: nid, neteaseId: t.neteaseId, name: t.name || '网易云音乐-' + (t.neteaseId || i), artist: t.artist || '', cover: t.cover || '', url: t.url, source: 'url', duration: t.duration || 0, playlistId: plId, addedAt: now });
        addedIds.push(nid);
        added++;
      });
      // 上游标明的全量数与实取数之差 = 数据源截断造成的缺口（重导同一链接可补齐：去重只跳已有）
      const miss = Math.max(0, (totalKnown || 0) - tracks.length);
      done({ ok: true, added: added, skipped: skipped, vip: vip, miss: miss });
      // v3.9.x：导入后一次性补时长（meting 不带 duration）——v6 全量快路径 + 音频探测兜底
      // v3.10.x：同一趟 v6 详情顺带识别 VIP 并移除本批 VIP 曲目
      if (addedIds.length) enrichImportedDurations(id, addedIds);
    });
  }

  // ================= 网易云账号登录 + 私有歌单导入 =================
  // v3.30.x：扫码登录网易云账号，导入自己的私有歌单与「我喜欢的音乐」。
  // 登录/Cookie/私有歌单无法纯前端直连（CORS + Cookie 管理），需用户自行部署
  // NeteaseCloudMusicApi（开源，Vercel 一键部署，免费）作为后端代理。
  // 后端地址、Cookie、用户信息全局存储（xy-home-v2 命名空间），换联系人桌面不变。
  // 播放地址复用 neteaseMetingUrl（与现有公开歌单导入同口径），免费歌曲可播；
  // VIP/付费歌曲（fee=1/4）自动跳过（网页外链无法播放，与现有逻辑一致）。
  const NEA = {
    gStore: window.xyStore ? window.xyStore('xy-home-v2') : null,
    keyBase: 'netease-api-base',
    keyCookie: 'netease-cookie',
    keyUser: 'netease-user',
    // v3.33.x：保留会员/付费歌曲开关（见 neaKeepVip 注释）
    keyKeepVip: 'netease-keep-vip',
    // #1662：上报给后端的「我的公网 IP」（realIP/X-Real-IP），缓存 12 小时
    keyRealIp: 'netease-real-ip',
  };
  function neaBase() { return (NEA.gStore ? NEA.gStore.get(NEA.keyBase) : '') || ''; }
  function neaSetBase(v) { if (NEA.gStore) NEA.gStore.set(NEA.keyBase, v); }
  function neaCookie() { return (NEA.gStore ? NEA.gStore.get(NEA.keyCookie) : '') || ''; }
  function neaSetCookie(v) { if (NEA.gStore) { if (v) NEA.gStore.set(NEA.keyCookie, v); else NEA.gStore.remove(NEA.keyCookie); } }
  function neaUser() {
    if (!NEA.gStore) return null;
    try { const v = JSON.parse(NEA.gStore.get(NEA.keyUser) || 'null'); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
  }
  function neaSetUser(v) { if (NEA.gStore) { if (v) NEA.gStore.set(NEA.keyUser, JSON.stringify(v)); else NEA.gStore.remove(NEA.keyUser); } }
  // v3.33.x「保留会员/付费歌曲」开关（全局根键，已进 contacts.js EXCLUDE）。语义：
  //   '1'＝保留——导入歌单/漫游不再自动剔除会员歌，且播放改走用户自己部署的 NeteaseCloudMusicApi
  //        后端 /song/url 取直链（带他的 cookie，他自己的 VIP 才生效）；
  //   其它（'0'/未设）＝旧行为：会员歌一律自动移除（公开 meting 用不到用户 cookie，VIP 必播不了）。
  //   默认关＝老用户与本仓库既有回归脚本行为逐字节不变。
  function neaKeepVip() { return !!(NEA.gStore && NEA.gStore.get(NEA.keyKeepVip) === '1'); }
  function neaSetKeepVip(on) { if (NEA.gStore) NEA.gStore.set(NEA.keyKeepVip, on ? '1' : '0'); }
  // 是否已配置后端且已登录（后端取直链、后端探测都得同时满足）
  function neaReady() { return !!(neaBase() && neaCookie()); }
  // #1662（用户问「有没有伪装好 Referer/User-Agent」）：请求头本身库已带真实 UA + Referer，
  // 真正让网易判风险的是**出口 IP**。新版后端加了 /client-ip，把「用户自己的公网 IP」回传给 App，
  // App 再作为 realIP（X-Real-IP）带上——网易对真实用户 IP 比机房 IP 宽松得多。
  // 老后端没有 /client-ip 时静默失败，继续用后端默认 realIP，不影响播放。
  function neaRealIp() {
    if (!NEA.gStore) return '';
    try {
      const o = JSON.parse(NEA.gStore.get(NEA.keyRealIp) || 'null');
      if (o && typeof o.ip === 'string' && o.ip && Date.now() - (Number(o.ts) || 0) < 12 * 3600 * 1000) return o.ip;
    } catch (e) {}
    return '';
  }
  let neaRealIpBusy = false;
  function neaEnsureRealIp() {
    if (!neaBase() || neaRealIp() || neaRealIpBusy) return;
    neaRealIpBusy = true;
    let done = false;
    const finish = (ip) => {
      if (done) return;
      done = true; neaRealIpBusy = false;
      if (ip && NEA.gStore) { try { NEA.gStore.set(NEA.keyRealIp, JSON.stringify({ ip: ip, ts: Date.now() })); } catch (e) {} }
    };
    let ctrl = null;
    try { ctrl = new AbortController(); } catch (e) {}
    const timer = setTimeout(() => { try { ctrl && ctrl.abort(); } catch (e) {} finish(''); }, 5000);
    // 带随机参数绕开后端 2 分钟 apicache（否则第一个人的 IP 会被缓存给所有人）
    const url = neaBase() + '/client-ip?t=' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    fetch(url, ctrl ? { signal: ctrl.signal } : undefined)
      .then(r => r.json())
      .then(j => {
        clearTimeout(timer);
        const ip = j && typeof j.ip === 'string' ? j.ip.trim().replace(/^::ffff:/, '') : '';
        finish(/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || /^[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}$/i.test(ip) ? ip : '');
      })
      .catch(() => { clearTimeout(timer); finish(''); });
  }
  // 经用户自己的后端取播放直链：NeteaseCloudMusicApi 的 /song/url/v1 带 cookie，
  // 会员歌返回可播 url；取不到（未登录/该曲真失效/后端不通）一律回调 null，由调用方回落旧链路
  // FIX 2026-10-21：返回完整诊断对象 {url, code, reason} 供调用方给用户真实错误提示
  // #1657（用户实报「会员歌曲只播 30 秒就切了」）：两个真因一起收口——
  //   ① NetEase 对「帐号没权限」的曲目不是不给 url，而是给一条 **30 秒试听流**（data[0].freeTrialInfo
  //      非空）。旧实现只看 url 非空就当成完整直链，于是播半首就 ended→自动下一首。
  //   ② 不同会员档位能拿的音质不同：极高（exhigh）对部分帐号会被判无权限只给试听，
  //      降一档（higher/standard）反而给完整直链。所以按 exhigh → higher → standard 逐级试。
  // 只有「url 非空且没有 freeTrialInfo」才算拿到完整直链；否则回报 trial:true 交给调用方跳过。
  // #1670：v1 接口被网易整档 -460 时，旧接口 /song/url 往往还能给完整 320k 直链。
  // 命中一次 -460 就 5 分钟内直接走旧接口，不再在同档重试/逐级降档里耗时间。
  let neaV1BlockedUntil = (function () {
    // #1681：风控记忆落库——一次 -460 后 6 小时内所有歌直接走已验证可用的旧接口，
    // 不再每首先撞一遍 v1（用户要的是「会员歌绝对能播」，不是每首等几秒风控）。
    try { return Number(window.xyStore('xy-home-v2').get('nea-v1-blocked-until')) || 0; } catch (e) { return 0; }
  })();
  // #1682：第三方多源解析兜底——后端只给试听/风控时，用 GD Studio 的公开解析
  // 拿同曲的完整直链（source=netease + 网易 ID）。实测 4 Walls 能出 320k 完整流。
  // #1684：国内网络直连 GD 可能被卡，依次再走两个 CORS 代理（代理在境外取数、手机只连代理）。
  function gdFetchSongUrl(id, cb) {
    const api = 'https://music-api.gdstudio.xyz/api.php?types=url&source=netease&id=' + encodeURIComponent(String(id)) + '&br=320';
    const urls = [
      api,
      'https://api.allorigins.win/raw?url=' + encodeURIComponent(api),
      'https://corsproxy.io/?' + encodeURIComponent(api)
    ];
    let i = 0;
    const tryNext = function () {
      if (i >= urls.length) { cb && cb(null); return; }
      const u = urls[i++];
      let ac = null, to = 0;
      try { ac = new AbortController(); to = setTimeout(function () { try { ac.abort(); } catch (e) {} }, 8000); } catch (e) {}
      fetch(u, { cache: 'no-store', signal: ac ? ac.signal : undefined }).then(function (r) { return r.json(); }).then(function (j) {
        clearTimeout(to);
        const url = j && j.url;
        if (url) {
          cb && cb({ url: String(url).replace(/^http:/i, 'https:'), code: 200, reason: '', level: 'gd', trial: false, fee: null, br: 320, size: (j && j.size) || 0 });
        } else { tryNext(); }
      }).catch(function () { clearTimeout(to); tryNext(); });
    };
    tryNext();
  }
  function neaFetchSongUrl(id, cb) {
    if (!neaReady()) { cb && cb({ url: null, code: 0, reason: '未登录或未配后端' }); return; }
    const ck = neaCookie();
    console.log('[VIP-Diag] 后端取直链 id=' + id + ' cookie_len=' + ck.length);
    const LEVELS = ['exhigh', 'higher', 'standard'];
    let lvIndex = 0;
    let lvTry = 0;
    let totalTries = 0; // 本轮总请求数上限（含重试），防极端情况无限重试卡住播放
    let sawTrial = false; // 任意一档给过试听片段（最后一档可能是 404，别把「见过试听」丢了）
    let legacyTried = false; // #1669：v1 全档被 -460 拦死时改走旧接口 /song/url 兜底
    let outerTried = false; // #1680：v1 与旧接口都没给时，最后试网易公开外链（能播就播）
    // #1669（用户 2026-11-16 实报：免费歌和 VIP 歌的 /song/url/v1 全部 -460，但旧接口正常）：
    // 后端出口 IP 被网易风控时，v1 可能整档返回 -460；实测同一个后端 /song/url?br=320000
    // 仍能返回完整直链（含 320k）。放在 v1 全部档位失败之后兜底，不影响现有音质降级顺序。
    const attemptLegacy = function () {
      totalTries++;
      neaFetch('/song/url?id=' + encodeURIComponent(String(id)) + '&br=320000', function (j, err) {
        let url = '', code = 0, reason = '', trial = false, br = 0, size = 0;
        try {
          if (err) reason = err;
          else {
            const d = j && j.data && j.data[0];
            code = d ? d.code : (j && j.code) || 0;
            if (d && typeof d.url === 'string') url = d.url;
            if (d) {
              trial = !!(d.freeTrialInfo && typeof d.freeTrialInfo === 'object');
              br = d.br || 0;
              size = d.size || 0;
            }
            if (!url) {
              const msg = (j && (j.message || j.msg)) ? String(j.message || j.msg) : '';
              reason = '旧接口 code=' + code + (msg ? '：' + msg : '');
            }
          }
        } catch (e) { reason = '旧接口解析失败: ' + e.message; }
        if (url && !trial) {
          console.log('[VIP-Diag] 旧接口兜底成功 br=' + br + ' size=' + size);
          cb && cb({
            url: String(url).replace(/^http:/i, 'https:'),
            code: code, reason: '', level: 'legacy', trial: false, fee: null, br: br, size: size
          });
          return;
        }
        // #1682：后端只给试听/风控时，先走第三方完整解析；再退公开外链。
        gdFetchSongUrl(id, function (g) {
          if (g && g.url) {
            console.log('[VIP-Diag] 第三方解析成功 size=' + (g.size || 0));
            cb && cb(g);
            return;
          }
          if (!url && !outerTried) {
            outerTried = true;
            const outer = 'https://music.163.com/song/media/outer/url?id=' + encodeURIComponent(String(id)) + '.mp3';
            console.log('[VIP-Diag] 旧接口也没给，最后试公开外链');
            cb && cb({ url: outer, code: 200, reason: '', level: 'outer', trial: false, fee: null, br: 0, size: 0 });
            return;
          }
          cb && cb({ url: url || null, code: code, reason: reason || 'v1/旧接口/第三方均未取到完整直链', level: 'legacy', trial: !!trial, fee: null, br: br, size: size, netErr: !!err, restricted: !err });
        });
      });
    };
    const attempt = function () {
      totalTries++;
      const lv = LEVELS[lvIndex];
      neaFetch('/song/url/v1?id=' + encodeURIComponent(String(id)) + '&level=' + lv, function (j, err) {
        let url = '', code = 0, reason = '', trial = false, fee = null, br = 0, size = 0;
        try {
          if (err) { reason = err; console.log('[VIP-Diag] 后端请求失败(' + lv + '):', err); }
          else {
            const d = j && j.data && j.data[0];
            code = d ? d.code : (j && j.code) || 0;
            if (d && typeof d.url === 'string') url = d.url;
            if (d) {
              trial = !!(d.freeTrialInfo && typeof d.freeTrialInfo === 'object');
              fee = typeof d.fee === 'number' ? d.fee : null;
              br = d.br || 0;
              size = d.size || 0;
            }
            if (!url) {
              // 后端返回 code 语义：200=正常但这首歌需要会员/地区限制；404=该歌曲不存在或 VIP 专属；
              // -460=网易风控（后端出口 IP 被限制，需要 realIP）；-462=需要验证码
              const msg = (j && (j.message || j.msg)) ? String(j.message || j.msg) : '';
              reason = '后端 code=' + code +
                (code === -460 ? '(网易风控：后端出口 IP 被限制，需新版后端包或配 NCM_REAL_IP)' :
                  code === 404 ? '(VIP/地区限制)' : code === 200 ? '(公开直链无权限)' : (code === -462 ? '(需验证)' : '')) +
                (msg ? '：' + msg : '');
              console.log('[VIP-Diag] 后端未给直链(' + lv + '):', reason);
            } else if (trial) {
              sawTrial = true;
              reason = '仅 30 秒试听片段（' + lv + '）';
              console.log('[VIP-Diag] 只拿到试听片段(' + lv + ') code=' + code + ' fee=' + fee + ' br=' + br + ' size=' + size);
            } else {
              console.log('[VIP-Diag] 后端给直链成功 level=' + lv + ' br=' + br + ' size=' + size);
            }
          }
        } catch (e) { reason = '解析失败: ' + e.message; }
        if (url && !trial) {
          // #1681：v1 恢复可用时解除风控记忆
          if (neaV1BlockedUntil) {
            neaV1BlockedUntil = 0;
            try { window.xyStore('xy-home-v2').remove('nea-v1-blocked-until'); } catch (e) {}
          }
          cb && cb({
            url: String(url).replace(/^http:/i, 'https:'),
            code: code, reason: '', level: lv, trial: false, fee: fee, br: br, size: size
          });
          return;
        }
        // #1670（用户实报 v1 全档 -460）：v1 被风控时旧接口通常仍能给完整直链，
        // 不再同档重试两次、也不再逐级降档，直接切旧接口，少等好几秒。
        if (!err && code === -460 && totalTries < 10) {
          // #1681：-460 记 6 小时并落库——旧接口 /song/url 已被实测能给完整 320k，
          // 直接切过去，后续所有歌也不再走 v1。
          neaV1BlockedUntil = Date.now() + 6 * 60 * 60 * 1000;
          try { window.xyStore('xy-home-v2').set('nea-v1-blocked-until', String(neaV1BlockedUntil)); } catch (e) {}
          if (!legacyTried) {
            legacyTried = true;
            console.log('[VIP-Diag] v1 -460，直接改走旧接口 /song/url 兜底');
            attemptLegacy();
            return;
          }
        }
        // 空响应（无 code/url）仍按瞬态重试；-460 已在上面分流
        const transient = !err && (!url && !trial && !code);
        if (transient && lvTry < 2 && totalTries < 9) {
          lvTry++;
          console.log('[VIP-Diag] 网易风控/空响应，同档重试第 ' + lvTry + ' 次（' + lv + '）');
          setTimeout(attempt, 400 + Math.floor(Math.random() * 500));
          return;
        }
        lvTry = 0;
        // 试听/没给 url：降一档音质再试（网络错误不重试，避免连打三枪）
        if (!err && lvIndex + 1 < LEVELS.length && totalTries < 9) {
          lvIndex++;
          setTimeout(attempt, 200);
          return;
        }
        // #1669：v1 全部档位都没拿到完整直链 → 旧接口 /song/url?br=320000 兜底
        if (!err && !legacyTried && totalTries < 10) {
          legacyTried = true;
          console.log('[VIP-Diag] v1 全档失败，改走旧接口 /song/url 兜底');
          attemptLegacy();
          return;
        }
        cb && cb({ url: null, code: code, reason: reason || '未取到完整直链', level: lv, trial: sawTrial, fee: fee, br: br, size: size, netErr: !!err, restricted: !err });
      });
    };
    if (Date.now() < neaV1BlockedUntil) attemptLegacy(); else attempt();
  }
  // 回归脚本入口：产品里没有直接调用取直链的入口（同 window.__giftDeliverReply 口径）
  try { window.__neaSongUrl = function (id, cb) { neaFetchSongUrl(id, cb); }; } catch (e) {}
  // #1657：完整直链缓存 10 分钟——浏览器自动播放被拦截后，用户再点一下屏幕走的是
  // 「用 m.url 直接重建」的手势续播路径（见 armAutoResume/rebuildAndPlay），而 m.url 是
  // meting 的试听流。缓存后这条路径也能拿到完整直链，会员歌不会一点就被降级成 30 秒。
  function neaUrlCacheSet(m, url) {
    try { if (m && url) { m._neaUrl = url; m._neaUrlAt = Date.now(); } } catch (e) {}
  }
  function neaUrlCacheGet(m) {
    try {
      if (m && m._neaUrl && Date.now() - (m._neaUrlAt || 0) < 10 * 60 * 1000) return m._neaUrl;
    } catch (e) {}
    return '';
  }
  // #1679：后台切歌加固——曲尾前 25 秒预取「下一首」的完整直链并缓存。
  // 系统更新后后台网络请求可能被延迟到回前台才完成，若等 ended 再去请求，
  // 就会表现为「放完了不切、进一下才切」。预取后 playTrack 直接用缓存，零网络。
  let prefetchForTrackId = '';
  let prefetchAt = 0;
  function pickNextId() {
    if (playQueue.length) {
      for (let i = 0; i < playQueue.length; i++) { if (findTrack(playQueue[i])) return playQueue[i]; }
    }
    const list = playableList();
    if (!list.length) return null;
    if (mode === 'single') return currentId;
    if (mode === 'shuffle') return list[Math.floor(Math.random() * list.length)].id;
    let idx = list.findIndex(x => x.id === currentId);
    if (idx < 0) idx = -1;
    return list[(idx + 1) % list.length].id;
  }
  function maybePrefetchNext() {
    if (!audio || !isFinite(audio.duration) || audio.duration <= 0) return;
    // #1681：起播就预取下一首（不再等曲尾 25 秒）——切后台后页面可能先被冻结，
    // 等到曲尾再请求就来不及；现在整首歌的窗口内下一首直链早就缓存好。
    if (!neaReady()) return;
    const nid = pickNextId();
    if (!nid) return;
    const m = findTrack(nid);
    if (!m || !m.neteaseId) return;
    if (neaUrlCacheGet(m)) return;
    if (prefetchForTrackId === nid && Date.now() - prefetchAt < 5 * 60 * 1000) return;
    prefetchForTrackId = nid;
    prefetchAt = Date.now();
    neaFetchSongUrl(m.neteaseId, function (res) {
      if (res && res.url && !res.trial) {
        neaUrlCacheSet(m, res.url);
        console.log('[VIP-Diag] 已预取下一首直链 id=' + nid);
      }
    });
  }
  // 归一化后端地址：去尾斜杠。显式写了协议就按用户写的走（自建后端常只有 http://IP:端口，
  // 强改成 https 会打到不存在的端口），没写协议才默认补 https://。
  function neaNormBase(s) {
    let b = String(s || '').trim();
    if (!b) return '';
    if (!/^https?:\/\//i.test(b)) b = 'https://' + b;
    return b.replace(/\/+$/, '');
  }
  // 调后端接口：自动带 Cookie（query 形式，NeteaseCloudMusicApi 支持）
  function neaFetch(path, cb, timeoutMs) {
    const base = neaBase();
    if (!base) { cb && cb(null, '未配置后端地址'); return; }
    const lim = Number(timeoutMs) > 0 ? Number(timeoutMs) : 15000;
    const sep = path.indexOf('?') >= 0 ? '&' : '?';
    const cookie = encodeURIComponent(neaCookie());
    const rip = neaRealIp();
    const url = base + path + sep + 'cookie=' + cookie + (rip ? '&realIP=' + encodeURIComponent(rip) : '');
    neaEnsureRealIp(); // 首次没有就后台拉一次，后续请求自动带上
    // 套壳(5+)环境优先走原生请求：原生 XHR 不受浏览器跨域限制，也不受 https 页面请求
    // http 后端（混合内容）的限制——自建后端常是 http://IP:端口，用普通 fetch 必被拦。
    // 拿不到 plus.net 时（纯浏览器/PWA）继续走下面的 fetch。
    const NativeXHR = (window.plus && window.plus.net && window.plus.net.XMLHttpRequest) ? window.plus.net.XMLHttpRequest : null;
    if (NativeXHR) {
      let xhr = null;
      try { xhr = new NativeXHR(); } catch (e) { xhr = null; }
      if (xhr) {
        let done = false;
        const finish = (j, err) => { if (done) return; done = true; cb && cb(j, err); };
        xhr.open('GET', url);
        try { xhr.timeout = lim; } catch (e) {}
        xhr.onreadystatechange = () => {
          if (xhr.readyState !== 4) return;
          if (xhr.status >= 200 && xhr.status < 300) {
            let j = null;
            try { j = JSON.parse(xhr.responseText); } catch (e) { finish(null, '返回内容无法解析'); return; }
            finish(j, null);
          } else { finish(null, 'HTTP ' + xhr.status); }
        };
        xhr.ontimeout = () => finish(null, '连接超时');
        xhr.onerror = () => finish(null, '网络错误');
        try { xhr.send(); } catch (e) { finish(null, String(e && e.message || e)); }
        return;
      }
    }
    let controller;
    try { controller = new AbortController(); } catch (e) { controller = null; }
    const timer = setTimeout(() => { try { controller && controller.abort(); } catch (e) {} }, lim);
    fetch(url, controller ? { signal: controller.signal } : undefined)
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(j => { clearTimeout(timer); cb && cb(j, null); })
      .catch(e => { clearTimeout(timer); cb && cb(null, String(e && e.message || e)); });
  }
  // 2026-10-28：歌手文本兼容两套结构——漫游 /personal_fm 返回旧字段 artists（数组或字符串），
  // 歌单/喜欢走 /song/detail 返回新字段 ar；只认 ar 时漫游曲目歌手恒空（显示「未知歌手」）。
  function neaArtistText(s) {
    const v = s.ar !== undefined ? s.ar : (s.artists !== undefined ? s.artists : s.artist);
    if (Array.isArray(v)) return v.map(a => (a && (a.name || a.nickname)) || '').filter(Boolean).join('/');
    return typeof v === 'string' ? v : '';
  }
  // 封面同样两套：新 al.picUrl / 旧 album.picUrl（外来 http 统一升 https，防混合内容拦截）
  function neaCoverText(s) {
    return String((s.al && s.al.picUrl) || (s.album && s.album.picUrl) || s.picUrl || '').replace(/^http:\/\//i, 'https://');
  }
  // 时长：新 dt / 旧 duration，单位都是毫秒；没有就留 0（由既有探针补）
  function neaDurationSec(s) {
    const ms = Number(s.dt || s.duration || 0);
    return ms > 0 ? Math.round(ms / 1000) : 0;
  }
  // 把后端返回的歌曲数组统一成导入用的 track 列表
  function neaTracksFromSongs(songs) {
    const list = [];
    (songs || []).forEach(s => {
      if (!s || !s.id) return;
      list.push({
        neteaseId: String(s.id),
        name: s.name || '',
        artist: neaArtistText(s),
        cover: neaCoverText(s),
        url: neteaseMetingUrl(s.id),
        duration: neaDurationSec(s),
        fee: s.fee
      });
    });
    return list;
  }
  // 把 track 列表写入音乐库（复用 importNeteasePlaylist 的入库口径：去重 + VIP 过滤）
  // plIdForDur：网易云歌单 id（用于 enrichImportedDurations 走 v6 详情一次补全时长）；
  //             「我喜欢的音乐」无对应歌单时传 null，回退到逐首 <audio> 探测时长。
  function neaAddTracks(tracks, targetPl, plIdForDur, done) {
    if (typeof plIdForDur === 'function') { done = plIdForDur; plIdForDur = null; }
    const plId = targetPl || 'default';
    const now = Date.now();
    let added = 0, skipped = 0, vip = 0;
    const addedIds = [];
    tracks.forEach((t, i) => {
      if (t.neteaseId && library.some(m => m.neteaseId === t.neteaseId)) { skipped++; return; }
      if (!neaKeepVip() && (t.fee === 1 || t.fee === 4)) { vip++; return; }
      const nid = 'sm_nea_' + now + '_' + i + '_' + Math.random().toString(36).substr(2, 4);
      library.push({ id: nid, neteaseId: t.neteaseId, name: t.name || '网易云音乐-' + (t.neteaseId || i), artist: t.artist || '', cover: t.cover || '', url: t.url, source: 'url', duration: t.duration || 0, playlistId: plId, addedAt: now });
      addedIds.push(nid);
      added++;
    });
    if (addedIds.length) {
      saveLibrary(); renderPage();
      if (plIdForDur) enrichImportedDurations(String(plIdForDur), addedIds);
      else addedIds.forEach(id => { const m = findTrack(id); if (m && !m.duration) enqueueDurProbe(m); });
    }
    done && done({ added: added, skipped: skipped, vip: vip });
  }
  // 拉取某个歌单的全部曲目（playlist/track/all 不受 tracks 首屏 10 首截断）
  function neaLoadPlaylistTracks(plId, cb) {
    neaFetch('/playlist/track/all?id=' + encodeURIComponent(String(plId)) + '&limit=1000&offset=0', (j, err) => {
      if (err || !j || !Array.isArray(j.songs)) { cb && cb(null, err || '接口未返回歌曲'); return; }
      cb && cb(neaTracksFromSongs(j.songs), null);
    });
  }
  // 拉取「我喜欢的音乐」：likelist 只给 ids，再用 song/detail 批量取详情（每批 500）
  function neaLoadLikedTracks(uid, cb) {
    neaFetch('/likelist?uid=' + encodeURIComponent(String(uid)), (j, err) => {
      if (err || !j || !Array.isArray(j.ids)) { cb && cb(null, err || '接口未返回喜欢列表'); return; }
      const ids = j.ids;
      if (!ids.length) { cb && cb([], null); return; }
      const all = [];
      const batch = 500;
      let i = 0;
      const next = () => {
        if (i >= ids.length) { cb && cb(all, null); return; }
        const part = ids.slice(i, i + batch);
        i += batch;
        neaFetch('/song/detail?ids=' + encodeURIComponent(part.join(',')), (dj, derr) => {
          if (derr || !dj || !Array.isArray(dj.songs)) { cb && cb(null, derr || '歌曲详情接口失败'); return; }
          neaTracksFromSongs(dj.songs).forEach(t => all.push(t));
          next();
        });
      };
      next();
    });
  }
  // 拉取用户的歌单列表（含私有）
  function neaLoadUserPlaylists(uid, cb) {
    neaFetch('/user/playlist?uid=' + encodeURIComponent(String(uid)) + '&limit=1000&offset=0', (j, err) => {
      if (err || !j || !Array.isArray(j.playlist)) { cb && cb(null, err || '接口未返回歌单'); return; }
      cb && cb(j.playlist, null);
    });
  }
  // ================= 网易云私人 FM（漫游模式）=================
  // 用已登录的 cookie 调 /personal_fm 拉个性化推荐曲目，喂给现有播放器。
  // FM 曲目以 playlistId='fm' 入库；roamActive 期间播放队列由 FM 曲目填充，
  // 播到队列末尾自动续拉，保持流不断。用户切到非 FM 歌曲时自动退出漫游模式。
  // FM_TARGET：目标队列长度（攒够这么多首非 VIP 再开播/补满）
  // FM_REFILL_AT：队列剩不到这么多首时触发续拉
  // FM_MAX_ROUNDS：单次加载最多调几轮 API，避免 VIP 太多时死循环
  let roamActive = false;
  let fmRefilling = false;
  const FM_TARGET = 10;
  const FM_REFILL_AT = 5;
  const FM_MAX_ROUNDS = 6;
  function neaLoadFmTracks(cb) {
    // v3.33.x 漫游「待播永远只有两三首 → 被迫单曲循环」根治：NeteaseCloudMusicApi 对所有
    // 接口套了 2 分钟响应缓存（server.js 里 apicache，缓存键含完整 URL）。漫游要在几秒内
    // 连拉多轮 /personal_fm，URL 完全相同 → 后几轮全命中同一份缓存、返回同一批歌，按
    // neteaseId 去重后一无所获，队列永远攒不满；等队列耗尽、库里的 FM 曲目又被 prune
    // 到只剩当前曲，就只能在同一首里循环。官方文档也明确：不需要缓存的接口可在 URL 上
    // 加一个时间戳参数让 URL 不同（相同 URL 两分钟内只向网易发一次请求）。每轮拼一个
    // 唯一 timestamp → 缓存键不同 → 逐轮拿到新的 3 首。
    const bust = Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    neaFetch('/personal_fm?timestamp=' + bust, (j, err) => {
      if (err || !j || !Array.isArray(j.data)) { cb && cb(null, err || '接口未返回推荐歌曲'); return; }
      cb && cb(neaTracksFromSongs(j.data), null);
    });
  }
  // 清理库中 FM 曲目：仅保留 keepIds（正在播/待播）里的，其余移除，避免库无限增长。
  // 注意：只在一次续拉开始时清一次——若每轮都清会把上一轮刚入库的歌删掉，
  // 导致播放队列里的 id 全部悬空、待播列表渲染为空（v3.x bug）。
  function pruneFmTracks(keepIds) {
    const keep = {};
    (keepIds || []).forEach(id => { if (id) keep[id] = true; });
    // 我收藏 / TA 收藏里的 FM 曲目不进回收：漫游换批后收藏还在，重开页面不会变成「已删除」
    const favKeep = {};
    try { favIds().forEach(id => { favKeep[id] = true; }); } catch (e) {}
    try { taFavIds().forEach(id => { favKeep[id] = true; }); } catch (e) {}
    const before = library.length;
    const removed = [];
    library = library.filter(m => {
      if (m.playlistId !== 'fm' || keep[m.id] || favKeep[m.id]) return true;
      removed.push(m.id);
      return false;
    });
    // 被 prune 的 FM 曲目连带清掉歌词缓存，避免漫游换一批歌就留下无主歌词键
    if (removed.length) {
      removed.forEach(id => {
        try { if (window.idbDelete) window.idbDelete(lyricKey(id)); } catch (e) {}
        delete lyricStore[id];
      });
    }
    if (library.length !== before) saveLibrary();
  }
  // 把一批 FM 曲目入库；同 neteaseId 且已在库中的 FM 曲目复用其 id（便于回填队列），
  // 已是用户歌单里的重复曲目则跳过。返回本批对应的曲目 id 列表。
  function addFmTracksToLibrary(tracks) {
    const now = Date.now();
    const ids = [];
    (tracks || []).forEach((t, i) => {
      if (!neaKeepVip() && (t.fee === 1 || t.fee === 4)) return; // 见 neaKeepVip：关着才跳过
      if (t.neteaseId) {
        const exist = library.find(m => m.neteaseId === t.neteaseId);
        if (exist) { if (exist.playlistId === 'fm') ids.push(exist.id); return; }
      }
      const nid = 'sm_fm_' + now + '_' + i + '_' + Math.random().toString(36).substr(2, 4);
      library.push({ id: nid, neteaseId: t.neteaseId, name: t.name || '网易云音乐-' + (t.neteaseId || i), artist: t.artist || '', cover: t.cover || '', url: t.url, source: 'url', duration: t.duration || 0, playlistId: 'fm', addedAt: now });
      ids.push(nid);
    });
    if (ids.length) { saveLibrary(); try { renderPage(); } catch (e) {} }
    return ids;
  }
  // 多轮拉取，攒够 target 首非 VIP 曲目再回调（最多 FM_MAX_ROUNDS 轮，跨轮按 id 去重）
  function loadFmTracksUntil(target, cb) {
    let rounds = 0;
    const seen = {}, result = [];
    function attempt() {
      rounds++;
      neaLoadFmTracks((tracks, err) => {
        if (err || !tracks || !tracks.length) { cb && cb(result, err); return; }
        addFmTracksToLibrary(tracks).forEach(id => { if (!seen[id]) { seen[id] = true; result.push(id); } });
        if (result.length >= target || rounds >= FM_MAX_ROUNDS) {
          cb && cb(result, result.length ? null : '本批推荐全是 VIP 歌曲');
        } else {
          attempt();
        }
      });
    }
    attempt();
  }
  function refillFmQueue() {
    if (!roamActive || fmRefilling) return;
    // 续拉前先清掉悬空 id，否则 need 按 playQueue.length（含无效项）算会偏少，
    // 实际可播曲目不足却不再补，漫游流就断了。
    cleanPlayQueue();
    const need = FM_TARGET - playQueue.length;
    if (need <= 0) return;
    fmRefilling = true;
    loadFmTracksUntil(need, (ids, err) => {
      fmRefilling = false;
      if (!ids || !ids.length) return;
      ids.forEach(id => { if (id !== currentId && playQueue.indexOf(id) < 0) playQueue.push(id); });
      // 入库并把新曲目加入队列后再清理：保留正在播的和待播的（含刚加入的新曲目），
      // 移除已播完的。必须在异步回调里做——next() 是「先 shift 再 refill」，
      // 同步清理会把刚取出的那首一并删掉，导致 playTrack 找不到歌而卡住。
      pruneFmTracks([currentId].concat(playQueue));
      try { renderQueueBadge(); } catch (e) {}
    });
  }
  function startRoamMode() {
    if (!neaBase()) { toast('请先在「网易云账号」里配置后端地址'); try { openNeteaseAccount(); } catch (e) {} return; }
    if (!neaCookie()) { toast('请先登录网易云账号'); try { openNeteaseAccount(); } catch (e) {} return; }
    roamActive = true;
    playQueue = [];
    fmRefilling = false;
    // 清掉上一次漫游残留的 FM 曲目（保留正在播的那首，避免播放中断）
    pruneFmTracks([currentId]);
    loadFmTracksUntil(FM_TARGET, (ids, err) => {
      if (!ids || !ids.length) { toast(err || '没有获取到推荐歌曲'); roamActive = false; return; }
      ids.forEach(id => { if (id !== currentId) playQueue.push(id); });
      try { renderPage(); renderQueueBadge(); } catch (e) {}
      if (!playQueue.length) { toast('本批推荐全是 VIP 歌曲，已自动跳过，再试一次'); roamActive = false; return; }
      toast('漫游模式已开启');
      playTrack(playQueue.shift());
    });
  }
  function stopRoamMode() {
    if (!roamActive) return;
    roamActive = false;
    playQueue = [];
    try { renderQueueBadge(); } catch (e) {}
  }
  // 用 cookie 取用户资料（登录成功后调用，拿 uid/昵称/头像）
  function neaFetchUserProfile(cb) {
    neaFetch('/login/status', (j, err) => {
      if (err || !j || !j.data) { cb && cb(null, err || '未取到登录状态'); return; }
      const p = j.data.profile || j.data.account || null;
      if (!p) { cb && cb(null, '未登录'); return; }
      cb && cb({ uid: p.userId || p.id, nickname: p.nickname || '', avatarUrl: (p.avatarUrl || '').replace(/^http:\/\//i, 'https://') }, null);
    });
  }
  // 登录态有效性检查：有 cookie 时拉一次 profile，失败则清掉
  function neaCheckLogin(cb) {
    if (!neaCookie()) { neaSetUser(null); cb && cb(false); return; }
    neaFetchUserProfile((u, err) => {
      if (err || !u) { neaSetCookie(''); neaSetUser(null); cb && cb(false); return; }
      neaSetUser(u); cb && cb(true);
    });
  }
  // 二维码登录流程：取 key → 生成二维码 → 轮询 check → 拿到 cookie → 拉 profile
  function neaQrLogin(onUpdate) {
    let stop = false;
    let pollTimer = null;
    const api = {
      stop() { stop = true; if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } }
    };
    neaFetch('/login/qr/key', (kj, kerr) => {
      if (stop) return;
      if (kerr || !kj || !kj.data || !kj.data.unikey) { onUpdate && onUpdate({ phase: 'err', msg: kerr || '获取二维码失败' }); return; }
      const key = kj.data.unikey;
      neaFetch('/login/qr/create?key=' + encodeURIComponent(key) + '&qrimg=true', (cj, cerr) => {
        if (stop) return;
        if (cerr || !cj || !cj.data || !cj.data.qrimg) { onUpdate && onUpdate({ phase: 'err', msg: cerr || '生成二维码失败' }); return; }
        onUpdate && onUpdate({ phase: 'qr', qrimg: cj.data.qrimg });
        // 轮询扫码状态。码值就是网易原始码（/login/qr/check 透传，实测 801 的 message
        // 即「等待扫码」）：800 过期/不存在 / 801 等待扫码 / 802 已扫待确认 / 803 授权成功。
        // 旧版这套映射整体错了一位（801 当「已扫码」、802 当「成功」、803 当「过期」），
        // 表现就是「扫了、也确认了，界面却纹丝不动/一确认就说过期」。
        const poll = () => {
          if (stop) return;
          neaFetch('/login/qr/check?key=' + encodeURIComponent(key), (ch, cherr) => {
            if (stop) return;
            if (cherr) { pollTimer = setTimeout(poll, 2000); return; }
            const code = ch && ch.code;
            if (code === 800) { onUpdate && onUpdate({ phase: 'expired' }); }
            else if (code === 801) { onUpdate && onUpdate({ phase: 'wait' }); pollTimer = setTimeout(poll, 2000); }
            else if (code === 802) { onUpdate && onUpdate({ phase: 'scanned' }); pollTimer = setTimeout(poll, 2000); }
            else if (code === 803) {
              // 成功：ch.cookie 是登录 cookie
              const ck = (ch && ch.cookie) || '';
              if (!ck) { onUpdate && onUpdate({ phase: 'err', msg: '登录成功但未取到 cookie' }); return; }
              neaSetCookie(ck);
              neaFetchUserProfile((u, uerr) => {
                if (stop) return;
                if (uerr || !u) { onUpdate && onUpdate({ phase: 'err', msg: uerr || '登录成功但取用户信息失败' }); return; }
                neaSetUser(u);
                onUpdate && onUpdate({ phase: 'ok', user: u });
              });
            }
            else { pollTimer = setTimeout(poll, 2000); }
          });
        };
        pollTimer = setTimeout(poll, 2000);
      });
    });
    return api;
  }
  // 打开「网易云账号」面板：状态机渲染（未配后端 / 未登录 / 已登录）
  let neaPanelApi = null;   // 当前 qr 登录控制器
  let neaLoadedPls = null;  // 已加载的用户歌单缓存
  function openNeteaseAccount() {
    if (!window.openTCPanel) return;
    if (neaPanelApi) { try { neaPanelApi.stop(); } catch (e) {} neaPanelApi = null; }
    neaLoadedPls = null;
    let render = (state) => {
      const st = state || {};
      // 每次渲染实时读取：保存地址 / 登录成功后面板必须立刻反映最新状态
      //（原来是打开面板时只读一次的常量，保存后仍判「未配置」、登录后仍判「未登录」）
      const base = neaBase();
      neaEnsureRealIp(); // #1662：顺手把「我的公网 IP」拉回来（下次请求起作为 realIP 带上）
      const user = neaUser();
      let body = '';
      // 顶部：后端地址（始终可改）
      body += '<div class="sm-form">' +
        '<div class="sm-fld"><label>后端地址（NeteaseCloudMusicApi）</label>' +
        '<input class="tc-input" id="nea-base" placeholder="https://你的-api.vercel.app" value="' + esc(base) + '">' +
        '<div class="sm-fld-hint">需要你自己部署一个 NeteaseCloudMusicApi 后端（开源免费）。<br><a href="https://vercel.com/new/clone?repository-url=https://github.com/Binaryify/NeteaseCloudMusicApi" target="_blank" rel="noopener" style="color:var(--brand,#3b82f6);text-decoration:underline">点此一键部署到 Vercel</a>，部署后把生成的域名（如 https://xxx.vercel.app）填到上面输入框。<br>不填这个无法登录（浏览器直连网易云会被跨域挡住）。</div></div>';
      if (!base) {
        body += '<div class="sm-fld-hint" style="color:var(--danger-ink,#a32d2d)">请先填后端地址并保存，再登录。</div>';
      } else if (!user) {
        // 未登录：二维码（qr/wait/scanned 三态统一在这里渲染，扫码后二维码不消失）
        const qimg = st.qrimg || _curQr;
        if (st.phase === 'qr' || st.phase === 'wait' || st.phase === 'scanned') {
          if (qimg) {
            const tip = st.phase === 'scanned' ? '已扫码，请在手机上确认登录'
              : (st.phase === 'wait' ? '请用「网易云音乐」App 扫码' : '正在生成二维码…');
            body += '<div style="text-align:center;padding:12px 0"><img src="' + esc(qimg) + '" style="width:200px;height:200px;border-radius:8px" alt="登录二维码"></div>';
            body += '<div style="text-align:center;opacity:.8">' + tip + '</div>';
            body += '<div style="text-align:center;margin-top:8px"><button class="cc-tool" id="nea-refresh-qr">刷新二维码</button></div>';
          } else {
            // 点击后立刻给出「正在生成」反馈——旧版此态与初始态同款，看着像没反应
            body += '<div style="text-align:center;padding:24px 0;opacity:.7">正在连接后端，生成二维码…</div>';
          }
        } else if (st.phase === 'err') {
          body += '<div style="text-align:center;padding:16px 0;color:var(--danger-ink,#a32d2d);word-break:break-all">' + esc(st.msg || '登录失败') + '</div>';
          body += '<div style="text-align:center;padding:0 0 10px;font-size:12px;opacity:.7">若提示连接失败/超时，多半是上面的后端地址填错、或那台后端没有部署成功。</div>';
          body += '<div style="text-align:center"><button class="cc-tool" id="nea-retry">重试</button></div>';
        } else if (st.phase === 'expired') {
          body += '<div style="text-align:center;padding:20px 0">二维码已过期</div>';
          body += '<div style="text-align:center"><button class="cc-tool" id="nea-retry">重新扫码</button></div>';
        } else {
          body += '<div style="text-align:center;padding:24px 0;opacity:.7">点击下方按钮开始扫码登录</div>';
          body += '<div style="text-align:center"><button class="cc-tool" id="nea-start-login">扫码登录网易云</button></div>';
        }
      } else {
        // 已登录：用户信息 + 歌单列表
        body += '<div style="display:flex;align-items:center;gap:10px;padding:8px 0">' +
          '<img src="' + esc(user.avatarUrl || '') + '" style="width:40px;height:40px;border-radius:50%" onerror="this.style.display=\'none\'">' +
          '<div style="flex:1"><div style="font-weight:600">' + esc(user.nickname || '已登录') + '</div>' +
          '<div style="font-size:12px;opacity:.7">已登录网易云账号</div></div>' +
          '<button class="cc-tool" id="nea-logout">退出登录</button></div>';
        // 「我喜欢的音乐」单独放最前面
        body += '<div id="nea-liked-row" class="sm-fld" style="border-top:1px solid var(--line);padding-top:10px">' +
          '<button class="cc-tool" id="nea-import-liked">导入「我喜欢的音乐」</button> ' +
          '<span id="nea-liked-status" style="font-size:12px;opacity:.7"></span></div>';
        // v3.33.x：「保留会员歌曲」开关——开启后导入歌单/漫游不再自动剔除会员/付费歌，
        // 且它们的播放改走你自己部署的后端 /song/url/v1（带你的登录 cookie），会员歌才播得出。
        body += '<div class="sm-set-row" style="border-top:1px solid var(--line);padding-top:10px">' +
          '<span>保留会员歌曲<div style="font-size:12px;opacity:.7;font-weight:400;margin-top:2px">开启后不再自动移除会员/付费歌，播放改走你的后端直链</div></span>' +
          '<label class="toggle"><input type="checkbox" id="nea-keep-vip"' + (neaKeepVip() ? ' checked' : '') + '><span class="tk"></span></label></div>';
        // v3.40.0：一键诊断 VIP 播放——把 cookie/后端/VIP 歌直链全跑完，用户点一下出结果框
        body += '<div style="border-top:1px solid var(--line);padding-top:10px"><button class="cc-tool" id="nea-diag-vip">🔍 诊断 VIP 播放</button>' +
          '<span id="nea-diag-status" style="font-size:12px;opacity:.7;margin-left:8px"></span></div>';
        // 歌单列表
        body += '<div class="sm-fld"><label>我的歌单</label><div id="nea-pls" style="max-height:260px;overflow:auto">' + (neaLoadedPls ? '' : '<div style="opacity:.6">加载中…</div>') + '</div></div>';
      }
      body += '</div>';
      body += '<div class="mail-actions"><button class="cc-tool" id="nea-cancel">关闭</button>' +
        (!user ? '<button class="cc-tool" id="nea-save-base">保存地址</button>' : '') +
        '</div>';
      window.openTCPanel('网易云账号', body);
      // 绑定
      const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
      bind('nea-cancel', () => { if (neaPanelApi) { neaPanelApi.stop(); neaPanelApi = null; } document.getElementById('tc-mask').hidden = true; });
      const baseEl = document.getElementById('nea-base');
      const saveBase = () => {
        const v = neaNormBase(baseEl ? baseEl.value : '');
        if (!v) { toast('请输入后端地址'); return; }
        neaSetBase(v);
        toast('后端地址已保存');
        // 地址变了，清掉旧登录态（不同后端 cookie 不通用）
        neaSetCookie(''); neaSetUser(null);
        // v3.33.x：换后端＝旧 cookie 失效＝「保留会员歌曲」失去播放后端，一并复位，
        // 否则会留下「会员歌保留着但播不出、清理按钮还被隐藏」的死角
        neaSetKeepVip(false); syncKeepVipTools();
        if (neaPanelApi) { neaPanelApi.stop(); neaPanelApi = null; }
        render({ phase: 'init' });
      };
      bind('nea-save-base', saveBase);
      // 输入框回车＝保存（用户填完地址直接按回车也能生效）
      if (baseEl) baseEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveBase(); } });
      bind('nea-start-login', () => { if (baseEl && neaNormBase(baseEl.value) !== neaBase()) saveBase(); startQr(); });
      bind('nea-refresh-qr', () => { startQr(); });
      bind('nea-retry', () => { startQr(); });
      bind('nea-logout', () => {
        neaSetCookie(''); neaSetUser(null); neaLoadedPls = null;
        // v3.33.x：退出登录＝后端不再可用，「保留会员歌曲」一并复位（否则会员歌留着却播不出）
        neaSetKeepVip(false); syncKeepVipTools();
        if (neaPanelApi) { neaPanelApi.stop(); neaPanelApi = null; }
        render({ phase: 'init' });
        toast('已退出登录');
      });
      bind('nea-import-liked', () => { importLiked(); });
      // v3.40.0：一键诊断 VIP 播放
      bind('nea-diag-vip', () => {
        const st = document.getElementById('nea-diag-status');
        if (st) st.textContent = '诊断中…';
        const _ck = neaCookie();
        const _base = neaBase();
        const cookieEnc = encodeURIComponent(_ck || '');
        // #1670：诊断也带上 realIP，和真实播放请求走同一条链路
        const _rip = neaRealIp();
        const ripEnc = _rip ? '&realIP=' + encodeURIComponent(_rip) : '';
        const TEST_FREE_ID = '33894312';  // 童声版情非得已 fee=0
        const TEST_VIP_ID = '167876';     // 许嵩-有何不可 fee=1 VIP
        const out = [];
        out.push('=== 基础状态 ===');
        out.push('后端地址: ' + (_base || '❌ 未配置'));
        out.push('Cookie 长度: ' + (_ck ? _ck.length + ' 字' : '❌ 未登录 (cookie 为空)'));
        out.push('上报 realIP: ' + (neaRealIp() || '未获取（需新版后端 /client-ip，稍后自动重试）'));
        out.push('neaReady (后端+cookie): ' + (neaReady() ? '✅ 是' : '❌ 否'));
        out.push('保留会员歌曲开关: ' + (neaKeepVip() ? '开' : '关'));
        out.push('');
        // #1659：逐个串行打接口（并发打反而容易一起撞上 -460 风控）；
        // 取直链遇到 -460 时等 600ms 重试一次再判定，避免把随机风控报成「没版权」。
        const runTest = (path) => new Promise(res => {
          try {
            let ctrl; try { ctrl = new AbortController(); } catch(e){}
            const timer = setTimeout(() => { try{ ctrl&&ctrl.abort(); }catch(e){} res({err:'超时'}); }, 8000);
            fetch(_base + path, ctrl ? { signal: ctrl.signal } : undefined)
              .then(r => r.json())
              .then(j => { clearTimeout(timer); res({ j }); })
              .catch(e => { clearTimeout(timer); res({ err: String(e.message||e) }); });
          } catch(e) { res({ err: String(e) }); }
        });
        const runUrlTest = (path) => runTest(path);
        runTest('/login/status?cookie=' + cookieEnc)
          .then((ls) => runUrlTest('/song/url/v1?id=' + TEST_FREE_ID + '&level=exhigh&cookie=' + cookieEnc + ripEnc).then((free) => ({ ls, free })))
          .then(({ ls, free }) => runUrlTest('/song/url/v1?id=' + TEST_VIP_ID + '&level=exhigh&cookie=' + cookieEnc + ripEnc).then((vip) => ({ ls, free, vip })))
          .then(({ ls, free, vip }) => runUrlTest('/song/url/v1?id=' + TEST_VIP_ID + '&level=standard&cookie=' + cookieEnc + ripEnc).then((vipStd) => ({ ls, free, vip, vipStd })))
          .then(({ ls, free, vip, vipStd }) => runUrlTest('/song/url?id=' + TEST_VIP_ID + '&br=320000&cookie=' + cookieEnc + ripEnc).then((legacy) => ({ ls, free, vip, vipStd, legacy })))
          .then(({ ls, free, vip, vipStd, legacy }) => {
            // #1680：顺带测「你正在听/最后播放的那首」——固定测试曲没问题不代表用户那首没问题
            const curId = lastPlayAttempt && lastPlayAttempt.id;
            if (!curId) return { ls, free, vip, vipStd, legacy, cur: null };
            return runUrlTest('/song/url/v1?id=' + encodeURIComponent(curId) + '&level=exhigh&cookie=' + cookieEnc + ripEnc)
              .then((cv1) => runUrlTest('/song/url?id=' + encodeURIComponent(curId) + '&br=320000&cookie=' + cookieEnc + ripEnc)
                .then((cleg) => ({ ls, free, vip, vipStd, legacy, cur: { id: curId, name: (lastPlayAttempt && lastPlayAttempt.name) || '', v1: cv1, legacy: cleg } })));
          })
          .then(({ ls, free, vip, vipStd, legacy, cur }) => {
          // login/status
          out.push('=== /login/status ===');
          if (ls.err) out.push('❌ 请求失败: ' + ls.err);
          else {
            const acc = ls.j?.data?.account;
            const prof = ls.j?.data?.profile;
            if (acc || prof) {
              out.push('✅ 登录态有效');
              out.push('昵称: ' + (acc?.userNickName || prof?.nickname || '?'));
              out.push('VIP 类型: ' + (acc?.vipType ?? '未知') + (acc?.vipType ? '(>0 表示你有 VIP)' : '(0=未开通)'));
            } else {
              out.push('❌ cookie 无效！后端返回未登录');
              out.push('→ 请点"退出登录"后重新扫码');
            }
          }
          out.push('');
          // 免费歌
          out.push('=== /song/url/v1 免费歌 (ID=' + TEST_FREE_ID + ') ===');
          if (free.err) out.push('❌ 请求失败: ' + free.err);
          else {
            const d = free.j?.data?.[0] || {};
            const _tr = !!(d.freeTrialInfo && typeof d.freeTrialInfo === 'object');
            out.push('code=' + (d.code ?? free.j?.code ?? '?') + ' url=' + (d.url ? (_tr ? '⚠️ 只是试听片段' : '✅ 有完整直链 (' + (d.size || 0) + ' 字节)') : '❌ 无'));
            if (free.j?.message || free.j?.msg) out.push('后端消息: ' + (free.j.message || free.j.msg));
            if (free.j?.code === -460) out.push('→ v1 接口 -460：播放会自动改走旧接口 /song/url（通常仍给完整 320k）');
          }
          out.push('');
          // VIP 歌
          out.push('=== /song/url/v1 VIP 歌 (ID=' + TEST_VIP_ID + ') ===');
          if (vip.err) out.push('❌ 请求失败: ' + vip.err);
          else {
            const d = vip.j?.data?.[0] || {};
            const _tr = !!(d.freeTrialInfo && typeof d.freeTrialInfo === 'object');
            if (d.url && !_tr) {
              out.push('✅ 后端给了 VIP 完整直链！code=' + (d.code ?? '?') + ' br=' + (d.br || 0));
              out.push('→ 你播 VIP 歌应该没问题了，刷新页面再试');
            } else if (d.url && _tr) {
              out.push('⚠️ 只拿到 30 秒试听片段（freeTrialInfo 非空）code=' + (d.code ?? '?') + ' fee=' + (d.fee ?? '?') + ' br=' + (d.br || 0));
              out.push('→ 试听片段的三个常见原因：① cookie 失效（重新扫码）② 该曲是数字专辑，会员也只能试听 ③ 会员档位不覆盖当前音质（播放会自动降级重试）');
            } else {
              const _code = d.code ?? vip.j?.code ?? '?';
              out.push('❌ 后端没给直链 code=' + _code);
              if (vip.j?.message || vip.j?.msg) out.push('后端消息: ' + (vip.j.message || vip.j.msg));
            if (_code === -460) out.push('→ v1 接口 -460：播放会自动改走旧接口 /song/url（通常仍给完整 320k）');
              else if (_code === 404) out.push('→ VIP 受限！可能 cookie 过期 / 你账号对这首歌没权限 / 后端 NeteaseCloudMusicApi 版本太旧');
              else if (_code === 200) out.push('→ code=200 但 url 空，这首歌可能是地区限制或下架');
              else out.push('→ 后端返回异常 code=' + _code);
            }
          }
          // 降档复核：exhigh 给试听、standard 可能是完整直链（播放链路会自动降级）
          if (!vipStd.err) {
            const d2 = vipStd.j?.data?.[0] || {};
            const _tr2 = !!(d2.freeTrialInfo && typeof d2.freeTrialInfo === 'object');
            out.push('降级复核（standard）: ' + (d2.url && !_tr2 ? '✅ 完整直链 br=' + (d2.br || 0) : (d2.url ? '⚠️ 仍是试听片段' : '❌ 无直链 code=' + (d2.code ?? '?'))));
          }
          // #1669：v1 被风控时播放会自动改走旧接口，这里同步复核旧接口能否给直链
          if (legacy && !legacy.err) {
            const d3 = legacy.j?.data?.[0] || {};
            const _tr3 = !!(d3.freeTrialInfo && typeof d3.freeTrialInfo === 'object');
            out.push('旧接口兜底（/song/url br=320000）: ' + (d3.url && !_tr3 ? '✅ 完整直链 br=' + (d3.br || 0) + '（播放会自动走这条）' : (d3.url ? '⚠️ 仍是试听片段' : '❌ 无直链 code=' + (d3.code ?? '?'))));
          } else if (legacy && legacy.err) {
            out.push('旧接口兜底（/song/url）: ❌ 请求失败 ' + legacy.err);
          } else {
            out.push('旧接口兜底（/song/url）: ❌ 未返回测试结果');
          }
          out.push('');
          // #1680：正在听的那首单独复核（固定测试曲通过≠用户这首歌通过）
          if (cur) {
            out.push('=== 你正在听/最后播放的歌 ===');
            out.push('歌名: ' + (cur.name || '?') + '  (ID=' + cur.id + ')');
            const cv = (cur.v1 && cur.v1.j && cur.v1.j.data && cur.v1.j.data[0]) || {};
            const cvt = !!(cv.freeTrialInfo && typeof cv.freeTrialInfo === 'object');
            out.push('/song/url/v1: ' + (cur.v1 && cur.v1.err ? '❌ 请求失败 ' + cur.v1.err : (cv.url && !cvt ? '✅ 完整直链 br=' + (cv.br || 0) : (cv.url ? '⚠️ 只是试听片段' : '❌ 无直链 code=' + (cv.code ?? '?')))));
            const cl = (cur.legacy && cur.legacy.j && cur.legacy.j.data && cur.legacy.j.data[0]) || {};
            const clt = !!(cl.freeTrialInfo && typeof cl.freeTrialInfo === 'object');
            out.push('/song/url: ' + (cur.legacy && cur.legacy.err ? '❌ 请求失败 ' + cur.legacy.err : (cl.url && !clt ? '✅ 完整直链 br=' + (cl.br || 0) + '（播放会用它）' : (cl.url ? '⚠️ 只是试听片段' : '❌ 无直链 code=' + (cl.code ?? '?')))));
          }
          out.push('');
          out.push('=== 播放路径判定 ===');
          out.push('播放时条件 if(neaReady()) = ' + (neaReady() ? '✅ 是 (会先打后端)' : '❌ 否 (直接走公开 meting → VIP 必 30 秒)'));
          // 弹结果框
          const report = out.join('\n');
          if (st) st.textContent = '';
          // #1664（用户实报「诊断框一直跳来跳去」）：长报告塞进单行 input 后，安卓会把 input
          // 转成 contenteditable 并自动聚焦 → 键盘一弹 visualViewport 收缩，浏览器反复把聚焦框
          // 挪进可视区，整个弹窗就上下跳。改成和「卡顿自检报告」同款：只读多行 textarea + noInput
          //（noInput 同时跳过自动聚焦），键盘根本不弹，框就钉住不动。
          try {
            window.openModal('🔍 VIP 播放诊断结果', report, null, { noInput: true, textarea: true, textareaRows: 14, big: true });
          } catch(e) {
            alert(report);
          }
          console.log('[VIP-Diag] 诊断报告:\n' + report);
        });
      });
      // v3.33.x：保留会员歌曲开关——切换即写全局根键并联动隐藏/恢复「清理会员歌曲」按钮
      const kvEl = document.getElementById('nea-keep-vip');
      if (kvEl) kvEl.addEventListener('change', () => {
        neaSetKeepVip(kvEl.checked);
        syncKeepVipTools();
        toast(kvEl.checked ? '已保留会员歌曲：播放将走你的后端直链' : '已关闭保留：会员歌曲会被自动清理');
      });
      // 已登录时加载歌单
      if (user && neaLoadedPls === null) loadPlaylistsInto();
    };
    // 记录当前二维码图（wait/scanned 阶段复用，避免扫码后二维码消失）。
    // 换新 key 时必须清空——否则在「正在生成」的空档里会把上一张（对应旧 key）
    // 的二维码继续显示出来：用户扫的是旧码、后端却轮询新 key，就会永远停在「等待扫码」。
    let _curQr = '';
    const startQr = () => {
      if (neaPanelApi) { neaPanelApi.stop(); neaPanelApi = null; }
      _curQr = '';
      render({ phase: 'qr', qrimg: '' });
      neaPanelApi = neaQrLogin((st) => {
        if (st.phase === 'qr') render({ phase: 'qr', qrimg: st.qrimg });
        // wait / scanned 不带 qrimg：按真实阶段渲染，由 render 复用缓存二维码，只换提示文案
        else if (st.phase === 'wait') render({ phase: 'wait' });
        else if (st.phase === 'scanned') render({ phase: 'scanned' });
        else if (st.phase === 'ok') { neaPanelApi = null; render({ phase: 'loggedin' }); toast('登录成功'); }
        else if (st.phase === 'err' || st.phase === 'expired') { neaPanelApi = null; render({ phase: st.phase, msg: st.msg }); }
      });
    };
    const _origRender = render;
    // 包装 render 以缓存 qrimg
    function renderWrap(st) {
      if (st && st.qrimg) _curQr = st.qrimg;
      _origRender(st);
    }
    render = renderWrap;
    // 加载歌单列表到面板
    function loadPlaylistsInto() {
      const u = neaUser();
      if (!u) return;
      neaLoadUserPlaylists(u.uid, (pls, err) => {
        if (err || !pls) { const el = document.getElementById('nea-pls'); if (el) el.innerHTML = '<div style="opacity:.6;color:var(--danger-ink,#a32d2d)">加载失败：' + esc(err) + '</div>'; return; }
        neaLoadedPls = pls;
        const el = document.getElementById('nea-pls');
        if (!el) return;
        if (!pls.length) { el.innerHTML = '<div style="opacity:.6">暂无歌单</div>'; return; }
        el.innerHTML = pls.map(p => {
          const cover = String(p.coverImgUrl || '').replace(/^http:\/\//i, 'https://');
          return '<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--line)">' +
            '<img src="' + esc(cover) + '" style="width:36px;height:36px;border-radius:6px" onerror="this.style.display=\'none\'">' +
            '<div style="flex:1;min-width:0"><div style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(p.name || '') + '</div>' +
            '<div style="font-size:12px;opacity:.6">' + (p.trackCount || 0) + ' 首</div></div>' +
            '<button class="cc-tool" data-nea-plid="' + esc(p.id) + '" data-nea-plname="' + esc(p.name || '') + '">导入</button></div>';
        }).join('');
        el.querySelectorAll('[data-nea-plid]').forEach(btn => {
          btn.addEventListener('click', () => importPlaylist(btn.getAttribute('data-nea-plid'), btn.getAttribute('data-nea-plname')));
        });
      });
    }
    // 导入某个歌单
    function importPlaylist(plId, plName) {
      toast('正在导入「' + (plName || '歌单') + '」…');
      neaLoadPlaylistTracks(plId, (tracks, err) => {
        if (err || !tracks) { toast('导入失败：' + (err || '无歌曲')); return; }
        neaAddTracks(tracks, 'default', plId, (r) => {
          let msg = '已导入 ' + r.added + ' 首';
          if (r.skipped) msg += '（跳过已有 ' + r.skipped + ' 首）';
          if (r.vip) msg += '（VIP 歌曲 ' + r.vip + ' 首未导入）';
          toast(msg);
        });
      });
    }
    // 导入「我喜欢的音乐」
    function importLiked() {
      const u = neaUser();
      if (!u) return;
      const st = document.getElementById('nea-liked-status');
      if (st) st.textContent = '导入中…';
      neaLoadLikedTracks(u.uid, (tracks, err) => {
        if (err || !tracks) { if (st) st.textContent = '失败'; toast('导入失败：' + (err || '无歌曲')); return; }
        neaAddTracks(tracks, 'default', (r) => {
          let msg = '已导入 ' + r.added + ' 首';
          if (r.skipped) msg += '（跳过已有 ' + r.skipped + ' 首）';
          if (r.vip) msg += '（VIP 歌曲 ' + r.vip + ' 首未导入）';
          if (st) st.textContent = '已导入 ' + r.added + ' 首';
          toast(msg);
        });
      });
    }
    render({ phase: 'init' });
  }
  // 歌单导入后的时长补全：先试官方 v6 歌单详情（含每曲 dt，经 CORS 代理，代理可用则
  // 一次全量补齐并刷新列表）；代理全挂则对剩余歌曲逐个 <audio> 探测（见 enqueueDurProbe）
  // v3.10.x：同一趟 v6 详情顺带识别 VIP/付费曲（fee=1/4）——meting 导入源不带 fee，
  // 拿到 v6 后把「本次新导入」的 VIP 从库里移除并提示；只动本批 addedIds，不碰已有歌曲
  // #709：把「本批 VIP/付费歌移出音乐库」收敛成共享助手——官方 v6 fee 路径与 meting 探测
  // 兜底路径（probeOneDuration onerror → confirmVipViaMeting）同口径：只动本批、正在播的
  // 先停、同一句提示。零机型分支。
  function removeBatchVipSongs(tracks) {
    if (!tracks || !tracks.length) return;
    // v3.33.x：开了「保留会员歌曲」就不再自动移除（导入后 v6 fee 路径 / meting 探测
    // 兜底路径都收敛到这里）——会员歌的播放已改走用户自己后端，不能反过来把它们删掉。
    if (neaKeepVip()) return;
    const vipIds = tracks.map(m => m.id);
    library = library.filter(x => vipIds.indexOf(x.id) < 0);
    if (currentId && vipIds.indexOf(currentId) >= 0) { teardownAudio(); currentId = null; updatePlayerBar(); renderLibrary(); }
    saveLibrary();
    renderPage();
    toast('已自动移除 ' + tracks.length + ' 首 VIP/付费歌曲（网页外链无法播放）');
  }
  // #709：meting type=url 单曲 VIP 二次确认——免费歌必 302→音频 CDN（r.redirected 或
  // content-type audio/*），VIP/失效歌返回 200 + 非音频正文且无跳转（与
  // resolveNeteaseDirectUrl 同判据）。fetch 失败/超时＝离线或服务不可达＝「未知」，
  // 一律按非 VIP 处理（宁可不删，绝不误删）。背景：歌单导入的 VIP 前置过滤依赖
  // 官方 v6 详情（走公共 CORS 代理），proxy.cors.sh 等已域名级失联（#700 实测）＝
  // 全机型 VIP 歌都不再被自动移除，只剩「可能为会员/失效歌曲」的播放失败提示，
  // 与常见问题里「歌单导入会自动移除这类歌曲」的承诺不符。
  function confirmVipViaMeting(id, cb) {
    let controller;
    try { controller = new AbortController(); } catch (e) { controller = null; }
    const timer = setTimeout(() => { try { controller && controller.abort(); } catch (e) {} }, 8000);
    fetch(neteaseMetingUrl(id), controller ? { signal: controller.signal } : undefined)
      .then(function (r) {
        clearTimeout(timer);
        var ct = '';
        try { ct = (r.headers && r.headers.get('content-type')) || ''; } catch (e) {}
        var free = !!(r.redirected || /^audio\//i.test(ct));
        setTimeout(function () {
          try { controller && controller.abort(); } catch (e) {}
          mochiSafeCancelBody(r);
        }, 0);
        cb(!free);
      })
      .catch(function () { clearTimeout(timer); cb(false); });
  }
  function enrichImportedDurations(id, trackIds) {
    const missing = trackIds.map(findTrack).filter(m => m && m.neteaseId && !m.duration);
    if (!missing.length) return;
    fetchV6Durations(id, function (durMap, feeMap) {
      if (durMap && Object.keys(durMap).length) {
        let any = false;
        missing.forEach(m => { if (durMap[m.neteaseId] && !m.duration) { m.duration = durMap[m.neteaseId]; any = true; } });
        if (any) { saveLibrary(); renderPage(); }
      }
      if (feeMap && Object.keys(feeMap).length) {
        const vipTracks = trackIds.map(findTrack).filter(m => m && m.neteaseId && (feeMap[m.neteaseId] === 1 || feeMap[m.neteaseId] === 4));
        removeBatchVipSongs(vipTracks); // #709：移除逻辑收敛到共享助手（meting 探测兜底同口径）
      }
      missing.forEach(m => { if (!m.duration) enqueueDurProbe(m); });
    });
  }
  // ================= 网易云歌曲时长补全（一次性加载） =================
  // v3.9.x：meting 系歌单接口不带时长，旧逻辑只有播放到那首歌时 loadedmetadata 才补，
  // 列表一直显示 00:00。这里用 <audio preload=metadata> 探测时长（与播放同源的 meting
  // URL，大陆直连、无需 CORS 代理、手机浏览器同样可用），并发 4 条后台跑，逐条写回
  // 并刷新界面，实现「导入后一次性把时长加载出来」；探测失败（如 VIP 歌）保持 00:00。
  function fetchV6Durations(id, cb) {
    const apiUrl = 'https://music.163.com/api/v6/playlist/detail?id=' + encodeURIComponent(String(id)) + '&n=1000&s=8';
    // v3.9.x：codetabs 已失效（超时），改用 proxy.cors.sh（Cloudflare Workers，稳定）
    const prox = [
      { p: 'https://proxy.cors.sh/', enc: false },
      { p: 'https://api.allorigins.win/raw?url=', enc: true }
    ];
    const out = {};
    const fees = {}; // v3.10.x：顺带收集 fee（1=VIP 4=购买专辑）供导入后移除本批 VIP
    let settled = false;
    const finish = () => { if (settled) return; settled = true; cb(out, fees); };
    prox.forEach(pr => {
      let controller;
      try { controller = new AbortController(); } catch (e) { controller = null; }
      const timer = setTimeout(() => { try { controller && controller.abort(); } catch (e) {} }, 6000);
      fetch(pr.p + (pr.enc ? encodeURIComponent(apiUrl) : apiUrl), controller ? { signal: controller.signal } : undefined)
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
        .then(txt => {
          clearTimeout(timer);
          try {
            const j = JSON.parse(txt);
            const pl = j && j.playlist;
            if (pl && Array.isArray(pl.tracks) && pl.tracks.length) {
              pl.tracks.forEach(s => {
                if (!s || !s.id) return;
                if (s.dt) out[String(s.id)] = Math.round(s.dt / 1000);
                fees[String(s.id)] = s.fee;
              });
              finish();
            }
          } catch (e) {}
        })
        .catch(() => { clearTimeout(timer); });
    });
    // 兜底：最多等 7s（代理全挂时快速收尾，交给音频探测）
    setTimeout(finish, 7000);
  }
  // ================= 网易云会员歌曲批量检测与清理 =================
  // v3.14.x：存量库清理入口——导入时的 VIP 过滤（importNeteasePlaylist/
  // enrichImportedDurations）只覆盖「当批新导入」且依赖代理可用，老歌单/代理失效那批
  // 漏网的会员歌（fee=1 VIP 专属 / 4 需购买专辑）留在库里，点播即失败。
  // FIX 2026-09-07 #254：原「经 CORS 代理查官方 fee」方案整体失效（proxy.cors.sh 域名
  // DNS 已注销=华为 nova8 Pro/Edge 及所有机型「去除VIP歌曲」点击必失败，allorigins 522、
  // corsproxy.io 401 更早——第三方公共代理是源源不断死掉的消耗品，修代理=按住葫芦浮起瓢）。
  // 改走 meting 播放同源通道逐首探测可播放性（与播放/时长探测同一依赖面：meting 活着
  // 播放才活着，本功能跟着活，不再有独立死点）：免费歌 meting ?type=url 302→网易 CDN
  // （r.redirected）或响应本身 audio/*；VIP/失效歌返回 200+空正文 text/html 且无跳转
  // （resolveNeteaseDirectUrl 同判据）。判不可播记 fee=1 沿用既有过滤语义；探测失败
  // 不记账，绝不把「没探到」当「免费」误删。并发 8 条 worker pool（同时长探测的
  // ERR_INSUFFICIENT_RESOURCES 防线，大库不全量并发），全部探完或 30s 兜底收口。
  function fetchNeteaseFees(ids, cb) {
    if (!ids || !ids.length) { cb({}, false); return; }
    const out = {};
    const queue = ids.slice();
    let settled = false;
    let active = 0;
    let probed = 0; // 拿到判定（可播/不可播）的歌数；0=一首都没探到=检测失败
    const finish = (ok) => { if (settled) return; settled = true; cb(out, ok); };
    function probeOneFee(id, done) {
      let controller;
      try { controller = new AbortController(); } catch (e) { controller = null; }
      const timer = setTimeout(() => { try { controller && controller.abort(); } catch (e) {} }, 8000);
      fetch(neteaseMetingUrl(id), controller ? { signal: controller.signal } : undefined)
        .then(function (r) {
          clearTimeout(timer);
          var ct = '';
          try { ct = (r.headers && r.headers.get('content-type')) || ''; } catch (e) {}
          // 与 resolveNeteaseDirectUrl 同判据：VIP/失效歌 200+空正文无 302；免费歌 302→CDN
          var playable = !!(r.redirected || /^audio\//i.test(ct));
          done(playable ? 0 : 1); // 0=免费可播；1=不可播（会员/付费/失效）——响应头即同步记账
          // 异步 abort+cancel body 只作资源清理（防「BodyStreamBuffer was aborted」
          // 未处理 rejection 刷诊断错误环，同 resolveNeteaseDirectUrl 口径）；
          // 记账不进延迟定时器：无头/后台页定时器会被节流拖到分钟级（T4/T8 实测）
          setTimeout(function () {
            try { controller && controller.abort(); } catch (e) {}
            mochiSafeCancelBody(r); // #284：cancel() 拒绝安全（见函数头注释）
          }, 0);
        })
        .catch(function () { clearTimeout(timer); done(null); }); // null=没探到，绝不冒充免费
    }
    function probeNext() {
      while (!settled && active < 8 && queue.length) {
        const id = queue.shift();
        active++;
        probeOneFee(id, function (fee) {
          active--;
          if (typeof fee === 'number') { out[id] = fee; probed++; }
          if (!queue.length && active === 0) finish(probed > 0);
          else probeNext();
        });
      }
      if (settled && active === 0) finish(probed > 0);
    }
    probeNext();
    // 兜底：30s 全局收口（大库逐首探测总上限；届时已探到的部分照常出结果）
    setTimeout(function () { finish(probed > 0); }, 30000);
  }
  let vipCleanBusy = false; // #254 逐首探测在大库上可持续数十秒，防连点叠加多轮请求
  // v3.33.x：「保留会员歌曲」开关联动——开着时隐藏「清理会员歌曲」按钮（否则一键把你
  // 特意保留的会员歌全删了）。关闭开关后按钮恢复。renderPage 与开关切换时各调一次。
  function syncKeepVipTools() {
    const btn = document.getElementById('music-vip-clean');
    // .sm-tool 自带 display:flex，[hidden] 被作者样式盖过，只能用内联 display 控制显隐
    if (btn) btn.style.display = neaKeepVip() ? 'none' : '';
  }
  function openVipClean() {
    if (vipCleanBusy) { toast('正在探测中，请稍候…'); return; }
    // v3.33.x：开着「保留会员歌曲」＝你要留着会员歌走自己的后端播，清理入口直接作废
    if (neaKeepVip()) { toast('已开启「保留会员歌曲」，不再清理会员歌曲'); return; }
    const candidates = library.filter(m => m && m.neteaseId && m.source === 'url');
    if (!candidates.length) { toast('音乐库里没有网易云链接歌曲'); return; }
    const uniqueIds = [];
    candidates.forEach(m => { if (uniqueIds.indexOf(m.neteaseId) < 0) uniqueIds.push(m.neteaseId); });
    vipCleanBusy = true;
    toast('正在探测 ' + uniqueIds.length + ' 首歌曲的播放可用性…');
    fetchNeteaseFees(uniqueIds, (fees, ok) => {
      vipCleanBusy = false;
      if (!ok || !Object.keys(fees).length) { toast('检测失败：播放探测服务暂不可用，请稍后重试'); return; }
      const vip = candidates.filter(m => fees[m.neteaseId] === 1 || fees[m.neteaseId] === 4);
      if (!vip.length) { toast('未发现会员/付费歌曲'); return; }
      const shown = vip.slice(0, 30);
      const more = vip.length - shown.length;
      if (!window.openTCPanel) return;
      window.openTCPanel('清理会员歌曲', '' +
        '<div class="sm-fld-hint" style="margin-bottom:8px">以下 ' + vip.length + ' 首经播放探测不可用（会员/付费歌曲网页外链无法播放，或链接已失效），可移除出音乐库：</div>' +
        shown.map(m => '<div class="sm-song" data-id="' + m.id + '">' + songIcoHtml(m) +
          '<div class="sm-song-info"><div class="sm-song-name">' + esc(m.name || '未知歌曲') + '</div>' +
          '<div class="sm-song-sub">' + esc(m.artist || '未知歌手') + '</div></div></div>').join('') +
        (more > 0 ? '<div class="sm-fld-hint" style="margin-top:6px">…还有 ' + more + ' 首，一并移除</div>' : '') +
        '<div class="mail-actions"><button class="cc-tool" id="sm-vip-cancel">取消</button><button class="cc-tool" id="sm-vip-ok">移除 ' + vip.length + ' 首</button></div>');
      document.getElementById('sm-vip-cancel').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
      document.getElementById('sm-vip-ok').addEventListener('click', () => {
        const vipIds = vip.map(m => m.id);
        library = library.filter(m => vipIds.indexOf(m.id) < 0);
        if (currentId && vipIds.indexOf(currentId) >= 0) { teardownAudio(); currentId = null; }
        saveLibrary();
        document.getElementById('tc-mask').hidden = true;
        renderPage();
        toast('已移除 ' + vip.length + ' 首会员/付费歌曲');
      });
    });
  }
  function updateDurUI(id, dur) {
    if (!dur) return;
    const txt = fmtDur(dur);
    document.querySelectorAll('#music-lib-list .sm-song, #tc-body .sm-song').forEach(row => {
      if (row.dataset.id === id) {
        const el = row.querySelector('.sm-song-dur');
        if (el) el.textContent = txt;
      }
    });
  }
  const durProbeQueue = [];
  const DUR_PROBE_CONCURRENCY = 4;
  let durProbeActive = 0;
  // v3.10.x：旧实现用 running 标志 + 固定 4 次 next() 起池，但 enqueue 是同步循环，
  // 队列被 next() 同步排空后 running 被提前清掉，后续每首歌都各自再起一批——
  // 大歌单几百首同时探测，12s 超时内大多拿不到连接 → 时长全 00:00。
  // 改为真正的 worker pool：active 计数 + 泵，任意时刻最多 4 条在探。
  function enqueueDurProbe(m) {
    if (!m || !m.neteaseId || m.duration > 0) return;
    if (durProbeQueue.some(x => x.id === m.id)) return;
    durProbeQueue.push(m);
    pumpDurProbe();
  }
  function pumpDurProbe() {
    while (durProbeActive < DUR_PROBE_CONCURRENCY && durProbeQueue.length) {
      const m = durProbeQueue.shift();
      durProbeActive++;
      probeOneDuration(m, function () { durProbeActive--; pumpDurProbe(); });
    }
  }
  function probeOneDuration(m, done) {
    let tmp = null;
    let finished = false;
    const timer = setTimeout(() => finish(0), 12000);
    function finish(dur) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { if (tmp) { tmp.onerror = null; tmp.onloadedmetadata = null; tmp.removeAttribute('src'); tmp.load(); } } catch (e) {}
      if (dur > 0) {
        const mm = findTrack(m.id);
        if (mm && !mm.duration) {
          mm.duration = dur;
          saveLibrarySoon();
          updateDurUI(m.id, dur);
        }
      }
      done();
    }
    try {
      tmp = new Audio();
      // v3.9.x：与播放同设 no-referrer——网易云 CDN 防盗链带 Referer 返回 403，
      // 探测不设则 onerror → duration 永远补不上（歌单导入后全显示 00:00）
      try { tmp.referrerPolicy = 'no-referrer'; } catch (e) {}
      tmp.preload = 'metadata';
      tmp.onloadedmetadata = function () { finish(tmp.duration || 0); };
      tmp.onerror = function () {
        // #709：探测失败≠都是 VIP（断网/超时也走这里）——对歌单导入的歌用 meting
        // type=url 二次确认后再移除（免费歌必 302→音频 CDN；确认离线时不删）。
        // 只对 sm_pl_ 批次生效＝与官方 v6 fee 路径同口径（FAQ 承诺「歌单导入会自动
        // 移除 VIP」）；单曲链接导入维持既有「播放失败提示/移出窗」文档口径。
        // 二次请求只花在已确认放不出声的歌上，健康歌零额外请求。
        finish(0);
        if (m && m.neteaseId && /^sm_pl_/.test(m.id) && !m._vipChecked && findTrack(m.id)) {
          m._vipChecked = true;
          confirmVipViaMeting(m.neteaseId, function (isVip) {
            if (!isVip) return;
            const mm = findTrack(m.id);
            if (mm) removeBatchVipSongs([mm]);
          });
        }
      };
      tmp.src = neteaseMetingUrl(m.neteaseId);
    } catch (e) { finish(0); }
  }
  function probeAllMissingDurations() {
    // v3.26.x：只探测已渲染（窗口化）歌曲的时长，避免对几千首歌发起网络请求导致 ERR_INSUFFICIENT_RESOURCES
    libSongsFor(libFilter).slice(0, libRenderShown).forEach(m => { if (m && m.neteaseId && !m.duration) enqueueDurProbe(m); });
  }
  // ================= 网易云歌曲封面补全（列表/小组件共用，并发节流） =================
  // v3.9.x：链接添加/批量导入的单曲没有封面 → 导入后/播放时/打开音乐页时后台拉取
  //（fetchNeteaseCover，meting type=song）。并发 3 条排队，_coverLoading 防重复请求，
  // 拉到后写回 cover 并局部刷新封面图标（不整页重渲染），正在播放的同步刷新桌面小组件。
  let coverQueueRunning = false;
  const coverQueue = [];
  const COVER_CONCURRENCY = 3;
  function enqueueCoverFetch(m) {
    if (!m || !m.neteaseId || m.cover || m._coverLoading) return;
    if (coverQueue.some(x => x.id === m.id)) return;
    m._coverLoading = true;
    coverQueue.push(m);
    if (coverQueue.length <= COVER_CONCURRENCY) runCoverQueue();
  }
  function runCoverQueue() {
    if (coverQueueRunning) return;
    coverQueueRunning = true;
    const next = () => {
      if (!coverQueue.length) { coverQueueRunning = false; return; }
      const m = coverQueue.shift();
      fetchNeteaseCover(m.neteaseId, (pic) => {
        const mm = findTrack(m.id);
        if (mm) {
          mm._coverLoading = false;
          if (pic && !mm.cover) {
            mm.cover = pic;
            saveLibrarySoon();
            updateCoverUI(m.id);
            if (mm.id === currentId) setWidgetCover(mm);
          }
        }
        next();
      });
    };
    for (let i = 0; i < COVER_CONCURRENCY; i++) next();
  }
  function ensureSongCover(m) { enqueueCoverFetch(m); }
  function ensureMissingCovers() {
    // v3.26.x：只补已渲染（窗口化）歌曲的封面，避免对几千首歌发起网络请求导致 ERR_INSUFFICIENT_RESOURCES
    libSongsFor(libFilter).slice(0, libRenderShown).forEach(m => {
      if (!m) return;
      if (m.neteaseId && !m.cover) enqueueCoverFetch(m);
      // v3.26.x #216：已有封面但是代理 URL 的存量歌，顺路迁移成网易 CDN 直链
      else if (m.cover && COVER_PROXY_RE.test(m.cover)) enqueueCovMig(m);
    });
    // v3.26.x #216：歌单封面同批迁移（歌单个数少，不窗口化）
    playlists.forEach(pl => { if (pl && pl.cover && COVER_PROXY_RE.test(pl.cover)) enqueueCovMig(pl); });
  }
  // 局部刷新某首歌曲在列表/歌单面板里的封面图标（has-cov 与正常渲染一致，图标丢弃）
  function updateCoverUI(id) {
    const m = findTrack(id);
    if (!m || !m.cover) return;
    document.querySelectorAll('#music-lib-list .sm-song, #tc-body .sm-song').forEach(row => {
      if (row.dataset.id === id) {
        const ico = row.querySelector('.sm-song-ico');
        if (ico) {
          ico.className = 'sm-song-ico has-cov';
          ico.style.backgroundImage = 'url(\'' + m.cover + '\')';
          ico.innerHTML = '';
        }
      }
    });
  }
  // ================= 存量封面代理 URL 迁移（#216） =================
  // v3.26.x #216：历史数据把封面存成 meting 图片代理 URL（第三方单点，挂了全部封面
  // 一起丢）。只迁已渲染窗口内的歌 + 全部歌单，逐步解析成网易 CDN 直链写回；解析
  // 失败原样保留，下次打开音乐页继续自愈。串行一条一条来，不与播放/时长探测抢带宽。
  // in-flight 用 Set 记不落盘（_coverLoading 式布尔会随库序列化，中途退出卡 true 永不再补）。
  var COVER_PROXY_RE = /^https?:\/\/api\.injahow\.cn\/meting\/\?[^]*type=pic/i;
  const covMigInflight = new Set();
  let covMigBusy = false;
  const covMigQueue = [];
  function enqueueCovMig(m) {
    if (!m || !m.cover || !COVER_PROXY_RE.test(m.cover) || covMigInflight.has(m.id)) return;
    covMigInflight.add(m.id);
    covMigQueue.push(m);
    runCovMig();
  }
  function runCovMig() {
    if (covMigBusy) return;
    const m = covMigQueue.shift();
    if (!m) return;
    covMigBusy = true;
    resolveCoverDirect(m.cover, function (direct) {
      covMigInflight.delete(m.id);
      covMigBusy = false;
      if (direct && direct !== m.cover && !COVER_PROXY_RE.test(direct)) {
        m.cover = direct;
        if (String(m.id).indexOf('spl_') === 0) savePlaylists(); else saveLibrarySoon();
        syncSnapshotCovers(m.id, direct);
        if (findTrack(m.id)) {
          updateCoverUI(m.id);
          if (m.id === currentId) setWidgetCover(m);
        }
      }
      if (covMigQueue.length) runCovMig();
    });
  }
  // v3.26.x #216：歌库迁移完顺带把历史/TA收藏快照里同一首歌的代理封面一起换成直链
  //（快照冗余是 #99/v3.9.x 设计，只换 URL 不动结构）
  function syncSnapshotCovers(sid, cov) {
    let hch = false;
    history.forEach(x => { if (x && x.trackId === sid && x.cover && COVER_PROXY_RE.test(x.cover)) { x.cover = cov; hch = true; } });
    myHistory.forEach(x => { if (x && x.trackId === sid && x.cover && COVER_PROXY_RE.test(x.cover)) { x.cover = cov; hch = true; } });
    if (hch) { saveHistory(); saveMyHistory(); }
    let tch = false;
    const tl = taFavList();
    tl.forEach(x => { if (x && x.id === sid && x.cover && COVER_PROXY_RE.test(x.cover)) { x.cover = cov; tch = true; } });
    if (tch) saveTaFavList(tl);
  }
  // 串行导入多个歌单（避免并发刷爆网络）
  function importPlaylistIds(ids, cb, targetPl) {
    let total = 0, plOk = 0, plFail = 0, skipped = 0, vip = 0, miss = 0;
    const next = (i) => {
      if (i >= ids.length) { cb({ total: total, plOk: plOk, plFail: plFail, skipped: skipped, vip: vip, miss: miss }); return; }
      importNeteasePlaylist(ids[i], (res) => {
        if (res.ok) { plOk++; total += res.added; skipped += res.skipped; vip += res.vip || 0; miss += res.miss || 0; }
        else plFail++;
        next(i + 1);
      }, targetPl);
    };
    next(0);
  }

  // 本地上传（多个文件，存储到 IndexedDB）
  // v3.6.x：改存 Blob（不再存 base64 dataURL 字符串）——夸克等浏览器对
  // `<audio src="data:...">`（尤其大段 base64）播放失效，Blob + 对象 URL 是标准播放方案
  // ================= 添加歌曲 =================
  // #607：用户反复误以为「QQ音乐 / 酷狗等其他 App 里的歌能直接导入」——三个导入面板
  // 统一挂这句声明（集中一处，免得各面板各写一版、日后漂移）。事实依据：导入识别链
  // 只有网易云一套（extractNeteaseSongId / extractPlaylistId），其他 App 的分享链接
  // 会被当普通 URL 原样收下，而它打开是网页不是音频文件，必然放不出声。
  const OTHER_APP_LINK_HINT = '<b>✕ 不支持其他 App 的分享链接：</b>QQ音乐 / 酷狗 / 酷我 / 咪咕 / B站 / YouTube / Spotify / Apple Music 等 App 的「分享」链接，点开是网页、不是音频文件，导进来也放不出声。要用这些歌，得先把音频文件拿到手机里（走「上传音乐」）。<br>';
  // 作者直派：链接导入要标红提醒「直接导入网易云歌单链接即可」；同 #607 集中一处，两个链接导入面板共用
  const PLAYLIST_LINK_REMIND = '<b style="color:var(--danger-ink,#a32d2d)">⚠ 直接导入网易云歌单链接即可</b><br>';
  function triggerUpload() {
    if (!window.openTCPanel) { localPlId = 'default'; }
    // v3.x：本地上传前先选目标「播放列表（歌单）」——不再一律存进默认「我的音乐库」
    window.openTCPanel('添加本地音乐', '' +
      '<div class="sm-form">' +
      '<div class="sm-fld"><label>上传到播放列表</label><select class="tc-input" id="sm-local-pl">' + targetPlOptions() + '</select></div>' +
      // #700：说明纠错（用户实报「音乐里本地上传说明有错误」+ 多机型「导入一直不成功」）——
      // 旧文案让用户「先把它下载成音频文件再上传」，但音乐 App 里下载/缓存的歌曲文件
      // 大多带加密（ncm/mflac/mgg/kgm 等，即使扩展名是 .mp3/.flac/.m4a 也放不出声），
      // 无损 .m4a（ALAC）安卓 Chromium 也不支持——照旧文案操作必然「导入成功却放不出」。
      // #1461 作者直派：⚠ 警示整段标红（var(--danger-ink)，同下方 PLAYLIST_LINK_REMIND 惯例），
      // 并点名 QQ音乐/网易云下载歌曲有加密的实例（作者口径的实例句，一字不可丢）。
      '<div class="sm-fld-hint">选择一首或多首本地音频（mp3 / m4a / aac / ogg / wav / flac）存放进上面的歌单；选「新建歌单」可先建一个歌单再上传。<br>整首音乐已经存在手机里（自己转换 / 无版权保护的下载 / 录音等）时用这里；如果歌还在别的 App 里（QQ音乐 / 酷狗 / B站 等），App 的「分享」链接不能直接导入。<br><span style="color:var(--danger-ink,#a32d2d)"><b>⚠ 文件必须是不加密的标准音频：</b>音乐 App 里下载 / 缓存的歌曲文件大多带了加密，即使扩展名是 .mp3 / .flac / .m4a 也放不出声；无损 .m4a（ALAC 编码）部分浏览器也不支持。举例：QQ音乐和网易云里下载的歌曲都是有加密的，不在QQ音乐和网易云音乐本体应用里播放是无法播放的，只能自己转格式破解后才能在别的应用和本地播放。上传后点一下播放试试，放不出来的建议转成 <b>mp3</b>（兼容性最好）再上传。</span></div>' +
      '</div>' +
      '<div class="mail-actions"><button class="cc-tool" id="sm-local-cancel">取消</button><button class="cc-tool" id="sm-local-ok">选择文件上传</button></div>');
    document.getElementById('sm-local-cancel').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
    // FIX 2026-09-27 #1348c：这颗按钮是「面板每次打开现画出来的」（上面 openTCPanel 整块重画 innerHTML）
    // ＝#1323 那套「先丢一发点当学费、下一发才走得通」的自学层在这里结构性失效：学费那一发之后面板
    // 已经被入口自己关掉，再开时旧层随旧按钮一起没了。iPhone 16／iOS 26 实报「点击上传后软件没有反应，
    // 没有显示成功和失败，无变化」＝这一格从未弹过选择器。故在面板画好这一刻就把门铺上（走同一个
    // 模具、同一个宿主、同一口径），手指第一下就落在真 file input 上。
    // veto 必带：选「新建歌单」时这一发入口走的是 openModal 那条分支、并不请求选择器，闸会取消原生
    // 默认动作把这一发原样交回入口（不带 veto＝文件选择器和新建歌单弹窗一起弹＝吃掉产品功能）。
    try {
      if (window.mochiFilePickDoor) window.mochiFilePickDoor(document.getElementById('sm-local-ok'), {
        id: 'mochi-door-sm-local-ok', owner: 'mochi-music-local-pick',
        accept: 'audio/*,.mp3,.m4a,.aac,.ogg,.wav,.flac', multiple: true, veto: 1,
      });
    } catch (eD) {}
    document.getElementById('sm-local-ok').addEventListener('click', () => {
      resolveTargetPlSel('sm-local-pl', (pid) => {
        localPlId = pid || 'default';
        document.getElementById('tc-mask').hidden = true;
      // FIX 2026-09-18 #755：统一走 window.mochiFilePick（原实现 detached＋无 label＋accept 迟到，
      // #700 用户就报过多机型「导入一直不成功」——同一族病灶的音频面）
      window.mochiFilePick({
        id: 'mochi-music-local-pick', accept: 'audio/*,.mp3,.m4a,.aac,.ogg,.wav,.flac', multiple: true,
        onFiles: (files) => {
          if (!files.length) { toast('没有取到音频文件，请再选一次'); return; }
          uploadFiles(files);
        }
      });
      });
    });
  }
  // #700：上传文件的真实 MIME——优先按文件头嗅探。安卓选择器对 .m4a 常回空 type 或
  // video/mp4，旧代码一律兜底 'audio/mpeg'，MP4/AAC 容器内容被标成 mpeg，严格校验
  // MIME 的内核会拒载；嗅探不出再信 file.type，再按扩展名猜，最后才 audio/mpeg。
  function sniffAudioMime(buf) {
    try {
      if (!(buf instanceof ArrayBuffer) || buf.byteLength < 12) return '';
      const u = new Uint8Array(buf, 0, Math.min(16, buf.byteLength));
      const ascii = (a, b) => { let s = ''; for (let i = a; i < b && i < u.length; i++) s += String.fromCharCode(u[i]); return s; };
      if (ascii(4, 8) === 'ftyp') return 'audio/mp4';
      if (ascii(0, 4) === 'fLaC') return 'audio/flac';
      if (ascii(0, 4) === 'OggS') return 'audio/ogg';
      if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
      if (ascii(0, 3) === 'ID3') return 'audio/mpeg';
      if (u[0] === 0xFF && (u[1] & 0xE0) === 0xE0) return ((u[1] & 0xF6) === 0xF0) ? 'audio/aac' : 'audio/mpeg';
    } catch (e) {}
    return '';
  }
  function mimeFromName(n) {
    const e = ((/\.([a-z0-9]+)$/i.exec(String(n || '')) || [])[1] || '').toLowerCase();
    return { mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac' }[e] || '';
  }
  function localFileMime(file, buf) {
    return sniffAudioMime(buf) || file.type || mimeFromName(file.name) || 'audio/mpeg';
  }
  function uploadFiles(files) {
    const list = Array.from(files);
    if (!list.length) return;
    toast('正在上传 ' + list.length + ' 首音乐…');
    // v3.6.x：改为逐个文件串行处理——原来 N 个文件并行 FileReader.readAsArrayBuffer
    //（每个都把整段音频读进内存）+ 并行 idbSet 写 Blob，多首几十 MB 音乐同时进行时
    // 内存峰值 N 倍、GC 频繁，主线程被长阻塞（用户反馈 iQOO/QQ浏览器：添加音乐后
    // 页面卡顿、「已上传」弹窗一直不消失——2s 隐藏定时器被阻塞延迟）。
    // 串行后主线程不再长阻塞；每文件 3s 时长读取超时兜底——个别格式/内核不触发
    // loadedmetadata/error 时（原逻辑 pending 永远 >0）也不会卡住队列，
    // 最后一个文件完成时必然弹出「已上传 N 首音乐」替换掉「正在上传…」提示。
    // v3.6.x：Via/OPPO 等老内核 IndexedDB 不支持 Blob 结构化克隆——存 Blob 会静默失败，
    // 列表里有歌但播放时读不到音频。写入失败自动回退存 dataURL 字符串（老内核 100% 支持，
    // 播放路径 dataUrlToBlob 会转回 Blob 播）。readAsArrayBuffer 失败同样回退 readAsDataURL。
    let idx = 0;
    let probeBad = 0; // #700：导入时浏览器就解不动的文件数（加密格式/编码不支持）
    const done = () => {
      saveLibrary(); renderPage();
      // #700：探测出放不了的文件在完成提示里如实说（旧行为一律报「已上传」成功）
      if (probeBad) toast('已上传 ' + list.length + ' 首音乐，其中 ' + probeBad + ' 首本机浏览器可能放不了（加密格式或编码不支持）——放不了的建议转成 mp3 再重新上传');
      else toast('已上传 ' + list.length + ' 首音乐（点歌曲右侧 ⋯ 可设置封面）');
    };
    const readFile = (file, cb, failCb) => {
      const r1 = new FileReader();
      r1.onload = () => { if (r1.result instanceof ArrayBuffer) cb(r1.result, true); else cb(r1.result, false); };
      r1.onerror = () => {
        // ArrayBuffer 读取失败 → 回退 DataURL（最老内核也支持）
        const r2 = new FileReader();
        r2.onload = () => cb(r2.result, false);
        r2.onerror = failCb;
        try { r2.readAsDataURL(file); } catch (e) { failCb(); }
      };
      try { r1.readAsArrayBuffer(file); } catch (e) { failCb(); }
    };
    const storePayload = (id, file, buf) => {
      // 优先 Blob（紧凑）；ArrayBuffer 成功 → Blob；否则原样（dataURL 字符串）
      const payload = buf instanceof ArrayBuffer ? new Blob([buf], { type: localFileMime(file, buf) }) : buf;
      const key = MUSIC_PREFIX + ':music-file:' + id;
      const toDataUrl = (cb) => {
        const fr = new FileReader();
        fr.onload = () => cb(fr.result);
        fr.onerror = () => cb(null);
        const src = payload instanceof Blob ? payload : new Blob([buf], { type: localFileMime(file, buf) });
        try { fr.readAsDataURL(src); } catch (e) { cb(null); }
      };
      // localStorage 最终兜底：直接写（绕过 xyStore 大键只进 IDB 的限制）；
      // 播放读取路径（store.get('music-file:'+id)）会查 localStorage，数据不丢。
      // 超 5MB 配额时写失败 → 明确提示，用户知道原因而不是无声失败
      const saveToLocal = (dv) => {
        if (!dv) { saveLibrarySoon(); return; }
        try {
          localStorage.setItem(key, dv);
        } catch (e) {
          try { toast('存储空间不足，部分音乐可能无法播放'); } catch (e2) {}
        }
        saveLibrarySoon();
      };
      // dataURL 字符串 → 先试 IDB，失败再落 localStorage
      const saveStrFallback = (dv) => {
        if (!dv) { saveLibrarySoon(); return; }
        if (window.idbSet) {
          window.idbSet(key, dv).then(ok2 => { if (ok2) saveLibrarySoon(); else saveToLocal(dv); }).catch(() => saveToLocal(dv));
        } else {
          saveToLocal(dv);
        }
      };
      // v3.6.x：IDB 完全不可用（file:// 本地打开、部分国产浏览器）→ 直接 dataURL 存 localStorage
      if (!window.indexedDB || !window.idbSet) {
        toDataUrl(saveToLocal);
        return;
      }
      window.idbSet(key, payload).then(ok => {
        if (ok) { saveLibrarySoon(); return; }
        // Blob 写入失败（老内核不支持 Blob 克隆）→ 转 dataURL 字符串重存
        toDataUrl(saveStrFallback);
      }).catch(() => {
        toDataUrl(saveStrFallback);
      });
    };
    const next = function () {
      if (idx >= list.length) { done(); return; }
      const file = list[idx++];
      if (file.size > 50 * 1024 * 1024) { toast('「' + file.name + '」超过 50MB，已跳过'); next(); return; }
      readFile(file, function (buf) {
        const id = 'sm_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
        const name = file.name.replace(/\.[^.]+$/, '');
        const item = { id: id, name: name, artist: '', url: '', source: 'local', duration: 0, playlistId: localPlId || 'default', addedAt: Date.now() };
        library.push(item);
        const payload = buf instanceof ArrayBuffer ? new Blob([buf], { type: localFileMime(file, buf) }) : buf;
        localBlobCache[id] = payload; // v3.29.x 内存缓存：playTrack 同步读取保留用户手势
        // 尝试读取时长（读不到也能播放；3s 超时兜底，不阻塞队列）
        const tmp = document.createElement('audio');
        tmp.preload = 'metadata';
        let tmpUrl = null;
        let metaTimer = null;
        let settled = false;
        const cleanupTmp = () => {
          try { if (tmpUrl) URL.revokeObjectURL(tmpUrl); } catch(e) {}
          try { tmp.src = ''; tmp.load(); } catch(e) {}
        };
        const finishMeta = () => {
          if (settled) return;
          settled = true;
          if (metaTimer) clearTimeout(metaTimer);
          cleanupTmp();
          next();
        };
        tmp.onloadedmetadata = function () {
          const m = findTrack(id);
          if (m && tmp.duration) { m.duration = tmp.duration; }
          finishMeta();
        };
        tmp.onerror = function () {
          // #700：导入当场就知道浏览器解不动这个文件（加密格式/不支持的编码）——
          // 标记到歌曲上（列表出「放不了」徽标）并在完成 toast 里计数，不让用户
          // 顶着「已上传」的成功提示反复重传（同一首歌在 IDB 存两份的教训）。
          probeBad++;
          const it = findTrack(id);
          if (it) { try { it.probeFail = 1; } catch (e) {} }
          finishMeta();
        };
        metaTimer = setTimeout(finishMeta, 3000);
        if (payload instanceof Blob) {
          tmpUrl = URL.createObjectURL(payload);
          tmp.src = tmpUrl;
        } else {
          tmp.src = payload;
        }
        // 存储（异步写 IDB，不阻塞队列；Blob 失败自动回退字符串）
        storePayload(id, file, buf);
      }, function () { next(); });
    };
    next();
  }

  // 链接添加（网易云 ID / 直链）
  // v3.6.x：输入值读取兜底——部分国产浏览器（Via 等）对 contenteditable 转换器
  // （mobile-adapt.js 的 ce-box）的 input.value 代理支持不完整，读出来是空，
  // 表现为「输入了内容却提示请输入/添加失败」。这里优先走代理，读空时直接
  // 从 ce-box 取 innerText/textContent 兜底。
  function readCeInput(id) {
    const el = document.getElementById(id);
    if (!el) return '';
    try {
      const v = el.value;
      if (v !== undefined && v !== null && String(v).trim()) return String(v).trim();
    } catch (e) {}
    try {
      const box = el.__ceBox || (el.parentNode && el.parentNode.querySelector('.ce-box[data-for="' + (el.id || '') + '"]'));
      if (box) {
        const t = (box.innerText !== undefined ? box.innerText : box.textContent) || '';
        if (t.trim()) return t.trim();
      }
    } catch (e) {}
    return '';
  }
  // 生成"导入到歌单"下拉选项：我的音乐库 + 已有歌单 + 新建
  function targetPlOptions() {
    return '<option value="default">我的音乐库</option>' +
      playlists.map(p => '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('') +
      '<option value="__new__">＋ 新建歌单…</option>';
  }
  // 解析目标歌单：选"新建"时弹窗输入歌单名，创建后回调新歌单 id；否则直接回调选中 id
  function resolveTargetPlaylist(cb) {
    const sel = document.getElementById('sm-target-pl');
    if (!sel) { cb('default'); return; }
    const pid = sel.value;
    if (pid === '__new__') {
      if (!window.openModal) { cb('default'); return; }
      window.openModal('新建歌单', '', (name) => {
        name = (name || '').trim();
        if (!name) { toast('请输入歌单名称'); return; }
        const newId = 'spl_' + Date.now();
        playlists.push({ id: newId, name: name, createdAt: Date.now() });
        savePlaylists();
        cb(newId);
      });
    } else {
      cb(pid);
    }
  }
  // 解析指定下拉（按 id）的目标歌单：选"新建"时弹窗建歌单，否则回调所选 id（本地上传用）
  function resolveTargetPlSel(selId, cb) {
    const sel = document.getElementById(selId);
    if (!sel) { cb('default'); return; }
    const pid = sel.value;
    if (pid === '__new__') {
      if (!window.openModal) { cb('default'); return; }
      window.openModal('新建歌单', '', (name) => {
        name = (name || '').trim();
        if (!name) { toast('请输入歌单名称'); return; }
        const newId = 'spl_' + Date.now();
        playlists.push({ id: newId, name: name, createdAt: Date.now() });
        savePlaylists();
        cb(newId);
      });
    } else {
      cb(pid);
    }
  }
  function openAddUrl() {
    if (!window.openTCPanel) return;
    window.openTCPanel('添加链接音乐', '' +
      '<div class="sm-form">' +
      '<div class="sm-fld"><label>歌曲名称</label><input class="tc-input" id="sm-url-name" placeholder="可留空，识别后自动补全"></div>' +
      '<div class="sm-fld"><label>歌手</label><input class="tc-input" id="sm-url-artist" placeholder="可留空"></div>' +
      '<div class="sm-fld"><label>网易云歌曲ID 或 链接 / 音乐直链</label><textarea class="tc-input" id="sm-url-link" rows="3" placeholder="如 2064961530&#10;或 https://music.163.com/#/song?id=xxx&#10;每行一个，支持批量"></textarea></div>' +
      '<div class="sm-fld"><label>导入到歌单</label><select class="tc-input" id="sm-target-pl">' + targetPlOptions() + '</select></div>' +
      '<div class="sm-fld-hint">' + PLAYLIST_LINK_REMIND + '<b>可填 3 类：</b>① 网易云歌曲数字 ID（如 2064961530）；② <b>完整网易云链接</b>（如 music.163.com/#/song?id=xxx、song/media/outer/url?id=xxx.mp3、分享短链 163cn.tv/xxx），都会自动识别导入，不用手动填 ID；③ <b>音频文件直链</b>（点开就是音频本身、以 .mp3 / .m4a 等结尾的 URL，需 https）。支持批量：每行一个 ID 或链接；批量时歌曲名/歌手自动识别，可不填。<br>粘贴歌单分享链接（music.163.com/playlist?id=xxx 或 #/playlist?id=xxx）自动导入整个歌单。<br>' + OTHER_APP_LINK_HINT + '<span style="opacity:.75">⚠ 链接上传的 VIP/付费歌曲无法播放（仅免费歌曲可播）；歌单导入受网络环境影响，失败可稍后重试</span></div>' +
      '</div>' +
      '<div class="mail-actions"><button class="cc-tool" id="sm-url-cancel">取消</button><button class="cc-tool" id="sm-url-ok">确认添加</button></div>');
    document.getElementById('sm-url-cancel').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
    document.getElementById('sm-url-ok').addEventListener('click', () => {
      // v3.6.x：修复——原用 const 声明 name，第 307 行「名称留空时补全」对其重新赋值，
      // 会抛 TypeError（Assignment to constant variable），导致「链接音乐添加」整体失效
      let name = readCeInput('sm-url-name');
      const artist = readCeInput('sm-url-artist');
      const raw = readCeInput('sm-url-link');
      if (!raw) { toast('请输入网易云ID或音乐链接'); return; }
      resolveTargetPlaylist((targetPl) => {
        // v3.8.x：支持批量——一次粘贴多行，每行一个网易云 ID / 音乐链接，逐条导入；
        // 多行时忽略「歌曲名称/歌手」输入（每首自动识别歌名/歌手）
        const lines = raw.split(/\r?\n+/).map(s => s.trim()).filter(Boolean);
        if (!lines.length) { toast('请输入网易云ID或音乐链接'); return; }
        const isBatch = lines.length > 1;
        // v3.8.x：歌单分享链接自动识别——含 playlist?id= 的行走整歌单导入，其余行照常导入
        const playlistIds = [];
        const trackLines = [];
        lines.forEach(ln => {
          const plId = extractPlaylistId(ln);
          if (plId) { if (playlistIds.indexOf(plId) < 0) playlistIds.push(plId); }
          else trackLines.push(ln);
        });
        // 普通 ID/链接行导入（单首或批量；歌单行混排时复用）
        const addLinkLines = (lins, batchMode) => {
          let added = 0;
          lins.forEach((ln, li) => {
            // v3.9.x：统一提取——纯数字 / #/song?id=xxx / outer/url?id=xxx.mp3 等
            // 任意网易云链接 / 分享文本，都能自动识别出歌曲 ID
            const neteaseId = extractNeteaseSongId(ln);
            let url = ln;
            let nm = batchMode ? '' : name;
            if (neteaseId) {
              url = neteaseMetingUrl(neteaseId);
              if (!nm) nm = '网易云音乐-' + neteaseId;
            }
            // FIX 2026-09-22 #1036：http:// 直链入库前先升 https——https 页面下 http 资源
            // 必被混合内容拦截永久「自己失效」，原链若不支持 https 也只是从必死变试一把
            if (!neteaseId && /^http:\/\//i.test(url)) url = url.replace(/^http:\/\//i, 'https://');
            if (!/^(https?:\/\/|file:\/\/|data:|\/)/i.test(url)) return;
            const id = 'sm_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6) + '_' + li;
            const item = { id: id, neteaseId: neteaseId || '', name: nm, artist: batchMode ? '' : artist, url: url, source: 'url', duration: 0, playlistId: targetPl || 'default', addedAt: Date.now() };
            library.push(item);
            added++;
            if (neteaseId) {
              // v3.9.x：后台探测时长（识别歌名失败也不影响，时长单独补）+ 拉取歌曲封面
              enqueueDurProbe(item);
              ensureSongCover(item);
              fetchNeteaseInfo(neteaseId, info => {
                const m = findTrack(id);
                if (m && info && info.name) {
                  m.name = info.name;
                  if (info.artist) m.artist = info.artist;
                  if (info.duration && !m.duration) { m.duration = info.duration; updateDurUI(m.id, m.duration); }
                  saveLibrary();
                  renderPage();
                  if (!batchMode) toast('已识别：' + info.name + (info.artist ? ' - ' + info.artist : ''));
                }
              });
            } else if (isNetShortLink(ln)) {
              // 网易云分享短链：导入时异步解析出真实歌曲 ID，成功后复位该曲目的
              // neteaseId/url/歌名；失败保持现状（原样短链 + 播放兜底提示），不误改。
              resolveNetShortLink(ln, rid => {
                if (!rid) {
                  // #700：解析失败不再无声（proxy.cors.sh 等公共代理 2026-09 起域名级失联＝
                  // 全机型解析必败，旧版短链原样入库毫无提示，用户只知道「导进去放不了」）。
                  // 给出可执行替代路径：浏览器打开分享链接，从地址栏取完整链接 / 数字 ID。
                  toast('网易云分享链接解析失败：先用浏览器打开这条链接，再把地址栏里 music.163.com/song?id=数字 的完整链接或数字粘贴导入');
                  return;
                }
                const m = findTrack(id);
                if (m) {
                  m.neteaseId = rid;
                  m.url = neteaseMetingUrl(rid);
                  enqueueDurProbe(m);
                  ensureSongCover(m);
                  fetchNeteaseInfo(rid, info => {
                    const mm = findTrack(id);
                    if (mm && info && info.name) {
                      if (!mm.name || /^链接音乐$/.test(mm.name)) mm.name = info.name;
                      if (info.artist) mm.artist = info.artist;
                      if (info.duration && !mm.duration) mm.duration = info.duration;
                      saveLibrary();
                      renderPage();
                      if (!batchMode) toast('已识别：' + info.name + (info.artist ? ' - ' + info.artist : ''));
                    } else {
                      saveLibrary();
                      renderPage();
                    }
                  });
                }
              });
            }
          });
          if (!added) return;
          saveLibrary();
          document.getElementById('tc-mask').hidden = true;
          renderPage();
          if (!playlistIds.length) toast(batchMode ? '已批量添加 ' + added + ' 首链接音乐' : '链接音乐已添加');
        };
        if (playlistIds.length) {
          toast('正在导入 ' + playlistIds.length + ' 个歌单…');
          importPlaylistIds(playlistIds, (res) => {
            if (trackLines.length) addLinkLines(trackLines, isBatch);
            else { saveLibrary(); document.getElementById('tc-mask').hidden = true; renderPage(); }
            let msg = res.total
              ? '已导入 ' + res.plOk + ' 个歌单 / ' + res.total + ' 首' + (res.skipped ? '（跳过已有 ' + res.skipped + ' 首）' : '')
              : '歌单导入失败';
            if (res.vip) msg += '（VIP 歌曲 ' + res.vip + ' 首未导入）';
            if (res.miss) msg += '（数据源受限，另有 ' + res.miss + ' 首未取到，稍后重导同一链接可补齐）';
            if (res.plFail) {
              if (!res.total) {
                msg += '：可能为私密歌单、已失效或被浏览器拦截';
                // v3.26.x 收口第二批：UA 特判改读 device.js env.apiBlockedHint（唯一嗅探处）
                if (((window.mochiDevice || {}).env || {}).apiBlockedHint) msg += '（当前浏览器可能拦截了音乐 API，可换用 Safari 重试）';
                else msg += '，可稍后重试';
              } else {
                msg += '；' + res.plFail + ' 个失败（可能私密/已失效/被浏览器拦截）';
              }
            }
            toast(msg);
          }, targetPl);
          return;
        }
        addLinkLines(lines, isBatch);
      });
    });
  }

  // 批量导入（格式：歌曲名称 / 歌手 / 音乐直链URL，每首空一行）
  // v3.6.x：音乐直链URL 栏可直接填网易云数字 ID——自动拼装成网易云直链导入
  function openBatch() {
    if (!window.openTCPanel) return;
    window.openTCPanel('批量导入音乐', '' +
      '<div class="sm-fld-hint" style="margin-bottom:8px">' + PLAYLIST_LINK_REMIND + '<b>支持 3 种导入方式：</b><br>① <b>网易云歌单</b>：直接粘贴歌单分享链接（music.163.com/playlist?id=xxx 或 #/playlist?id=xxx），自动导入整个歌单；<br>② <b>网易云单曲</b>：每行一个歌曲数字 ID（如 2064961530），或<b>直接粘贴完整网易云链接</b>（如 music.163.com/#/song?id=xxx、song/media/outer/url?id=xxx.mp3），自动识别导入，不用手动填 ID；<br>③ <b>本地/直链</b>：按「歌曲名称 / 歌手 / 音乐直链URL」格式粘贴，每首歌空一行分隔（URL 栏同样支持直接贴网易云链接；直链要点开就是音频本身、以 .mp3 等结尾、需 https）。<br>' + OTHER_APP_LINK_HINT + '<br><span style="opacity:.75">⚠ 链接上传的 VIP/付费歌曲无法播放（仅免费歌曲可播）；歌单导入会自动移除 VIP/付费歌曲；歌单导入受网络环境影响（部分手机浏览器可能拦截），失败可稍后重试</span></div>' +
      '<textarea id="sm-batch-input" class="tc-input" rows="8" placeholder="网易云歌单链接：https://music.163.com/playlist?id=3778678&#10;网易云单曲链接：https://music.163.com/#/song?id=27538343&#10;或纯数字 ID：27538343&#10;&#10;歌曲名称：Baby&#10;歌手：EXO-K&#10;音乐直链URL：http://music.163.com/song/media/outer/url?id=27538343.mp3"></textarea>' +
      '<div class="sm-fld"><label>导入到歌单</label><select class="tc-input" id="sm-target-pl">' + targetPlOptions() + '</select></div>' +
      '<div class="mail-actions"><button class="cc-tool" id="sm-batch-cancel">取消</button><button class="cc-tool" id="sm-batch-ok">开始导入</button></div>');
    document.getElementById('sm-batch-cancel').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
    document.getElementById('sm-batch-ok').addEventListener('click', () => {
      const raw = readCeInput('sm-batch-input');
      if (!raw) { toast('请输入内容'); return; }
      resolveTargetPlaylist((targetPl) => {
        // v3.8.x：无标签纯链接模式——整段没有「名称：xxx」式标签时，按每行一个
        // 网易云 ID / 音乐链接导入（标签行以 歌曲名称：/name: 开头，链接含 :// 不算标签）
        const rawLines = raw.split(/\r?\n+/).map(s => s.trim()).filter(Boolean);
        // v3.8.x：歌单分享链接识别（含 playlist?id= 的行单独走歌单导入）
        const plIds = [];
        rawLines.forEach(l => { const pid = extractPlaylistId(l); if (pid && plIds.indexOf(pid) < 0) plIds.push(pid); });
        const isLabelLine = (l) => {
          if (/^https?:\/\//i.test(l) || /^\/\//.test(l)) return false;
          return /^[^:=：＝/]+?[:：＝=]\s*\S+/.test(l);
        };
        const hasLabels = rawLines.some(isLabelLine);
        const units = hasLabels
          ? raw.split(/\n\s*\n/).map(b => ({ lines: b.split('\n').map(s => s.trim()).filter(Boolean), plain: false }))
          : rawLines.filter(l => !extractPlaylistId(l)).map(l => ({ lines: [l], plain: true }));
        let added = 0;
        units.forEach((unit, ui) => {
          let name = '', artist = '', url = '';
          if (unit.plain) {
            url = unit.lines[0];
          } else {
            unit.lines.forEach(line => {
              const sepMatch = line.match(/^([^:=]+?)(?:[:：＝=])\s*(.+)$/);
              if (!sepMatch) {
                // v3.9.x：标签块里混入的裸链接/纯数字行直接当作 URL 值（无需标签，
                // 用户可在标签之间顺手贴一条网易云链接/ID）
                const t = line.trim();
                if (/^\d+$/.test(t) || /^https?:\/\//i.test(t)) url = t;
                return;
              }
              const key = sepMatch[1].replace(/\s+/g, '').toLowerCase();
              const val = sepMatch[2].trim();
              if (/^(歌曲名称|歌名|名称|name|歌曲)$/.test(key)) name = val;
              else if (/^(歌手|艺术家|艺人|artist|演唱)$/.test(key)) artist = val;
              else if (/^(音乐直链url|音乐直链|音乐链接|链接|直链|url|音乐url|link)$/.test(key)) url = val;
            });
          }
          if (!url) return;
          if (extractPlaylistId(url)) return; // 歌单链接单独走歌单导入，不当作单曲
          // v3.6.x：URL 栏支持纯数字网易云 ID / 完整网易云链接 / 任意 mp3 直链——
          // 统一提取数字 ID 并规范化成网易云直链（与「链接添加」一致）
          // v3.9.x：改用统一提取函数（支持 #/song?id=xxx、outer/url?id=xxx.mp3 等格式）
          const neteaseId = extractNeteaseSongId(url);
          if (neteaseId) {
            url = neteaseMetingUrl(neteaseId);
            if (!name) name = '网易云音乐-' + neteaseId; // 只填数字时自动补默认名
          }
          if (!name) {
            // 纯链接模式且非网易云 ID：取链接文件名当歌名，取不到给默认名
            const fn = (url.match(/\/([^/?#]+?)(?:\.[^/.?#]+)?$/) || [])[1];
            name = fn || '链接音乐';
          }
          if (!/^(https?:\/\/|file:\/\/|data:|\/)/i.test(url)) return;
          // FIX 2026-09-22 #1036：批量导入同样先升级 http→https（与单条链接添加同口径）
          if (!neteaseId && /^http:\/\//i.test(url)) url = url.replace(/^http:\/\//i, 'https://');
          const nid = 'sm_batch_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6) + '_' + ui;
          const item = { id: nid, neteaseId: neteaseId || '', name: name, artist: artist, url: url, source: 'url', duration: 0, playlistId: targetPl || 'default', addedAt: Date.now() };
          library.push(item);
          added++;
          // v3.6.x：数字 ID 自动识别歌曲名（与「链接添加」一致，识别到后覆盖默认名）
          if (neteaseId) {
            // v3.9.x：后台探测时长 + 拉取歌曲封面
            enqueueDurProbe(item);
            ensureSongCover(item);
            fetchNeteaseInfo(neteaseId, info => {
              const mm = library.find(x => x.id === nid);
              if (mm && info && info.name) {
                mm.name = info.name;
                if (info.artist) mm.artist = info.artist;
                if (info.duration && !mm.duration) { mm.duration = info.duration; updateDurUI(mm.id, mm.duration); }
                saveLibrary();
                renderPage();
              }
            });
          } else if (isNetShortLink(url)) {
            // 网易云分享短链：批量导入同样异步解析出真实歌曲 ID 后复位（失败保持现状）。
            resolveNetShortLink(url, rid => {
              if (!rid) return;
              const bm = library.find(x => x.id === nid);
              if (bm) {
                bm.neteaseId = rid;
                bm.url = neteaseMetingUrl(rid);
                enqueueDurProbe(bm);
                ensureSongCover(bm);
                fetchNeteaseInfo(rid, info => {
                  const bm2 = library.find(x => x.id === nid);
                  if (bm2 && info && info.name) {
                    if (!bm2.name || /^链接音乐$/.test(bm2.name)) bm2.name = info.name;
                    if (info.artist) bm2.artist = info.artist;
                    if (info.duration && !bm2.duration) bm2.duration = info.duration;
                    saveLibrary();
                    renderPage();
                  } else {
                    saveLibrary();
                    renderPage();
                  }
                });
              }
            });
          }
        });
        if (!added && !plIds.length) { toast('没有识别到有效歌曲，请检查格式'); return; }
        // v3.8.x：含歌单链接 → 歌单与单曲都导入后统一提示
        if (plIds.length) {
          toast('正在导入 ' + plIds.length + ' 个歌单…');
          importPlaylistIds(plIds, (res) => {
            saveLibrary();
            document.getElementById('tc-mask').hidden = true;
            renderPage();
            let msg = (added ? '已导入 ' + added + ' 首音乐 + ' : '已导入 ');
            if (res.total) {
              msg += res.plOk + ' 个歌单 / ' + res.total + ' 首';
            } else {
              msg += '0 首歌单（可能私密/已失效/被浏览器拦截';
              // v3.26.x 收口第二批：UA 特判改读 device.js env.apiBlockedHint（唯一嗅探处）
              if (((window.mochiDevice || {}).env || {}).apiBlockedHint) msg += '，当前浏览器可能拦截了音乐 API，可换用 Safari 重试';
              else msg += '，可稍后重试';
              msg += '）';
            }
            if (res.skipped) msg += '（跳过已有 ' + res.skipped + ' 首）';
            if (res.vip) msg += '（VIP 歌曲 ' + res.vip + ' 首未导入）';
            if (res.miss) msg += '（数据源受限，另有 ' + res.miss + ' 首未取到，稍后重导同一链接可补齐）';
            if (res.plFail && res.total) msg += '；' + res.plFail + ' 个歌单失败（可能私密/已失效/被拦截）';
            toast(msg);
          }, targetPl);
          return;
        }
        saveLibrary();
        document.getElementById('tc-mask').hidden = true;
        renderPage();
        toast('已导入 ' + added + ' 首音乐');
      });
    });
  }

  // ================= 歌单 =================
  function renderPlaylists() {
    const el = document.getElementById('music-pl-list');
    if (!el) return;
    const pls = playlists.slice();
    // "我的音乐库"虚拟项（playlistId='default' 的未归类歌曲池），置顶显示，点击可打开查看
    const libCount = library.filter(m => !m.playlistId || m.playlistId === 'default').length;
    const libItem = '<div class="sm-pl sm-pl-lib" data-pid="default">' +
      '<span class="sm-pl-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></span>' +
      '<div class="sm-pl-info"><div class="sm-pl-name">我的音乐库</div><div class="sm-pl-sub">' + libCount + ' 首</div></div>' +
      '</div>';
    el.innerHTML = libItem + pls.map(p => {
      const count = library.filter(m => m.playlistId === p.id).length;
      const icoCls = p.cover ? 'sm-pl-ico has-cov' : 'sm-pl-ico';
      const icoStyle = p.cover ? ' style="background-image:url(\'' + esc(p.cover) + '\')"' : '';
      const icoInner = p.cover ? '' : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';
      return '<div class="sm-pl" data-pid="' + p.id + '">' +
        '<span class="' + icoCls + '"' + icoStyle + '>' + icoInner + '</span>' +
        '<div class="sm-pl-info"><div class="sm-pl-name">' + esc(p.name) + '</div><div class="sm-pl-sub">' + count + ' 首</div></div>' +
        '<button class="sm-pl-edit" data-pid="' + p.id + '" title="编辑歌单"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg></button>' +
        '<button class="sm-pl-del" data-pid="' + p.id + '" title="删除歌单"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12"/><path d="M9 7V5a2 2 0 012-2h2a2 2 0 012 2v2"/></svg></button>' +
        '</div>';
    }).join('');
    el.querySelectorAll('.sm-pl').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('.sm-pl-del') || e.target.closest('.sm-pl-edit')) return;
        const pid = row.dataset.pid;
        let pl, songs;
        if (pid === 'default') {
          pl = { name: '我的音乐库' };
          songs = library.filter(m => !m.playlistId || m.playlistId === 'default');
        } else {
          pl = playlists.find(p => p.id === pid);
          songs = library.filter(m => m.playlistId === pid);
        }
        if (!pl || !window.openTCPanel) return;
        window.openTCPanel(esc(pl.name), songs.length
          ? songs.map(m => '<div class="sm-song" data-id="' + m.id + '">' +
              songIcoHtml(m) +
              '<div class="sm-song-info"><div class="sm-song-name">' + esc(m.name || '未知歌曲') + '</div>' +
              '<div class="sm-song-sub">' + esc(m.artist || '未知歌手') + '</div></div>' +
              '<span class="sm-song-dur">' + fmtDur(m.duration) + '</span></div>').join('')
          : '<div class="ta-empty">这个歌单还没有歌曲</div>');
        document.querySelectorAll('#tc-body .sm-song').forEach(s => {
          s.addEventListener('click', () => playTrack(s.dataset.id));
        });
      });
    });
    el.querySelectorAll('.sm-pl-del').forEach(b => {
      b.addEventListener('click', () => {
        const pid = b.dataset.pid;
        const pl = playlists.find(p => p.id === pid);
        if (!pl) return;
        if (pl.id === 'spl_default') { toast('默认歌单不能删除'); return; }
        if (window.openModal) {
          window.openModal('删除歌单「' + pl.name + '」？歌单里的歌曲不会删除', '', () => {
            library.forEach(m => { if (m.playlistId === pid) m.playlistId = 'default'; });
            playlists = playlists.filter(p => p.id !== pid);
            saveLibrary(); savePlaylists(); renderPage();
          }, { noInput: true });
        }
      });
    });
    el.querySelectorAll('.sm-pl-edit').forEach(b => {
      b.addEventListener('click', (e) => { e.stopPropagation(); openPlaylistEditor(b.dataset.pid); });
    });
  }
  // ================= 歌单编辑（封面/重命名/删除） =================
  function openPlaylistEditor(pid) {
    const pl = playlists.find(p => p.id === pid);
    if (!pl || !window.openTCPanel) return;
    const isDefault = pl.id === 'spl_default';
    window.openTCPanel('编辑歌单', '' +
      '<div class="sm-fld"><label>歌单名称</label><input class="tc-input" id="sm-pe-name" value="' + String(pl.name || '').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '"></div>' +
      '<div class="sm-fld"><label>歌单封面</label>' +
      '<div class="sm-cov-row">' +
      '<div class="sm-cov-prev' + (pl.cover ? ' has-cov' : '') + '" id="sm-pe-cov-prev"' + (pl.cover ? ' style="background-image:url(\'' + esc(pl.cover) + '\')"' : '') + ' title="点击上传封面"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/></svg></div>' +
      '<div class="sm-cov-actions"><button class="cc-tool sm-cov-btn" id="sm-pe-cov-up">上传封面</button><button class="cc-tool sm-cov-btn" id="sm-pe-cov-clear"' + (pl.cover ? '' : ' hidden') + '>清除封面</button></div>' +
      '</div></div>' +
      '<div class="sm-set-hint">设置封面后，可在「音乐设置」切换桌面小组件显示歌单封面或歌曲封面</div>' +
      '<div class="mail-actions">' + (isDefault ? '' : '<button class="cc-tool" id="sm-pe-del">删除歌单</button>') + '<button class="cc-tool" id="sm-pe-cancel">取消</button><button class="cc-tool" id="sm-pe-ok">保存</button></div>');
    const covPrev = document.getElementById('sm-pe-cov-prev');
    const covUp = document.getElementById('sm-pe-cov-up');
    const covClear = document.getElementById('sm-pe-cov-clear');
    // FIX 2026-09-18 #755：原实现 covInput 用 display:none（#717/#738 点名要消灭的写法，
    // 部分内核对不可见 input 拒绝激活）＋无 label 兜底＋accept 迟到。改走统一入口：常驻
    // sr-only clip input 挂 body、accept 前置；covUp / covPrev 两个按钮各接一层原生 label 激活。
    const covPickOpts = {
      id: 'mochi-pl-cover-pick', accept: 'image/*',
      onFiles: function (files) {
        const f = files && files[0];
        if (!f) { toast('没有取到图片，请再选一次'); return; }
        compressCover(f, function (dv) {
          if (!dv) { toast('封面读取失败，请换一张图片'); return; }
          pl.cover = dv;
          savePlaylists(); renderPage();
          covPrev.classList.add('has-cov');
          covPrev.style.backgroundImage = 'url(\'' + dv + '\')';
          covClear.hidden = false;
          const cur = findTrack(currentId);
          if (cur && cur.playlistId === pid && settings.widgetCoverMode === 'playlist') setWidgetCover(cur);
          toast('歌单封面已设置');
        });
      }
    };
    // 先把常驻 input 建好（noClick：此时不激活，只登记回调与 label）
    window.mochiFilePick({ id: 'mochi-pl-cover-pick', accept: 'image/*', noClick: true, onFiles: covPickOpts.onFiles });
    const pickCover = () => { try { window.mochiFilePick(covPickOpts); } catch (e) {} };
    const onPickBtn = (btn) => {
      if (!btn) return;
      if (window.mochiFilePickLabel) window.mochiFilePickLabel(btn, document.getElementById('mochi-pl-cover-pick'));
      btn.addEventListener('click', (e) => {
        // FIX 2026-09-18 #756：原 fromLabel 早退在国产内核（label 不转发）时连 JS 兜底也跳过
        // ＝「换封面点了没反应」；改为 guard 事后确认未弹出再补激活
        const _input = document.getElementById('mochi-pl-cover-pick');
        if (_input && window.mochiFilePickGuard) window.mochiFilePickGuard(_input, pickCover);
        else pickCover();
      });
    };
    onPickBtn(covUp);
    onPickBtn(covPrev);
    if (covClear) covClear.addEventListener('click', () => {
      pl.cover = '';
      savePlaylists(); renderPage();
      covPrev.classList.remove('has-cov');
      covPrev.style.backgroundImage = '';
      covClear.hidden = true;
      const cur = findTrack(currentId);
      if (cur && cur.playlistId === pid && settings.widgetCoverMode === 'playlist') setWidgetCover(cur);
      toast('已清除歌单封面');
    });
    document.getElementById('sm-pe-cancel').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
    document.getElementById('sm-pe-ok').addEventListener('click', () => {
      const name = (document.getElementById('sm-pe-name').value || '').trim();
      if (name) pl.name = name;
      savePlaylists();
      document.getElementById('tc-mask').hidden = true;
      renderPage();
      toast('已保存');
    });
    const delBtn = document.getElementById('sm-pe-del');
    if (delBtn) delBtn.addEventListener('click', () => {
      if (!window.openModal) return;
      window.openModal('删除歌单「' + pl.name + '」？歌单里的歌曲不会删除', '', () => {
        library.forEach(m => { if (m.playlistId === pid) m.playlistId = 'default'; });
        playlists = playlists.filter(p => p.id !== pid);
        saveLibrary(); savePlaylists(); renderPage();
        document.getElementById('tc-mask').hidden = true;
      }, { noInput: true });
    });
  }
  const plCreate = document.getElementById('music-pl-create');
  if (plCreate) {
    plCreate.addEventListener('click', () => {
      if (!window.openTCPanel) return;
      window.openTCPanel('新建歌单', '' +
        '<div class="sm-fld"><label>歌单名称</label><input class="tc-input" id="sm-pl-name" placeholder="歌单名称"></div>' +
        '<div class="mail-actions"><button class="cc-tool" id="sm-pl-cancel">取消</button><button class="cc-tool" id="sm-pl-ok">创建</button></div>');
      document.getElementById('sm-pl-cancel').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
      document.getElementById('sm-pl-ok').addEventListener('click', () => {
        const name = (document.getElementById('sm-pl-name').value || '').trim();
        if (!name) { toast('请输入歌单名称'); return; }
        playlists.push({ id: 'spl_' + Date.now(), name: name, createdAt: Date.now() });
        savePlaylists();
        document.getElementById('tc-mask').hidden = true;
        renderPage();
        toast('歌单已创建');
      });
    });
  }

  // ================= 渲染 =================
  // 批量管理模式：勾选多首 → 删除 / 加入歌单
  let musicBatch = false;
  const batchSel = new Set();
  // v3.9.x：我的音乐库分类筛选——'all' 全部 / 'default' 未分类 / 具体歌单 id
  let libFilter = 'all';
  // v3.26.x：窗口化渲染——大量歌曲时一次性 innerHTML 全量渲染会创建海量 DOM 节点 + 逐节点
  // 绑定事件监听器，内存峰值激增触发 ERR_INSUFFICIENT_RESOURCES 资源耗尽导致闪退。
  // 默认只渲染前 LIB_RENDER_LIMIT 首，超出部分显示"加载更多"按钮按需追加。
  const LIB_RENDER_LIMIT = 300;
  let libRenderShown = LIB_RENDER_LIMIT;
  function libSongsFor(filter) {
    if (filter === 'default') return library.filter(m => !m.playlistId || m.playlistId === 'default');
    if (filter && filter !== 'all') return library.filter(m => m.playlistId === filter);
    return library.slice();
  }
  function renderLibrary() {
    const listEl = document.getElementById('music-lib-list');
    const emptyEl = document.getElementById('music-lib-empty');
    if (!listEl) return;
    const songs = libSongsFor(libFilter);
    if (emptyEl) {
      emptyEl.hidden = songs.length > 0;
      if (!songs.length) {
        emptyEl.textContent = libFilter === 'all'
          ? '还没有音乐，上传本地音乐，建立属于你们的声音陪伴空间（只支持本机音频文件、网易云链接 / 歌单、音频直链；QQ音乐等其他 App 的分享链接不能导入）'
          : (libFilter === 'default' ? '还没有未分类的音乐' : '这个歌单还没有歌曲');
      }
    }
    // v3.26.x：窗口化渲染——只渲染前 libRenderShown 首，避免一次性 innerHTML 海量 DOM 节点导致闪退
    const renderSongs = songs.slice(0, libRenderShown);
    listEl.innerHTML = renderSongs.length
      ? renderSongs.map(m => {
          const active = m.id === currentId;
          const icon = active && audio && !audio.paused
            ? '<path d="M7 5.5h3.5v13H7zM13.5 5.5H17v13h-3.5z"/>'
            : '<path d="M8 5.5v13l11-6.5z"/>';
          // #700：导入时探测解不动的本地歌出「放不了」徽标（真播出来过一次就自动消失）
          // FIX 2026-09-22 #1036：点播时确认文件已从存储丢失 → 持久「文件丢失」徽标
          const badge = m.source === 'local'
            ? '<span class="sm-src sm-src-local">本地</span>' + (m.fileLost ? '<span class="sm-src sm-src-bad">文件丢失</span>' : m.probeFail ? '<span class="sm-src sm-src-bad">放不了</span>' : '')
            : '<span class="sm-src">网络</span>';
          const checked = musicBatch && batchSel.has(m.id) ? ' sel' : '';
          const chk = musicBatch ? '<span class="sm-batch-chk"></span>' : '';
          return '<div class="sm-song' + (active ? ' active' : '') + checked + '" data-id="' + m.id + '">' +
            chk +
            songIcoHtml(m, icon) +
            '<div class="sm-song-info"><div class="sm-song-name">' + esc(m.name || '未知歌曲') + '</div>' +
            '<div class="sm-song-sub">' + esc(m.artist || '未知歌手') + ' · ' + badge + '</div></div>' +
            '<span class="sm-song-dur">' + fmtDur(m.duration) + '</span>' +
            '<button class="sm-song-more" data-id="' + m.id + '" title="管理"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button>' +
            '</div>';
        }).join('')
      : '';
    // 还有更多歌曲 → 追加"加载更多"按钮，按需追加渲染而非一次性全量
    if (songs.length > renderSongs.length) {
      const more = document.createElement('div');
      more.className = 'sm-load-more';
      more.style.cssText = 'text-align:center;padding:14px;color:var(--accent,#e74c5e);font-size:14px;cursor:pointer;border-radius:8px;margin:6px 0;background:rgba(255,255,255,.06)';
      more.textContent = '还有 ' + (songs.length - renderSongs.length) + ' 首，点击加载更多';
      more.addEventListener('click', () => { libRenderShown += LIB_RENDER_LIMIT; renderLibrary(); });
      listEl.appendChild(more);
    }
    listEl.querySelectorAll('.sm-song').forEach(row => {
      row.addEventListener('click', (e) => {
        if (musicBatch) {
          const id = row.dataset.id;
          if (batchSel.has(id)) batchSel.delete(id); else batchSel.add(id);
          row.classList.toggle('sel', batchSel.has(id));
          updateBatchCount();
          return;
        }
        if (e.target.closest('.sm-song-more')) return;
        playTrack(row.dataset.id);
      });
    });
    listEl.querySelectorAll('.sm-song-more').forEach(b => {
      b.addEventListener('click', () => openSongMenu(b.dataset.id));
    });
  }
  // v3.9.x：我的音乐库分类筛选条——全部音乐 / 未分类音乐（无未分类歌曲时不显示）/ 各歌单
  function renderLibFilter() {
    const wrap = document.getElementById('music-lib-filter');
    if (!wrap) return;
    const unclassified = library.filter(m => !m.playlistId || m.playlistId === 'default');
    // 当前筛选分组已不存在（未分类被删光 / 歌单被删）→ 自动回退「全部音乐」
    if (libFilter === 'default' && !unclassified.length) libFilter = 'all';
    if (libFilter !== 'all' && libFilter !== 'default' && !playlists.some(p => p.id === libFilter)) libFilter = 'all';
    wrap.hidden = !library.length;
    const chip = (key, name, count) =>
      '<button class="mlf-chip' + (libFilter === key ? ' sel' : '') + '" data-mlf="' + key + '">' +
      '<span class="mlf-name">' + name + '</span><span class="mlf-cnt">' + count + '</span></button>';
    // 角标只统计 library 中实际存在的曲目，避免悬空 id 导致计数与待播列表行数不一致
    const qCount = playQueue.filter(function (id) { return findTrack(id); }).length;
    let html = '<button class="mlf-chip mlf-queue" id="sm-lib-queue" title="查看播放队列">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M3 12h18M3 18h9"/></svg>' +
      '<span class="mlf-name">播放列表</span>' + (qCount ? '<span class="mlf-cnt">' + qCount + '</span>' : '') + '</button>';
    html += chip('all', '全部音乐', library.length);
    if (unclassified.length) html += chip('default', '未分类音乐', unclassified.length);
    html += playlists.map(p => chip(p.id, esc(p.name), library.filter(m => m.playlistId === p.id).length)).join('');
    wrap.innerHTML = html;
    const libQueue = document.getElementById('sm-lib-queue');
    if (libQueue) libQueue.addEventListener('click', openQueuePanel);
    wrap.querySelectorAll('.mlf-chip').forEach(b => {
      b.addEventListener('click', () => {
        if (!b.dataset.mlf) return;
        if (libFilter === b.dataset.mlf) return;
        libFilter = b.dataset.mlf;
        libRenderShown = LIB_RENDER_LIMIT; // 切换分类时重置窗口化渲染计数
        if (musicBatch) batchSel.clear();
        renderLibFilter();
        renderLibrary();
        updateBatchCount();
      });
    });
  }
  // 批量管理：进入/退出
  function enterBatch() {
    musicBatch = true;
    batchSel.clear();
    renderLibrary();
    if (!document.getElementById('music-batch-bar')) {
      const bar = document.createElement('div');
      bar.id = 'music-batch-bar';
      bar.className = 'music-batch-bar';
      bar.innerHTML =
        '<span class="music-batch-count" id="music-batch-count">已选 0 首</span>' +
        '<button class="music-batch-btn" id="mb-all">全选</button>' +
        '<button class="music-batch-btn" id="mb-to-pl">加入歌单</button>' +
        '<button class="music-batch-btn music-batch-del" id="mb-del">删除</button>' +
        '<button class="music-batch-btn" id="mb-exit">退出</button>';
      document.body.appendChild(bar);
      bar.querySelector('#mb-all').addEventListener('click', () => {
        const ids = libSongsFor(libFilter).map(m => m.id);
        if (batchSel.size === ids.length && ids.length) batchSel.clear();
        else ids.forEach(id => batchSel.add(id));
        renderLibrary();
        updateBatchCount();
      });
      bar.querySelector('#mb-del').addEventListener('click', () => {
        if (!batchSel.size) { toast('请先勾选歌曲'); return; }
        if (window.openModal) {
          window.openModal('删除选中的 ' + batchSel.size + ' 首音乐？', '', () => {
              library = library.filter(m => !batchSel.has(m.id));
            if (window.idbGetAllKeys) {
              window.idbGetAllKeys().then(keys => {
                // v3.5.123：全等匹配（前缀匹配在 id 互为前缀时会误删）
                keys.filter(k => { for (const id of batchSel) if (k === MUSIC_PREFIX + ':music-file:' + id) return true; return false; })
                  .forEach(k => { if (window.idbDelete) window.idbDelete(k); });
              });
            }
            if (batchSel.has(currentId)) { teardownAudio(); currentId = null; }
            batchSel.clear();
            saveLibrary();
            renderPage();
            updateBatchCount();
            toast('已删除');
          }, { noInput: true });
        }
      });
      bar.querySelector('#mb-to-pl').addEventListener('click', () => {
        if (!batchSel.size) { toast('请先勾选歌曲'); return; }
        if (!window.openTCPanel) return;
        window.openTCPanel('加入歌单', '<div class="sm-fld"><label>选择歌单</label><select class="tc-input" id="mb-pl-select">' +
          playlists.map(p => '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('') + '</select></div>' +
          '<div class="mail-actions"><button class="cc-tool" id="mb-pl-cancel">取消</button><button class="cc-tool" id="mb-pl-ok">加入</button></div>');
        document.getElementById('mb-pl-cancel').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
        document.getElementById('mb-pl-ok').addEventListener('click', () => {
          const pid = document.getElementById('mb-pl-select').value;
          library.forEach(m => { if (batchSel.has(m.id)) m.playlistId = pid; });
          saveLibrary();
          document.getElementById('tc-mask').hidden = true;
          batchSel.clear();
          renderPage();
          updateBatchCount();
          toast('已加入歌单');
        });
      });
      bar.querySelector('#mb-exit').addEventListener('click', exitBatch);
    }
    document.getElementById('music-batch-bar').hidden = false;
    // v3.5.138：批量条盖住底部播放条（播放/暂停/切歌不可操作）——批量期间隐藏播放条
    const pb = document.getElementById('sm-player-bar');
    if (pb) pb.hidden = true;
    updateBatchCount();
  }
  function exitBatch() {
    musicBatch = false;
    batchSel.clear();
    const bar = document.getElementById('music-batch-bar');
    if (bar) bar.hidden = true;
    // v3.5.138：退出批量恢复播放条（仅当有歌在播/有 currentId 时；无歌保持隐藏）
    const pb = document.getElementById('sm-player-bar');
    if (pb) pb.hidden = !(currentId && audio);
    renderLibrary();
  }
  function updateBatchCount() {
    const el = document.getElementById('music-batch-count');
    if (el) el.textContent = '已选 ' + batchSel.size + ' 首';
  }
  // 渲染单条听歌记录（我的 / TA 邀请共用）
  function renderHistoryItem(x) {
    // v3.9.x：听歌记录显示歌曲封面——优先取记录里冗余存的 cover，
    // 没有（旧记录/歌曲删了）再按 trackId 回查当前音乐库；都拿不到保留原图标
    const t = (!x.mode && x.trackId) ? findTrack(x.trackId) : null;
    const cov = (!x.mode && (x.cover || (t && t.cover))) || '';
    const ico = cov
      ? '<span class="sm-his-ico has-cov" style="background-image:url(\'' + esc(cov) + '\')"></span>'
      : '<span class="sm-his-ico">' + (x.mode
          ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 014-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 01-4 4H3"/></svg>'
          : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>') + '</span>';
    return '<div class="sm-his">' + ico +
      '<div class="sm-his-info"><div class="sm-his-name">' + (x.mode ? esc(window.taFit ? window.taFit(x.triggerType || '播放模式') : (x.triggerType || '播放模式')) : esc(x.trackName || '未知歌曲')) + '</div>' +
      '<div class="sm-his-sub">' + fmtDT(x.ts) + (x.mode ? '' : (x.triggerType ? ' · ' + esc(window.taFit ? window.taFit(x.triggerType) : x.triggerType) : '')) + '</div></div></div>';
  }
  function renderHistory() {
    const el = document.getElementById('music-his-list');
    if (!el) return;
    // v3.9.x：二级子 tab——「我的听歌」/「TA 邀请听歌」分开记，避免自己点歌和 TA 邀请混在一起
    const subBar = '<div class="sm-his-subtabs">' +
      '<button class="sm-his-subtab' + (hisSubTab === 'mine' ? ' sel' : '') + '" data-hissub="mine">我的听歌</button>' +
      '<button class="sm-his-subtab' + (hisSubTab === 'ta' ? ' sel' : '') + '" data-hissub="ta">' + (window.taFit ? window.taFit('他邀请听歌') : '他邀请听歌') + '</button>' +
      '</div>';
    if (hisSubTab === 'mine') {
      const h = myHistory.slice().reverse();
      el.innerHTML = subBar + (h.length
        ? h.map(renderHistoryItem).join('')
        : '<div class="ta-empty">还没有听歌记录，你播放过的歌会记在这里</div>');
    } else {
      const h = history.slice().reverse();
      el.innerHTML = subBar + (h.length
        ? h.map(renderHistoryItem).join('')
        : '<div class="ta-empty">' + (window.taFit ? window.taFit('还没有梦角邀请听歌记录，他邀请你一起听歌的记录会出现在这里') : '还没有梦角邀请听歌记录，他邀请你一起听歌的记录会出现在这里') + '</div>');
    }
    // 子 tab 点击：切换并重渲染
    el.querySelectorAll('.sm-his-subtab').forEach(btn => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.hissub;
        if (v === hisSubTab) return;
        hisSubTab = v;
        renderHistory();
      });
    });
  }
  function renderPage() {
    renderLibFilter();
    renderLibrary();
    renderPlaylists();
    renderFavList();
    renderTaFavList();
    syncTaFavTab();
    renderHistory();
    updatePlayerBar();
    syncFloatToggle();
    syncKeepVipTools(); // v3.33.x：跟随「保留会员歌曲」开关显示/隐藏清理按钮
  }

  // ================= 播放器 =================
  // v3.6.x：本地音频播放——blob: URL 和 dataURL 双路径互为兜底。
  // 夸克等浏览器对 `<audio src="data:...">`（大段 base64）播放失效，blob: 必走；
  // 永恒浏览器（安卓 WebView）相反，对 blob: URL 音频静默失败（play() Promise 挂起、
  // onplay 不触发、无声无提示），dataURL 直接作为 src 才能播。
  // 策略：Blob 优先 blob:，dataURL 字符串优先 dataURL；4 秒无 onplay/无进度 →
  // teardown 切另一种 src 重试。两种都失败 → toast 提示。
  let curObjectUrl = null;
  function revokeObjectUrl() {
    if (curObjectUrl) { try { URL.revokeObjectURL(curObjectUrl); } catch (e) {} curObjectUrl = null; }
  }
  // dataURL 字符串 → Blob：优先 fetch（原生异步解码，不阻塞主线程），失败回退手动 base64 解码
  function dataUrlToBlob(dataUrl) {
    const manual = () => new Promise((resolve, reject) => {
      try {
        const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(dataUrl);
        if (!m) { reject(new Error('bad data url')); return; }
        const raw = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        resolve(new Blob([bytes], { type: m[1] || 'audio/mpeg' }));
      } catch (e) { reject(e); }
    });
    if (typeof fetch === 'function') {
      return fetch(dataUrl).then(r => r.blob()).catch(() => manual());
    }
    return manual();
  }
  // Blob → dataURL 字符串（FileReader，异步；用于 blob: 失败后切 dataURL 重试）
  function blobToDataUrl(blob) {
    return new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result || '');
      fr.onerror = () => resolve('');
      try { fr.readAsDataURL(blob); } catch (e) { resolve(''); }
    });
  }
  // 用本地值（Blob 或 dataURL 字符串）建音频并播放
  function playLocal(m, v) {
    if (currentId !== m.id) return;
    // v3.30.x：脏值兜底守卫——loadLocal 已过滤超短脏值，这里拦第二层（如侥幸通过长度
    // 校验的垃圾串），绝不把非法 src 喂给 <audio>（Blob 会转 blob: URL，天然合法）
    if (!(v instanceof Blob) && !validAudioSrc(v)) {
      toast('播放失败：音频数据无效'); wantPlay = false; clearBgResume(); currentId = null; updatePlayerBar(); renderLibrary();
      return;
    }
    let failoverUsed = false; // 防止 blob:↔dataURL 之间无限切换
    // #700：记录浏览器真实的 MediaError.code——code=4（SRC_NOT_SUPPORTED）＝数据已经
    // 拿到了、是「编码解不动」（音乐 App 下载的加密文件 / 无损 ALAC m4a 在安卓 Chromium
    // 都是这个错）。这种失败换 dataURL 重试必然同样失败（同一段字节换封装），白等 8 秒
    // 还给一句笼统提示；直接给可执行的精确建议。其余失败（永恒浏览器 blob 静默失败等
    // 无 error 事件的场景）仍走 blob↔dataURL 互备，不动。
    let lastErrCode = 0;
    const failMsg = () => lastErrCode === 4
      ? '放不了这个文件：编码不被本机浏览器支持（常见于加密格式或无损 m4a）——建议转成 mp3 再重新上传'
      : '播放失败：浏览器无法加载音频';
    // 用指定 src 建 audio 并启动播放，4 秒无 onplay/无进度 → 切另一种 src
    function startWithSrc(src, isBlob) {
      if (currentId !== m.id) return;
      lastErrCode = 0;
      if (isBlob) { revokeObjectUrl(); curObjectUrl = src; }
      audio = createAudio();;
      try { audio.addEventListener('error', function () { lastErrCode = (audio && audio.error) ? audio.error.code : 0; }); } catch (e) {}
      audio.src = src;
      startPlayback(m);
      let wd = setTimeout(() => {
        wd = null;
        if (currentId !== m.id || !audio) return; // 已切歌/已 teardown
        if (audio.currentTime > 0) return; // 已在播，blob:/dataURL 成功
        if (lastErrCode === 4) { // #700：编码解不动＝重试徒劳，直接精确报错
          toast(failMsg());
          try { audio.pause(); } catch (e) {}
          try { syncPlayIcons(false); } catch (e) {}
          return;
        }
        if (failoverUsed) { // 两种 src 都失败
          toast(failMsg());
          try { audio.pause(); } catch (e) {}
          try { syncPlayIcons(false); } catch (e) {}
          return;
        }
        failoverUsed = true;
        teardownAudio();
        if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
        if (isBlob) {
          // blob: 失败 → 切 dataURL 直接作为 src（永恒浏览器走这条）
          const dataUrlP = (v instanceof Blob) ? blobToDataUrl(v) : Promise.resolve(v);
          dataUrlP.then(dataUrl => {
            if (currentId !== m.id) return;
            if (!dataUrl) { toast('播放失败：浏览器无法加载音频'); currentId = null; updatePlayerBar(); renderLibrary(); return; }
            startWithSrc(dataUrl, false);
          });
        } else {
          // dataURL 失败 → 切 blob: URL（夸克浏览器走这条）
          const blobP = (v instanceof Blob) ? Promise.resolve(v) : dataUrlToBlob(v);
          blobP.then(blob => {
            if (currentId !== m.id) return;
            try { startWithSrc(URL.createObjectURL(blob), true); } catch (e) { toast('播放失败：浏览器无法加载音频'); }
          }).catch(() => { toast('播放失败：浏览器无法加载音频'); currentId = null; updatePlayerBar(); renderLibrary(); });
        }
      }, 4000);
      // onplay 取消 watchdog（正常出声，无需切 src）
      if (audio) audio.addEventListener('play', () => { if (wd) { clearTimeout(wd); wd = null; } }, { once: true });
    }
    // 先试：Blob → blob: URL；dataURL 字符串 → dataURL 直接作为 src
    if (v instanceof Blob) {
      try { startWithSrc(URL.createObjectURL(v), true); } catch (e) { toast('播放失败：浏览器无法加载音频'); }
    } else {
      startWithSrc(v, false);
    }
  }
  // v3.10.x：单实例清场——本模块创建的每个 <audio> 都登记在 liveAudioEls，
  // 每次新建前把在册旧元素全部硬停（pause＋解绑事件＋去 src＋load 中断下载＋移出 DOM）。
  // 根因（用户实测：红米K80 弱网点播出现两个播放器同时响、暂停只停一个）：
  // 停滞守卫 retryWithHttpsUrl 先 teardownAudio 再异步拉 meting 直链（最长 8s），
  // 空窗期里原 play() 被 teardown 中断而 reject → handlePlayReject 武装自动续播/
  // 后台补播 → tryResumePlayback 见 !audio 就 rebuildAndPlay 用旧 URL 造出野元素；
  // 直链回来后 audio = createAudio() 只覆盖变量、没人停野元素 → 双声，暂停只停
  // 变量指向的那个。收口到唯一工厂后，无论哪条竞态路径抢先造过元素，新建时必被
  // 清场，结构上保证任意时刻最多只有一个可能出声的 <audio>（暂停即全停）。
  let liveAudioEls = [];
  function killAudioEl(a) {
    try { a.onended = null; a.onerror = null; a.onloadedmetadata = null; a.onplay = null; a.onpause = null; a.pause(); a.removeAttribute('src'); a.load(); } catch (e) {}
    try { if (a.parentNode) a.parentNode.removeChild(a); } catch (e) {}
  }
  // v3.9.x：创建 audio 元素并 attached 到 DOM（display:none）——
  // QQ浏览器 X5 内核对未 attached 的 new Audio() 元素播放限制更严格
  //（即使用户手势内 play() 也被拒），attached 后手势续播能放行。
  function createAudio() {
    liveAudioEls.forEach(killAudioEl);
    liveAudioEls = [];
    const a = new Audio();
    try { a.style.display = 'none'; document.body.appendChild(a); } catch (e) {}
    liveAudioEls.push(a);
    // #780：向后台保活模块发布「音乐到底在不在播」的只读出口——window.__musicPlaying
    // 是布尔意图标志（onpause 在 wantPlay 为真时故意仍报 playbackState='playing'），
    // 与元素真实状态可能脱节；bg-keep 让位判据需要元素级的 paused 才能自愈。
    try { window.__mochiMusic = { el: a, want: function () { return !!wantPlay; } }; } catch (e) {}
    return a;
  }
  // v3.26.x：audio.src 赋值守卫——曲目 url 字段可能被存成脏值（空对象序列化成 '{}'），
  // 直接赋给 <audio> 会解析成站内路径 /mochi/{} 并打印一堆「资源加载失败」错误。
  // 只放行标准 http(s)/blob:/data: 链路，非法值返回 false 让调用方走失败兜底
  //（offerRemoveDamagedSong 的连续失败判定 / 跳过重播），不再把脏地址喂给 <audio>。
  function validAudioSrc(v) {
    return typeof v === 'string' &&
      (/^https?:\/\//i.test(v) || /^blob:/i.test(v) || /^data:/i.test(v));
  }
  // v3.30.x：本地歌曲文件值形状校验——本地链路只接受 Blob（新存储）或 dataURL 长字符串
  //（旧存储）。历史版本曾把 JSON 序列化串（'{}'、'[object Blob]' 等）写进 music-file 键
  //（双写/序列化失误），直接喂给 <audio> 会解析成站内路径 /mochi/{} 刷「资源加载失败」。
  // Blob 无条件放行；字符串要求 ≥10 字符（有效 dataURL 远长于此，超短串必为脏值）。
  function plausibleLocalValue(v) {
    if (v instanceof Blob) return true;
    if (typeof v === 'string') return v.length >= 10;
    return false;
  }
  // v3.30.x：清除某个本地歌的脏存储值。仅当本次读到的值已确认非法时调用——null/undefined
  // 表示数据缺失（可能只是 IDB 挂起超时，好文件还在），不得误删；'{}' 等脏值必删，
  // 否则每次刷新都反复读到同一脏值、永远需要手动删歌重加。
  function purgeLocalFile(m) {
    try { if (localBlobCache) delete localBlobCache[m.id]; } catch (e) {}
    try { store.remove('music-file:' + m.id); } catch (e) {} // 内存缓存+LS+IDB(default 前缀)
    try { localStorage.removeItem('xy-home-v2:music-file:' + m.id); } catch (e) {} // 旧 uid 前缀
    try { if (window.idbDelete) window.idbDelete('xy-home-v2:music-file:' + m.id); } catch (e) {}
  }
  function teardownAudio() {
    if (audio) { killAudioEl(audio); audio = null; }
    // #1685：换歌/重播的 teardown 不停独立保活（wantPlay 仍为真）；用户停止时才停
    if (!wantPlay) { try { ensureMusicKeepAlive(false); } catch (e) {} }
    // v3.10.x：在册元素一并清场（竞态窗口内可能存在未被变量引用的野元素）
    liveAudioEls.forEach(killAudioEl);
    liveAudioEls = [];
    revokeObjectUrl();
    playRejected = false;
    endedHandled = false;
    bufferLatchEl = null; // #795：缓冲锁是「这个元素」的属性，换曲不得继承
    disarmAutoResume();
    clearBgResume();
    clearStallGuard();
    bgBrokeAudio = false; // v3.29.x：切歌/停止清后台断流标记
    // v3.14.x：停止/切歌后不再判定联系人收藏（新播放会重新调度）
    clearTaFavTimer();
    // v3.27.x：停止/切歌取消 TA 暂停互动（未触发的延迟计划、进行中的恢复计划一并清）
    cancelTaPause();
    if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
    // v3.9.x：真正停止（非切歌）后让 bg-keep 恢复"后台保活"媒体会话条；
    // 切歌时 currentId 已指向新歌，此处不触发
    setTimeout(function () {
      if (!audio && !currentId) {
        try { if (navigator.mediaSession) navigator.mediaSession.playbackState = 'none'; } catch (e) {}
        try { document.dispatchEvent(new Event('music-media-release')); } catch (e) {}
      }
    }, 0);
  }
  // v3.5.112：内置种子歌曲判定与本地旋律兜底（共享：外链播放失败 / 本地数据缺失时使用）
  function seedIdxOf(m) {
    const seedId = m ? String(m.neteaseId || '') : '';
    if (seedId === '2613048732') return 0;
    if (seedId === '27538343') return 1;
    return -1;
  }
  let demoFallbackBusy = false; // 防止外链失败 → demo 失败 → 再走 demo 的递归
  // 现场合成内置示例旋律并直接播放（不改歌曲数据，外链/本地数据都保留）
  function playDemoFor(m, seedIdx) {
    genDemoAudio(seedIdx).then(d => {
      if (!d) { toast('播放失败：网络链接可能已失效，或该歌曲为VIP付费歌曲'); demoFallbackBusy = false; wantPlay = false; clearBgResume(); return; }
      try { window.idbSet(MUSIC_PREFIX + ':music-file:' + m.id, d); } catch (e) {}
      demoFallbackBusy = false;
      if (currentId !== m.id) return;
      teardownAudio();
      if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
      playLocal(m, d);
    });
  }
  // #1685：后台换歌独立保活——不再依赖「后台保活」设置/它的 WebAudio 通道。
  // 系统更新后会冻结没有活跃媒体的页面；这里在放歌期间常驻一条近静音 <audio> 循环，
  // 换歌空档也不停，保证 ended/定时器在后台还能跑。用户暂停/停止时立刻停。
  let musicKeepEl = null, musicKeepUrl = '';
  function musicKeepWav() {
    if (musicKeepUrl) return musicKeepUrl;
    try {
      const sr = 8000, n = sr, buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
      const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
      ws(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); ws(8, 'WAVEfmt ');
      dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
      dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
      ws(36, 'data'); dv.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * 220 * i / sr) * 200), true);
      musicKeepUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    } catch (e) { musicKeepUrl = ''; }
    return musicKeepUrl;
  }
  function ensureMusicKeepAlive(on) {
    try {
      if (on) {
        if (!musicKeepEl) {
          const src = musicKeepWav();
          if (!src) return;
          musicKeepEl = document.createElement('audio');
          musicKeepEl.src = src;
          musicKeepEl.loop = true;
          musicKeepEl.volume = 0.05;
          musicKeepEl.setAttribute('playsinline', '');
          musicKeepEl.setAttribute('aria-hidden', 'true');
          musicKeepEl.style.display = 'none';
          document.body.appendChild(musicKeepEl);
        }
        if (musicKeepEl.paused) {
          const p = musicKeepEl.play();
          if (p && p.catch) p.catch(function () {});
        }
      } else if (musicKeepEl && !musicKeepEl.paused) {
        musicKeepEl.pause();
      }
    } catch (e) {}
  }
  // 播放启动（audio 已设 src 后调用）
  function startPlayback(m) {
    if (!audio) return;
    const el = audio; // #795：本条链路的所有异步回调只认这个元素（切歌后旧元素的拒绝回调不得动新歌）
    el.preload = 'auto';
    setupHandlers(m);
    // v3.x：来电 hold 期间音频异步加载完成 → 不播放（避免通话中音乐响起），
    // 通话结束由 musicHoldForCall(false) 统一恢复播放与悬浮窗
    if (callHoldPending) { try { syncPlayIcons(false); } catch (e) {} return; }
    wantPlay = true; // v3.10.x：用户点播/切歌＝意图播放（外部打断时自动续播的依据）
    try { ensureMusicKeepAlive(true); } catch (e) {}
    taLyricMaybeSchedule(m); // 歌词若已就绪，在这里起「他挑句」计时；未就绪由长歌词回调补
    const p = el.play();
    if (p && p.catch) {
      p.catch((err) => {
        // v3.28.x：防 null.play() 崩溃——play() 的 rejection 是异步回调，其间 audio
        // 可能已被 teardownAudio 置空（断网/弱网 meting 加载失败 → onerror →
        // retryWithHttpsUrl 先 teardown 再异步拉直链；或用户切歌/停止）。不判空直接
        // audio.play() 会抛「Cannot read properties of null (reading 'play')」
        //（红米K80 断网实测）。换源回调/后台补播/手势兜底自会接管，这里静默返回。
        // #795：判据从「audio 是否为空」收紧成「还是不是我起播的那个元素」——弱网挂死的
        // play() 在用户切歌后被 teardown 打断成 AbortError，旧判据看不见元素已换人，
        // 一路走到 offerRemoveDamagedSong 的 audio.pause()，把刚点的**新歌**停掉，
        // 还给它记一次「播放失败」（连续 2 次弹「移出音乐库」）＝正常歌被判成坏链。
        if (!audio || el !== audio) return;
        // v3.27.x：区分 play() reject 的错误类型——只有 NotAllowedError 才是真正的
        // 自动播放策略拦截（走 muted 静音解锁）；其他错误（NotSupportedError/AbortError
        // 等）是源加载失败/跨域/混合内容/meting 服务不可达，走外链失败兜底（拉完整版
        // 直链/内置旋律），不再一律当"自动播放拦截"处理而误导用户"被浏览器拦截"。
        // 根因：网易云歌曲 audio.src 是跨域 meting URL，部分浏览器在跨域 media 数据未
        // 就绪时 play() 返回非 NotAllowedError 的 reject，旧代码不区分错误类型全走
        // muted 解锁 → 仍失败 → 弹"被浏览器拦截"，吞掉了本应走的拉直链/兜底路径。
        if (err && err.name !== 'NotAllowedError') {
          // v3.26.x：换源窗口期的拒绝是 teardown 旧元素的自然结果（同 handlePlayReject
          // 的守卫）——不视为源失效，静默等换源回调接管；否则会漏进 demoFallbackOrError
          // → offerRemoveDamagedSong 误计数/误停新元素（弱网换源场景）。
          if (httpsRetrying || demoFallbackBusy) return;
          // v3.29.x（回归修复）：后台（document.hidden）的非 NotAllowedError 拒绝＝源加载
          // 失败/断网（meting 不可达）。a6d854a 前所有拒绝都走 muted 解锁 + scheduleBgResume
          // 退避补播：自动下一首被拒后当前元素每隔 300ms~12s 反复试播，源短暂恢复立刻接上；
          // a6d854a 起改成「一次性 https 拉直链链」——后台 fetch 挂起/网络抖动时单发即弃、
          // 无退避，音乐停在后台（红米K80 实测「切后台无法自动播放下一首」，诊断见 meting
          // 网络失败）。这里恢复后台退避补播：不烧直链重试、不弹窗，保留当前元素交
          // scheduleBgResume 反复试播（源恢复即接上）；回前台 resumeOnForeground 见
          // bgBrokeAudio 再完整重建（playTrack 重置 _httpsRetried 走正常链路）。
          if (document.hidden) {
            bgBrokeAudio = true;
            playRejected = true;
            scheduleBgResume();
            return;
          }
          if (m && m.neteaseId && !m._httpsRetried) {
            if (retryWithHttpsUrl(m)) return;
          }
          demoFallbackOrError(m);
          return;
        }
        // v3.6.x：移动端自动播放策略——本地文件是「异步从 IDB/Blob 读回后再 play()」，
        // 用户点击的手势上下文已丢失，play() 被浏览器拒绝（NotAllowedError）。
        // muted 静音解锁（Chromium/国产 WebView 的 autoplay 策略对静音媒体放行）：
        // 静音 play() → 成功后再恢复音量。这比「提示用户再点一下屏幕」在
        // Via/OPPO 自带等国产浏览器上更可靠（实测其手势续播仍被拒）。
        try { el.muted = true; } catch (e) {}
        const p2 = el.play();
        if (p2 && p2.then) {
          p2.then(() => {
            if (el === audio) el.muted = false; // 静音解锁成功 → 恢复出声（过期元素不动）
            playRejected = false;
            clearStallGuard();
            disarmAutoResume();
            try { syncPlayIcons(true); } catch (e) {}
          }).catch((e2) => {
            // v3.10.x：muted 也被拒——手势内才弹提示，自动切歌/断链重试等
            // 非手势场景静默走补播反击（聊天中听歌突然中断弹"被拦截"即此）
            if (el === audio) { try { el.muted = false; } catch (e) {} }
            handlePlayReject(e2);
          });
        } else {
          handlePlayReject(err);
        }
      });
    }
    armStallGuard(m);
    updatePlayerBar();
    renderLibrary();
    startProgress();
    addMyRecord(m.id);
    // v3.14.x：联系人按概率收藏正在播的歌（听 10~25s 后判定，切歌/暂停即取消）
    scheduleTaFavCheck(m);
    // v3.27.x：TA 暂停再播放互动掷骰子（taPauseProb 概率，每首歌一次）
    scheduleTaPauseIfLucky();
    updateMediaSession(true);
  }
  // v3.6.x：自动播放被拒后的手势恢复——移动端 play() 被拒（异步链丢手势）后，
  // 挂一次性手势监听，用户下一次触摸/点击（任意位置）时恢复播放。
  // v3.9.x：QQ浏览器 X5 内核对已 rejected 的 audio 元素缓存 rejection 状态，
  // 后续同一元素的 play() 都被拒（即使用户手势内）。retry 里重新创建 audio
  // 元素 + 设置 src + play()，在用户手势内完整重建播放链路，绕过缓存。
  let autoResumeArmed = false;
  function armAutoResume() {
    if (autoResumeArmed) return;
    autoResumeArmed = true;
    const retry = function () {
      disarmAutoResume();
      if (!currentId) return;
      // v3.10.x：换源/兜底窗口期不重建——同理防野元素双声，等换源回调接管
      if (httpsRetrying || demoFallbackBusy) return;
      const m = findTrack(currentId);
      if (!m) return;
      // v3.29.x：本地歌 m.url='' → audio.src='' 必失败。重新走 playTrack 本地分支
      //（同步查内存缓存/localStorage 或异步 idbGet），而非用空 url 造必失败的元素。
      if (m.source === 'local' || (!m.url && m.source !== 'url')) {
        try { playTrack(currentId); } catch (e) {}
        return;
      }
      // v3.9.x：重新创建 audio 元素（X5 内核缓存 rejection 的兜底）
      try { if (audio) { audio.pause(); audio.onended = null; audio.onerror = null; audio.onloadedmetadata = null; audio.onplay = null; audio.onpause = null; if (audio.parentNode) audio.parentNode.removeChild(audio); } } catch (e) {}
      audio = createAudio();
      try { audio.referrerPolicy = 'no-referrer'; } catch (e) {}
      audio.preload = 'auto';
      setupHandlers(m);
      audio.src = neaUrlCacheGet(m) || m.url; // #1657：有完整直链缓存就别用手势续播降级成试听
      const p2 = audio.play();
      if (p2 && p2.catch) p2.catch(function () { armAutoResume(); });
    };
    document.addEventListener('pointerdown', retry, true);
    document.addEventListener('touchend', retry, true);
    document.addEventListener('click', retry, true);
    document._mochiAutoResume = retry;
  }
  function disarmAutoResume() {
    autoResumeArmed = false;
    const retry = document._mochiAutoResume;
    if (!retry) return;
    document._mochiAutoResume = null;
    document.removeEventListener('pointerdown', retry, true);
    document.removeEventListener('touchend', retry, true);
    document.removeEventListener('click', retry, true);
  }
  // v3.10.x：后台被暂停自动续播——手机浏览器/系统在页面切后台后可能因省电、音频焦点
  // 抢占、渲染进程冻结等暂停 <audio>（用户没点暂停），表现为「挂后台音乐突然停了，
  // 切回前台才恢复」。旧逻辑只有 armAutoResume（等手势）兜底，后台完全无反击。
  // 引入「意图播放」标记 wantPlay：只有用户主动暂停、真正停止、来电 hold 才清除；
  // 其余 pause 一律视为外部打断 → 后台按 300ms~12s 退避定时补播；回前台（visible/
  // focus/pageshow）立即补播；另加 10s 看门狗兜住漏网场景。补播先试原元素（保留进度），
  // 被拒再 muted 静音解锁降级（同 startPlayback 思路），仍失败重建元素（X5 缓存
  // rejection 兜底，同 armAutoResume.retry）；全程静默不弹 toast。
  let wantPlay = false;
  // v3.29.x：后台冻结/断流导致 audio onerror 触发过——切回前台时若为 true，
  // 说明当前 audio 元素的 src 已失效（典型：retryWithHttpsUrl 把 src 换成 neteaseOuterUrl
  // 的 http CDN，HTTPS 页面下被混合内容拦截；或后台 fetch 挂起后 src 残留坏链）。
  // 此时用旧元素 play() 必失败 → offerRemoveDamagedSong 累计失败 → 误弹"会员/付费歌曲"窗。
  // 切回前台应直接 playTrack(currentId) 完整重建（用原始 m.url + 重置 _httpsRetried），
  // 而非 tryResumePlayback 用坏元素。onplay / teardownAudio / 重建成功时清零。
  let bgBrokeAudio = false;
  // v3.28.x：把「是否还想继续播放」（外部打断暂停 vs 用户主动暂停）实时暴露给 bg-keep——
  // bg-keep 需要据此决定是否接管媒体会话：音乐还有播放意图（wantPlay=true）时，其
  // setKeepMediaSession 不得覆盖歌曲媒体条，否则短暂后台打断会吞掉通知栏歌曲条。
  try {
    Object.defineProperty(window, '__musicWantPlay', {
      configurable: true,
      get: function () { return wantPlay; }
    });
  } catch (e) {}
  let bgResumeTimers = [];
  let bgResumeFails = 0; // 连续补播失败计数（死链/持续拦截时封顶，防止看门狗无限拉取）
  let bgResumeFailAt = 0; // 最近一次补播失败时刻；封顶后冷却 60s 清零重试一轮，后台不永久放弃
  function clearBgResume() {
    bgResumeTimers.forEach(clearTimeout);
    bgResumeTimers = [];
  }
  // v3.3x（后台停播韧性·全机型通用）：后台补播不再「12 秒四档即弃」——尾档每 12s 续下一轮
  // 补播轨道，对齐 bg-keep 保活音频的无限退避。切后台时音乐被系统/浏览器暂停、页面又未完全
  // 冻结（保活 WebRTC 回环 + wakeLock 双豁免下定时器仍在走），原「四档 12s 耗尽后再无人拉起」
  // 正是「十几秒~1 分钟才停」的主因；续轨即可在更长后台窗口内持续拉起。死循环/无限拉取仍由
  // tryResumePlayback 现有 bgResumeFails>=6 + bgResumeFailAt 60s 冷却封顶兜底；音乐真出声
  // （onplay→clearBgResume）或用户主动停/来电 hold（clearBgResume）都会自然断轨停止续排。
  function keepBgResumeAlive() {
    if (!wantPlay || callHoldPending) return;
    scheduleBgResume();
  }
  function scheduleBgResume() {
    clearBgResume();
    [300, 1500, 5000, 12000].forEach(function (d) {
      bgResumeTimers.push(setTimeout(function () { tryResumePlayback(); }, d));
    });
    // v3.3x：续轨——12s 后再开下一轮（对齐第 4 档 12s，覆盖更长的后台暂停窗口）
    bgResumeTimers.push(setTimeout(keepBgResumeAlive,12000));
  }
  function tryResumePlayback() {
    if (!wantPlay || callHoldPending) return;
    // v3.28.x：连续失败封顶由「永久放弃」改为「冷却 60s 后清零重试」——旧逻辑 ≥6 次失败后
    // 后台永远不再尝试，弱网/音频焦点频繁被抢时音乐停播后无人拉起（用户实测「挂后台总自己停」）。
    // 冷却期内停手（不无限拉取），冷却结束清零再来一轮，配合回前台清零与 onplay 复位。
    if (bgResumeFails >= 6) {
      if (Date.now() - bgResumeFailAt < 60000) return;
      bgResumeFails = 0;
    }
    // v3.27.x：TA 暂停再播放互动进行中不补播（暂停 3.5s 由 TA 自己恢复）
    if (taPauseActive) return;
    // v3.10.x：换源/兜底窗口期不补播——!audio 分支会用旧 URL 造野元素，
    // 与即将回来的直链播放形成双声（弱网双播放器根因之一），还抢弱网带宽
    if (httpsRetrying || demoFallbackBusy) return;
    const m = findTrack(currentId);
    if (!m) { wantPlay = false; return; }
    if (!audio || audio.ended) {
      // 元素已丢失/已自然结束（冻结期间 ended 未及时处理）→ 只对外链歌重建链路
      rebuildAndPlay(m);
      return;
    }
    if (!audio.paused) return;
    const el = audio; // #795：补播链路同样只认发起时的元素
    const p = el.play();
    if (p && p.then) {
      p.then(function () { bgResumeFails = 0; }).catch(function () {
        if (!audio || el !== audio) return; // v3.28.x：回调异步期间可能已 teardown（换源/切歌/停止）；#795 收紧成元素身份
        try { el.muted = true; } catch (e) {}
        const p2 = el.play();
        if (p2 && p2.then) {
          p2.then(function () { try { if (el === audio) el.muted = false; } catch (e) {} bgResumeFails = 0; })
            .catch(function () { bgResumeFails++; bgResumeFailAt = Date.now(); rebuildAndPlay(m); });
        } else { bgResumeFails++; bgResumeFailAt = Date.now(); rebuildAndPlay(m); }
      });
    }
  }
  function rebuildAndPlay(m) {
    if (!wantPlay || !currentId || currentId !== m.id) return;
    if (!(m.source === 'url' && m.url)) return; // 本地 Blob 歌只走原元素续播
    try { if (audio) { audio.onended = null; audio.onerror = null; audio.onloadedmetadata = null; audio.onplay = null; audio.onpause = null; audio.pause(); if (audio.parentNode) audio.parentNode.removeChild(audio); } } catch (e) {}
    audio = createAudio();
    try { audio.referrerPolicy = 'no-referrer'; } catch (e) {}
    audio.preload = 'auto';
    setupHandlers(m);
    audio.src = neaUrlCacheGet(m) || m.url; // #1657：回前台重建同样优先完整直链
    const p = audio.play();
    if (p && p.catch) p.catch(function () { bgResumeFails++; bgResumeFailAt = Date.now(); });
  }
  // 回前台兜底：冻结解除/中断结束后立刻补播（不等用户点屏幕）
  function resumeOnForeground() {
    // v3.29.x：后台冻结/断流导致 audio onerror 过 → 旧元素 src 已失效（典型 neteaseOuterUrl
    // 的 http CDN 在 HTTPS 页面下被混合内容拦截，或后台 fetch 挂起后 src 残留坏链）。
    // 用旧元素 play() 必失败 → offerRemoveDamagedSong 累计失败 → 误弹"会员/付费歌曲"窗。
    // 直接 playTrack(currentId) 完整重建：用原始 m.url、重置 _httpsRetried、新 audio 元素，
    // 走正常起播链路（手势内可播 / 被拒则 armAutoResume 等用户点一下屏幕恢复）。
    if (bgBrokeAudio && wantPlay && currentId && !callHoldPending && !taPauseActive && !httpsRetrying && !demoFallbackBusy) {
      bgBrokeAudio = false;
      try { playTrack(currentId); } catch (e) {}
      return;
    }
    bgBrokeAudio = false;
    try { tryResumePlayback(); } catch (e) {}
  }
  ['visibilitychange', 'focus'].forEach(function (ev) {
    document.addEventListener(ev, function () {
      if (document.visibilityState !== 'visible') return;
      failMap = {}; bgResumeFails = 0; // v3.x：从别的应用切回浏览器时，后台停滞触发的播放失败不算连续失败，避免误报"会员/移出"；v3.26.x：补播失败封顶一并清零，回前台才真正发起续播
      setTimeout(resumeOnForeground, 200);
    });
  });
  window.addEventListener('pageshow', function () {
    failMap = {}; bgResumeFails = 0; // v3.26.x：见 visibilitychange 同款——回前台重置补播失败封顶
    setTimeout(resumeOnForeground, 200);
  });
  // 后台看门狗：hidden 下若有「想播却被暂停」的元素，周期性尝试拉起
  //（页面未被完全冻结时生效；完全冻结时定时器停摆，由回前台兜底接管）
  setInterval(function () {
    try { if (document.hidden) tryResumePlayback(); } catch (e) {}
  }, 10000);
  // v3.10.x：最近用户手势时间戳——区分「用户刚点了播放」与「自动切歌 / 断链重试 /
  // 后台补播」等非手势上下文。后者 play() 被拒是常态（浏览器对无手势播放收紧），
  // 不该弹"点击播放被浏览器拦截"吓用户（聊天中听歌自动下一首就中断弹提示的来源），
  // 静默交给补播反击 + 手势兜底；只有真·用户点击后 4s 内被拒才提示。
  let lastGestureAt = 0;
  ['pointerdown', 'touchend', 'keydown', 'mousedown'].forEach(function (ev) {
    document.addEventListener(ev, function () { lastGestureAt = Date.now(); }, { capture: true, passive: true });
  });
  function recentUserGesture() { return Date.now() - lastGestureAt < 4000; }
  // startPlayback / toggle 共用的拒绝处理：手势内提示用户，非手势静默反击
  function handlePlayReject(err) {
    playRejected = true;
    // v3.10.x：换源重试（meting 直链/内置旋律合成）窗口期的拒绝是主动 teardown 旧元素
    // 的自然结果，不是播放被拦——此时武装续播反击会用旧 URL 造出第二个播放器抢跑，
    // 与即将回来的直链播放形成双声（弱网双播放器根因之一），交给换源回调接管即可
    if (httpsRetrying || demoFallbackBusy) return;
    // v3.26.x：play() 拒绝不全是自动播放拦截——只有 NotAllowedError 才是；其余
    //（NotSupportedError 等）是资源加载失败（meting 对 VIP/失效歌返回 200 空正文，
    // <audio> 解码必然失败）。用户明明点了屏幕却看到「被浏览器拦截」纯属误导
    //（vivo Y35+Edge 实测：在线歌反复提示拦截、点屏幕也没用），按错误类型给真实原因。
    // 兼容说明：①测试 mock 的错误可能挂在 message 而非 name 上，两处都查；
    // ②历史调用点不传 err（走到这里必是 NotAllowedError 分支）→ 默认按拦截处理。
    const blocked = !err ||
      err.name === 'NotAllowedError' ||
      /NotAllowedError/i.test(String(err.message || ''));
    if (recentUserGesture()) {
      if (blocked) {
        toast('点击播放被浏览器拦截，请再点一下屏幕继续播放');
      } else {
        const cm = findTrack(currentId);
        toast(cm && cm.source === 'url' && cm.url
          ? '在线歌曲加载失败：可能为会员歌曲、链接失效，或网络无法访问音乐源；可换一首或切换网络试试'
          : '播放失败，请再点一下屏幕重试');
      }
      armAutoResume();
    } else {
      armAutoResume();        // 用户下次任意触摸即恢复（不弹提示）
      scheduleBgResume();     // 定时补播先试，多数自动切歌场景直接救回
    }
  }
  // v3.6.x：播放停滞守卫——外链被拦截/302 跳转挂起时 audio 不触发 error 也不出声
  //（图标转但永远无声，Edge 等浏览器实测）。启动 12 秒后 currentTime 仍为 0：
  // 种子歌自动切内置示例旋律，其余歌曲提示并停止；有进度/暂停/切歌/播放事件都会取消守卫。
  // play() 被自动播放策略拒绝（playRejected）不算停滞——走 armAutoResume 等用户手势，
  // 不在这里误判成「外链失败」切兜底。
  let stallTimer = null;
  let playRejected = false;
  // ===== #795「缓冲中」态：界面与停滞守卫共用同一条内核事实 =====
  // 需求（用户原话）：「还缺少音乐加载时的加载动画，有时候会卡住，其实是网络在加载。」
  // 旧实现里「在不在播」只看 `!audio.paused`，而 play() 一调用 paused 立刻变假、readyState 仍是 0
  // ⇒ 网络取流期界面只剩两种谎：要么静止像死了，要么波形条在跳、00:00 不走、没声。
  // 下面两个判据都只读 HTMLMediaElement 的标准标志（readyState/buffered/networkState），零机型分支。
  // 「还在加载」＝有元数据 / 有已缓冲区间 / 内核正在取流（停滞守卫与 UI 同口径，不再各说一套）
  function mediaStillLoading(a) {
    if (!a) return false;
    try {
      return a.readyState > 0 || (a.buffered && a.buffered.length > 0) || a.networkState === 2;
    } catch (e) { return false; }
  }
  // 「缓冲中」＝已按下播放、但内核还没有能开播的数据（readyState<3 且一段都没缓冲下来）。
  // bufferLatchEl 兜住播放中途断流：那时 readyState 仍 ≥3、buffered 也有旧区间，只能靠 waiting/stalled 事件。
  let bufferLatchEl = null;
  function musicBuffering() {
    if (!audio || audio.paused) return false;
    if (bufferLatchEl === audio) return true;
    try {
      return !(audio.readyState >= 3 || (audio.buffered && audio.buffered.length > 0));
    } catch (e) { return false; }
  }
  function clearStallGuard() {
    if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
  }
  function armStallGuard(m) {
    clearStallGuard();
    if (!m || (m.source !== 'url' && !m.url)) return;
    const armedEl = audio; // #795：守卫认元素身份——同一首歌换源重建后，旧定时器不得再动新元素
    stallTimer = setTimeout(function () {
      stallTimer = null;
      try {
        if (!audio || armedEl !== audio) return;
        if (currentId !== m.id) return;
        if (audio.currentTime > 0) return;
        if (playRejected) return; // 等手势恢复播放，不误判外链失败
        if (audio.paused) return; // 用户主动暂停，不兜底
        // v3.6.x：关键修复——「还在加载」不算停滞。Edge 移动端加载网易云外链
        // （outer/url 302 → CDN）可能需 10~30 秒缓冲，原 12 秒定时器到点时
        // currentTime 仍为 0，会把「正在缓冲的完整歌曲」误判为失败切到内置旋律。
        // 此刻 UI 已由 musicBuffering() 同步显示「缓冲中」，两边说的是同一件事。
        try {
          if (mediaStillLoading(audio)) {
            syncPlayIcons(true); // 补一次刷新：让守卫与界面每次都回到同一口径
            armStallGuard(m);
            return;
          }
        } catch (e) {}
        // 确认无加载活动（真挂起/被拦）：网易云歌曲先拉 https 直链重播
        if (m && m.neteaseId && !httpsRetrying) {
          if (retryWithHttpsUrl(m)) return;
        }
        const idx = seedIdxOf(m);
        if (idx >= 0 && !demoFallbackBusy) {
          demoFallbackBusy = true;
          toast('外链播放失败，已改用内置示例旋律');
          playDemoFor(m, idx);
        } else if (idx < 0) {
          offerRemoveDamagedSong(m);
        }
      } catch (e) {}
    }, 12000);
  }
  // v3.6.x：外链失败 → 用 meting API 的 https 302 重播。
  // 根因：outer/url 302 到 http CDN，HTTPS 部署（GitHub Pages）下被浏览器按混合内容
  // 拦截（所有手机外链全失败、只能播内置旋律）。Meting-API（api.injahow.cn，大陆可直连）
  // 的 ?type=url&id=xxx 会 302 到 https://m*.music.126.net 直链——audio.src 直接指向
  // meting URL 即可，浏览器自动跟随 302，全程 https 无混合内容。已实测两首种子歌
  // 完整返回（5.3MB / 9.6MB，连续多次稳定）。若 meting 不可用则回退内置旋律。
  function neteaseMetingUrl(id) {
    return 'https://api.injahow.cn/meting/?type=url&id=' + encodeURIComponent(String(id));
  }
  // v3.6.x：解析 meting URL 的 302 跳转，拿到最终 CDN 直链 URL，把 http: 修正为 https:
  // 避免混合内容拦截。
  // v3.9.x：改用 fetch（response.url 跟随重定向后的最终 URL）——iOS Safari 上
  // XHR 的 responseURL 对跨域 302 不返回最终 URL（只返回原始请求 URL），导致
  // retryWithHttpsUrl 拿不到 CDN 直链、回退到 meting URL 重试无意义。fetch 的
  // response.url 在所有现代浏览器（含 iOS Safari 15.4+）都正确返回最终 URL。
  // fetch 收到响应头即 resolve，立即 abort body 不下载音频。
  function resolveNeteaseDirectUrl(m, cb) {
    try {
      let controller;
      try { controller = new AbortController(); } catch (e) { controller = null; }
      const timer = setTimeout(() => { try { controller && controller.abort(); } catch (e) {} }, 8000);
      fetch(neteaseMetingUrl(m.neteaseId), controller ? { signal: controller.signal } : undefined)
        .then(function (r) {
          clearTimeout(timer);
          // v3.26.x：校验拿到的是「可用音频直链」——必须是 302 跳转（r.redirected）
          // 或响应本身就是音频（content-type audio/*）。meting 对 VIP/失效歌返回
          // 200 + 空正文(text/html)且无跳转（vivo Y35+Edge 实测 2623931868），
          // 旧实现把 r.url（= 原始 meting URL）当直链回投，同一个坏 URL 必然
          // 再失败一次。校验不过 → cb(null) → 走网易云官方外链兜底。
          var ct = '';
          try { ct = (r.headers && r.headers.get('content-type')) || ''; } catch (e) {}
          var ok = !!(r.redirected || /^audio\//i.test(ct));
          var finalUrl = ok ? ((r.url || '').replace(/^http:/i, 'https:')) : null;
          // 异步 abort：同步 abort 会让 body 流缓冲器抛「BodyStreamBuffer was
          // aborted」未处理 rejection（诊断面板噪音来源），让 promise 链先落地
          setTimeout(function () {
            try { controller && controller.abort(); } catch (e) {}
            mochiSafeCancelBody(r); // #284：cancel() 拒绝安全（见函数头注释）
            cb(finalUrl);
          }, 0);
        })
        .catch(function () { clearTimeout(timer); cb(null); });
    } catch (e) { cb(null); }
  }
  let httpsRetrying = false;
  // v3.9.x：网易云官方外链——meting API 不可达时的备用播放方案。
  // https://music.163.com/song/media/outer/url?id=xxx 302 → CDN mp3
  // <audio> 标签不走 CORS，可直接设 src 播放（fetch 因 302 无 CORS 头会失败）。
  // 注意：302 目标是 http CDN，HTTPS 页面下可能被混合内容拦截——作为 meting 不可达时的最后兜底。
  function neteaseOuterUrl(id) {
    return 'https://music.163.com/song/media/outer/url?id=' + encodeURIComponent(String(id));
  }
  function retryWithHttpsUrl(m) {
    // v3.6.x：每首歌最多重试一次（_httpsRetried 内存标记）——防止 meting 直链也失败时
    // onerror/停滞守卫反复触发 → 无限拉取
    if (httpsRetrying || !m || !m.neteaseId || m._httpsRetried) return false;
    m._httpsRetried = true;
    httpsRetrying = true;
    toast('正在获取完整版直链…');
    try {
      if (audio) { audio.onerror = null; audio.onended = null; audio.onloadedmetadata = null; }
    } catch (e) {}
    teardownAudio();
    // v3.6.x：先解析 meting URL 的 302 拿最终 CDN 直链，修正 http→https，
    // 再用直链播放（而非直接用 meting URL——和 m.url 相同的重试无意义）
    // v3.9.x：meting API 不可达（直链为空）时，用网易云官方外链作为备用
    // 播放源（<audio> 不走 CORS，能请求官方外链；302 到 CDN mp3 直接播放）
    // v3.33.x：开了「保留会员歌曲」且后端已登录 → 先用用户自己部署的后端 /song/url/v1
    // 取直链（带他的 cookie，会员歌只有这条链拿得到）；取到即用，取不到再回落上面的
    // meting/官方外链。这样正常免费歌仍走原快速链路，只有放不出的（会员/坏链）才走后端。
    const playResolved = function (directUrl) {
      // v3.10.x：换源窗口到此结束
      httpsRetrying = false;
      // v3.10.x：拉直链的空窗期（最长 8s）里可能已切歌/按暂停/来电 hold——原实现
      // 无视状态强行起播（表现为"暂停了过几秒自己又响"）。切歌仍走 demo 兜底判定
      // （playDemoFor 内有 currentId 守卫不会串音）；暂停/hold 直接清场不再出声，
      // teardown 同时清掉空窗期补播反击可能造出的野元素
      if (currentId !== m.id) { demoFallbackOrError(m); return; }
      if (!wantPlay || callHoldPending) { teardownAudio(); try { syncPlayIcons(false); } catch (e) {} return; }
      audio = createAudio();
      try { audio.referrerPolicy = 'no-referrer'; } catch (e) {}
      if (directUrl) {
        audio.src = directUrl;
      } else {
        // meting API 失败 → 尝试网易云官方外链（<audio> 直接跟随 302 播放）
        audio.src = neteaseOuterUrl(m.neteaseId);
      }
      startPlayback(m);
    };
    // v3.33.x（FIX 2026-10-21）：只要配了后端 + 登录（neaReady），就先经后端取直链。
    // 之前条件是 neaKeepVip() && neaReady()——把播放链路绑死在「保留会员歌曲」开关上，
    // 但那个开关语义是"导入歌单时要不要剔除 VIP 歌"，跟播放完全无关。
    // 用户配了后端 + 登录 = 他的 cookie 可用，所有歌（免费+VIP）都应该先走他的后端拿直链
    //（更快、更准、VIP 也能播全），拿不到才回落公开 meting。
    console.log('[VIP-Diag] playTrack neaReady=' + neaReady() + ' keepVip=' + neaKeepVip() + ' neteaseId=' + m.neteaseId);
    if (neaReady()) {
      neaFetchSongUrl(m.neteaseId, function (res) {
        const url = res && res.url;
        console.log('[VIP-Diag] 后端返回 url=' + !!url + ' code=' + (res && res.code) + ' reason=' + (res && res.reason));
        if (url) {
          neaUrlCacheSet(m, url); // #1657：手势续播/回前台重建也用完整直链
          trialSkipStreak = 0;
          playResolved(url);
        } else if (res && (res.trial || res.restricted)) {
          // #1657：只给试听 / 后端明确说这首没完整版权 → 跳下一首，不再回落公开 meting
          //（meting 对这类歌给的就是 30~60 秒不等的试听流，回落＝放半首）
          httpsRetrying = false;
          skipTrialTrack(m, res);
        } else {
          // 后端没给直链 → 回落公开 meting。诊断：cookie 刚重登过还失败？
          // 给用户真实提示，别默默回落让他不知道
          const ckStatus = neaCookie() ? 'cookie 有效（刚拿了 ' + neaCookie().length + ' 字）' : 'cookie 缺失';
          console.log('[VIP-Diag] 后端未给直链！回落公开 meting。原因:', res && res.reason, ckStatus);
          resolveNeteaseDirectUrl(m, playResolved);
        }
      });
    } else {
      console.log('[VIP-Diag] neaReady=false, 直接走公开 meting（后端=' + !!neaBase() + ' cookie=' + !!neaCookie() + '）');
      resolveNeteaseDirectUrl(m, playResolved);
    }
    return true;
  }

  // v3.14.x：外链/会员歌曲播放失败 → 弹窗让用户一键把它移出音乐库。
  // 背景：会员状态检测依赖的第三方 CORS 代理（proxy.cors.sh / allorigins / corsproxy.io）
  // 已整体失效，「清理会员歌曲」批量检测删不掉会员歌。播放失败这个时刻本身就是最可信
  // 的判定——见一次弹一次「是否移除」，替代原来只弹 toast 却无处删除的困境。
  function offerRemoveDamagedSong(m) {
    if (!m) return;
    // v3.26.x：后台（document.hidden）的播放失败不弹「移出」窗、也不累计失败次数——
    // Chrome/安卓冻结后台标签页或网络停顿会中断音频流触发 onerror，把普通免费歌误判
    // 成「会员/坏链」弹窗（用户红米 K80 后台听歌被弹「会员音乐失效」）。后台失败是
    // 瞬态：保持 wantPlay 不重置，回前台由 failMap 清零 + 补播兜底自动续播；真·坏链
    // 在前台手动播放时仍照常累计（toast → 连续 2 次 → 移出窗）。
    if (document.hidden) { bgBrokeAudio = true; return; } // v3.26.x：后台冻结/断流误触发 onerror，不弹「移出」窗不计数；v3.29.x：标记后台断流，切回前台重建
    wantPlay = false; clearBgResume(); // v3.10.x：真失败＝停止意图，不再自动续播
    try { if (audio) audio.pause(); } catch (e) {}
    try { syncPlayIcons(false); } catch (e) {}
    // v3.x：修复误报——播放失败不一定就是会员/付费歌曲。首次失败只有轻提示、不弹「移出」窗，
    // 否则会把网络/链接临时失效的普通歌曲误判成会员并催删。连续失败才确认为坏链再提示移除。
    const cnt = (failMap[m.id] || 0) + 1;
    failMap[m.id] = cnt;
    if (cnt < 2) {
      try { toast('播放失败（可能为会员/失效歌曲），可以在播放列表换一首歌试试'); } catch (e) {}
      return;
    }
    if (!window.openModal) return;
    try {
      window.openModal('「' + (m.name || '这首歌') + '」播放失败', '', () => {
        library = library.filter(function (x) { return x.id !== m.id; });
        if (currentId === m.id) { teardownAudio(); currentId = null; }
        saveLibrary();
        renderPage();
        toast('已移出音乐库');
      }, { noInput: true, staticText: '连续播放失败，可能是会员/付费歌曲或链接已失效。可以在播放列表换一首歌点击播放恢复播放，或把它移出音乐库。' });
    } catch (e) {}
  }
  function demoFallbackOrError(m) {
    const idx = seedIdxOf(m);
    if (idx >= 0 && !demoFallbackBusy) {
      demoFallbackBusy = true;
      toast('外链播放失败，已改用内置示例旋律');
      playDemoFor(m, idx);
      return;
    }
    if (idx >= 0) return; // 兜底合成/播放进行中，静默等待结果
    offerRemoveDamagedSong(m);
  }
  // #1657：后端只能给 30 秒试听片段时，不再「播半首就切」——直接跳过并说清原因。
  // 连续跳过设上限，防「整个队列都是会员歌」时无限 next 循环；播到完整直链即清零。
  let trialSkipStreak = 0;
  let trialToastAt = 0;
  function skipTrialTrack(m, res) {
    // #1682：实在只有试听流时，先把它播出来（不再直接跳过）——用户至少能听到，
    // 完整版优先由第三方解析兜底。
    if (res && res.url) {
      try {
        if (!audio) audio = createAudio();
        audio.src = res.url;
        startPlayback(m);
        if (Date.now() - trialToastAt > 4000) {
          trialToastAt = Date.now();
          try { toast('《' + ((m && m.name) || '这首歌') + '》只有试听片段（会员未覆盖该曲），先播试听'); } catch (e) {}
        }
      } catch (e) {}
      return;
    }
    trialSkipStreak++;
    try { if (audio) { audio.onended = null; audio.onerror = null; audio.pause(); } } catch (e) {}
    teardownAudio();
    try { syncPlayIcons(false); } catch (e) {}
    if (Date.now() - trialToastAt > 4000) {
      trialToastAt = Date.now();
      let why = '';
      if (res && res.code === -460) why = '（网易风控，已自动重试多次；稍后再点播放试试）';
      else if (res && res.fee === 4) why = '（数字专辑需单独购买）';
      else if (!neaCookie()) why = '（登录已失效，请重新扫码）';
      else why = '（会员未生效或该曲受限，可到「网易云账号 → 诊断 VIP 播放」看详情）';
      const head = (res && res.code === -460) ? '网易风控暂时取不到直链'
        : ((res && (res.trial || res.reason)) ? (res.trial ? '只能取到试听片段' : '这首没有完整版权') : '只能取到试听片段');
      try { toast('《' + ((m && m.name) || '这首歌') + '》' + head + '，已跳过' + why); } catch (e) {}
    }
    if (trialSkipStreak >= 6) {
      trialSkipStreak = 0; wantPlay = false;
      try { updatePlayerBar(); } catch (e) {}
      try { toast('连续多首只能取到试听，已停止自动跳过'); } catch (e) {}
      return;
    }
    setTimeout(function () { try { next(); } catch (e) {} }, 350);
  }
  // v3.9.x：onended 兜底——网易云 meting 外链某些流不触发 ended 事件（duration=Infinity
  // 或 chunked 流无 Content-Length），导致自动下一首/循环/随机全失效，只能手动切歌。
  // endedHandled 去重：ended 事件与 startProgress 的 checkAutoEnd 任一先到都只处理一次。
  let endedHandled = false;
  function handleEnded() {
    if (endedHandled) return;
    endedHandled = true;
    revokeObjectUrl();
    // v3.x：播放队列优先——用户排好「下一首」时直接按序切，TA 不抢播。
    // 但漫游模式下 playQueue 是 FM 自动填充的（队首是 FM 曲），不是用户手动排队，
    // 仍给梦角一次主动切歌的机会；用户手动排到队首的非 FM 歌照常优先播。
    if (playQueue.length) {
      const firstQ = findTrack(playQueue[0]);
      if (!roamActive || (firstQ && firstQ.playlistId !== 'fm')) { next(); return; }
    }
    let handled = false;
    try { handled = maybeTAAutoAction(); } catch(e) {}
    if (handled) return;
    // #1660（用户实报「漫游的时候单曲循环功能会失效」）：漫游的 playQueue 是 FM 自动填充的，
    // 旧逻辑一首放完就 shift 下一首，`mode === 'single'` 只在 next() 的队列之后才判到＝永远轮不上。
    // 自然播完这一路先把「单曲循环」判掉：用户显式选的循环模式优先于漫游自动续播；
    // 手动点【下一首】仍走 next() 的队列优先级（切歌是明确意图，不拦）。
    if (mode === 'single' && currentId) { playTrack(currentId); return; }
    next();
  }
  function checkAutoEnd() {
    if (!audio || endedHandled || audio.paused) return;
    if (audio.ended) { handleEnded(); return; }
    const d = audio.duration;
    if (!d || !isFinite(d)) {
      // 流式音频（duration=Infinity）：用 buffered 末尾兜底
      try {
        if (audio.buffered && audio.buffered.length > 0) {
          const end = audio.buffered.end(audio.buffered.length - 1);
          if (end > 1 && audio.currentTime >= end - 0.3) handleEnded();
        }
      } catch (e) {}
      return;
    }
    if (audio.currentTime > 0 && audio.currentTime >= d - 0.15) handleEnded();
  }
  // v3.9.x：MediaSession——通知栏/锁屏媒体控制条。播放时覆盖 bg-keep 的"后台保活"条，
  // 让用户在通知栏直接切歌/暂停；停止后 dispatch music-media-release 让 bg-keep 恢复
  function updateMediaSession(playing) {
    try {
      if (!('mediaSession' in navigator) || !navigator.mediaSession) return;
      const m = findTrack(currentId);
      if (!m) return;
      if (window.MediaMetadata) {
        const artwork = m.cover ? [{ src: m.cover, sizes: '512x512', type: 'image/jpeg' }] : [];
        navigator.mediaSession.metadata = new window.MediaMetadata({
          title: m.name || '未知歌曲',
          artist: m.artist || '未知歌手',
          album: 'Mochi 音乐',
          artwork: artwork
        });
      }
      try { navigator.mediaSession.playbackState = playing ? 'playing' : 'paused'; } catch (e) {}
      try {
        navigator.mediaSession.setActionHandler('play', function () { try { toggle(); } catch (e) {} });
        navigator.mediaSession.setActionHandler('pause', function () { try { toggle(); } catch (e) {} });
        navigator.mediaSession.setActionHandler('nexttrack', function () { try { next(); } catch (e) {} });
        navigator.mediaSession.setActionHandler('previoustrack', function () { try { prev(); } catch (e) {} });
      } catch (e) {}
      // v3.26.x #645：补齐 seek/stop 四个动作——此前媒体卡只有播放/暂停/上下首，
      // 拖动定位、快进快退、划掉卡片停止分别依赖 seekto/seekbackward/seekforward/stop
      try {
        navigator.mediaSession.setActionHandler('seekbackward', function (d) { try { if (audio) audio.currentTime = Math.max(0, audio.currentTime - ((d && d.seekOffset) || 10)); } catch (e) {} });
        navigator.mediaSession.setActionHandler('seekforward', function (d) { try { if (audio) audio.currentTime = Math.min(isFinite(audio.duration) ? audio.duration : Infinity, audio.currentTime + ((d && d.seekOffset) || 10)); } catch (e) {} });
        navigator.mediaSession.setActionHandler('seekto', function (d) { try { if (audio && d && isFinite(d.seekTime)) audio.currentTime = Math.max(0, Math.min(isFinite(audio.duration) ? audio.duration : Infinity, d.seekTime)); } catch (e) {} });
        navigator.mediaSession.setActionHandler('stop', function () { try { stopFromMediaSession(); } catch (e) {} });
      } catch (e) {}
      try { syncMediaPosition(); } catch (e) {}
      try { window.__musicPlaying = playing; } catch (e) {}
    } catch (e) {}
  }
  // v3.26.x #645：通知栏进度条状态——不 setPositionState 媒体卡就没有进度条、拖动定位没基准；
  // 流式音频 duration=Infinity 不上报；position 越界部分内核会直接拒收，夹到 [0, duration]
  function syncMediaPosition() {
    try {
      if (!('mediaSession' in navigator) || !navigator.mediaSession || !navigator.mediaSession.setPositionState) return;
      if (!audio || !isFinite(audio.duration) || audio.duration <= 0) return;
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate > 0 ? audio.playbackRate : 1,
        position: Math.min(Math.max(audio.currentTime, 0), audio.duration)
      });
    } catch (e) {}
  }
  // v3.26.x #645：通知栏「停止/划掉卡片」＝彻底停止（同删除/失败清场：teardown + 清 currentId +
  // 刷新悬浮条/列表）；teardownAudio 会派发 music-media-release 让 bg-keep 恢复保活条
  function stopFromMediaSession() {
    wantPlay = false;
    try { ensureMusicKeepAlive(false); } catch (e) {}
    clearBgResume();
    teardownAudio();
    currentId = null;
    updatePlayerBar();
    renderLibrary();
  }
  function setupHandlers(m) {
    // #795：回调一律认「装它时的那个元素」。旧实现读的是模块级 audio 变量——切歌后旧元素
    // 的 play() 被 teardown 打断成 reject（AbortError），回调里的 audio.pause() 停的却是刚点的
    // 新歌，新歌还顺带挨一句「播放失败（可能为会员/失效歌曲）」＋进 failMap 计数（两次就弹
    // 「移出音乐库」）＝用户说的「点了没反应/卡住」。元素身份一判定，过期回调全部哑火。
    const el = audio;
    el.onended = function () { if (el !== audio) return; handleEnded(); };
    el.onerror = function () {
      if (el !== audio) return;
      // v3.29.x：后台冻结/断流触发的 onerror 标记——切回前台由 visibilitychange 重建播放，
      // 避免用坏掉的旧元素 play() 失败被误判成"会员/付费歌曲"弹窗
      if (document.hidden) bgBrokeAudio = true;
      // v3.5.112：网易云外链播放失败 → 若为内置种子歌曲，自动回退本地合成旋律；
      // 本地旋律也失败时不再递归（demoFallbackBusy 置位）
      // v3.6.x：onerror 可能被触发多次（不同错误码）——先尝试 https 直链重播，
      // 已重试/重试失败才走内置旋律兜底；兜底进行中后续 error 静默
      if (m && m.neteaseId && !httpsRetrying) {
        if (retryWithHttpsUrl(m)) return;
      }
      if (httpsRetrying) return; // 正在拉直链，等结果
      demoFallbackOrError(m);
    };
    el.onloadedmetadata = function () {
      if (el !== audio) return;
      const dur = el.duration || 0;
      // #1657b：试听流长度不固定（30/45/60 秒都有），后端没给 freeTrialInfo 也照样可能是试听。
      // 用「实际时长 vs 记录时长」兜底判定：真实时长明显短于记录（且不足 90 秒）＝试听片段。
      // 注意绝不能把这个短时长写回 m.duration——旧实现每次解码都把 m.duration 覆盖成实际时长，
      // 试听播过一次后记录也变成 45 秒，下一次连「短于记录」都判不出来（用户看到的「有的歌是 45 秒」）。
      const fullDur = Number(m && m.duration) || 0;
      const previewDur = !!(m && dur > 0 && fullDur >= 120 && dur <= 90 && dur < fullDur * 0.6);
      const el2 = document.getElementById('sm-pb-dur');
      if (el2) el2.textContent = fmtDur(previewDur ? fullDur : dur);
      if (previewDur) {
        try { console.log('[VIP-Diag] 实际时长 ' + Math.round(dur) + 's 远短于记录 ' + Math.round(fullDur) + 's，判为试听片段，跳过'); } catch (e) {}
        skipTrialTrack(m, { reason: '实际只有 ' + Math.round(dur) + ' 秒', trial: true });
        return;
      }
      if (m && dur) { m.duration = dur; saveLibrary(); updateDurUI(m.id, dur); }
      // v3.6.x：play() 曾被拒绝（自动播放策略/音频未就绪）→ 元数据就绪后补播一次，
      // 同样走 muted 静音解锁（直接 play 非手势仍会被拒）
      if (playRejected && currentId === m.id) {
        playRejected = false;
        try { el.muted = true; } catch (e) {}
        const p2 = el.play();
        if (p2 && p2.then) {
          p2.then(() => { if (el === audio) el.muted = false; }).catch(() => {
            playRejected = true;
            try { syncPlayIcons(false); } catch (e) {}
            armAutoResume();
          });
        } else { armAutoResume(); }
      }
    };
    // v3.26.x #645：播放中持续上报进度（timeupdate 约 4Hz），通知栏进度条随播放走
    el.ontimeupdate = function () { if (el !== audio) return; try { syncMediaPosition(); } catch (e) {} try { lyricTick(); } catch (e2) {} };
    // #795：内核自己会播报「取流停滞 / 恢复」——接上它们，缓冲期才有独立的一态可显示
    el.addEventListener('waiting', function () { if (el !== audio) return; bufferLatchEl = el; syncPlayIcons(!el.paused); });
    el.addEventListener('stalled', function () { if (el !== audio) return; bufferLatchEl = el; syncPlayIcons(!el.paused); });
    el.addEventListener('playing', function () { if (el !== audio) return; bufferLatchEl = null; syncPlayIcons(true); });
    el.addEventListener('canplay', function () { if (el !== audio) return; bufferLatchEl = null; syncPlayIcons(!el.paused); });
    el.onplay = function () { if (el !== audio) return; try { ensureMusicKeepAlive(true); } catch (e) {} playRejected = false; bgResumeFails = 0; bufferLatchEl = null; clearStallGuard(); disarmAutoResume(); clearBgResume(); bgBrokeAudio = false; wantPlay = true; syncPlayIcons(true); if (m) failMap[m.id] = 0; try { if (navigator.mediaSession) navigator.mediaSession.playbackState = 'playing'; } catch (e) {} try { window.__musicPlaying = true; } catch (e) {} // #700：真播出来＝导入时的「放不了」探测是误报，自愈清除
      if (m && m.probeFail) { try { delete m.probeFail; saveLibrary(); renderLibrary(); } catch (e) {} }; // v3.28.x：每次真正出声都重新绑定歌曲媒体条——后台短暂打断被 bg-keep 接管媒体会话（元数据换成「Mochi 后台保活」）后，恢复播放时若不重设歌曲元数据，通知栏媒体条会停在保活条或直接消失
      try { updateMediaSession(true); } catch (e) {} };
    el.onpause = function () { if (el !== audio) return; syncPlayIcons(false); try { if (navigator.mediaSession) navigator.mediaSession.playbackState = (wantPlay && !callHoldPending) ? 'playing' : 'paused'; } catch (e) {} try { window.__musicPlaying = false; } catch (e) {} // v3.28.x：外部打断（还想播）保持 playbackState='playing'，避免 Chrome 把页面当闲置标签冻结、通知栏媒体条消失；仅用户主动暂停才标 'paused'。v3.10.x：非用户暂停（后台省电/音频焦点抢占/系统打断）→ 定时补播反击
      // v3.27.x：TA 暂停再播放互动进行中不补播（TA 稍后会自己点播放恢复）
      if (wantPlay && !callHoldPending && !taPauseActive) scheduleBgResume(); };
  }
  function playTrack(id, fromWidget) {
    const m = findTrack(id);
    if (!m) return;
    lastPlayAttempt = { id: m.neteaseId || '', name: m.name || '' };
    markFloatSource(fromWidget);
    // 漫游模式：用户手动点了非 FM 歌曲 → 退出漫游，清空 FM 队列
    if (roamActive && m.playlistId !== 'fm') stopRoamMode();
    // v3.27.x：用户切歌取消 TA 暂停互动（未触发的计划 / 进行中的恢复一并作废）
    cancelTaPause();
    // v3.6.x：重置 https 重试标记——_httpsRetried 在 retryWithHttpsUrl 里设 true 后
    // 永不重置，导致后续每次播放都先尝试失败的原始 URL 被混合内容拦截，
    // catch 不区分错误类型当"自动播放拦截"处理 → toast"被浏览器拦截"。
    // 每次新播放重置，允许重新尝试 meting URL
    if (m) m._httpsRetried = false;
    currentId = id;
    prefetchForTrackId = ''; // #1679：新歌起播，允许预取它的下一首
    taLyricBegin(id); // 显式点播/重播同一首也重新起一轮「他挑句」判定
    // v3.9.x：播放时顺带补封面（列表/小组件缺封面的网易云歌曲）
    // v3.26.x #216：已有代理封面的顺路迁移成网易 CDN 直链
    if (m && m.cover) { if (COVER_PROXY_RE.test(m.cover)) enqueueCovMig(m); }
    else ensureSongCover(m);
    teardownAudio();
    if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
    // v3.22.x：切歌瞬间立即同步所有音乐 UI（聊天悬浮小框 / 音乐页底部播放条 / 桌面
    // 音乐小组件）。此前悬浮小框/小组件只在音频真正 onplay(或本地歌异步加载完成后)
    // 才刷新——从通知栏/后台切歌、或播放本地歌时，UI 会停留在旧歌直到出声。
    // 这里提前刷新歌曲名/封面/小组件，与后续 startPlayback 内的刷新互相幂等；此时
    // audio 已 teardown 置空，syncPlayIcons 显示暂停态，待起播再由 onplay 纠正。
    updatePlayerBar();
    if (m.source === 'local' || (!m.url && m.source !== 'url')) {
      // 本地文件：从 IndexedDB 读取 Blob（新版）或 dataURL 字符串（旧版数据）
      const key = MUSIC_PREFIX + ':music-file:' + m.id;
      // FIX 2026-09-22 #1036：本地文件确认丢失时在条目上打标并落库——列表徽标持久显示
      // 「文件丢失」（原仅一次性 toast，刷完仍显示「本地」，用户反复点播误判为歌曲自己坏了）
      const markFileLost = () => { try { if (!m.fileLost) { m.fileLost = 1; saveLibrary(); } } catch (e) {} };
      const loadLocal = (v) => {
        // v3.5.129：守卫——异步加载期间用户已切到别的歌（currentId 变了）→ 丢弃本次结果，
        // 否则旧歌的 audio 会继续创建播放，出现两首歌同时响
        if (currentId !== m.id) return;
        if (plausibleLocalValue(v)) {
          // 曾误标/文件又回来了：播成功即清标（自愈）
          if (m.fileLost) { m.fileLost = 0; try { saveLibrary(); } catch (e) {} }
          // v3.6.x：统一转 Blob + 对象 URL 播放（兼容旧 dataURL 字符串 / 新 Blob 存储）
          playLocal(m, v);
          return;
        }
        // v3.30.x：值存在但形状非法（'{}'、'[object Blob]'、超短字符串等历史脏值）→
        // 清掉脏存储，避免每次刷新反复读到同一脏值、被迫删歌重加；null/undefined 仅表示
        // 数据缺失（可能 IDB 挂起超时），保留存储不动，避免把好文件也误删
        if (v !== undefined && v !== null && v !== '') purgeLocalFile(m);
        const idx = seedIdxOf(m);
        if (idx >= 0) {
          playDemoFor(m, idx);
          return;
        }
        markFileLost();
        toast('音乐文件加载失败，可能已被清理'); wantPlay = false; clearBgResume(); currentId = null; updatePlayerBar(); renderLibrary();
      };
      // v3.29.x：优先同步查内存缓存/localStorage——idbGet 异步丢用户手势上下文，play()
      // 被 NotAllowedError 拒后 muted 解锁失败→armAutoResume retry 用 m.url='' 必失败，
      // 本地歌播不出→所有 TA 互动（邀请/切歌/预订/暂停/继续）全失效。同步读到则
      // loadLocal 在手势内执行 play() 成功，TA 互动正常触发。
      {
        const cached = localBlobCache[m.id];
        if (cached) { loadLocal(cached); return; }
        const lsSync = store.get('music-file:' + m.id);
        // v3.30.x：LS 里的本地歌值可能是历史脏值（'{}'）→ 若不可信就清掉 LS 副本并继续
        // 落下面 idbGet 读权威 IDB——脏值只污染过 LS 时，IDB 里往往还是好 Blob，直接能播，
        // 刷新后无需删歌重加
        if (lsSync && !plausibleLocalValue(lsSync)) {
          try { localStorage.removeItem(MUSIC_PREFIX + ':music-file:' + m.id); } catch (e) {}
          try { localStorage.removeItem('xy-home-v2:music-file:' + m.id); } catch (e) {}
        }
        if (plausibleLocalValue(lsSync)) { localBlobCache[m.id] = lsSync; loadLocal(lsSync); return; }
      }
      if (window.idbGet) {
        window.idbGet(key).then(v => {
          if (currentId !== m.id) return; // 已切歌
          if (v === undefined || v === null) {
            const lsV = store.get('music-file:' + m.id);
            if (lsV) { loadLocal(lsV); return; }
            // v3.6.x：旧数据前缀兼容——联系人数据隔离改造前，本地歌存在
            // 「xy-home-v2:music-file:<id>」（旧 uid 前缀，无 :default）；新代码
            // 用 activePrefix 读不到 → 回退旧前缀，旧上传的本地歌仍能播
            const legacyKey = 'xy-home-v2:music-file:' + m.id;
            const legacyFallback = (v2) => {
              if (currentId !== m.id) return;
              if (v2 !== undefined && v2 !== null && v2 !== '') loadLocal(v2);
              else failLocal();
            };
            const failLocal = () => { markFileLost(); toast('音乐文件加载失败，可能已被清理'); wantPlay = false; clearBgResume(); currentId = null; updatePlayerBar(); renderLibrary(); };
            const oldLs = localStorage.getItem(legacyKey);
            if (oldLs) { legacyFallback(oldLs); return; }
            if (MUSIC_PREFIX !== 'xy-home-v2') {
              window.idbGet(legacyKey).then(legacyFallback).catch(() => legacyFallback(null));
              return;
            }
            // v3.5.123：刚上传（idbSet 异步未完成）就点播放的竞态——延迟重试一次
            setTimeout(() => {
              if (currentId !== m.id) return; // 已切歌
              window.idbGet(key).then(v2 => {
                if (currentId !== m.id) return; // 已切歌
                if (v2 !== undefined && v2 !== null) loadLocal(v2);
                else failLocal();
              });
            }, 600);
          } else { localBlobCache[m.id] = v; loadLocal(v); }
        });
      } else {
        loadLocal(store.get('music-file:' + m.id));
      }
      return;
    }
    // 网易云分享短链（历史已导入的 163cn.tv 曲目）：URL 里没歌曲 ID，旧包把它当普通
    // 直链播必然失败。播放这一刻再异步解析一次真实 ID，成功后复位 neteaseId/url 并
    // 重新走正式播放；失败（#700：明确 toast 指引替代导入路径，不再无声返回）。
    // 只在网易云短链宿主且尚未解析过时触发，绝不拦截普通可播链接。
    if (isNetShortLink(String(m.url || '')) && !m.neteaseId && !m._netShortDirty) {
      m._netShortDirty = true; // 内存标记，避免每次点播都反复试（解析失败也不死循环）
      resolveNetShortLink(m.url, rid => {
        const cur = findTrack(currentId);
        if (!cur || currentId !== m.id) return; // 已切歌
        if (rid) {
          cur.neteaseId = rid;
          cur.url = neteaseMetingUrl(rid);
          cur._netShortDirty = false;
          saveLibrary();
          renderLibrary();
          playTrack(m.id, fromWidget);
          return;
        }
        // 解析失败：恢复可重试（下次点播再试一次）。#700：不再静默返回——旧版这里
        // 什么都不做＝点播放毫无反应（用户主诉「导进去但无法播放」的另一半）；解析服务
        // 全挂时短链永远变不成可播链接，如实提示并给替代导入路径，也不把原始短链硬喂给
        // <audio>（那只会错误计入「会员/坏链」失败次数，诱导删掉其实免费可播的歌）。
        cur._netShortDirty = false;
        toast('分享链接解析失败（解析服务受限）：可用浏览器打开这条链接，把地址栏里 music.163.com/song?id=数字 的完整链接或数字粘贴导入');
      });
      return;
    }
    audio = createAudio();
    // v3.26.x：url 脏值守卫（如 '{}'/空串）——直接赋值会在控制台刷「资源加载失败」
    // 且永远播不出声。此类曲目判为坏链走 offerRemoveDamagedSong（连续失败后弹「移出音乐库」），
    // 不再把脏地址喂给 <audio>。blob:/data:（本地歌换源）与 http(s) 均放行。
    if (!validAudioSrc(m.url)) {
      offerRemoveDamagedSong(m);
      return;
    }
    // v3.41.0 核心修复：只要配了后端 + 登录（neaReady）且有 neteaseId，
    // 正常播放路径里就优先走后端 /song/url/v1 拿直链。
    //
    // 根因：此前 VIP 后端逻辑只写在 retryWithHttpsUrl（onerror 重试函数）里。
    // meting API 对 VIP 歌返回的是「可播的 30 秒试听流」（不是硬失败 404），
    // 不触发 onerror → retryWithHttpsUrl 永远不被调 → VIP 后端永远不被用 → 播 30 秒。
    //
    // 修复：把后端路径提到正常播放链路，后端取不到才回落公开 meting URL。
    try { audio.referrerPolicy = 'no-referrer'; } catch (e) {}
    if (neaReady() && m.neteaseId) {
      // #1679：曲尾预取的直链优先——后台切换时不再等网络（后台请求可能被系统延迟）
      const prefetched = neaUrlCacheGet(m);
      if (prefetched) {
        console.log('[VIP-Diag] 用预取直链直接播 id=' + m.id);
        audio.src = prefetched;
        startPlayback(m);
        return;
      }
      console.log('[VIP-Diag] playTrack 正常路径走后端 neaReady=true neteaseId=' + m.neteaseId);
      neaFetchSongUrl(m.neteaseId, function (res) {
        const url = res && res.url;
        if (currentId !== m.id) return; // 空窗期切歌
        // #1684：无论后端走哪条路径，只要没拿到完整直链（含 v1 重试到了上限、根本没走
        // legacy 的情况），都再问一次第三方解析；拿到完整流就播，拿不到才走原兜底。
        const playUrl = function (u) {
          if (currentId !== m.id) return;
          console.log('[VIP-Diag] 用直链起播 level=' + ((res && res.level) || '') + ' url=' + String(u).slice(0, 60));
          neaUrlCacheSet(m, u);
          trialSkipStreak = 0;
          audio.src = u;
          startPlayback(m);
        };
        const tryGdThen = function (fallback) {
          gdFetchSongUrl(m.neteaseId, function (g) {
            if (currentId !== m.id) return;
            if (g && g.url) playUrl(g.url);
            else fallback();
          });
        };
        if (url && !(res && res.trial)) { playUrl(url); return; }
        if (res && (res.trial || res.restricted)) {
          tryGdThen(function () {
            if (url) playUrl(url); // 只有试听流也先播出来
            else skipTrialTrack(m, res);
          });
          return;
        }
        tryGdThen(function () {
          console.log('[VIP-Diag] 后端没给直链，回落 meting。原因:', res && res.reason);
          audio.src = neaUrlCacheGet(m) || m.url;
          startPlayback(m);
        });
      });
      return;
    }
    audio.src = neaUrlCacheGet(m) || m.url;
    startPlayback(m);
  }
  function startProgress() {
    if (progressTimer) clearInterval(progressTimer);
    progressTimer = setInterval(() => {
      if (!audio) return;
      checkAutoEnd();
      if (musicBuffering()) { syncPlayIcons(true); return; } // #795：缓冲期时间本该冻住，别用它盖掉「缓冲中」
      // #928：checkAutoEnd 抓到曲尾会同步走 handleEnded→next→teardownAudio 把 audio 置空（本地歌
      // 下一首走 IDB 异步读，回到这里仍是 null）——必须重判，否则每轮曲尾抛 reading 'duration'
      if (!audio || !audio.duration) return;
      if (audio.currentTime > 0) clearStallGuard();
      try { maybePrefetchNext(); } catch (e) {}
      const cur = document.getElementById('sm-pb-cur');
      if (cur) cur.textContent = fmtDur(audio.currentTime);
      const fill = document.getElementById('sm-f-fill');
      if (fill) fill.style.width = Math.min(100, audio.currentTime / audio.duration * 100) + '%';
      const fCur = document.getElementById('sm-f-cur');
      if (fCur) fCur.textContent = fmtDur(audio.currentTime);
      const fDur = document.getElementById('sm-f-dur');
      if (fDur) fDur.textContent = fmtDur(audio.duration);
    }, 500);
  }
  function toggle(fromWidget) {
    markFloatSource(fromWidget);
    if (!audio || !currentId) {
      const songs = library.filter(m => !m.playlistId || m.playlistId === 'default');
      if (songs.length) { playTrack(songs[0].id, fromWidget); return; }
      toast('音乐库还没有歌曲');
      return;
    }
    if (audio.paused) {
      const el = audio; // #795：手势链异步回调期间可能已切歌，只认点击时那个元素
      // v3.27.x：用户手动点播放——TA 的暂停互动作废（避免 TA 恢复计划重复播放/重复字卡）
      cancelTaPause();
      // v3.6.x：按钮点击本身是用户手势，正常可播；个别浏览器仍拒 → muted 静音解锁
      const p = el.play();
      if (p && p.catch) p.catch((err) => {
        if (!audio || el !== audio) return; // v3.28.x：判空防 null.play()；#795 收紧成「还是不是我这个元素」
        // v3.27.x：非 NotAllowedError 的 reject 是源失效/跨域加载失败（非自动播放策略），
        // 走外链失败兜底而非弹"被浏览器拦截"误导用户。toggle 是暂停后再播，源已加载过，
        // 真自动播放拦截走 muted 解锁；源失效（后台断流等）走拉直链/兜底重建。
        if (err && err.name !== 'NotAllowedError') {
          // v3.26.x：换源窗口期的拒绝是 teardown 自然结果，静默等换源回调（同 startPlayback 守卫）
          if (httpsRetrying || demoFallbackBusy) return;
          const tm = currentId ? findTrack(currentId) : null;
          if (tm && tm.neteaseId && !tm._httpsRetried) {
            if (retryWithHttpsUrl(tm)) return;
          }
          if (tm) { demoFallbackOrError(tm); return; }
        }
        playRejected = true;
        try { el.muted = true; } catch (e) {}
        const p2 = el.play();
        if (p2 && p2.then) {
          p2.then(() => { if (el === audio) el.muted = false; playRejected = false; try { syncPlayIcons(true); } catch (e) {} })
            .catch(() => {
              if (el === audio) { try { el.muted = false; } catch (e) {} }
              try { syncPlayIcons(false); } catch (e) {}
              toast('点击播放被浏览器拦截，请再点一下屏幕继续播放');
              armAutoResume();
            });
        } else { armAutoResume(); }
      });
    }
    else { wantPlay = false; clearBgResume(); cancelTaPause(); audio.pause(); try { ensureMusicKeepAlive(false); } catch (e) {} }
  }
  // v3.5.129：来电联动——暂停音乐 + 隐藏悬浮小框（否则铃声和音乐同时响、
  // 悬浮小框 z-index 9999 会盖在通话面板上遮挡接听按钮）；通话结束恢复
  // v3.x：修复"邀请听歌后来电，通话结束悬浮窗/播放不恢复"——
  //   1) hold 时若有 currentId 但 audio 未创建（本地文件异步加载中），标记 callHoldPending，
  //      startPlayback 检查该标志 → 不播放，避免通话期间音频加载完自动响起；
  //   2) release 时用 updatePlayerBar()（内含 renderFloat）恢复悬浮窗，按当前
  //      currentId/audio/floatEn 状态决定显示，不再依赖 dataset.callHold 字符串
  //      （hold 期间若 audio 被 teardown 会导致字符串状态错乱）；
  //   3) callHoldPending 场景下 release 也尝试恢复播放。
  let callHoldPlaying = false;
  let callHoldFloatShown = false;
  let callHoldPending = false;
  window.musicHoldForCall = function (hold) {
    try {
      const el = document.getElementById('sm-float');
      if (hold) {
        callHoldPlaying = !!(audio && !audio.paused);
        callHoldFloatShown = !!(el && !el.hidden);
        // 有当前曲目但 audio 还没创建（本地文件异步从 IDB 读取中）→ 标记，
        // startPlayback 时检查并跳过播放，避免通话期间音频加载完自动响起
        callHoldPending = !audio && !!currentId;
        // v3.27.x：来电打断 TA 暂停互动（通话中不恢复播放）
        cancelTaPause();
        if (audio && !audio.paused) { wantPlay = false; clearBgResume(); audio.pause(); } // v3.10.x：来电 hold＝清除意图，通话期间不自动续播
        if (el) el.hidden = true;
      } else {
        // 恢复播放：hold 前在播，或 hold 期间异步加载被挂起 → 尝试恢复
        if (audio && currentId && (callHoldPlaying || callHoldPending)) {
          const p = audio.play();
          if (p && p.catch) p.catch(() => {
            // v3.6.x：通话结束恢复也是非手势播放，被拒时 muted 静音解锁
            playRejected = true;
            if (!audio) return; // v3.28.x：判空防 null.play()（回调异步期间可能已 teardown）
            try { audio.muted = true; } catch (e) {}
            const p2 = audio.play();
            if (p2 && p2.then) {
              p2.then(() => { if (audio) audio.muted = false; playRejected = false; try { syncPlayIcons(true); } catch (e) {} })
                .catch(() => { try { if (audio) audio.muted = false; } catch (e) {} try { syncPlayIcons(false); } catch (e) {} armAutoResume(); try { toast('点一下屏幕即可恢复音乐播放'); } catch (e) {} });
            } else { armAutoResume(); }
          });
        }
        callHoldPlaying = false;
        callHoldPending = false;
        // 恢复悬浮窗 + 播放栏：hold 前显示过，或当前有曲目在播 → 按当前状态重新渲染
        if (callHoldFloatShown || (audio && currentId)) {
          updatePlayerBar();
        }
        callHoldFloatShown = false;
      }
    } catch (e) {}
  };
  function playableList() {
    // 当前歌曲所在歌单优先，否则默认列表
    const m = findTrack(currentId);
    const pid = m ? m.playlistId : 'default';
    let list = library.filter(x => x.playlistId === pid);
    if (!list.length) list = library.slice();
    // v3.22.x：按用户在播放列表面板里长按拖动保存的播放顺序重排（顺序播放/自动切歌遵循）
    const order = loadPlayOrder(pid);
    if (order && order.length) {
      const byId = {};
      list.forEach(x => { byId[x.id] = x; });
      const seen = {};
      const sorted = [];
      order.forEach(id => { if (byId[id] && !seen[id]) { sorted.push(byId[id]); seen[id] = true; } });
      list.forEach(x => { if (!seen[x.id]) sorted.push(x); });
      list = sorted;
    }
    return list;
  }
  // ================= 播放顺序（自定义顺序播放） =================
  // 播放列表面板「当前播放列表」长按拖动后保存每歌单的播放顺序，键 music-playorder
  function loadPlayOrder(pid) {
    try { const o = JSON.parse(store.get('music-playorder') || '{}'); return (o && Array.isArray(o[pid])) ? o[pid] : null; } catch (e) { return null; }
  }
  function sessionPlayListId() {
    const m = findTrack(currentId);
    return (m && (m.playlistId || 'default')) || 'default';
  }
  function naturalPlayOrder() {
    const pid = sessionPlayListId();
    let list = library.filter(x => x.playlistId === pid);
    if (!list.length) list = library.slice();
    return list.map(x => x.id);
  }
  // 面板里的可见行只包含「未排队的」当前列表；把拖完的可见顺序按排队位合并回完整歌单顺序再保存
  function setPlayOrderView(newView) {
    const pid = sessionPlayListId();
    const queued = {};
    playQueue.forEach(id => { queued[id] = true; });
    let full = loadPlayOrder(pid) || naturalPlayOrder();
    const newFull = [];
    let vi = 0;
    for (let o = 0; o < full.length; o++) {
      const id = full[o];
      if (queued[id]) newFull.push(id);
      else { if (vi < newView.length) newFull.push(newView[vi]); vi++; }
    }
    for (; vi < newView.length; vi++) newFull.push(newView[vi]);
    try {
      const o = JSON.parse(store.get('music-playorder') || '{}');
      o[pid] = newFull;
      store.set('music-playorder', JSON.stringify(o));
    } catch (e) {}
  }
  // ================= 播放队列（下一首播放） =================
  function addToQueue(id) {
    const m = findTrack(id);
    if (!m) return;
    if (playQueue.indexOf(id) >= 0) { toast('这首歌已在播放队列'); return; }
    if (currentId === id) { toast('这就是正在播放的歌'); return; }
    playQueue.push(id);
    renderQueueBadge();
  }
  // v3.x：队列数量黑色小圆点角标已按用户要求移除，保留调用点以兼容后续扩展
  function renderQueueBadge() {}
  // 清理播放队列中 library 已不存在的悬空 id（漫游 FM 曲目被 pruneFmTracks / VIP 清理
  // / 手动删除后，playQueue 里残留的 id 会让角标计数与待播列表实际行数不一致）。
  // 返回是否清理过条目，便于调用方决定是否刷新角标。
  function cleanPlayQueue() {
    const before = playQueue.length;
    playQueue = playQueue.filter(function (id) { return findTrack(id); });
    return playQueue.length !== before;
  }
  // ================= 播放列表面板：长按拖动排序 + 自动定位当前歌 =================
  const qd = { active: null, timer: null, dragging: false, section: null, sx: 0, sy: 0, notMoved: false, bound: false, suppressClick: false };
  function qdBindGlobals() {
    if (qd.bound) return; qd.bound = true;
    document.addEventListener('touchmove', qdOnMove, { passive: false });
    document.addEventListener('mousemove', qdOnMove);
    document.addEventListener('touchend', qdOnEnd);
    document.addEventListener('touchcancel', qdOnEnd);
    document.addEventListener('mouseup', qdOnEnd);
  }
  function qdPoint(e) { return (e.touches && e.touches[0]) || e; }
  function qdOnMove(e) {
    if (!qd.dragging) {
      if (qd.notMoved && qd.active) {
        const p = qdPoint(e);
        if (Math.abs(p.clientX - qd.sx) > 10 || Math.abs(p.clientY - qd.sy) > 10) {
          qd.notMoved = false;
          if (qd.timer) { clearTimeout(qd.timer); qd.timer = null; }
        }
      }
      return;
    }
    e.preventDefault();
    const sec = qd.section;
    if (!sec || !qd.active) return;
    const p = qdPoint(e);
    const rows = sec.querySelectorAll('.sm-song[data-qid]');
    for (const r of rows) {
      if (r === qd.active) continue;
      const b = r.getBoundingClientRect();
      if (p.clientY >= b.top && p.clientY <= b.bottom) { qdSwap(qd.active, r); break; }
    }
  }
  function qdSwap(a, b) {
    const pa = a.parentNode;
    if (!pa) return;
    const children = Array.from(pa.children);
    const ai = children.indexOf(a), bi = children.indexOf(b);
    if (ai < 0 || bi < 0) return;
    if (ai < bi) pa.insertBefore(b, a); else pa.insertBefore(a, b);
  }
  function qdOnEnd() {
    if (qd.timer) { clearTimeout(qd.timer); qd.timer = null; }
    if (qd.dragging && qd.active) {
      qd.active.classList.remove('dragging');
      try { document.removeAttribute('aria-grabbed'); } catch (e) {}
      const sec = qd.section;
      if (sec) {
        const view = Array.from(sec.querySelectorAll('.sm-song[data-qid]')).map(r => r.dataset.qid);
        setPlayOrderView(view);
      }
      qd.suppressClick = true;
    }
    qd.dragging = false; qd.active = null; qd.notMoved = false;
    document.body.style.userSelect = '';
  }
  function qdStart(e, row) {
    if (e.target.closest('[data-qrm]')) return;
    const p = qdPoint(e);
    qd.sx = p.clientX; qd.sy = p.clientY; qd.notMoved = true;
    qd.active = row;
    if (qd.timer) clearTimeout(qd.timer);
    qd.timer = setTimeout(function () {
      qd.dragging = true;
      try { document.setAttribute('aria-grabbed', 'true'); } catch (err) {}
      row.classList.add('dragging');
      document.body.style.userSelect = 'none';
    }, 320);
  }
  function setupQueueDrag() {
    const sec = document.getElementById('td-qlist');
    if (!sec) return;
    qd.suppressClick = false;
    qd.section = sec;
    sec.querySelectorAll('.sm-song[data-qid]').forEach(function (row) {
      row.classList.add('draggable');
      row.addEventListener('touchstart', function (e) { qdStart(e, row); }, { passive: true });
      row.addEventListener('mousedown', function (e) { qdStart(e, row); });
    });
  }
  function scrollToCurrentSong() {
    const tcb = document.getElementById('tc-body');
    if (!tcb) return;
    const act = tcb.querySelector('.sm-song.active');
    if (!act) return;
    const tr = tcb.getBoundingClientRect(), ar = act.getBoundingClientRect();
    const top = (ar.top - tr.top) - tcb.clientHeight / 2 + ar.height / 2;
    tcb.scrollTop = Math.max(0, Math.min(top, tcb.scrollHeight - tcb.clientHeight));
  }
  function openQueuePanel() {
    if (!window.openTCPanel) return;
    // 先清掉 library 已不存在的悬空 id，保证角标计数与待播列表行数一致
    if (cleanPlayQueue()) { try { renderLibFilter(); } catch (e) {} }
    const rowFor = (m, extra, withRm) => '<div class="sm-song' + (extra || '') + '" data-qid="' + m.id + '">' + songIcoHtml(m) +
      '<div class="sm-song-info"><div class="sm-song-name">' + esc(m.name || '未知歌曲') + '</div>' +
      '<div class="sm-song-sub">' + esc(m.artist || '未知歌手') + '</div></div>' +
      (withRm ? '<button class="sm-song-more" data-qrm="' + m.id + '" title="移出队列"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/></svg></button>' : '') + '</div>';
    let html = '';
    // 一、待播队列（歌曲上点「⋯ → 下一首播放」加入，依次优先播放）
    html += '<div class="sm-req-hint" style="padding:2px 0;font-weight:700">待播队列</div>';
    if (playQueue.length) {
      html += playQueue.map(id => { const m = findTrack(id); return m ? rowFor(m, '', true) : ''; }).join('');
    } else {
      html += '<div class="sm-req-hint" style="padding:4px 0 2px">还没有排队的歌——在歌曲上点「⋯」选「下一首播放」即可加入</div>';
    }
    // 二、当前播放列表（正在听的歌单，正在播放的歌高亮）
    const queuedId = {};
    playQueue.forEach(id => { queuedId[id] = true; });
    let list = playableList();
    if (playQueue.length) list = list.filter(m => !queuedId[m.id]);
    html += '<div class="sm-req-hint" style="padding:10px 0 2px;font-weight:700;display:flex;align-items:center;gap:4px">当前播放列表<span class="sm-q-drag-hint"></span></div>';
    if (!list.length && !currentId) {
      html += '<div class="sm-req-hint" style="padding:4px 0 2px">音乐库暂无歌曲</div>';
    } else if (!list.length) {
      html += '<div class="sm-req-hint" style="padding:4px 0 2px">当前正在播放《' + esc(findTrack(currentId) ? findTrack(currentId).name : '') + '》，其余歌曲正在其他歌单</div>';
    } else {
      html += '<div id="td-qlist">' + list.map(m => rowFor(m, m.id === currentId ? ' active' : '', false)).join('') + '</div>';
    }
    window.openTCPanel('音乐播放列表', html +
      '<div class="mail-actions">' +
      (playQueue.length ? '<button class="cc-tool" id="sm-q-clear">清空队列</button>' : '') +
      '<button class="cc-tool" id="sm-q-close">关闭</button></div>');
    qdBindGlobals();
    setupQueueDrag();
    scrollToCurrentSong();
    document.getElementById('sm-q-close').addEventListener('click', function () { document.getElementById('tc-mask').hidden = true; });
    const clr = document.getElementById('sm-q-clear');
    if (clr) clr.addEventListener('click', function () { playQueue = []; renderQueueBadge(); toast('已清空播放队列'); openQueuePanel(); });
    // 点待播队列整行＝立刻播放并从队列移除；点 × 仅移除；点当前播放列表任一行＝直接切到这首歌
    document.querySelectorAll('#tc-body .sm-song[data-qid]').forEach(function (row) {
      row.addEventListener('click', function (e) {
        if (qd.suppressClick) { qd.suppressClick = false; return; }
        if (e.target.closest('[data-qrm]')) return;
        const id = row.dataset.qid;
        playQueue = playQueue.filter(function (x) { return x !== id; });
        renderQueueBadge();
        document.getElementById('tc-mask').hidden = true;
        playTrack(id);
      });
    });
    document.querySelectorAll('#tc-body [data-qrm]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        playQueue = playQueue.filter(function (x) { return x !== btn.dataset.qrm; });
        renderQueueBadge();
        openQueuePanel();
      });
    });
  }
  function next(fromWidget) {
    markFloatSource(fromWidget);
    // v3.x：播放队列优先——用户点「下一首播放」加入的歌先播，逐首弹出直至清空，
    // 才回到按播放模式切歌。队列里的歌被删则跳过继续取下一首。
    while (playQueue.length) {
      const qid = playQueue.shift();
      if (findTrack(qid)) {
        // 漫游模式：队列剩不到 FM_REFILL_AT 首时异步续拉 FM 推荐补到 FM_TARGET
        if (roamActive && playQueue.length < FM_REFILL_AT) refillFmQueue();
        playTrack(qid); return;
      }
    }
    renderQueueBadge();
    const list = playableList();
    if (!list.length) return;
    let idx = list.findIndex(x => x.id === currentId);
    let nid;
    if (mode === 'single') nid = currentId;
    else if (mode === 'shuffle') nid = list[Math.floor(Math.random() * list.length)].id;
    else {
      idx = idx < 0 ? -1 : idx;
      nid = list[(idx + 1) % list.length].id;
    }
    playTrack(nid, fromWidget);
  }
  function prev(fromWidget) {
    markFloatSource(fromWidget);
    const list = playableList();
    if (!list.length) return;
    const idx = list.findIndex(x => x.id === currentId);
    // v3.6.x：当前歌不在可播列表（idx=-1）时取最后一首，而不是 (idx-1+len)%len=len-2 的倒数第二首
    if (idx < 0) { playTrack(list[list.length - 1].id, fromWidget); return; }
    playTrack(list[(idx - 1 + list.length) % list.length].id, fromWidget);
  }
  function cycleMode() {
    const order = ['list', 'shuffle', 'single'];
    mode = order[(order.indexOf(mode) + 1) % order.length];
    const label = { list: '顺序播放', shuffle: '随机播放', single: '单曲循环' }[mode];
    toast(label);
    updateModeIcon();
    saveSettings();
  }
  function updateModeIcon() {
    const paths = {
      list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
      shuffle: '<path d="M2 11a5 5 0 0 1 5-5h13"/><path d="m16 3 4 3-4 3"/><path d="M22 13a5 5 0 0 1-5 5H4"/><path d="m8 21-4-3 4-3"/>',
      single: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M9.5 8.5h5"/>'
    };
    document.querySelectorAll('#sm-mode-ico, #sm-f-mode-ico, #mw-mode-ico').forEach(el => { el.innerHTML = paths[mode] || paths.list; });
  }
  function syncPlayIcons(playing) {
    // #795：「按了播放、数据还没到」既不是播放中也不是暂停。按钮仍显示暂停态（点它就是停止，
    // 符合用户意图），但波形条换独立动画、时间位显示「缓冲中」，不再拿冻住的 00:00 装作在播。
    const buffering = playing && musicBuffering();
    const playPath = playing
      ? '<path d="M7 5.5h3.5v13H7zM13.5 5.5H17v13h-3.5z"/>'
      : '<path d="M8 5.5v13l11-6.5z"/>';
    ['sm-play-ico', 'sm-f-play-ico', 'sm-f-mini-play-ico'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.innerHTML = playPath;
    });
    // 桌面小部件
    const wi = document.getElementById('mw-play-ico');
    if (wi) wi.innerHTML = playing
      ? '<path d="M7 5.5h3.5v13H7zM13.5 5.5H17v13h-3.5z"/>'
      : '<path d="M8 5.5v13l11-6.5z"/>';
    const bars = document.getElementById('mw-bars');
    if (bars) {
      bars.classList.toggle('playing', playing);
      bars.classList.toggle('buffering', buffering);
    }
    if (playing) {
      const t = buffering ? '缓冲中' : (audio && audio.currentTime ? fmtDur(audio.currentTime) : '00:00');
      ['sm-pb-cur', 'sm-f-cur', 'mw-cur'].forEach(id => {
        const e = document.getElementById(id);
        if (e) e.textContent = t;
      });
    }
  }
  function updatePlayerBar() {
    const bar = document.getElementById('sm-player-bar');
    const m = findTrack(currentId);
    if (!bar) return;
    bar.hidden = !m;
    syncLyricTrack(m);
    if (!m) return;
    document.getElementById('sm-pb-name').textContent = m.name || '未知歌曲';
    document.getElementById('sm-pb-artist').textContent = m.artist || '';
    document.getElementById('sm-pb-dur').textContent = fmtDur(m.duration);
    document.getElementById('sm-pb-cur').textContent = '00:00';
    syncPlayIcons(audio && !audio.paused);
    updateModeIcon();
    renderQueueBadge();
    // 桌面小部件同步
    const wSong = document.getElementById('mw-song');
    const wArtist = document.getElementById('mw-artist');
    if (wSong) wSong.textContent = m.name || '未知歌曲';
    if (wArtist) wArtist.textContent = m.artist || '';
    setWidgetCover(m);
    renderFloat();
  }

  // ================= 桌面小部件封面（网易云专辑图） =================
  function setWidgetCover(m) {
    const cover = document.getElementById('mw-cover');
    if (!cover) return;
    // 决定显示哪张封面：模式为 playlist 时优先显示当前歌曲所在歌单的封面，无则回退歌曲封面
    let coverUrl = '';
    if (m) {
      if (settings.widgetCoverMode === 'playlist') {
        const pl = playlists.find(p => p.id === m.playlistId);
        if (pl && pl.cover) coverUrl = pl.cover;
        else if (m.cover) coverUrl = m.cover;
      } else if (m.cover) {
        coverUrl = m.cover;
      }
    }
    if (coverUrl) {
      cover.style.backgroundImage = 'url("' + coverUrl + '")';
      cover.style.backgroundSize = 'cover';
      cover.style.backgroundPosition = 'center';
      cover.classList.add('has-cover');
    } else {
      cover.style.backgroundImage = '';
      cover.style.backgroundSize = '';
      cover.style.backgroundPosition = '';
      cover.classList.remove('has-cover');
    }
    // 没有歌曲封面时异步拉取（仅网易云链接歌曲，meting type=song；拉到后局部刷新，
    // 正在播放的歌曲由 ensureSongCover 内部再触发 setWidgetCover 更新小组件）
    if (m && m.neteaseId && !m.cover) ensureSongCover(m);
    // v3.26.x #216：正在播放的歌封面还是代理 URL 的，顺路迁移成直链
    else if (m && m.cover && COVER_PROXY_RE.test(m.cover)) enqueueCovMig(m);
  }

  // ================= 悬浮小框 =================
  function isFloatOn() { return settings.floatEn && !floatClosed && currentId && audio; }
  // 播放入口标记：桌面小组件本身就是播放控制器，凡由小组件触发的播放/暂停/切歌，
  // 一律抑制悬浮小框自动唤出（无论当前小框是否可见），避免「在桌面第二页小组件上点
  // 播放，还叠加弹出一个小浮窗」的重复控制；来自其他任何入口（音乐页/底部播放条/
  // 队列/列表/小框本身）→ 清除抑制，恢复正常显隐
  function markFloatSource(fromWidget) {
    floatHideByWidget = !!fromWidget;
  }
  // 悬浮小框 收起/展开：在新版多行小框 与 最初版最小单行小框 之间切换
  function applyFloatMin() {
    const el = document.getElementById('sm-float');
    if (el) el.classList.toggle('min', floatMin);
  }
  function toggleFloatMin() {
    floatMin = !floatMin;
    applyFloatMin();
    syncPlayIcons(audio && !audio.paused);
  }
  // FIX 2026-09-16 #587 悬浮小框「点了没反应」的元凶是它自己压住了音乐控件：
  //   #sm-float 默认 left:12px;top:80px、宽 230px、高随系统字体浮动（实测 107px），
  //   正好盖在桌面音乐小组件与音乐页上半部——实测音乐页「我的音乐库 / 歌单 / 我的收藏」
  //   三颗 tab 与桌面小组件进度条（#mw-bar）被它压住，elementFromPoint 命中 sm-float，
  //   点上去毫无反应；系统字号越大/小框越高，被吃掉的可点区域越多（故「其他设备型号也有」）。
  //   桌面小组件与音乐页各自带完整播放控件（音乐页还有 #sm-player-bar 常驻播放条），
  //   悬浮小框在这两处纯属重复——与既有 floatHideByWidget「小组件本身就是控制器，
  //   避免重复弹出」同源；其余页面（聊天 / 字卡库 / 设置 等）显示逻辑完全不变。
  function floatOwnSurfaceShown() {
    try {
      const musicPage = document.getElementById('page-music');
      if (musicPage && !musicPage.hidden) return true;
      const phonePage = document.getElementById('page-phone');
      if (!phonePage || phonePage.hidden) return false;
      // 桌面音乐小组件在页内（offsetParent 为 null ＝被移出/隐藏）时同样让位
      const w = document.getElementById('music-widget');
      return !!(w && w.offsetParent !== null);
    } catch (e) { return false; }
  }
  // ================= 悬浮小框位置钳制 =================
  // #994：小框恢复位置必须钳回当前视口。保存的 music-float-pos 是上一形态（竖屏/横屏/窄窗/
  //   全屏）的读数，横竖屏切换或视口尺寸变化后原样套用会把小框摆到视口外——音乐在播、
  //   hidden 也是 false，但用户屏幕上什么都看不到＝「没出现悬浮小框」。无头实测：
  //   保存 left:900px/top:1200px 于 390×844 视口，小框整体落在视口外（inView=false）。
  //   恢复后与视口尺寸变化后各钳一次（同尺寸只钳一次，不做逐帧几何读）。
  let floatClampSig = '';
  function clampFloatPos() {
    try {
      const el = document.getElementById('sm-float');
      if (!el || el.hidden) return; // 隐藏时量不到尺寸，等可见那一次再钳
      const sig = window.innerWidth + 'x' + window.innerHeight;
      if (floatClampSig === sig) return;
      floatClampSig = sig;
      const w = el.offsetWidth, h = el.offsetHeight;
      if (!w || !h) return;
      const r = el.getBoundingClientRect();
      const maxX = Math.max(4, window.innerWidth - w - 4);
      const maxY = Math.max(4, window.innerHeight - h - 4);
      let x = r.left, y = r.top;
      if (x < 4) x = 4; else if (x > maxX) x = maxX;
      if (y < 4) y = 4; else if (y > maxY) y = maxY;
      if (Math.abs(x - r.left) < 1 && Math.abs(y - r.top) < 1) return;
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      store.set('music-float-pos', JSON.stringify({ left: el.style.left, top: el.style.top }));
    } catch (e) {}
  }
  function renderFloat() {
    const el = document.getElementById('sm-float');
    if (!el) return;
    const m = findTrack(currentId);
    el.hidden = !(settings.floatEn && !floatClosed && currentId && audio && m) || floatHideByWidget || floatOwnSurfaceShown();
    if (!el.hidden) clampFloatPos(); // #994：可见这一次确保位置在当前视口内
    applyFloatMin();
    if (!m) return;
    document.getElementById('sm-f-name').textContent = m.name || '未知歌曲';
    const miniName = document.getElementById('sm-f-mini-name');
    if (miniName) miniName.textContent = m.name || '未知歌曲';
    const fArtist = document.getElementById('sm-f-artist');
    if (fArtist) fArtist.textContent = m.artist || '';
    const fDur = document.getElementById('sm-f-dur');
    if (fDur) fDur.textContent = fmtDur(m.duration || (audio && audio.duration) || 0);
    const fCur = document.getElementById('sm-f-cur');
    if (fCur) fCur.textContent = '00:00';
    syncPlayIcons(audio && !audio.paused);
    syncHeartIcons();
  }
  // FIX 2026-09-16 #587：上面两条判据看的是「当前显示哪个页面」，页面切换（进/出桌面、
  //   进/出音乐页）不会主动调 renderFloat——观察 #page-phone / #page-music 的 hidden
  //   属性变化补一次重算，保证切页后悬浮小框显隐即时跟上。仅监听这两个节点的单个属性，
  //   无定时器、无全树监听，切页零额外开销。
  ['page-phone', 'page-music'].forEach(function (id) {
    const p = document.getElementById(id);
    if (!p || typeof MutationObserver === 'undefined') return;
    try {
      new MutationObserver(function () { renderFloat(); })
        .observe(p, { attributes: true, attributeFilter: ['hidden'] });
    } catch (e) {}
  });
  // v3.7.x：聊天设置「音乐悬浮小窗」开关钩子——读写同一 floatEn 状态（music-global，
  // 每桌面独立）。chat-settings.js 加载早于本文件，运行时调用；与音乐页 #music-float-en、
  // 音乐设置 #sm-set-float 完全同源（复用 saveSettings/syncFloatToggle/renderFloat 流程）。
  window.musicFloatGet = function () { return !!settings.floatEn; };
  // 回归脚本入口（同 window.__neaSongUrl 口径）
  try { window.__musicTest = { play: playTrack, lib: function () { return library; }, audioSrc: function () { return audio ? String(audio.src || '') : ''; }, keepAlive: function () { return musicKeepEl ? { paused: !!musicKeepEl.paused, loop: !!musicKeepEl.loop, vol: musicKeepEl.volume } : null; } }; } catch (e) {}
  window.musicFloatSet = function (en) {
    settings.floatEn = !!en;
    floatClosed = false;
    floatHideByWidget = false; // 用户显式操作悬浮小窗开关 → 清除小组件抑制
    saveSettings();
    syncFloatToggle();
    renderFloat();
  };
  // ================= 收藏（我的收藏：桌面部件/悬浮小框/音乐页列表 共用） =================
  // v2026-10-29：收藏改存「歌曲快照」而不是纯 ID——漫游（私人 FM）曲目换批时会被
  // pruneFmTracks 清出音乐库，纯 ID 方案下 findTrack 找不到、重新打开页面后收藏整体消失。
  // 两代格式兼容：旧数据是纯 id 数组，渲染时从库内回补快照（自愈迁移）；新数据是
  // {id,name,artist,neteaseId,url,cover,duration,favAt}。已删歌曲按快照置灰标「已删除」，
  // 点击时若能还原（有 neteaseId 或原 url）就用原 id 重新入库并播放，收藏列表不用改写。
  function favList() {
    try {
      const v = JSON.parse(store.get('music-favs') || '[]');
      if (!Array.isArray(v)) return [];
      return v.map(x => (typeof x === 'string') ? { id: x } : x).filter(x => x && x.id);
    } catch (e) { return []; }
  }
  function saveFavList(list) { store.set('music-favs', JSON.stringify(list)); }
  function favIds() { return favList().map(x => x.id); }
  function isFav(id) { return favIds().indexOf(id) >= 0; }
  function favSnapOf(m) {
    return {
      id: m.id,
      name: m.name || '',
      artist: m.artist || '',
      neteaseId: m.neteaseId || '',
      url: m.url || '',
      cover: m.cover || '',
      duration: m.duration || 0,
      favAt: Date.now()
    };
  }
  function toggleFav(id) {
    const list = favList();
    const i = list.findIndex(x => x.id === id);
    if (i >= 0) list.splice(i, 1);
    else {
      const m = findTrack(id);
      // 收藏即入库：漫游曲目原本挂在 FM 池（playlistId='fm'），换批会被清掉、也没法归进歌单；
      // 收下时改成「我的音乐库」，它就是正式库曲目，可长期保留、可再移到具体歌单。
      if (m && m.playlistId === 'fm') {
        m.playlistId = 'default';
        saveLibrary();
      }
      list.unshift(m ? favSnapOf(m) : { id: id, favAt: Date.now() });
    }
    saveFavList(list);
    syncHeartIcons();
    renderFavList();
    return i < 0;
  }
  function favRestorable(x) { return !!(x && (x.neteaseId || validAudioSrc(x.url))); }
  function restoreFavSong(x) {
    if (!x || !x.id) return;
    const url = x.neteaseId ? neteaseMetingUrl(x.neteaseId) : (validAudioSrc(x.url) ? x.url : '');
    if (!url) { toast('该歌曲文件已删除，无法播放'); return; }
    if (!findTrack(x.id)) {
      library.push({
        id: x.id,
        neteaseId: x.neteaseId || '',
        name: x.name || '未知歌曲',
        artist: x.artist || '',
        cover: x.cover || '',
        url: url,
        source: 'url',
        duration: x.duration || 0,
        playlistId: 'default',
        addedAt: Date.now()
      });
      saveLibrary();
    }
    const list = favList();
    const it = list.find(f => f.id === x.id);
    if (it) { it.url = url; saveFavList(list); }
    renderPage();
    renderFavList();
    playTrack(x.id);
    toast('已重新加入音乐库并播放');
  }
  // 收藏的歌归进某个歌单：库里还在就直接改 playlistId；已删的先按还原流程入库再归类
  function addFavToPlaylist(id) {
    const m = findTrack(id);
    if (!m) {
      const x = favList().find(t => t.id === id);
      if (!x || !favRestorable(x)) { toast('这首歌的文件已不在，无法加入歌单'); return; }
      restoreFavSong(x);
      return;
    }
    const opts = [{ label: '我的音乐库', value: 'default' }]
      .concat(playlists.map(p => ({ label: p.name, value: p.id })))
      .concat([{ label: '＋ 新建歌单', value: '__new__' }]);
    if (!window.openModal) return;
    window.openModal('把《' + (m.name || '这首歌') + '》加入歌单', '', (v) => {
      let val = v;
      if (typeof v === 'number' && opts[v]) val = opts[v].value;
      if (!val) return;
      if (val === '__new__') {
        window.openModal('新建歌单', '', (name) => {
          name = (name || '').trim();
          if (!name) { toast('请输入歌单名称'); return; }
          const nid = 'spl_' + Date.now();
          playlists.push({ id: nid, name: name, createdAt: Date.now() });
          savePlaylists();
          m.playlistId = nid;
          saveLibrary();
          renderPage();
          renderFavList();
          toast('已加入「' + name + '」');
        });
        return;
      }
      m.playlistId = val;
      saveLibrary();
      renderPage();
      renderFavList();
      const nm = val === 'default' ? '我的音乐库' : (((playlists.find(p => p.id === val)) || {}).name || '歌单');
      toast('已加入「' + nm + '」');
    }, { noInput: true, pills: opts, pillSubmit: true });
  }
  // 同步所有爱心（桌面部件 / 悬浮小框 / 音乐页底部播放栏）
  function syncHeartIcons() {
    const m = findTrack(currentId);
    const liked = m ? isFav(m.id) : false;
    const hb = document.getElementById('mw-heart');
    if (hb) hb.classList.toggle('liked', liked);
    const fh = document.getElementById('sm-f-heart');
    if (fh) fh.classList.toggle('liked', liked);
    const pb = document.getElementById('sm-pb-heart');
    if (pb) pb.classList.toggle('liked', liked);
  }
  // 我的收藏列表
  function renderFavList() {
    const el = document.getElementById('music-fav-list');
    if (!el) return;
    const list = favList();
    let healed = false;
    list.forEach(x => {
      if (x.name) return; // 已有快照信息
      const m = findTrack(x.id);
      if (m) { // 旧纯 id 数据：歌还在库 → 回补快照
        Object.assign(x, favSnapOf(m), { favAt: x.favAt || Date.now() });
        healed = true;
      }
    });
    if (healed) saveFavList(list);
    const rows = list.map(x => {
      const m = findTrack(x.id);
      const gone = !m;
      const name = (m && m.name) || x.name || '未知歌曲';
      const artist = (m && m.artist) || x.artist || '';
      const active = m && m.id === currentId;
      return '<div class="sm-song' + (active ? ' active' : '') + (gone ? ' ta-fav-gone' : '') + '" data-id="' + x.id + '">' +
        songIcoHtml(m || x) +
        '<div class="sm-song-info"><div class="sm-song-name">' + esc(name) + (gone ? '<span class="sm-fav-gone-tag">已删除</span>' : '') + '</div>' +
        '<div class="sm-song-sub">' + esc(artist || '未知歌手') + (gone ? ' · ' + (favRestorable(x) ? '点击重新加入并播放' : '文件已不在，无法播放') : '') + '</div></div>' +
        '<button class="sm-song-add" data-id="' + x.id + '" title="加入歌单" style="flex:none;border:0;background:transparent;color:var(--muted,#888);font-size:18px;line-height:1;padding:2px 6px;cursor:pointer">＋</button>' +
        '<button class="sm-song-more" data-id="' + x.id + '" title="取消收藏"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 20.5S4.5 15.2 4.5 9.9A4.9 4.9 0 0112 7.1a4.9 4.9 0 017.5 2.8c0 5.3-7.5 10.6-7.5 10.6z"/></svg></button>' +
        '</div>';
    }).join('');
    el.innerHTML = rows || '<div class="ta-empty">还没有收藏歌曲，播放时点击爱心收藏</div>';
    el.querySelectorAll('.sm-song').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('.sm-song-more, .sm-song-add')) return;
        const id = row.dataset.id;
        if (findTrack(id)) { playTrack(id); return; }
        const x = favList().find(t => t.id === id);
        if (x && favRestorable(x)) { restoreFavSong(x); return; }
        toast('该歌曲已删除，无法播放');
      });
    });
    el.querySelectorAll('.sm-song-add').forEach(b => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        addFavToPlaylist(b.dataset.id);
      });
    });
    el.querySelectorAll('.sm-song-more').forEach(b => {
      b.addEventListener('click', () => {
        toggleFav(b.dataset.id);
        toast('已取消收藏');
      });
    });
  }
  function syncFloatToggle() {
    const cb = document.getElementById('music-float-en');
    if (cb) cb.checked = settings.floatEn;
  }

  // ===== 音乐互动台词统一走「静默」通道（FIX 2026-09-17 #673）=====
  // 全站既有约定：互动功能自己派生的 TA 台词不响「联系人发送和回复消息」音效——
  //   小游戏（pong/snake/memory-game/gomoku/linkup/connect-four/breakout/match3）、
  //   摸鱼/拍卖会/多人决定等十余处都用 `chatAddIn(text, { silent: true })`。
  // 音乐互动（暂停/恢复/收藏/切歌/随机挑歌/换播放模式/预订下一首/一起听邀请）漏了这一步：
  //   它们是**由你正在听的这首歌自动派生**的环境事件，不是 TA 在找你说话，却因为
  //   `chatAddSystem` 默认 special='poke' 走进了「有人给你发消息」的响铃通道 ——
  //   听歌时每掷中一次概率就响一次提示音盖在音乐上（用户报障：vivo iQOO Z9x Edge 等多机型
  //   「播放导入的本地歌时出现消息提示音，音乐没法正常听」），其中「TA 暂停再播放」还会把
  //   音乐真的停 3.5 秒。silent 只影响音效与桌面横幅：字卡照常进聊天、未读角标照常 +1
  //   （与小游戏口径完全一致），也不影响 TA 找你说话的正常消息。
  function taMusicSys(text, byUser) { try { if (window.chatAddSystem) window.chatAddSystem(text, { silent: true, rateAllow: byUser === true, nightAllow: true }); } catch (e) {} }
  function taMusicSay(text) { try { if (window.chatAddIn) window.chatAddIn(text, { silent: true }); } catch (e) {} }

  // ================= 联系人的收藏 =================
  // v3.14.x：我播放歌曲时，联系人按设置概率把这首歌收进「TA的收藏」（独立于我的收藏）。
  // 存 music-favs-ta（与音乐库同在 default 全局命名空间），tab 标题用联系人昵称动态渲染。
  // v3.26.x：改存「歌曲快照」而非纯 ID——纯 ID 方案下歌曲从音乐库删除后 findTrack 找不到，
  // 记录在列表里整体消失（用户要求：删歌后 TA 的收藏记录依旧保留）。条目两代格式兼容：
  // 旧数据是纯 id 字符串数组 → 读到后渲染时从库内信息回补快照（自愈迁移）；新数据是
  // {id,name,artist,neteaseId,url,cover,duration,favAt}。删除歌曲不清理本列表；已删歌曲
  // 用快照信息展示并标「已删除」，点击时若可还原（有 neteaseId 或原 url）则重新入库播放。
  function taFavList() {
    try {
      const v = JSON.parse(store.get('music-favs-ta') || '[]');
      if (!Array.isArray(v)) return [];
      return v.map(x => (typeof x === 'string') ? { id: x } : x).filter(x => x && x.id);
    } catch (e) { return []; }
  }
  function taFavIds() { return taFavList().map(x => x.id); }
  function saveTaFavList(list) { store.set('music-favs-ta', JSON.stringify(list)); }
  function isTaFav(id) { return taFavIds().indexOf(id) >= 0; }
  function addTaFav(id) {
    if (isTaFav(id)) return false;
    const m = findTrack(id);
    if (!m) return false; // 歌已不在库里，无法留快照（scheduleTaFavCheck 已先判 findTrack，理论到不了）
    const list = taFavList();
    list.unshift({ id: m.id, name: m.name || '', artist: m.artist || '', neteaseId: m.neteaseId || '', url: m.url || '', cover: m.cover || '', duration: m.duration || 0, favAt: Date.now() });
    saveTaFavList(list);
    renderTaFavList();
    return true;
  }
  function removeTaFav(id) {
    const list = taFavList();
    const i = list.findIndex(x => x.id === id);
    if (i < 0) return false;
    list.splice(i, 1);
    saveTaFavList(list);
    renderTaFavList();
    return true;
  }
  // 播放判定：听满 10~25 秒仍在播这首歌才掷概率——刚点开就切走不算「听过」，
  // 也避免快速切歌时连续弹提示。两次收藏间隔至少 90s，防刷屏。
  let taFavTimer = null;
  let taSongFavAt = 0;
  function clearTaFavTimer() {
    if (taFavTimer) { clearTimeout(taFavTimer); taFavTimer = null; }
  }
  function scheduleTaFavCheck(m) {
    clearTaFavTimer();
    const prob = probOf(settings.taFavProb, 20);
    if (!prob || !m || !m.id) return;
    if (isTaFav(m.id)) return;
    if (Date.now() - taSongFavAt < 90000) return;
    const trackId = m.id;
    taFavTimer = setTimeout(function () {
      taFavTimer = null;
      // 听歌中途切歌/暂停/停止都不再收藏
      if (currentId !== trackId) return;
      if (!audio || audio.paused) return;
      if (Math.random() * 100 >= probOf(settings.taFavProb, 20)) return;
      const mm = findTrack(trackId);
      if (!mm) return;
      if (addTaFav(trackId)) {
        taSongFavAt = Date.now();
        const name = partnerName();
        const trackName = mm.name || '未知歌曲';
        try { toast(window.taFit ? window.taFit(name + ' 收藏了这首歌') : (name + ' 收藏了《' + trackName + '》')); } catch (e) {}
        taMusicSys(name + ' 收藏了歌曲《' + trackName + '》');
      }
    }, 10000 + Math.floor(Math.random() * 15000));
  }
  // 联系人的收藏列表（音乐页 tab：XX的收藏）
  // v3.26.x：快照渲染——歌在库里用实时信息（改名/换封面即时生效），已删除的用快照
  // 信息置灰展示并标「已删除」；旧纯 id 数据在渲染时从库内信息回补快照（自愈迁移）。
  // 点击已删歌曲：可还原（neteaseId/原 url 还在）→ 重新加入音乐库并播放；否则提示。
  function taFavRestorable(x) { return !!(x && (x.neteaseId || validAudioSrc(x.url))); }
  function restoreTaFavSong(x) {
    const url = x.neteaseId ? neteaseMetingUrl(x.neteaseId) : (validAudioSrc(x.url) ? x.url : '');
    if (!url) { toast('该歌曲文件已删除，无法播放'); return; }
    const nid = 'sm_fav_' + Date.now() + '_' + Math.floor(Math.random() * 1e4).toString(36);
    library.push({ id: nid, neteaseId: x.neteaseId || '', name: x.name || (x.neteaseId ? '网易云音乐-' + x.neteaseId : '未知歌曲'), artist: x.artist || '', cover: x.cover || '', url: url, source: 'url', duration: x.duration || 0, playlistId: 'default', addedAt: Date.now() });
    const list = taFavList();
    const it = list.find(t => t.id === x.id);
    if (it) { it.id = nid; it.url = url; saveTaFavList(list); } // 快照指向新库条目，列表行恢复可播
    saveLibrary();
    renderPage();
    renderTaFavList();
    playTrack(nid);
    toast('已重新加入音乐库并播放');
  }
  function renderTaFavList() {
    const el = document.getElementById('music-fav-ta-list');
    if (!el) return;
    const nm = partnerName();
    const list = taFavList();
    let healed = false;
    list.forEach(x => {
      if (x.name) return; // 已有快照信息
      const m = findTrack(x.id);
      if (m) { // 旧纯 id 数据：歌还在库 → 回补快照
        x.name = m.name || ''; x.artist = m.artist || ''; x.neteaseId = m.neteaseId || '';
        x.url = m.url || ''; x.cover = m.cover || ''; x.duration = m.duration || 0;
        healed = true;
      }
    });
    if (healed) saveTaFavList(list);
    const rows = list.map(x => {
      const m = findTrack(x.id);
      const gone = !m;
      const name = (m && m.name) || x.name || '未知歌曲';
      const artist = (m && m.artist) || x.artist || '';
      const active = m && m.id === currentId;
      return '<div class="sm-song' + (active ? ' active' : '') + (gone ? ' ta-fav-gone' : '') + '" data-id="' + x.id + '">' +
        songIcoHtml(m || x) +
        '<div class="sm-song-info"><div class="sm-song-name">' + esc(name) + (gone ? '<span class="sm-fav-gone-tag">已删除</span>' : '') + '</div>' +
        '<div class="sm-song-sub">' + esc(artist || '未知歌手') + (gone ? ' · ' + (taFavRestorable(x) ? '点击重新加入并播放' : '文件已不在，无法播放') : '') + '</div></div>' +
        '<button class="sm-song-more" data-id="' + x.id + '" title="取消收藏"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 20.5S4.5 15.2 4.5 9.9A4.9 4.9 0 0112 7.1a4.9 4.9 0 017.5 2.8c0 5.3-7.5 10.6-7.5 10.6z"/></svg></button>' +
        '</div>';
    }).join('');
    el.innerHTML = rows || '<div class="ta-empty">' + esc(nm) + ' 还没有收藏歌曲，播放时 ' + esc(nm) + ' 有概率把喜欢的歌收进来</div>';
    el.querySelectorAll('.sm-song').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('.sm-song-more')) return;
        const id = row.dataset.id;
        if (findTrack(id)) { playTrack(id); return; }
        const x = taFavList().find(t => t.id === id);
        if (x && taFavRestorable(x)) { restoreTaFavSong(x); return; }
        toast('该歌曲已删除，无法播放');
      });
    });
    el.querySelectorAll('.sm-song-more').forEach(b => {
      b.addEventListener('click', () => {
        removeTaFav(b.dataset.id);
        toast('已取消收藏');
      });
    });
  }
  // tab 标题跟随联系人昵称（模板里是静态占位，进入页面/切换联系人后由 JS 填）
  function syncTaFavTab() {
    const tab = document.querySelector('#page-music .fav-tab[data-mtab="favta"]');
    if (tab) tab.textContent = partnerName() + '的收藏';
  }
  function setupFloatDrag() {
    const el = document.getElementById('sm-float');
    if (!el) return;
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
    el.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      sx = e.clientX; sy = e.clientY;
      const r = el.getBoundingClientRect();
      ox = r.left; oy = r.top;
      document.body.style.cursor = 'move';
      const onMove = (ev) => {
        if (!dragging) return;
        ev.preventDefault();
        let x = ox + (ev.clientX - sx), y = oy + (ev.clientY - sy);
        x = Math.max(4, Math.min(window.innerWidth - el.offsetWidth - 4, x));
        y = Math.max(4, Math.min(window.innerHeight - el.offsetHeight - 4, y));
        el.style.left = x + 'px';
        el.style.top = y + 'px';
      };
      const onUp = () => {
        dragging = false;
        document.body.style.cursor = '';
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        store.set('music-float-pos', JSON.stringify({ left: el.style.left, top: el.style.top }));
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
    // 触屏拖动
    el.addEventListener('touchstart', (e) => {
      if (e.target.closest('button')) return;
      const t = e.touches[0];
      dragging = true;
      sx = t.clientX; sy = t.clientY;
      const r = el.getBoundingClientRect();
      ox = r.left; oy = r.top;
      const onMove = (ev) => {
        if (!dragging) return;
        ev.preventDefault();
        const t2 = ev.touches[0];
        let x = ox + (t2.clientX - sx), y = oy + (t2.clientY - sy);
        x = Math.max(4, Math.min(window.innerWidth - el.offsetWidth - 4, x));
        y = Math.max(4, Math.min(window.innerHeight - el.offsetHeight - 4, y));
        el.style.left = x + 'px';
        el.style.top = y + 'px';
      };
      const onUp = () => {
        dragging = false;
        el.removeEventListener('touchmove', onMove);
        document.removeEventListener('touchend', onUp);
        store.set('music-float-pos', JSON.stringify({ left: el.style.left, top: el.style.top }));
      };
      el.addEventListener('touchmove', onMove, { passive: false });
      document.addEventListener('touchend', onUp);
    }, { passive: true });
    // 恢复上次位置
    try {
      const pos = JSON.parse(store.get('music-float-pos') || 'null');
      if (pos && pos.left && pos.top) { el.style.left = pos.left; el.style.top = pos.top; }
    } catch(e) {}
    // #994：视口尺寸变化（旋转/窗口变化）后重钳一次——小框不可见时零开销（clampFloatPos 先判 hidden）
    let _fpClampT = null;
    window.addEventListener('resize', function () {
      if (_fpClampT) clearTimeout(_fpClampT);
      _fpClampT = setTimeout(function () { _fpClampT = null; floatClampSig = ''; clampFloatPos(); }, 300);
    });
  }

  // ================= 梦角邀请听歌记录 =================
  // 记录：TA 邀请一起听歌（接受/拒绝）、TA 切歌/随机挑歌、TA 换播放模式
  function addRecord(trackId, triggerType) {
    const m = findTrack(trackId);
    // v3.9.x：冗余存 cover——历史记录独立显示封面，歌曲之后被删/换封面不影响已产生的记录
    history.push({ id: 'smh_' + Date.now(), trackId: trackId, trackName: m ? (m.name || '未知歌曲') : '未知歌曲', cover: m ? (m.cover || '') : '', triggerType: triggerType, ts: Date.now() });
    if (history.length > 500) history = history.slice(-500);
    saveHistory();
    renderHistory();
  }
  // TA 换播放模式记录
  function addModeRecord(modeLabel) {
    history.push({ id: 'smh_' + Date.now(), trackId: '', trackName: '', triggerType: '他把播放模式换成' + modeLabel, mode: true, ts: Date.now() });
    if (history.length > 500) history = history.slice(-500);
    saveHistory();
    renderHistory();
  }
  // ================= 我的听歌记录 =================
  // 用户主动点击播放（含从歌单/收藏/悬浮框点播），与 TA 邀请听歌记录分开存
  function addMyRecord(trackId) {
    const m = findTrack(trackId);
    myHistory.push({ id: 'smymh_' + Date.now(), trackId: trackId, trackName: m ? (m.name || '未知歌曲') : '未知歌曲', cover: m ? (m.cover || '') : '', ts: Date.now() });
    if (myHistory.length > 500) myHistory = myHistory.slice(-500);
    saveMyHistory();
    if (curTab === 'his' && hisSubTab === 'mine') renderHistory();
  }


  // ================= 音乐管理（编辑/删除） =================
  function openSongMenu(id) {
    const m = findTrack(id);
    if (!m) return;
    if (!window.openTCPanel) return;
    const plOpts = playlists.map(p => '<option value="' + p.id + '"' + (m.playlistId === p.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('');
    window.openTCPanel('管理音乐', '' +
      '<div class="sm-fld"><label>快捷操作</label><div class="sm-quick-actions">' +
      '<button class="cc-tool" id="sm-e-qnext">下一首播放</button>' +
      '<button class="cc-tool" id="sm-e-qpl">加入播放列表</button>' +
      '<button class="cc-tool" id="sm-e-ta-ask">邀请他一起听</button>' +
      '<button class="cc-tool" id="sm-e-ta-inv">让他邀我听这首</button>' +
      '</div></div>' +
      '<div class="sm-fld"><label>歌词</label><div class="sm-quick-actions">' +
      '<button class="cc-tool" id="sm-e-lyric">看歌词</button>' +
      '<button class="cc-tool" id="sm-e-lyric-imp">导入歌词</button>' +
      '</div></div>' +
      // v3.6.x：回填值做属性级转义——歌名/歌手含 " 会提前闭合 value 属性破坏表单（esc 只转义 <）
      '<div class="sm-fld"><label>歌曲名称</label><input class="tc-input" id="sm-e-name" value="' + String(m.name || '').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '"></div>' +
      '<div class="sm-fld"><label>歌手</label><input class="tc-input" id="sm-e-artist" value="' + String(m.artist || '').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '"></div>' +
      '<div class="sm-fld"><label>所属歌单</label><select class="tc-input" id="sm-e-pl"><option value="default">我的音乐库</option>' + plOpts + '</select></div>' +
      '<div class="sm-fld"><label>歌曲封面</label>' +
      '<div class="sm-cov-row">' +
      '<div class="sm-cov-prev' + (m.cover ? ' has-cov' : '') + '" id="sm-e-cov-prev"' + (m.cover ? ' style="background-image:url(\'' + esc(m.cover) + '\')"' : '') + ' title="点击上传封面"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/></svg></div>' +
      '<div class="sm-cov-actions"><button class="cc-tool sm-cov-btn" id="sm-e-cov-up">上传封面</button><button class="cc-tool sm-cov-btn" id="sm-e-cov-clear"' + (m.cover ? '' : ' hidden') + '>清除封面</button></div>' +
      '</div></div>' +
      '<div class="mail-actions"><button class="cc-tool" id="sm-e-del">删除</button><button class="cc-tool" id="sm-e-cancel">取消</button><button class="cc-tool" id="sm-e-ok">保存</button></div>');
    // 自定义封面：上传（压缩到 512px 存 dataURL）/ 清除，保存到 m.cover（桌面部件/列表同步显示）
    const covPrev = document.getElementById('sm-e-cov-prev');
    const covUp = document.getElementById('sm-e-cov-up');
    const covClear = document.getElementById('sm-e-cov-clear');
    // FIX 2026-09-18 #755：同歌单封面——原实现 display:none 的 detached 单例＋无 label 兜底，
    // 改走统一入口（常驻 sr-only clip + accept 前置 + 按钮原生 label 激活）。
    const covPickOpts = {
      id: 'mochi-track-cover-pick', accept: 'image/*',
      onFiles: function (files) {
        const f = files && files[0];
        if (!f) { toast('没有取到图片，请再选一次'); return; }
        compressCover(f, function (dv) {
          if (!dv) { toast('封面读取失败，请换一张图片'); return; }
          m.cover = dv;
          saveLibrary();
          renderPage();
          covPrev.classList.add('has-cov');
          covPrev.style.backgroundImage = 'url(\'' + dv + '\')';
          covClear.hidden = false;
          toast('封面已设置');
        });
      }
    };
    window.mochiFilePick({ id: 'mochi-track-cover-pick', accept: 'image/*', noClick: true, onFiles: covPickOpts.onFiles });
    const pickCover = () => { try { window.mochiFilePick(covPickOpts); } catch (e) {} };
    const onPickBtn = (btn) => {
      if (!btn) return;
      if (window.mochiFilePickLabel) window.mochiFilePickLabel(btn, document.getElementById('mochi-track-cover-pick'));
      btn.addEventListener('click', (e) => {
        // FIX 2026-09-18 #756：同歌单封面——国产内核 label 不转发时需 guard 补 JS click
        const _input = document.getElementById('mochi-track-cover-pick');
        if (_input && window.mochiFilePickGuard) window.mochiFilePickGuard(_input, pickCover);
        else pickCover();
      });
    };
    onPickBtn(covUp);
    onPickBtn(covPrev);
    if (covClear) covClear.addEventListener('click', () => {
      m.cover = '';
      saveLibrary();
      renderPage();
      covPrev.classList.remove('has-cov');
      covPrev.style.backgroundImage = '';
      covClear.hidden = true;
      toast('已清除封面');
    });
    document.getElementById('sm-e-cancel').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
    // v3.x：快捷操作——下一首播放（加入播放队列）/ 加入播放列表（移动到所选歌单）
    const qnext = document.getElementById('sm-e-qnext');
    if (qnext) qnext.addEventListener('click', () => {
      addToQueue(id);
      document.getElementById('tc-mask').hidden = true;
      toast('已加入播放队列，播完当前将播放');
    });
    const qpl = document.getElementById('sm-e-qpl');
    if (qpl) qpl.addEventListener('click', () => {
      if (!window.openTCPanel) return;
      const opts = playlists.map(p => '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('');
      window.openTCPanel('加入播放列表', '<div class="sm-fld"><label>选择歌单</label><select class="tc-input" id="sm-qpl-sel"><option value="default">我的音乐库</option>' + opts + '</select></div>' +
        '<div class="mail-actions"><button class="cc-tool" id="sm-qpl-cancel">取消</button><button class="cc-tool" id="sm-qpl-ok">加入</button></div>');
      document.getElementById('sm-qpl-cancel').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
      document.getElementById('sm-qpl-ok').addEventListener('click', () => {
        m.playlistId = document.getElementById('sm-qpl-sel').value;
        saveLibrary();
        document.getElementById('tc-mask').hidden = true;
        renderPage();
        toast('已加入播放列表');
      });
    });
    // 我方这一侧的两颗：指向的就是这一首歌，所以放在同一排快捷操作里（管理面板被邀请面板就地换掉）
    const taAsk = document.getElementById('sm-e-ta-ask');
    if (taAsk) taAsk.addEventListener('click', () => {
      document.getElementById('tc-mask').hidden = true;
      inviteTaToListen(id);
    });
    const taInv = document.getElementById('sm-e-ta-inv');
    if (taInv) taInv.addEventListener('click', () => { forceTaInviteFor(id); });
    const taLyric = document.getElementById('sm-e-lyric');
    if (taLyric) taLyric.addEventListener('click', () => {
      document.getElementById('tc-mask').hidden = true;
      openLyricPage('music');
    });
    const taLyricImp = document.getElementById('sm-e-lyric-imp');
    if (taLyricImp) taLyricImp.addEventListener('click', () => {
      document.getElementById('tc-mask').hidden = true;
      openLyricEditor(m);
    });
    document.getElementById('sm-e-ok').addEventListener('click', () => {
      m.name = (document.getElementById('sm-e-name').value || '').trim() || m.name;
      m.artist = (document.getElementById('sm-e-artist').value || '').trim();
      m.playlistId = document.getElementById('sm-e-pl').value;
      saveLibrary();
      document.getElementById('tc-mask').hidden = true;
      renderPage();
      toast('已保存');
    });
    document.getElementById('sm-e-del').addEventListener('click', () => {
      if (window.openModal) {
        window.openModal('删除这首音乐？', '', () => {
          library = library.filter(x => x.id !== id);
          delete lyricStore[id];
          if (window.idbGetAllKeys) {
            window.idbGetAllKeys().then(keys => {
              // v3.5.123：全等匹配（前缀匹配在 id 互为前缀时会误删）
              keys.filter(k => k === MUSIC_PREFIX + ':music-file:' + id || k === lyricKey(id)).forEach(k => {
                if (window.idbDelete) window.idbDelete(k);
              });
            });
          }
          if (currentId === id) { teardownAudio(); currentId = null; }
          saveLibrary();
          document.getElementById('tc-mask').hidden = true;
          renderPage();
          toast('已删除');
        }, { noInput: true });
      }
    });
  }

  // ================= #904 听歌邀请同意后的起播校验兜底 =================
  // 现场机型（红米 K80 Chrome PWA 实报）：邀请弹窗点「一起听」后小框消失、音乐没播、
  // 无任何提示。代码审读坐实整条链存在多个「静默死亡」出口：残留来电 hold 让
  // startPlayback 在 callHoldPending 门上无声返回；后台/省电打停后补播反击只挂在
  // document.hidden 分支，前台被停的歌永远没人拉起来。修法＝同意后 4 秒校验一次：
  // 还在正常播放/正常缓冲（mediaStillLoading 口径，弱网网易云 10~30s 缓冲不误伤）就不动；
  // 被外部打停（paused）就 muted 解锁补播，仍被拒挂 armAutoResume 手势恢复并如实提示。
  // #994（同一症状第二次实报）：上面这段校验的第一行原来是「拿不到 currentId 或 audio 就直接
  //   return」——它把「本地音频还没读回来／读取失败」整段静默掉了。本地歌冷启动后 music-file
  //   键不在内存/LS（idb.js 的 idbRestore 明确不回填该键），playTrack 只能异步读 IDB，且读失败
  //   要 4s+4s 才回 undefined；这段时间没有 audio、没有小框、没有提示，正是用户看到的
  //   「点了同意什么都没发生」。现在按阶段盯：4s 无 audio（本地读还没回）→ 盯到 9s（越过
  //   idbGet 最坏 8s）；仍无 audio 就如实告知 + 自动重跑一次起播（IDB 连接级错误重开后
  //   常当场成功）；有 audio 仍停在暂停态则照原口径补播。
  let invitePlayCheckTimer = null;
  let inviteCheckStage = 0;
  function armInvitePlayCheck() {
    try {
      if (invitePlayCheckTimer) clearTimeout(invitePlayCheckTimer);
      inviteCheckStage = 0;
      invitePlayCheckTimer = setTimeout(invitePlayCheckStep, 4000);
    } catch (e) {}
  }
  function invitePlayCheckStep() {
    invitePlayCheckTimer = null;
    try {
      if (!currentId) return; // 曲目加载失败等路径已有各自的 toast，不重复打扰
      if (!audio) {
        // 没有 audio ＝ 起播根本没建起来（本地音频异步读未回/读失败）。#994：不再静默返回。
        if (inviteCheckStage === 0) { inviteCheckStage = 1; invitePlayCheckTimer = setTimeout(invitePlayCheckStep, 5000); return; }
        if (inviteCheckStage === 1) {
          inviteCheckStage = 2;
          const retryId = currentId;
          try { toast('本地音乐读取较慢，正在重试…'); } catch (e) {}
          try { playTrack(retryId); } catch (e) {}
          invitePlayCheckTimer = setTimeout(invitePlayCheckStep, 5000);
          return;
        }
        try { armAutoResume(); toast('音乐没能播放出来：点一下屏幕任意位置再试，或在播放列表换一首'); } catch (e) {}
        return;
      }
      if (!audio.paused) return;        // 在播或在缓冲＝健康，交给停滞守卫盯
      // 走到这里＝同意后 4 秒音频停在暂停态且没人管：主动拉起
      const p = audio.play();
      if (p && p.catch) p.catch(function () {
        if (!audio) return;
        try { audio.muted = true; } catch (e) {}
        const p2 = audio.play();
        if (p2 && p2.then) p2.then(
          function () { try { if (audio) audio.muted = false; } catch (e) {} },
          function () { try { if (audio) audio.muted = false; } catch (e) {} armAutoResume(); try { toast('音乐没能自动播出来，点一下屏幕任意位置即可开始'); } catch (e) {} }
        );
      });
    } catch (e) {}
  }
  // ================= 听歌邀请面板（唯一实现，聊天邀请与诊断入口共用） =================
  // #994：邀请面板的「渲染」与「按钮接线」必须成对出现。历史上聊天邀请与音乐设置
  //   「诊断邀请 → 强制触发一次」各抄了一份 HTML，诊断那份只渲染没接线＝用户点「一起听」
  //   完全没反应（小框不出、音乐不播、连提示都没有）——同族静默死亡的另一种形态。
  //   收成唯一实现，两个入口共用；以后新增入口只调它，不再手抄面板（手抄必漏）。
  // #994：跨桌面失效不再静默——用户点的是这份邀请，必须告诉他为什么没反应（原实现
  //   reqData = null 后直接 return，界面上零反馈）。防串写行为不变（仍不写新桌面）。
  function inviteStaleToast(name) {
    reqData = null;
    try { toast('已切换联系人，这份听歌邀请已失效，可以让 ' + name + ' 再邀一次'); } catch (e) {}
  }
  // #994：本地歌预热——把「同意那一刻的音频值」提前读进内存缓存。
  //   本地歌冷启动后 music-file 键不在内存/LS（idb.js 的 idbRestore 明确不回填该键），
  //   此时起播只能等异步 IDB 读：读得慢＝点了同意几秒内没小框没声音，读失败＝整条静默。
  //   邀请弹窗到用户点按之间有真实空档，用它把值读进 localBlobCache；同意时同步命中
  //   ⇒ 音频元素在手势内建起（小框当场出现，play() 也落在用户手势上下文里）。
  //   只预热、不播放、不改任何播放状态；读到脏值/失败什么都不做（playTrack 原链路照旧兜底）。
  function prewarmLocalAudio(id) {
    try {
      const m = findTrack(id);
      if (!m || !(m.source === 'local' || (!m.url && m.source !== 'url'))) return;
      if (localBlobCache[id]) return;
      const lsV = store.get('music-file:' + id);
      if (plausibleLocalValue(lsV)) { localBlobCache[id] = lsV; return; }
      if (!window.idbGet) return;
      window.idbGet(MUSIC_PREFIX + ':music-file:' + id).then(function (v) {
        if (plausibleLocalValue(v) && !localBlobCache[id]) localBlobCache[id] = v;
      });
    } catch (e) {}
  }
  function openMusicInvitePanel(trackId, switching) {
    const track = findTrack(trackId);
    if (!track) return false;
    const myCid = window.__activeCid || 'default'; // 多桌面：弹窗期间切换联系人后点按钮不得写到新桌面
    const name = partnerName();
    const trackName = track.name || '未知歌曲';
    const artist = track.artist ? ' - ' + track.artist : '';
    reqData = { trackId: trackId, switching: !!switching };
    taActive = true;
    taMusicSys(switching
      ? name + ' 想邀请你切换到《' + trackName + '》' + artist
      : name + ' 想和你一起听《' + trackName + '》' + artist);
    if (!window.openTCPanel) return false;
    window.openTCPanel('音乐', '' +
      '<div class="sm-req">' +
      '<div class="sm-req-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>' +
      '<div class="sm-req-hint">' + (window.taFit ? window.taFit(name + (switching ? ' 想邀请你切到这首歌：' : ' 想和你一起听：')) : (name + (switching ? ' 想邀请你切到这首歌：' : ' 想和你一起听：'))) + '</div>' +
      '<div class="sm-req-name">《' + esc(trackName) + '》</div>' +
      '</div>' +
      '<div class="mail-actions"><button class="cc-tool" id="sm-req-no">稍后</button><button class="cc-tool" id="sm-req-yes">' + (switching ? '切过去' : '一起听') + '</button></div>');
    const noBtn = document.getElementById('sm-req-no');
    const yesBtn = document.getElementById('sm-req-yes');
    // 面板没渲染出按钮＝不假装成功（调用方据此提示），而不是静默留一个点不动的面板
    if (!noBtn || !yesBtn) return false;
    noBtn.addEventListener('click', () => {
      document.getElementById('tc-mask').hidden = true;
      if ((window.__activeCid || 'default') !== myCid) { inviteStaleToast(name); return; }
      reqData = null;
      // 记录：TA 邀请听歌（拒绝）
      history.push({ id: 'smh_' + Date.now(), trackId: '', trackName: '', triggerType: '拒绝了他的听歌邀请《' + esc(trackName) + '》', rejected: true, ts: Date.now() });
      if (history.length > 500) history = history.slice(-500);
      saveHistory(); renderHistory();
      taMusicSys('你拒绝了 ' + name + ' 的听歌邀请', true);
    });
    yesBtn.addEventListener('click', () => {
      document.getElementById('tc-mask').hidden = true;
      if ((window.__activeCid || 'default') !== myCid) { inviteStaleToast(name); return; }
      if (!reqData) return; // 连点两次只认第一次
      const switchNow = !!reqData.switching;
      reqData = null;
      if (!findTrack(trackId)) {
        // #994：邀请到同意之间这首歌被删掉＝playTrack 会 findTrack 静默 return（没框没声没提示），
        //   这里如实告知，不再让用户对着空气等
        try { toast('《' + trackName + '》已不在音乐库里，无法播放'); } catch (e) {}
        return;
      }
      // #904：来电/去电 hold 的残留状态会让 startPlayback 在 callHoldPending 门上静默 return
      //（没声、没提示、被 hold 藏起的悬浮小框也不回来＝用户「点了同意，小框消失也没播放」）。
      // 这是用户亲手点下的新播放意图，任何 stale hold 都不得吞掉——先清场再起播。
      callHoldPlaying = false; callHoldPending = false; // #904a
      playTrack(trackId);
      addRecord(trackId, '接受了他的听歌邀请');
      taMusicSys(switchNow
        ? '你接受了邀请，已切换到《' + trackName + '》'
        : '你接受了 ' + name + ' 的听歌邀请，一起听《' + trackName + '》', true);
      toast('开始播放');
      armInvitePlayCheck(); // #904b
      renderFloat(); // #904a：hold 藏起的小框随新播放意图立刻恢复（本地歌异步起播由 onplay 再刷新）
    });
    return true;
  }
  // ================= 我方发起：邀请 TA 一起听 / 让 TA 来邀我 =================
  // 站内此前只有上半程（TA→我＝maybeMusicRequest 按概率弹 openMusicInvitePanel）。
  // 「我去邀 TA 听这一首」在音乐侧零入口——聊天里那张通用邀请字卡（chat.js 的
  // sendInviteContent）文案写的就是「想和你一起听歌」，点完只有一句台词、不会真的起播。
  // 掷骰照 chat.js 那条邀请的现成口径（接受 60／拒绝 25／其余），第三档在这里落成
  // 「TA 换一首再邀我」＝复用同一个邀请面板，不另建一层弹窗，下一跳仍由你点「一起听」。
  let myInvitePending = false; // 在飞一条＝不再收第二条（回应最远 4s 落地，落定了随时能再邀＝不是掐表不许试）
  // reqData 只有在这一层面板真的还摊在屏幕上时才算「有一条等你确认」：tc-mask 是全站的共用层
  //（openTCPanel 每次整块换 tc-body），管理音乐／批量导入任何一层盖上来，那条邀请就已经被顶掉
  // 了——那一刻起谁也答不了它。把这种孤儿 reqData 当成还在，等于让这两个入口从此永久拒绝。
  function pendingInviteOnScreen() {
    const m = document.getElementById('tc-mask');
    return !!(reqData && m && !m.hidden && document.getElementById('sm-req-yes'));
  }
  function inviteTaToListen(trackId) {
    const track = findTrack(trackId);
    if (!track) { toast('这首已不在音乐库里'); return; }
    if (reqData && !pendingInviteOnScreen()) reqData = null; // 被别的面板顶掉的旧邀请：交还，不拿它锁门
    if (pendingInviteOnScreen()) { toast('已经有一条听歌邀请等你确认了'); return; }
    if (myInvitePending) { toast('刚才那条还在等他回，先看这一条'); return; }
    myInvitePending = true;
    const myCid = window.__activeCid || 'default'; // 多桌面：回应落地时不得写到新桌面（同 #994 面板口径）
    const name = partnerName();
    const trackName = track.name || '未知歌曲';
    const artist = track.artist ? ' - ' + track.artist : '';
    taMusicSys('你邀请 ' + name + ' 一起听《' + trackName + '》' + artist);
    toast('已邀请他，回应会落在聊天里');
    setTimeout(function () {
      myInvitePending = false; // 四条出口共用这一行先交还：在飞标志不许有第二种持久的伪状态
      if ((window.__activeCid || 'default') !== myCid) return;
      const say = function (group, fb) {
        const pool = window.getInteractPool ? window.getInteractPool(group, fb) : fb;
        return window.pickAskCardReply ? window.pickAskCardReply(pool) : pool[Math.floor(Math.random() * pool.length)];
      };
      // TA 点头＝真起播。清场与校验一字照搬 TA→我 那条同意分支：#904（残留来电 hold 会让
      // startPlayback 静默 return）、#994（本地歌 music-file 键冷启不在内存，异步读回前屏上无事）。
      const accept = function (line) {
        if (line) taMusicSay(line);
        if (!findTrack(trackId)) { toast('《' + trackName + '》已不在音乐库里，无法播放'); return; }
        taActive = true;
        callHoldPlaying = false; callHoldPending = false;
        playTrack(trackId);
        taMusicSys('你邀请 ' + name + ' 一起听《' + trackName + '》' + artist + '，他同意了一起听', true);
        armInvitePlayCheck();
        renderFloat();
      };
      const roll = Math.random();
      if (roll < 0.6) { accept(say('音乐邀请他·同意', ['一起听呀。', '放吧，我靠近一点。', '这首好，就听它。'])); return; }
      if (roll < 0.85) {
        taMusicSay(say('音乐邀请他·拒绝', ['这首现在不想听嘛。', '待会儿再听好不好？']));
        taMusicSys(name + ' 这次没答应，说待会儿再听《' + trackName + '》');
        return;
      }
      // 换一首：先说话再弹它自己的邀请面板；库里只有这一首时换不了就如实说，再听你点的那首
      taMusicSay(say('音乐邀请他·换一首', ['这首听腻啦，换一首嘛～', '换一首行不行？']));
      const others = library.filter(x => x && x.id !== trackId);
      if (!others.length) { accept('库里就这一首嘛……那就它吧。'); return; }
      const pick = others[Math.floor(Math.random() * others.length)];
      cooldownAt = Date.now(); // 与概率路径共用冷却＝同一发不再紧接着自然弹出第二条把你这条盖掉
      if (!openMusicInvitePanel(pick.id, !!currentId)) {
        reqData = null; // 面板没画出来就别把 reqData 留成「有待确认邀请」，否则之后每次都撞上面那道闸
        toast('他想换的那首没能弹出邀请（曲库或弹层不可用）');
        return;
      }
      prewarmLocalAudio(pick.id);
    }, 1500 + Math.random() * 2500);
  }
  // 「让 TA 邀我听这一首」＝把音乐设置里那颗埋在「诊断邀请 → 强制触发一次」的用户面上化，
  // 并且听你点的那首（诊断那颗是随机挑）。绕过 reqProb 与冷却窗，但仍登记冷却。
  function forceTaInviteFor(trackId) {
    if (!findTrack(trackId)) { toast('这首已不在音乐库里'); return; }
    if (reqData && !pendingInviteOnScreen()) reqData = null; // 同上：被顶掉的旧邀请不许把这条路锁死
    if (pendingInviteOnScreen()) { toast('已经有一条听歌邀请等你确认了'); return; }
    cooldownAt = Date.now();
    if (!openMusicInvitePanel(trackId, !!currentId)) {
      reqData = null;
      cooldownAt = 0; // 没弹成就不该占着冷却窗，把这条自然触发的机会白白吃掉
      toast('邀请没能弹出来：音乐页弹层不可用，可去 音乐设置 → 诊断邀请 看读数');
      return;
    }
    prewarmLocalAudio(trackId);
  }
  // ================= TA 互动：请求一起听歌 =================
  // 2026-10-28：回复设置「联系人主动邀请 → 主动邀请听歌」的入口——命中后直接挑一首，
  // 弹与 TA 概率路径同一个听歌邀请面板（渲染+接线成对，见 #994）；无歌/已有邀请在屏就让路。
  window.taMusicInviteNow = function () {
    try {
      if (document.hidden || !library.length) return false;
      if (pendingInviteOnScreen()) return false;
      if (reqData) return false;
      const track = library[Math.floor(Math.random() * library.length)];
      if (!openMusicInvitePanel(track.id, !!currentId)) return false;
      cooldownAt = Date.now(); // 与概率路径共用冷却，避免紧接着再弹第二条把你这条盖掉
      prewarmLocalAudio(track.id);
      return true;
    } catch (e) { return false; }
  };
  // 聊天回复完成后由 chat.js 调用（延后 2 秒，仿星言）
  window.maybeMusicRequest = function () {
    try {
      // v3.9.x：页面在后台时不发起听歌请求——否则 tc-mask 请求弹窗会在后台打开，
      // 回前台时突然弹出几分钟前的"想和你一起听《...》"旧请求（用户反馈：
      // 切换后台后返回浏览器，后台弹窗突然弹几分钟前的联系人播放音乐系统消息）
      if (document.hidden) { console.log('[music-req] return: page hidden'); return; }
      const prob = (typeof settings.reqProb === 'number' ? settings.reqProb : 5);
      console.log('[music-req] called', { libLen: library.length, cooldownAt: cooldownAt, cooldownMs: settings.cooldownMs, reqProb: settings.reqProb, prob: prob, now: Date.now() });
      if (!library.length) { console.log('[music-req] return: library empty'); return; }
      const now = Date.now();
      const cooling = now - cooldownAt < settings.cooldownMs;
      // v3.x：「一起去听」请求（弹窗）——触发后直接 return，同一次调用不再判断「预订下一首」
      if (!cooling) {
        const prob = (typeof settings.reqProb === 'number' ? settings.reqProb : 5);
        // #1153：「一起去听」邀请同属聊天里 TA 主动发的卡，随「互动卡频率」档缩放概率
        //（档位表/倍数在 ta-ask.js 的 IC_MODES，键 reply-ic-freq；原频率档 ×1＝原值直通）。
        // 冷却仍按音乐设置里的档位（那是用户在音乐设置里明确选的显示值，不随档缩放）。
        const effProb = window.icProb ? window.icProb(prob) : prob;
        if (Math.random() * 100 < effProb) {
          console.log('[music-req] TRIGGER');
          cooldownAt = now;
          const candidates = library.slice();
          if (!candidates.length) return;
          const track = candidates[Math.floor(Math.random() * candidates.length)];
          // v3.x：正有音乐在播时，邀请语义＝「切换去听这首歌」；无播放时＝「开始一起听这首歌」
          // #994：面板走唯一实现（渲染+接线成对），并在弹窗期间预热本地音频
          if (!openMusicInvitePanel(track.id, !!currentId)) { console.log('[music-req] panel open failed'); return; }
          prewarmLocalAudio(track.id);
        }
        return; // 「一起去听」已触发，本次调用不再判断「预订下一首」
      }
    // v3.x：「预订下一首」——聊天中 TA 按独立概率把一首歌排进播放队列并发系统消息；
    // 与「一起去听」共用冷却（同一冷却窗内互斥，任一生效即进入冷却，不会同一条消息里同时发生）
    // v3.24.x：只有正在播放时才允许「预订下一首」——没播放时预订下一首无意义，
    // 且会让用户看到"预订下一首"系统消息却以为本该是"邀请一起听"弹窗（用户反馈）。
    // 没播放时只走上面的「一起去听」弹窗分支（switching=false，"想和你一起听"）。
    const rProb = probOf(settings.taReserveProb, 6);
    if (currentId && !(now - cooldownAt < settings.cooldownMs) && Math.random() * 100 < rProb && library.length) {
      // 挑一首「既没在播、也不在播放队列」的歌作为下一首目标（重试若干次）
      let candidate = null;
      for (let i = 0; i < 8; i++) {
        const c = library[Math.floor(Math.random() * library.length)];
        if (c && c.id !== currentId && playQueue.indexOf(c.id) < 0) { candidate = c; break; }
      }
      if (candidate) {
        cooldownAt = now;
        playQueue.push(candidate.id);
        renderQueueBadge();
        const name = partnerName();
        const trackName = candidate.name || '未知歌曲';
        const artist = candidate.artist ? ' - ' + candidate.artist : '';
        taMusicSys(name + ' 预订了下一首要听的歌：《' + trackName + '》' + artist);
        addRecord(candidate.id, '他预订了下一首');
      }
    }
    } catch (e) {}
  };
  // 歌曲结束：TA 可能接动作（切歌/随机/换模式）
  function maybeTAAutoAction() {
    if (!taActive || !currentId) return false;
    // v3.6.x：记录结束的这首歌——延迟抢播回调必须校验 currentId 仍是它，
    // 否则只要播放器还活跃（currentId 恒非 null），用户 300ms 内手动切歌也会被 TA 抢播覆盖
    const endedId = currentId;
    // v3.14.x：三个动作概率改为音乐设置可调（默认 切下一首15 / 随机挑歌10 / 换播放模式5，
    // 与原硬编码加权一致）；剩余概率=TA 不接动作，按当前播放模式正常自动切下一首。
    // 三项全设 0 即 TA 从不主动控制播放。
    const pNext = probOf(settings.taNextProb, 15);
    const pRand = probOf(settings.taRandProb, 10);
    const pMode = probOf(settings.taModeProb, 5);
    const r = Math.random() * 100;
    const name = partnerName();
    if (r < pNext) {
      const list = playableList();
      if (list.length > 1) {
        const others = list.filter(x => x.id !== currentId);
        const t = others[Math.floor(Math.random() * others.length)];
        taMusicSys(name + ' 切到了下一首《' + (t.name || '未知歌曲') + '》');
        addRecord(t.id, '他切到了下一首');
        // v3.5.129：延迟回调校验 currentId——期间用户手动切了歌就不再抢播
        setTimeout(() => { if (currentId === endedId) playTrack(t.id); }, 300);
        return true;
      }
      return false;
    }
    if (r < pNext + pRand) {
      const list = playableList();
      if (list.length > 1) {
        const t = list[Math.floor(Math.random() * list.length)];
        taMusicSys(name + ' 随机挑了一首《' + (t.name || '未知歌曲') + '》');
        addRecord(t.id, '他随机挑了一首');
        setTimeout(() => { if (currentId === endedId) playTrack(t.id); }, 300);
        return true;
      }
      return false;
    }
    if (r < pNext + pRand + pMode) {
      cycleMode();
      const modeLabel = { list: '顺序播放', shuffle: '随机播放', single: '单曲循环' }[mode];
      taMusicSys(name + ' 把播放模式换成了' + modeLabel);
      addModeRecord(modeLabel);
    }
    return false;
  }

  // ================= v3.27.x：TA 暂停再播放互动 =================
  // 播放中按 taPauseProb 小概率触发：TA 突然暂停播放 → 聊天发「TA 暂停播放」字卡，
  // 约 3.5 秒后 TA 又帮你点播放恢复 → 再发「TA 恢复播放」字卡（保留播放进度）。
  // 字卡文案来自系统预设字卡【其他互动功能字卡 → 音乐】tab（dc-off-music:* 逐张可关）。
  // 防连发/防循环（用户明确要求不要"一直暂停又继续"）：
  //   ① 同一首歌只互动一次（taPauseDoneId）；
  //   ② 互动后进入冷却（cooldownMs，默认 10 分钟）——连续切歌/下一首也不会每首都触发；
  //   ③ 互动进行中全局 taPauseActive 重入保护；
  //   ④ 音乐设置「联系人可暂停你的播放」总开关（taPauseEn，关闭=彻底不触发）。
  const DEF_TA_PAUSE_CARDS = ['先暂停一下，听我说句话', '嘘——让音乐停一会儿', '（他按下了暂停键）'];
  const DEF_TA_RESUME_CARDS = ['好啦，继续听吧', '又帮你按了播放，接着听', '（他又按下了播放键）'];
  let taPauseActive = false;      // TA 暂停进行中（禁止后台补播/手势补播打扰）
  let taPauseFiredId = null;      // 本次互动「已真的暂停过」的歌曲 id（#673：用户介入打断时据它记账）
  let taPauseTimer = null;        // 掷骰子命中后的延迟触发定时器
  let taPauseResumeTimer = null;  // TA 恢复播放定时器
  let taPauseDoneId = null;       // 已互动过的歌曲 id（同一首歌不重复触发）
  let taPauseCooldownAt = 0;      // 上次互动完成时间戳（冷却期内不连发）
  // #673：互动被用户/通话/切歌打断时也要记账。
  // 旧实现只清活动态、不写 taPauseDoneId 与冷却——而用户听到音乐被 TA 暂停后的**第一反应
  // 就是点一下播放**（toggle → cancelTaPause），这一次互动于是不留任何痕迹：同一首歌乃至
  // 紧接着点开的每一首都还能再掷中，用户看到的现象就是「不管点哪首歌，一播放就被打断、
  // 还响一声消息提示音」。与正常完成同口径记账（该歌不再触发 + 进入冷却）即根治。
  function bookTaPauseFired(id) {
    if (!id) return;
    taPauseDoneId = id;
    taPauseCooldownAt = Date.now();
  }
  function cancelTaPause() {
    if (taPauseActive && taPauseFiredId) bookTaPauseFired(taPauseFiredId);
    taPauseActive = false;
    taPauseFiredId = null;
    if (taPauseTimer) { clearTimeout(taPauseTimer); taPauseTimer = null; }
    if (taPauseResumeTimer) { clearTimeout(taPauseResumeTimer); taPauseResumeTimer = null; }
  }
  // 从系统预设字卡「音乐」分类抽字卡发进聊天（过滤已关闭单卡，全关回退内置兜底）
  function taPauseSendCard(group, fallback) {
    try {
      // v3.32.x #132：音乐字卡概率接 dcf-music（默认 100=互动照常，0=互动不出字卡）
      if (window.dcfGet && !(Math.random() * 100 < window.dcfGet('music'))) return;
      let arr = window.getLibPool ? window.getLibPool('music', group, fallback) : (fallback || []);
      if (window.isDefaultCardOff) arr = arr.filter(c => !window.isDefaultCardOff('music', c));
      // FIX 2026-09-30 #1498：兜底同样过闸（DEF_TA_PAUSE_CARDS / DEF_TA_RESUME_CARDS 是数据组
      //   「TA 暂停播放 / TA 恢复播放」前几条的旧拷贝）——全关之后回落兜底＝禁用形同无效。
      //   过闸后为空＝真停用：不出声（下面那句 return 即既有行为）。
      if (!arr.length) arr = window.gateCardFallback ? window.gateCardFallback('music', fallback) : [];
      if (!arr.length) return;
      let m = arr[Math.floor(Math.random() * arr.length)];
      if (window.taFit) m = window.taFit(m);
      // #673：走音乐互动静默通道——听歌时这张字卡本身不该响提示音（见 taMusicSys 处说明）
      taMusicSay(m);
    } catch (e) {}
  }
  // 开始播放一首歌时掷一次骰子；命中则在该歌播放 10~25s 后执行「暂停→恢复」互动。
  // 任一防连发守卫命中即整首不触发：开关关闭 / 同歌已互动过 / 冷却期内 / 概率未中。
  function scheduleTaPauseIfLucky() {
    cancelTaPause();
    if (!settings.taPauseEn) return;                                  // 权限开关关闭：彻底不触发
    if (currentId && currentId === taPauseDoneId) return;             // 同一首歌只互动一次
    if (Date.now() - taPauseCooldownAt < (settings.cooldownMs ?? 600000)) return; // 冷却期内不连发（#673：`??` 让「无冷却」=0 真正生效；`||` 会把设置成 0 的「无冷却」当成 600000，与 3913/3978 两处冷却判定不一致＝选「无冷却」却仍冷却 10 分钟＝「一播就被打断」难复现、交互频率异常）
    const p = probOf(settings.taPauseProb, 3);
    if (p <= 0 || Math.random() * 100 >= p) return;
    if (!currentId || !audio) return;
    const endedId = currentId;
    taPauseTimer = setTimeout(function () {
      taPauseTimer = null;
      if (taPauseActive || !audio || !currentId || currentId !== endedId || audio.paused) return;
      if (callHoldPending || document.hidden) return; // 通话/后台不打扰
      taPauseActive = true;
      taPauseFiredId = endedId; // #673：记下「这次真的暂停过了」，用户介入打断时据此记账
      wantPlay = true; // 保留播放意图（TA 稍后会恢复，不按「用户主动暂停」处理）
      try { audio.pause(); } catch (e) {}
      try { const nm = partnerName(); taMusicSys(nm + ' 暂停了音乐'); } catch (e) {}
      taPauseSendCard('他暂停播放', DEF_TA_PAUSE_CARDS);
      // 3.5s 后 TA 点播放恢复（校验仍是同一首歌；非手势播放被拒走 muted 解锁兜底）
      taPauseResumeTimer = setTimeout(function () {
        taPauseResumeTimer = null;
        if (!taPauseActive || !audio || !currentId || currentId !== endedId) { taPauseActive = false; taPauseFiredId = null; return; }
        taPauseActive = false;
        taPauseFiredId = null;
        // 防连发：互动完成——该歌标记已互动、进入冷却（切歌后 currentId 变化自然重置）
        bookTaPauseFired(endedId);
        const p2 = audio.play();
        if (p2 && p2.catch) p2.catch(function () {
          if (!audio) return; // v3.28.x：判空防 null.play()（3.5s 恢复窗口内可能已切歌/停止）
          try { audio.muted = true; } catch (e) {}
          const p3 = audio.play();
          if (p3 && p3.then) p3.then(function () { try { if (audio) audio.muted = false; } catch (e) {} }).catch(function () {
            // #673：非手势恢复被彻底拒绝时不能把音乐丢在暂停态——旧实现这里静默收场，
            // 而前台没有补播看门狗（tryResumePlayback 只在 document.hidden 时跑、
            // resumeOnForeground 只在切回前台时跑），表现成「TA 暂停后音乐再也放不出来，
            // 只能自己再点一下播放」。挂上既有的手势恢复通道（下一次触摸/点击即恢复播放）。
            try { syncPlayIcons(false); } catch (e) {}
            try { armAutoResume(); } catch (e) {}
          });
        });
        try { const nm = partnerName(); taMusicSys(nm + ' 又播放了音乐'); } catch (e) {}
        taPauseSendCard('他恢复播放', DEF_TA_RESUME_CARDS);
      }, 3500);
    }, 10000 + Math.floor(Math.random() * 15000));
  }

  // ================= 星音设置 =================
  // v3.6.x：音乐本地缓存统计与清理——音频文件本体存 IndexedDB（music-file:<id>），
  // 这里按 IDB 键名统计占用、提供一键清理（删本地音频 + 移出歌单，外链/种子歌保留）
  function MUSIC_FILE_PREFIX() { return MUSIC_PREFIX + ':music-file:'; }
  // 统计本地音频缓存字节数（分批读，读完即弃，内存峰值=单批；失败返回 -1）
  function calcStorageBytes() {
    if (!window.idbGetAllKeys) return Promise.resolve(-1);
    return window.idbGetAllKeys().then(keys => {
      const fileKeys = keys.filter(k => k.indexOf(MUSIC_FILE_PREFIX()) === 0);
      if (!fileKeys.length) return 0;
      const BATCH = 20;
      function readBatch(i) {
        if (i >= fileKeys.length) return Promise.resolve(0);
        return window.idbGetMany(fileKeys.slice(i, i + BATCH)).then(map => {
          let total = 0;
          fileKeys.slice(i, i + BATCH).forEach(k => {
            const v = map[k];
            // v3.6.x：新版存 Blob（v.size 即真实字节）；旧版存 base64 字符串（字符数 ×0.75 ≈ 真实字节）
            if (v instanceof Blob) total += v.size;
            else if (typeof v === 'string') total += v.length * 0.75;
          });
          return readBatch(i + BATCH).then(sub => total + sub);
        });
      }
      return readBatch(0);
    }).catch(() => -1);
  }
  function fmtStorageMB(bytes) {
    if (bytes < 0) return '计算失败';
    if (!bytes) return '0 MB';
    // v3.6.x：bytes 已是真实字节（Blob 原大小 / base64 已换算），直接除 1024²
    const mb = bytes / 1048576;
    return (mb < 0.01 ? '0.01' : mb.toFixed(1)) + ' MB';
  }
  function refreshStorageUse() {
    const el = document.getElementById('sm-storage-use');
    if (!el) return;
    el.textContent = '计算中…';
    calcStorageBytes().then(b => { const e = document.getElementById('sm-storage-use'); if (e) e.textContent = fmtStorageMB(b); });
  }
  // 一键清理：删 music-file:<id> 音频文件；非种子歌曲从歌单移除（外链/种子歌保留）
  function clearLocalAudioCache() {
    if (!window.idbGetAllKeys || !window.idbDelete) { toast('当前环境不支持清理'); return; }
    window.idbGetAllKeys().then(keys => {
      const fileKeys = keys.filter(k => k.indexOf(MUSIC_FILE_PREFIX()) === 0);
      if (!fileKeys.length) { toast('没有本地音频缓存'); refreshStorageUse(); return; }
      const delIds = [];       // 要移除的歌曲 id（非种子，音频删了歌也播不了）
      const cacheOnly = [];    // 种子歌的本地旋律缓存键（可再生成，只删缓存不动歌）
      fileKeys.forEach(k => {
        const id = k.slice(MUSIC_FILE_PREFIX().length);
        const m = library.find(x => x.id === id);
        if (m && seedIdxOf(m) >= 0) cacheOnly.push(k);
        else delIds.push(id);
      });
      window.openModal('将删除 ' + fileKeys.length + ' 个本地音频文件，并从歌单移除 ' + delIds.length + ' 首本地歌曲（外链歌曲不受影响）。确定清理？', '', () => {
        let p = Promise.resolve(true);
        fileKeys.forEach(k => { p = p.then(() => window.idbDelete(k)); });
        p.then(() => {
          if (delIds.length) {
            library = library.filter(m => !delIds.includes(m.id));
            if (currentId && delIds.includes(currentId)) { teardownAudio(); currentId = null; }
            // 歌被清理后它的歌词缓存也一并删掉，避免留下无主歌词键
            keys.filter(k => k.indexOf(LYRIC_KEY_PREFIX) === 0 && delIds.includes(k.slice(LYRIC_KEY_PREFIX.length))).forEach(k => {
              try { window.idbDelete(k); } catch (e) {}
              delete lyricStore[k.slice(LYRIC_KEY_PREFIX.length)];
            });
            saveLibrary();
          }
          if (audio) updatePlayerBar();
          renderFloat();
          refreshStorageUse();
          toast('已清理本地音频缓存');
        });
      }, { noInput: true });
    });
  }
  function openSettings() {
    if (!window.openTCPanel) return;
    const cooldownOpts = [
      { v: '0', label: '无冷却' },
      { v: '300000', label: '5 分钟' },
      { v: '600000', label: '10 分钟' }
    ].map(o => '<option value="' + o.v + '"' + (String(settings.cooldownMs) === o.v ? ' selected' : '') + '>' + o.label + '</option>').join('');
    window.openTCPanel('音乐设置', '' +
      '<div class="sm-set-row"><span>悬浮播放小框</span><label class="toggle"><input type="checkbox" id="sm-set-float"' + (settings.floatEn ? ' checked' : '') + '><span class="tk"></span></label></div>' +
      // v3.33.x：保留会员/付费歌曲开关（与「网易云账号」面板同一个全局根键，两处同步）
      '<div class="sm-set-row"><span>保留会员歌曲</span><label class="toggle"><input type="checkbox" id="sm-set-keepvip"' + (neaKeepVip() ? ' checked' : '') + '><span class="tk"></span></label></div>' +
      '<div class="sm-set-hint">开启后导入歌单、漫游推荐不再自动移除会员/付费歌，且它们的播放改走你自己部署的网易云后端（需先在「网易云账号」里填后端地址并扫码登录，否则会员歌仍播不出）。关闭＝会员歌一律自动清理，和以前一样。</div>' +
      '<div class="gs-row"><span>音乐请求触发概率</span><div class="stepper" id="sm-set-prob" data-min="0" data-max="30" data-step="5"><button class="stp-min">−</button><input class="stp-val" id="sm-set-prob-val" readonly><button class="stp-max">+</button></div></div>' +
      '<div class="gs-row"><span>请求冷却时间</span><select class="tc-input" id="sm-set-cool" style="width:110px">' + cooldownOpts + '</select></div>' +
      '<div class="gs-row"><span>桌面小组件封面</span><select class="tc-input" id="sm-set-wcov" style="width:120px"><option value="song"' + (settings.widgetCoverMode !== 'playlist' ? ' selected' : '') + '>歌曲封面</option><option value="playlist"' + (settings.widgetCoverMode === 'playlist' ? ' selected' : '') + '>歌单封面</option></select></div>' +
      '<div class="sm-set-hint">聊天过程中他会按概率请求和你一起听歌；播放时右上角出现可拖动的悬浮小框。想现在就要（或换你主动邀他）：在音乐页那首歌按「⋯」，快捷操作里有「邀请他一起听」和「让他邀我听这首」——后者不走概率、不等冷却</div>' +
      '<div class="gs-row"><span>预订下一首概率</span><div class="stepper" id="sm-set-reserve" data-min="0" data-max="100" data-step="5"><button class="stp-min">−</button><input class="stp-val" id="sm-set-reserve-val" readonly><button class="stp-max">+</button></div></div>' +
      '<div class="sm-set-hint">聊天过程中他有概率「预订」下一首要播的音乐：把这首歌排进播放队列（底部播放条的「播放队列」里可见），并在聊天里发送系统消息；被预订的歌会按你排的顺序先播（设 0 = 他从不预订下一首）</div>' +
      '<div class="gs-row"><span>歌曲播完·切下一首概率</span><div class="stepper" id="sm-set-next" data-min="0" data-max="100" data-step="5"><button class="stp-min">−</button><input class="stp-val" id="sm-set-next-val" readonly><button class="stp-max">+</button></div></div>' +
      '<div class="gs-row"><span>歌曲播完·随机挑歌概率</span><div class="stepper" id="sm-set-rand" data-min="0" data-max="100" data-step="5"><button class="stp-min">−</button><input class="stp-val" id="sm-set-rand-val" readonly><button class="stp-max">+</button></div></div>' +
      '<div class="gs-row"><span>歌曲播完·换播放模式概率</span><div class="stepper" id="sm-set-modep" data-min="0" data-max="100" data-step="5"><button class="stp-min">−</button><input class="stp-val" id="sm-set-modep-val" readonly><button class="stp-max">+</button></div></div>' +
      '<div class="sm-set-hint">一起听完一首歌时，他按上面三个概率主动控制播放：切到下一首 / 随机挑一首 / 把播放模式换成顺序播放·列表循环·随机播放·单曲循环；三个都不中就正常自动切下一首（全设 0 = 他从不主动控制）</div>' +
      '<div class="sm-set-row"><span>联系人可暂停你的播放</span><label class="toggle"><input type="checkbox" id="sm-set-pause-en"' + (settings.taPauseEn ? ' checked' : '') + '><span class="tk"></span></label></div>' +
      '<div class="gs-row"><span>播放中·他暂停再播放概率</span><div class="stepper" id="sm-set-pauseprob" data-min="0" data-max="100" data-step="5"><button class="stp-min">−</button><input class="stp-val" id="sm-set-pauseprob-val" readonly><button class="stp-max">+</button></div></div>' +
      '<div class="sm-set-hint">播放歌曲时他有小概率突然暂停播放（聊天里发一张字卡），几秒后再帮你点播放恢复（再发一张字卡）；字卡文案在【字卡库 → 其他互动功能字卡 → 音乐】可逐张开关。上方开关关闭或概率设 0 = 关闭他暂停权限；同一首歌只触发一次、触发后 10 分钟内不重复（不会一直暂停又继续）</div>' +
      '<div class="gs-row"><span>他收藏歌曲概率</span><div class="stepper" id="sm-set-favprob" data-min="0" data-max="100" data-step="5"><button class="stp-min">−</button><input class="stp-val" id="sm-set-favprob-val" readonly><button class="stp-max">+</button></div></div>' +
      '<div class="sm-set-hint">你播放歌曲听一会儿后，他有概率把这首歌收进「他的收藏」（音乐页收藏 tab 右边可查看；已收藏过的歌不重复判定，两次收藏间隔至少 90 秒）</div>' +
      '<div class="gs-row"><span>他从歌词挑句发给你概率</span><div class="stepper" id="sm-set-lyricprob" data-min="0" data-max="100" data-step="5"><button class="stp-min">−</button><input class="stp-val" id="sm-set-lyricprob-val" readonly><button class="stp-max">+</button></div></div>' +
      // 2026-10-30：挑句句数范围（1~4，步长 1；最少/最多联动）
      '<div class="gs-row"><span>每次最少几句</span><div class="stepper" id="sm-set-lyricmin" data-min="1" data-max="4" data-step="1"><button class="stp-min">−</button><input class="stp-val" id="sm-set-lyricmin-val" readonly><button class="stp-max">+</button></div></div>' +
      '<div class="gs-row"><span>每次最多几句</span><div class="stepper" id="sm-set-lyricmax" data-min="1" data-max="4" data-step="1"><button class="stp-min">−</button><input class="stp-val" id="sm-set-lyricmax-val" readonly><button class="stp-max">+</button></div></div>' +
      '<div class="sm-set-hint">播放歌曲时他有概率从这首歌的歌词里随机挑一段连续句子发到聊天（左气泡歌词卡，带封面/歌名/歌手，正常消息提醒）；句数按上面「最少 ~ 最多」随机（默认 1~4 句），会跳过作词/作曲/编曲等制作信息行。同一遍播放只判定一次，临近结尾不补发，概率设 0 = 关闭</div>' +
      '<div class="sm-set-row"><span>本地音频缓存</span><span id="sm-storage-use" style="color:var(--muted);font-size:12px">计算中…</span></div>' +
      '<div class="mail-actions"><button class="cc-tool" id="sm-diag-req">诊断邀请</button><button class="cc-tool" id="sm-clear-cache">清理本地音频缓存</button><button class="cc-tool" id="sm-set-close">关闭</button></div>');
    document.getElementById('sm-set-close').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
    const diagBtn = document.getElementById('sm-diag-req');
    if (diagBtn) diagBtn.addEventListener('click', function () {
      const remain = Math.max(0, settings.cooldownMs - (Date.now() - cooldownAt));
      const lines = [
        '歌库: ' + library.length + ' 首',
        'maybeMusicRequest: ' + (typeof window.maybeMusicRequest),
        'reqProb: ' + settings.reqProb + ' → 实际 ' + (typeof settings.reqProb === 'number' ? settings.reqProb : 5) + '%',
        'cooldownMs: ' + settings.cooldownMs,
        '冷却剩余: ' + Math.ceil(remain / 1000) + ' s',
        'openTCPanel: ' + (typeof window.openTCPanel),
        'chatAddSystem: ' + (typeof window.chatAddSystem)
      ];
      window.openTCPanel('音乐邀请诊断', '<div class="sm-set-hint">' + lines.join('<br>') + '</div><div class="mail-actions"><button class="cc-tool" id="sm-diag-force">强制触发一次</button><button class="cc-tool" id="sm-diag-close">关闭</button></div>');
      document.getElementById('sm-diag-close').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
      document.getElementById('sm-diag-force').addEventListener('click', () => {
        document.getElementById('tc-mask').hidden = true;
        if (!library.length) { toast('library 为空，无法触发'); return; }
        const track = library[Math.floor(Math.random() * library.length)];
        // #994：与聊天邀请共用同一面板实现（渲染+按钮接线成对）。这里原先是手抄的一份
        //   只有渲染、没给 sm-req-no/sm-req-yes 挂点击处理器＝用户点「一起听」完全没反应
        //   （小框不出、音乐不播、连提示都没有）——正是同族「静默死亡」的另一种形态。
        if (!openMusicInvitePanel(track.id, false)) { toast('邀请面板没能打开，请重进音乐页再试'); return; }
        prewarmLocalAudio(track.id);
      });
    });
    const clearBtn = document.getElementById('sm-clear-cache');
    if (clearBtn) clearBtn.addEventListener('click', clearLocalAudioCache);
    refreshStorageUse();
    // v3.14.x：概率步进器统一绑定（步长 5；reqProb 上限保持原 30，
    // 新增的歌曲播完三动作 / TA 收藏歌曲上限 100——设 0 即关闭该行为）
    const bindProbStep = (id, key, def, max) => {
      const valEl = document.getElementById(id + '-val');
      const box = document.getElementById(id);
      if (!valEl || !box) return;
      valEl.value = probOf(settings[key], def);
      box.querySelector('.stp-min').addEventListener('click', () => {
        const nv = Math.max(0, (parseInt(valEl.value, 10) || 0) - 5);
        valEl.value = nv; settings[key] = nv; saveSettings();
      });
      box.querySelector('.stp-max').addEventListener('click', () => {
        const nv = Math.min(max, (parseInt(valEl.value, 10) || 0) + 5);
        valEl.value = nv; settings[key] = nv; saveSettings();
      });
    };
    bindProbStep('sm-set-prob', 'reqProb', 5, 30);
    bindProbStep('sm-set-reserve', 'taReserveProb', 6, 100);
    bindProbStep('sm-set-next', 'taNextProb', 15, 100);
    bindProbStep('sm-set-rand', 'taRandProb', 10, 100);
    bindProbStep('sm-set-modep', 'taModeProb', 5, 100);
    bindProbStep('sm-set-pauseprob', 'taPauseProb', 3, 100);
    bindProbStep('sm-set-favprob', 'taFavProb', 20, 100);
    bindProbStep('sm-set-lyricprob', 'taLyricProb', 35, 100);
    // 2026-10-30：歌词挑句句数（1~4，步长 1）——最少/最多联动，避免出现 最少>最多 的无效范围
    const bindLyricCountStep = (id, key, def) => {
      const valEl = document.getElementById(id + '-val');
      const box = document.getElementById(id);
      if (!valEl || !box) return;
      const norm = (v) => Math.max(1, Math.min(4, parseInt(v, 10) || def));
      valEl.value = norm(settings[key]);
      const set = (nv) => {
        nv = norm(nv);
        settings[key] = nv;
        if (key === 'taLyricMin' && (Number(settings.taLyricMax) || 4) < nv) {
          settings.taLyricMax = nv;
          const mx = document.getElementById('sm-set-lyricmax-val');
          if (mx) mx.value = nv;
        }
        if (key === 'taLyricMax' && (Number(settings.taLyricMin) || 1) > nv) {
          settings.taLyricMin = nv;
          const mn = document.getElementById('sm-set-lyricmin-val');
          if (mn) mn.value = nv;
        }
        valEl.value = nv;
        saveSettings();
      };
      box.querySelector('.stp-min').addEventListener('click', () => set((parseInt(valEl.value, 10) || def) - 1));
      box.querySelector('.stp-max').addEventListener('click', () => set((parseInt(valEl.value, 10) || def) + 1));
    };
    bindLyricCountStep('sm-set-lyricmin', 'taLyricMin', 1);
    bindLyricCountStep('sm-set-lyricmax', 'taLyricMax', 4);
    // v3.27.x：「联系人可暂停你的播放」权限开关——关闭时彻底不触发，步进器置灰
    const syncPauseEn = function () {
      const box = document.getElementById('sm-set-pauseprob');
      if (box) box.style.opacity = settings.taPauseEn ? '' : '0.4';
      const valEl = document.getElementById('sm-set-pauseprob-val');
      if (valEl) valEl.style.pointerEvents = settings.taPauseEn ? '' : 'none';
    };
    const pauseEnCb = document.getElementById('sm-set-pause-en');
    if (pauseEnCb) {
      pauseEnCb.addEventListener('change', () => {
        settings.taPauseEn = pauseEnCb.checked;
        saveSettings();
        syncPauseEn();
      });
    }
    syncPauseEn();
    const cool = document.getElementById('sm-set-cool');
    if (cool) cool.addEventListener('change', () => { settings.cooldownMs = Number(cool.value); saveSettings(); });
    const floatCb = document.getElementById('sm-set-float');
    if (floatCb) floatCb.addEventListener('change', () => { settings.floatEn = floatCb.checked; floatHideByWidget = false; saveSettings(); syncFloatToggle(); renderFloat(); });
    // v3.33.x：保留会员歌曲开关（与「网易云账号」面板同键）——切换即写全局根键并联动清理按钮
    const keepVipCb = document.getElementById('sm-set-keepvip');
    if (keepVipCb) keepVipCb.addEventListener('change', () => {
      neaSetKeepVip(keepVipCb.checked);
      syncKeepVipTools();
      toast(keepVipCb.checked ? '已保留会员歌曲：播放将走你的后端直链' : '已关闭保留：会员歌曲会被自动清理');
    });
    const wcov = document.getElementById('sm-set-wcov');
    if (wcov) wcov.addEventListener('change', () => {
      settings.widgetCoverMode = wcov.value;
      saveSettings();
      const m = findTrack(currentId);
      if (m) setWidgetCover(m);
    });
  }

  // ================= 桌面小部件联动 =================
  function bindWidget() {
    // 点小部件空白/歌曲信息区进入歌词页（按钮与进度条自己的点击优先）
    const widget = document.getElementById('music-widget');
    if (widget) {
      widget.addEventListener('click', function (e) {
        if (!currentId) return;
        if (e.target.closest('button, #mw-bar, #mw-progress, audio')) return;
        openLyricPage('phone');
      });
    }
    const playBtn = document.getElementById('mw-play');
    const prevBtn = document.getElementById('mw-prev');
    const nextBtn = document.getElementById('mw-next');
    const heartBtn = document.getElementById('mw-heart');
    const modeBtn = document.getElementById('mw-mode');
    const queueBtn = document.getElementById('mw-queue');
    const bar = document.getElementById('mw-bar');
    const fill = document.getElementById('mw-fill');
    const knob = document.getElementById('mw-knob');
    const curEl = document.getElementById('mw-cur');
    const durEl = document.getElementById('mw-dur');
    if (playBtn) playBtn.addEventListener('click', () => toggle(true));
    if (modeBtn) modeBtn.addEventListener('click', cycleMode);
    if (queueBtn) queueBtn.addEventListener('click', openQueuePanel);
    if (prevBtn) prevBtn.addEventListener('click', () => prev(true));
    if (nextBtn) nextBtn.addEventListener('click', () => next(true));
    if (heartBtn) {
      heartBtn.addEventListener('click', () => {
        const m = findTrack(currentId);
        if (!m) { toast('请先播放一首歌'); return; }
        const liked = toggleFav(m.id);
        toast(liked ? '已收藏' : '已取消收藏');
      });
      syncHeartIcons();
    }
    // 悬浮小框收藏按钮
    const fHeart = document.getElementById('sm-f-heart');
    if (fHeart) {
      fHeart.addEventListener('click', () => {
        const m = findTrack(currentId);
        if (!m) { toast('请先播放一首歌'); return; }
        const liked = toggleFav(m.id);
        toast(liked ? '已收藏' : '已取消收藏');
      });
    }
    // 音乐页底部播放栏收藏按钮（v3.5.64）
    const pbHeart = document.getElementById('sm-pb-heart');
    if (pbHeart) {
      pbHeart.addEventListener('click', () => {
        const m = findTrack(currentId);
        if (!m) { toast('请先播放一首歌'); return; }
        const liked = toggleFav(m.id);
        toast(liked ? '已收藏' : '已取消收藏');
      });
      syncHeartIcons();
    }
    // 桌面进度条
    if (bar) {
      bar.addEventListener('click', (e) => {
        if (!audio || !audio.duration) return;
        const r = bar.getBoundingClientRect();
        audio.currentTime = ((e.clientX - r.left) / r.width) * audio.duration;
      });
    }
    if (fill && curEl && durEl && knob) {
      const iv = setInterval(() => {
        if (!audio || !audio.duration) return;
        if (musicBuffering()) return; // #795：缓冲期保留「缓冲中」文案，别拿冻住的时间盖回去
        const pct = audio.currentTime / audio.duration * 100;
        fill.style.width = pct + '%';
        knob.style.left = pct + '%';
        curEl.textContent = fmtDur(audio.currentTime);
        durEl.textContent = fmtDur(audio.duration);
      }, 500);
      window._mwProgressTimer = iv;
    }
    // 初始状态
    const wSong = document.getElementById('mw-song');
    if (wSong && !currentId) wSong.textContent = '未在播放';
    const wArtist = document.getElementById('mw-artist');
    if (wArtist && !currentId) wArtist.textContent = '音乐';
  }

  // ================= 页面入口 =================
  const musicApp = document.querySelector('.app[data-app="music"]');
  const musicPage = document.getElementById('page-music');
  if (musicApp && musicPage) {
    musicApp.addEventListener('click', () => {
      const editing = Array.from(document.querySelectorAll('.app-grid')).some(g => g.classList.contains('editing'));
      if (editing) return;
      document.querySelectorAll('.page').forEach(p => p.hidden = true);
      musicPage.hidden = false;
      renderPage();
      // v3.9.x：打开音乐页时补探测缺失时长（覆盖本版本之前导入、时长还是 00:00 的旧歌曲）
      probeAllMissingDurations();
      // v3.9.x：顺带补历史导入歌曲的封面（网易云单曲链接添加的旧数据没有封面）
      ensureMissingCovers();
    });
  }
  const musicBack = document.getElementById('music-back');
  if (musicBack) {
    musicBack.addEventListener('click', () => {
      document.querySelectorAll('.page').forEach(p => p.hidden = true);
      const home = document.getElementById('page-phone');
      if (home) home.hidden = false;
    });
  }
  // tab 切换
  document.querySelectorAll('#page-music .fav-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      curTab = tab.dataset.mtab;
      document.querySelectorAll('#page-music .fav-tab').forEach(x => x.classList.toggle('sel', x === tab));
      document.querySelectorAll('#page-music .cal-card').forEach(c => { c.hidden = c.dataset.mpanel !== curTab; });
      if (curTab === 'pl') renderPlaylists();
      if (curTab === 'fav') renderFavList();
      if (curTab === 'favta') renderTaFavList();
      if (curTab === 'his') renderHistory();
    });
  });
  // 按钮
  const upBtn = document.getElementById('music-upload');
  if (upBtn) upBtn.addEventListener('click', triggerUpload);
  const urlBtn = document.getElementById('music-add-url');
  if (urlBtn) urlBtn.addEventListener('click', openAddUrl);
  const batchBtn = document.getElementById('music-batch');
  if (batchBtn) batchBtn.addEventListener('click', openBatch);
  const batchMgmt = document.getElementById('music-batch-manage');
  if (batchMgmt) batchMgmt.addEventListener('click', () => { if (musicBatch) exitBatch(); else enterBatch(); });
  const vipClean = document.getElementById('music-vip-clean');
  if (vipClean) vipClean.addEventListener('click', openVipClean);
  const neaBtn = document.getElementById('music-netease-account');
  if (neaBtn) neaBtn.addEventListener('click', openNeteaseAccount);
  const roamBtn = document.getElementById('music-roam');
  if (roamBtn) roamBtn.addEventListener('click', startRoamMode);
  const setBtn = document.getElementById('music-set');
  if (setBtn) setBtn.addEventListener('click', openSettings);
  // 歌词页
  const lyricBack = document.getElementById('lyric-back');
  if (lyricBack) lyricBack.addEventListener('click', closeLyricPage);
  const lyricImport = document.getElementById('lyric-import');
  if (lyricImport) lyricImport.addEventListener('click', () => {
    const m = findTrack(currentId);
    if (!m) { toast('先播放一首歌'); return; }
    openLyricEditor(m);
  });
  const lyricList = document.getElementById('lyric-list');
  if (lyricList) lyricList.addEventListener('click', (e) => {
    const row = e.target.closest('.lyric-line');
    if (!row) return;
    const i = Number(row.getAttribute('data-li'));
    if (!lyricState.lines[i]) return;
    // 2026-10-30：多选——点一下加选，再点取消；不动其他已选中的句子
    const arr = lyricState.selSet || (lyricState.selSet = []);
    const at = arr.indexOf(i);
    if (at >= 0) arr.splice(at, 1); else arr.push(i);
    lyricPaintSel();
  });
  const lyricScroll = document.getElementById('lyric-scroll');
  if (lyricScroll) lyricScroll.addEventListener('scroll', () => {
    if (Date.now() < lyricAutoScrollAt) return; // 自动跟随的滚动不算用户手动翻动
    lyricUserScrollAt = Date.now();
  }, { passive: true });
  const lyricRetry = document.getElementById('lyric-retry');
  if (lyricRetry) lyricRetry.addEventListener('click', () => {
    const m = findTrack(currentId);
    if (!m) return;
    lyricState.loading = true;
    lyricState.empty = false;
    lyricState.transient = false;
    renderLyricPage();
    ensureLyric(m, true, () => {
      if (currentId !== m.id) return;
      renderWidgetLyric();
      if (lyricPageVisible()) renderLyricPage();
    });
  });
  const lyricManual = document.getElementById('lyric-manual');
  if (lyricManual) lyricManual.addEventListener('click', () => {
    const m = findTrack(currentId);
    if (!m) { toast('先播放一首歌'); return; }
    openLyricEditor(m);
  });
  const lyricSendChat = document.getElementById('lyric-send-chat');
  if (lyricSendChat) lyricSendChat.addEventListener('click', sendLyricToChat);
  const lyricSendFeed = document.getElementById('lyric-send-feed');
  if (lyricSendFeed) lyricSendFeed.addEventListener('click', sendLyricToFeed);
  const lyricSendCancel = document.getElementById('lyric-send-cancel');
  if (lyricSendCancel) lyricSendCancel.addEventListener('click', clearLyricSelection);
  // 播放器控制
  const playBtn = document.getElementById('sm-play');
  if (playBtn) playBtn.addEventListener('click', () => toggle());
  const modeBtn = document.getElementById('sm-mode');
  if (modeBtn) modeBtn.addEventListener('click', cycleMode);
  const fModeBtn = document.getElementById('sm-f-mode');
  if (fModeBtn) fModeBtn.addEventListener('click', cycleMode);
  const prevBtn = document.getElementById('sm-prev');
  if (prevBtn) prevBtn.addEventListener('click', () => prev());
  const nextBtn = document.getElementById('sm-next');
  if (nextBtn) nextBtn.addEventListener('click', () => next());
  const queueBtn = document.getElementById('sm-queue');
  if (queueBtn) queueBtn.addEventListener('click', openQueuePanel);
  // 悬浮小框控制
  const fPlay = document.getElementById('sm-f-play');
  if (fPlay) fPlay.addEventListener('click', () => toggle());
  const fPrev = document.getElementById('sm-f-prev');
  if (fPrev) fPrev.addEventListener('click', () => prev());
  const fNext = document.getElementById('sm-f-next');
  if (fNext) fNext.addEventListener('click', () => next());
  const fQueue = document.getElementById('sm-f-queue');
  if (fQueue) fQueue.addEventListener('click', openQueuePanel);
  // 悬浮小框 收起/展开（新版多行 ⇄ 最初版最小单行）
  const fCollapse = document.getElementById('sm-f-collapse');
  if (fCollapse) fCollapse.addEventListener('click', toggleFloatMin);
  const fMiniExpand = document.getElementById('sm-f-mini-expand');
  if (fMiniExpand) fMiniExpand.addEventListener('click', toggleFloatMin);
  const fMiniPlay = document.getElementById('sm-f-mini-play');
  if (fMiniPlay) fMiniPlay.addEventListener('click', () => toggle());
  const fToggle = document.getElementById('music-float-en');
  if (fToggle) {
    fToggle.addEventListener('change', () => {
      settings.floatEn = fToggle.checked;
      floatClosed = false;
      floatHideByWidget = false; // 用户显式操作悬浮小窗开关 → 清除小组件抑制
      saveSettings();
      renderFloat();
    });
  }

  // ================= 初始化 =================
  // v3.9.x：loadAll 必须在 IndexedDB 回填完成后执行——music-library 可能是大键
  //（导入大量网易云歌单后 JSON >200KB）只进 IDB 不进 localStorage；若 loadAll 先于
  // idbRestore 执行，读到空会触发种子自愈并 saveLibrary 覆盖 IDB，导入的歌单刷新
  // 后永久丢失。故推迟到数据就绪（__mochiDataReady / mochi-restore-done）后再加载。
  function bootMusic() {
    loadAll();
    // 迁移：默认歌单里旧版占位名（网易云音乐-xxxx）→ 已知歌名/封面，其余异步识别；
    // 删除默认歌单第四首（28815250），第三首（2064961530）保留并异步识别歌名
    {
      const known = { 2613048732: { name: 'Moonlit Dream', artist: 'DLSS · shell（月光梦）', cover: 'https://p2.music.126.net/cXuoNwFzgFoQF7bGvC2mIQ==/109951169832660411.jpg' }, 27538343: { name: 'Baby', artist: 'EXO-K', cover: '' } };
      let changed = false;
      const before = library.length;
      library = library.filter(m => !(m.playlistId === 'spl_default' && (m.neteaseId === '28815250' || m.neteaseId === '2064961530')));
      if (library.length !== before) changed = true;
      library.forEach(m => {
        if (m.playlistId === 'spl_default' && m.neteaseId) {
          const k = known[m.neteaseId];
          if (k && (!m.name || m.name.indexOf('网易云音乐-') === 0)) {
            m.name = k.name; m.artist = k.artist; changed = true;
          }
          if (k && k.cover && !m.cover) { m.cover = k.cover; changed = true; }
        }
      });
      if (changed) saveLibrary();
      // 仍为占位名的默认歌单歌曲：异步识别
      library.forEach(m => {
        if (m.playlistId === 'spl_default' && m.neteaseId && m.name && m.name.indexOf('网易云音乐-') === 0) {
          fetchNeteaseInfo(String(m.neteaseId), (info) => {
            const mm = findTrack(m.id);
            if (mm && info && info.name) {
              mm.name = info.name;
              if (info.artist) mm.artist = info.artist;
              if (info.duration && !mm.duration) mm.duration = info.duration;
              saveLibrary();
              renderPage();
            }
          });
        }
      });
    }
    renderPage();
    // v3.9.x：对缺时长的网易云歌补探测——已导入的旧歌单 duration=0 已存库，
    // 仅修 referrerPolicy 不重新导入不会补；启动时后台探测，修后能成功并刷新 UI
    probeAllMissingDurations();
  }
  setupFloatDrag();
  bindWidget();
  if (window.__mochiDataReady) {
    bootMusic();
  } else {
    document.addEventListener('mochi-restore-done', function h() {
      document.removeEventListener('mochi-restore-done', h);
      bootMusic();
    });
  }

  // v3.9.x：音乐数据全局共享 default 桌面，切联系人无需 loadAll（数据不变）。
  // 播放跨桌面延续（v3.25.x：不再因切桌面停歌——旧逻辑按桌面隔离音乐，库合并后停歌已无必要）；
  // 仅重置 TA 互动状态（旧桌面的互动不带到新桌面）
  document.addEventListener('contact-switched', function () {
    try {
      // 多桌面：TA 互动状态是模块级，残留会让新桌面误以为 TA 在一起听/冷却中/有待确认请求
      taActive = false;
      cooldownAt = 0;
      reqData = null;
      myInvitePending = false; // 我方那条「在飞」闸同属互动状态：旧桌面的在飞不许把新桌口的邀请挡掉
      libFilter = 'all';
      libRenderShown = LIB_RENDER_LIMIT; // 切联系人时重置窗口化渲染计数
      // v3.14.x：取消待判定的联系人收藏（旧桌面的歌不带到新桌面）
      clearTaFavTimer();
      try { renderFloat(); } catch (e) {}
      try { syncTaFavTab(); renderTaFavList(); } catch (e) {}
    } catch (e) {}
  });
})();
