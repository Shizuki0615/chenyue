(function () { try {
(function () {
const MUSIC_PREFIX = 'xy-home-v2:default';
const store = window.storeFor('default');
function toast(msg) {
let t = document.getElementById('cc-toast');
if (!t) { t = document.createElement('div'); t.id = 'cc-toast'; document.body.appendChild(t); }
t.textContent = msg;
t.className = 'cc-toast'; void t.offsetWidth; t.className = 'cc-toast show';
t.style.opacity = '';
clearTimeout(t._timer);
t._timer = setTimeout(() => { t.className = 'cc-toast'; }, 2000);
}
let library = [];          // {id,name,artist,url,source,duration,playlistId,addedAt}
let playlists = [];        // {id,name,createdAt}
let history = [];          // {id,trackId,trackName,triggerType,ts} —— TA 邀请听歌记录
let myHistory = [];        // {id,trackId,trackName,ts} —— 我的听歌记录（自己点击播放）
let hisSubTab = 'ta';      // 听歌记录二级子 tab：ta（TA 邀请）/ mine（我的）；默认 ta 与原 tab 语义一致
const DEF_SETTINGS = { floatEn: true, reqProb: 5, cooldownMs: 600000, widgetCoverMode: 'song', taNextProb: 15, taRandProb: 10, taModeProb: 5, taFavProb: 20, taReserveProb: 6, taPauseProb: 3, taPauseEn: true, taLyricProb: 35, taLyricMin: 1, taLyricMax: 4 };
let settings = Object.assign({}, DEF_SETTINGS);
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
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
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
function fetchLyricFromNetease(m, cb) {
if (!m || !m.neteaseId || !neaBase()) { cb(null, false); return; }
neaFetch('/lyric?id=' + encodeURIComponent(String(m.neteaseId)), function (j, err) {
if (err || !j) { cb(null, true); return; }
const lrc = j && j.lrc && typeof j.lrc.lyric === 'string' ? j.lrc.lyric : '';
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
if (!raw) {
lyricReadCache(m.id, function (v) {
if (!v || typeof v.raw !== 'string' || !v.raw) return;
if (readCeInput('lyric-edit-text')) return; // 用户已经动过输入框
setText(v.raw);
});
}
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
const line = lyricSelIndexes().map(function (i) { return lyricState.lines[i].text; }).join('\n');
if (!m || !line) return;
if (!window.chatAddLyricCard) { toast('聊天还没准备好，稍后再试'); return; }
const cover = m.cover && /^https?:\/\//i.test(m.cover) ? m.cover : '';
const r = window.chatAddLyricCard({ line: line, song: m.name || '', artist: m.artist || '', cover: cover });
if (!r) { toast('发送失败，请重试'); return; }
toast('已发给 ' + partnerName());
clearLyricSelection();
}
function sendLyricToFeed() {
const m = findTrack(currentId);
const line = lyricSelIndexes().map(function (i) { return lyricState.lines[i].text; }).join('\n');
if (!m || !line) return;
if (!window.feedAddPost) { toast('朋友圈还没准备好，稍后再试'); return; }
const song = String(m.name || '');
const artist = String(m.artist || '');
const content = '「' + line + '」' + '——《' + song + '》' + (artist ? ' ' + artist : '');
const imgs = m.cover && /^https?:\/\//i.test(m.cover) ? [m.cover] : [];
const id = window.feedAddPost(content, imgs);
if (!id) { toast('发布失败，请重试'); return; }
toast('已发到朋友圈');
clearLyricSelection();
}
const TA_LYRIC_CREDIT_RE = /^\s*(作词|作曲|编曲|制作人?|出品人?|监制|混音|录音|母带|和声|合声|吉他|贝斯|鼓|键盘|弦乐|词|曲|演唱|原唱|翻唱|人声|配唱|制作统筹|制作助理|企划|发行|录音师|混音师|母带师|OP|SP)\s*[:：]/i;
const TA_LYRIC_CN_ROLE_RE = /(作词|作曲|编曲|制作人|出品人|监制|混音|录音|母带|和声编写|和声|合声|吉他|贝斯|鼓|键盘|弦乐|演唱|原唱|翻唱|人声|配唱|制作统筹|制作助理|企划|发行|录音师|混音师|母带师|词曲)/;
const TA_LYRIC_EN_ROLE_RE = /\b(lyrics?|lyricist|composers?|composed by|arrangements?|arranger|producers?|produced by|executive producer|mixing|mix(?:ed)? by|recording|recorded by|mastering|mastered by|guitars?|bass|drums?|keyboards?|pianos?|strings?|vocals?|chorus|harmony|background vocals?|vocal arrangement|a&r)\b/i;
function taLyricIsCredit(t) {
const s = String(t == null ? '' : t).trim();
if (!s) return true;
if (/^[/／]/.test(s)) return true; // 折行后的续行（「/ 吴庆隆 Goh Kheng Long」）
if (TA_LYRIC_CREDIT_RE.test(s)) return true;
if (TA_LYRIC_CN_ROLE_RE.test(s) && /^[\u4e00-\u9fff]{2,6}[\s\u3000]+[A-Za-z]/.test(s)) return true;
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
function songIcoHtml(m, icon) {
if (m && m.cover) {
return '<span class="sm-song-ico has-cov" style="background-image:url(\'' + esc(m.cover) + '\')"></span>';
}
return '<span class="sm-song-ico"><svg viewBox="0 0 24 24" fill="currentColor">' + (icon || '<path d="M8 5.5v13l11-6.5z"/>') + '</svg></span>';
}
function compressCover(file, cb) {
if (!window.mochiImgIngest) { cb(''); return; }
window.mochiImgIngest(file, { maxSide: 512, quality: 0.82, mime: 'image/jpeg', opaque: true, tag: 'pl-cover' }).then((r) => {
cb(r && r.st === 'ok' && r.data ? r.data : '');
});
}
function saveLibrary() { saveArr('music-library', library); }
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
library.forEach(m => { if (!m.source) m.source = m.url ? 'url' : 'local'; });
if (!playlists.length && !store.get('music-default-done')) {
playlists.push({ id: 'spl_default', name: '默认歌单', createdAt: Date.now() });
store.set('music-default-done', '1');
}
if (!playlists.some(p => p.id === 'spl_default')) {
playlists.unshift({ id: 'spl_default', name: '默认歌单', createdAt: Date.now() });
}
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
{
let httpsUpgraded = false;
library.forEach(m => {
if (!m || m.neteaseId || m.source !== 'url' || !m.url) return;
if (/^http:\/\//i.test(m.url)) { m.url = m.url.replace(/^http:\/\//i, 'https://'); httpsUpgraded = true; }
});
if (httpsUpgraded) saveLibrary();
}
{
const before = library.length;
library = library.filter(m => !(m && m.id && m.id.indexOf('sm_seed_') === 0));
if (library.length !== before) {
saveLibrary();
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
otherCids.forEach(cid => {
let s; try { s = window.storeFor(cid); } catch (e) { return; }
if (!s || typeof s.remove !== 'function') return;
try { s.remove('music-library'); } catch (e) {}
try { s.remove('music-playlists'); } catch (e) {}
try { s.remove('music-history'); } catch (e) {}
try { s.remove('music-my-history'); } catch (e) {}
});
store.set('music-merge-done', '1');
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
const DEMO_NOTES = [
[523,523,587,587,659,659,587,523,523,587,587,659,659,587,659,698,784,784,698,698,659,659,587],
[659,659,698,784,784,698,659,587,523,523,587,659,659,587,587,659,784,784,880,880,784,659,587]
];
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
for (let i = 0; i < bytes.length; i += 8192) {
bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
}
return 'data:audio/wav;base64,' + btoa(bin);
} catch (e) { return ''; }
}
function genDemoAudio(idx) {
return new Promise((resolve) => {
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
const KNOWN_NETEASE = {
'27538343': { name: 'Baby', artist: 'EXO-K' },
'2613048732': { name: 'Moonlit Dream', artist: 'DLSS / shell' }
};
function parseNeteasePageTitle(html) {
if (!html || typeof html !== 'string') return null;
let m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
if (!m) return null;
let title = m[1].trim().replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ');
let duration = 0;
const dm = html.match(/property=["']music:duration["'][^>]*content=["'](\d+)["']/i) || html.match(/content=["'](\d+)["'][^>]*property=["']music:duration["']/i);
if (dm) duration = parseInt(dm[1], 10) || 0;
title = title.replace(/\s*[-－]\s*单曲\s*[-－]\s*网易云音乐\s*$/i, '');
title = title.replace(/\s*[-－]\s*网易云音乐\s*$/i, '');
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
const songPageUrl = 'https://music.163.com/song?id=' + id;
const apis = [
{ url: 'https://api.injahow.cn/meting/?server=netease&type=song&id=' + encodeURIComponent(String(id)), isText: true, parse(t) {
let d; try { d = JSON.parse(t); } catch (e) { return null; }
const s = d && d[0];
return s && s.name ? { name: s.name, artist: s.artist || '', pic: s.pic || '' } : null; } },
{ url: 'https://proxy.cors.sh/' + songPageUrl, isText: true, parse(t) {
return parseNeteasePageTitle(t); } },
{ url: 'https://api.allorigins.win/raw?url=' + encodeURIComponent(songPageUrl), isText: true, parse(t) {
return parseNeteasePageTitle(t); } },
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
if (pic) { resolveCoverDirect(String(pic), cb); return; }
} catch (e) {}
cb(null);
})
.catch(() => { clearTimeout(timer); fetchNeteaseCoverFallback(id, cb); });
}
function fetchNeteaseCoverFallback(id, cb) {
fetchNeteaseInfo(id, function (info) {
cb(info && info.pic ? normNeteaseCoverUrl(info.pic) : null);
});
}
function extractPlaylistId(line) {
if (!line || typeof line !== 'string') return '';
if (/\.mp3/i.test(line)) return '';
const m = line.match(/playlist[\/?#&!\s]*(?:id=)?(\d+)/i);
return m ? m[1] : '';
}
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
let m = String(txt || '').match(/music\.163\.com[^"'<>]*?\/song[^"'<>]*?(?:id=)?(\d{5,})/i);
if (!m) m = String(txt || '').match(/(?:song[\/?#]+id=|song\/)[^"'<>]{0,40}?(\d{5,})/i);
if (m && m[1]) { done(m[1]); }
else if (--pending <= 0) { done(''); }
})
.catch(() => { clearTimeout(timer); if (--pending <= 0) { done(''); } });
});
}
function canonicalMetingPicUrl(pic) {
const s = String(pic || '');
if (!s) return '';
const idm = /[?&]type=pic\b/i.test(s) && s.match(/[?&]id=(\d+)/);
if (idm) return 'https://api.injahow.cn/meting/?server=netease&type=pic&id=' + idm[1];
return s.replace(/^http:\/\//i, 'https://');
}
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
var NETEASE_TRACKS_TRUNC = 10;
function fetchNeteasePlaylist(id, cb) {
const apiUrl = 'https://music.163.com/api/v6/playlist/detail?id=' + encodeURIComponent(String(id)) + '&n=1000&s=8';
const pid = encodeURIComponent(String(id));
const sources = [
{ url: 'https://api.qijieya.cn/meting/?server=netease&type=playlist&id=' + pid, parse: parseMetingPlaylist },
{ url: 'https://api.injahow.cn/meting/?type=playlist&id=' + pid, parse: parseMetingPlaylist },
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
function importNeteasePlaylist(id, done, targetPl) {
fetchNeteasePlaylist(id, function (tracks, totalKnown) {
if (!tracks || !tracks.length) { done({ ok: false }); return; }
let added = 0, skipped = 0, vip = 0;
const now = Date.now();
const addedIds = [];
const plId = targetPl || 'default';
tracks.forEach((t, i) => {
if (t.neteaseId && library.some(m => m.neteaseId === t.neteaseId)) { skipped++; return; }
if (!neaKeepVip() && (t.fee === 1 || t.fee === 4)) { vip++; return; }
const nid = 'sm_pl_' + now + '_' + i + '_' + Math.random().toString(36).substr(2, 4);
library.push({ id: nid, neteaseId: t.neteaseId, name: t.name || '网易云音乐-' + (t.neteaseId || i), artist: t.artist || '', cover: t.cover || '', url: t.url, source: 'url', duration: t.duration || 0, playlistId: plId, addedAt: now });
addedIds.push(nid);
added++;
});
const miss = Math.max(0, (totalKnown || 0) - tracks.length);
done({ ok: true, added: added, skipped: skipped, vip: vip, miss: miss });
if (addedIds.length) enrichImportedDurations(id, addedIds);
});
}
const NEA = {
gStore: window.xyStore ? window.xyStore('xy-home-v2') : null,
keyBase: 'netease-api-base',
keyCookie: 'netease-cookie',
keyUser: 'netease-user',
keyKeepVip: 'netease-keep-vip',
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
function neaKeepVip() { return !!(NEA.gStore && NEA.gStore.get(NEA.keyKeepVip) === '1'); }
function neaSetKeepVip(on) { if (NEA.gStore) NEA.gStore.set(NEA.keyKeepVip, on ? '1' : '0'); }
function neaReady() { return !!(neaBase() && neaCookie()); }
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
let neaV1BlockedUntil = (function () {
try { return Number(window.xyStore('xy-home-v2').get('nea-v1-blocked-until')) || 0; } catch (e) { return 0; }
})();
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
if (!err && code === -460 && totalTries < 10) {
neaV1BlockedUntil = Date.now() + 6 * 60 * 60 * 1000;
try { window.xyStore('xy-home-v2').set('nea-v1-blocked-until', String(neaV1BlockedUntil)); } catch (e) {}
if (!legacyTried) {
legacyTried = true;
console.log('[VIP-Diag] v1 -460，直接改走旧接口 /song/url 兜底');
attemptLegacy();
return;
}
}
const transient = !err && (!url && !trial && !code);
if (transient && lvTry < 2 && totalTries < 9) {
lvTry++;
console.log('[VIP-Diag] 网易风控/空响应，同档重试第 ' + lvTry + ' 次（' + lv + '）');
setTimeout(attempt, 400 + Math.floor(Math.random() * 500));
return;
}
lvTry = 0;
if (!err && lvIndex + 1 < LEVELS.length && totalTries < 9) {
lvIndex++;
setTimeout(attempt, 200);
return;
}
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
try { window.__neaSongUrl = function (id, cb) { neaFetchSongUrl(id, cb); }; } catch (e) {}
function neaUrlCacheSet(m, url) {
try { if (m && url) { m._neaUrl = url; m._neaUrlAt = Date.now(); } } catch (e) {}
}
function neaUrlCacheGet(m) {
try {
if (m && m._neaUrl && Date.now() - (m._neaUrlAt || 0) < 10 * 60 * 1000) return m._neaUrl;
} catch (e) {}
return '';
}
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
function neaNormBase(s) {
let b = String(s || '').trim();
if (!b) return '';
if (!/^https?:\/\//i.test(b)) b = 'https://' + b;
return b.replace(/\/+$/, '');
}
function neaFetch(path, cb, timeoutMs) {
const base = neaBase();
if (!base) { cb && cb(null, '未配置后端地址'); return; }
const lim = Number(timeoutMs) > 0 ? Number(timeoutMs) : 15000;
const sep = path.indexOf('?') >= 0 ? '&' : '?';
const cookie = encodeURIComponent(neaCookie());
const rip = neaRealIp();
const url = base + path + sep + 'cookie=' + cookie + (rip ? '&realIP=' + encodeURIComponent(rip) : '');
neaEnsureRealIp(); // 首次没有就后台拉一次，后续请求自动带上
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
function neaArtistText(s) {
const v = s.ar !== undefined ? s.ar : (s.artists !== undefined ? s.artists : s.artist);
if (Array.isArray(v)) return v.map(a => (a && (a.name || a.nickname)) || '').filter(Boolean).join('/');
return typeof v === 'string' ? v : '';
}
function neaCoverText(s) {
return String((s.al && s.al.picUrl) || (s.album && s.album.picUrl) || s.picUrl || '').replace(/^http:\/\//i, 'https://');
}
function neaDurationSec(s) {
const ms = Number(s.dt || s.duration || 0);
return ms > 0 ? Math.round(ms / 1000) : 0;
}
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
function neaLoadPlaylistTracks(plId, cb) {
neaFetch('/playlist/track/all?id=' + encodeURIComponent(String(plId)) + '&limit=1000&offset=0', (j, err) => {
if (err || !j || !Array.isArray(j.songs)) { cb && cb(null, err || '接口未返回歌曲'); return; }
cb && cb(neaTracksFromSongs(j.songs), null);
});
}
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
function neaLoadUserPlaylists(uid, cb) {
neaFetch('/user/playlist?uid=' + encodeURIComponent(String(uid)) + '&limit=1000&offset=0', (j, err) => {
if (err || !j || !Array.isArray(j.playlist)) { cb && cb(null, err || '接口未返回歌单'); return; }
cb && cb(j.playlist, null);
});
}
let roamActive = false;
let fmRefilling = false;
const FM_TARGET = 10;
const FM_REFILL_AT = 5;
const FM_MAX_ROUNDS = 6;
function neaLoadFmTracks(cb) {
const bust = Date.now() + '_' + Math.random().toString(36).slice(2, 8);
neaFetch('/personal_fm?timestamp=' + bust, (j, err) => {
if (err || !j || !Array.isArray(j.data)) { cb && cb(null, err || '接口未返回推荐歌曲'); return; }
cb && cb(neaTracksFromSongs(j.data), null);
});
}
function pruneFmTracks(keepIds) {
const keep = {};
(keepIds || []).forEach(id => { if (id) keep[id] = true; });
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
if (removed.length) {
removed.forEach(id => {
try { if (window.idbDelete) window.idbDelete(lyricKey(id)); } catch (e) {}
delete lyricStore[id];
});
}
if (library.length !== before) saveLibrary();
}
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
cleanPlayQueue();
const need = FM_TARGET - playQueue.length;
if (need <= 0) return;
fmRefilling = true;
loadFmTracksUntil(need, (ids, err) => {
fmRefilling = false;
if (!ids || !ids.length) return;
ids.forEach(id => { if (id !== currentId && playQueue.indexOf(id) < 0) playQueue.push(id); });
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
function neaFetchUserProfile(cb) {
neaFetch('/login/status', (j, err) => {
if (err || !j || !j.data) { cb && cb(null, err || '未取到登录状态'); return; }
const p = j.data.profile || j.data.account || null;
if (!p) { cb && cb(null, '未登录'); return; }
cb && cb({ uid: p.userId || p.id, nickname: p.nickname || '', avatarUrl: (p.avatarUrl || '').replace(/^http:\/\//i, 'https://') }, null);
});
}
function neaCheckLogin(cb) {
if (!neaCookie()) { neaSetUser(null); cb && cb(false); return; }
neaFetchUserProfile((u, err) => {
if (err || !u) { neaSetCookie(''); neaSetUser(null); cb && cb(false); return; }
neaSetUser(u); cb && cb(true);
});
}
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
let neaPanelApi = null;   // 当前 qr 登录控制器
let neaLoadedPls = null;  // 已加载的用户歌单缓存
function openNeteaseAccount() {
if (!window.openTCPanel) return;
if (neaPanelApi) { try { neaPanelApi.stop(); } catch (e) {} neaPanelApi = null; }
neaLoadedPls = null;
let render = (state) => {
const st = state || {};
const base = neaBase();
neaEnsureRealIp(); // #1662：顺手把「我的公网 IP」拉回来（下次请求起作为 realIP 带上）
const user = neaUser();
let body = '';
body += '<div class="sm-form">' +
'<div class="sm-fld"><label>后端地址（NeteaseCloudMusicApi）</label>' +
'<input class="tc-input" id="nea-base" placeholder="https://你的-api.vercel.app" value="' + esc(base) + '">' +
'<div class="sm-fld-hint">需要你自己部署一个 NeteaseCloudMusicApi 后端（开源免费）。<br><a href="https://vercel.com/new/clone?repository-url=https://github.com/Binaryify/NeteaseCloudMusicApi" target="_blank" rel="noopener" style="color:var(--brand,#3b82f6);text-decoration:underline">点此一键部署到 Vercel</a>，部署后把生成的域名（如 https://xxx.vercel.app）填到上面输入框。<br>不填这个无法登录（浏览器直连网易云会被跨域挡住）。</div></div>';
if (!base) {
body += '<div class="sm-fld-hint" style="color:var(--danger-ink,#a32d2d)">请先填后端地址并保存，再登录。</div>';
} else if (!user) {
const qimg = st.qrimg || _curQr;
if (st.phase === 'qr' || st.phase === 'wait' || st.phase === 'scanned') {
if (qimg) {
const tip = st.phase === 'scanned' ? '已扫码，请在手机上确认登录'
: (st.phase === 'wait' ? '请用「网易云音乐」App 扫码' : '正在生成二维码…');
body += '<div style="text-align:center;padding:12px 0"><img src="' + esc(qimg) + '" style="width:200px;height:200px;border-radius:8px" alt="登录二维码"></div>';
body += '<div style="text-align:center;opacity:.8">' + tip + '</div>';
body += '<div style="text-align:center;margin-top:8px"><button class="cc-tool" id="nea-refresh-qr">刷新二维码</button></div>';
} else {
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
body += '<div style="display:flex;align-items:center;gap:10px;padding:8px 0">' +
'<img src="' + esc(user.avatarUrl || '') + '" style="width:40px;height:40px;border-radius:50%" onerror="this.style.display=\'none\'">' +
'<div style="flex:1"><div style="font-weight:600">' + esc(user.nickname || '已登录') + '</div>' +
'<div style="font-size:12px;opacity:.7">已登录网易云账号</div></div>' +
'<button class="cc-tool" id="nea-logout">退出登录</button></div>';
body += '<div id="nea-liked-row" class="sm-fld" style="border-top:1px solid var(--line);padding-top:10px">' +
'<button class="cc-tool" id="nea-import-liked">导入「我喜欢的音乐」</button> ' +
'<span id="nea-liked-status" style="font-size:12px;opacity:.7"></span></div>';
body += '<div class="sm-set-row" style="border-top:1px solid var(--line);padding-top:10px">' +
'<span>保留会员歌曲<div style="font-size:12px;opacity:.7;font-weight:400;margin-top:2px">开启后不再自动移除会员/付费歌，播放改走你的后端直链</div></span>' +
'<label class="toggle"><input type="checkbox" id="nea-keep-vip"' + (neaKeepVip() ? ' checked' : '') + '><span class="tk"></span></label></div>';
body += '<div style="border-top:1px solid var(--line);padding-top:10px"><button class="cc-tool" id="nea-diag-vip">🔍 诊断 VIP 播放</button>' +
'<span id="nea-diag-status" style="font-size:12px;opacity:.7;margin-left:8px"></span></div>';
body += '<div class="sm-fld"><label>我的歌单</label><div id="nea-pls" style="max-height:260px;overflow:auto">' + (neaLoadedPls ? '' : '<div style="opacity:.6">加载中…</div>') + '</div></div>';
}
body += '</div>';
body += '<div class="mail-actions"><button class="cc-tool" id="nea-cancel">关闭</button>' +
(!user ? '<button class="cc-tool" id="nea-save-base">保存地址</button>' : '') +
'</div>';
window.openTCPanel('网易云账号', body);
const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
bind('nea-cancel', () => { if (neaPanelApi) { neaPanelApi.stop(); neaPanelApi = null; } document.getElementById('tc-mask').hidden = true; });
const baseEl = document.getElementById('nea-base');
const saveBase = () => {
const v = neaNormBase(baseEl ? baseEl.value : '');
if (!v) { toast('请输入后端地址'); return; }
neaSetBase(v);
toast('后端地址已保存');
neaSetCookie(''); neaSetUser(null);
neaSetKeepVip(false); syncKeepVipTools();
if (neaPanelApi) { neaPanelApi.stop(); neaPanelApi = null; }
render({ phase: 'init' });
};
bind('nea-save-base', saveBase);
if (baseEl) baseEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveBase(); } });
bind('nea-start-login', () => { if (baseEl && neaNormBase(baseEl.value) !== neaBase()) saveBase(); startQr(); });
bind('nea-refresh-qr', () => { startQr(); });
bind('nea-retry', () => { startQr(); });
bind('nea-logout', () => {
neaSetCookie(''); neaSetUser(null); neaLoadedPls = null;
neaSetKeepVip(false); syncKeepVipTools();
if (neaPanelApi) { neaPanelApi.stop(); neaPanelApi = null; }
render({ phase: 'init' });
toast('已退出登录');
});
bind('nea-import-liked', () => { importLiked(); });
bind('nea-diag-vip', () => {
const st = document.getElementById('nea-diag-status');
if (st) st.textContent = '诊断中…';
const _ck = neaCookie();
const _base = neaBase();
const cookieEnc = encodeURIComponent(_ck || '');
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
const curId = lastPlayAttempt && lastPlayAttempt.id;
if (!curId) return { ls, free, vip, vipStd, legacy, cur: null };
return runUrlTest('/song/url/v1?id=' + encodeURIComponent(curId) + '&level=exhigh&cookie=' + cookieEnc + ripEnc)
.then((cv1) => runUrlTest('/song/url?id=' + encodeURIComponent(curId) + '&br=320000&cookie=' + cookieEnc + ripEnc)
.then((cleg) => ({ ls, free, vip, vipStd, legacy, cur: { id: curId, name: (lastPlayAttempt && lastPlayAttempt.name) || '', v1: cv1, legacy: cleg } })));
})
.then(({ ls, free, vip, vipStd, legacy, cur }) => {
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
if (!vipStd.err) {
const d2 = vipStd.j?.data?.[0] || {};
const _tr2 = !!(d2.freeTrialInfo && typeof d2.freeTrialInfo === 'object');
out.push('降级复核（standard）: ' + (d2.url && !_tr2 ? '✅ 完整直链 br=' + (d2.br || 0) : (d2.url ? '⚠️ 仍是试听片段' : '❌ 无直链 code=' + (d2.code ?? '?'))));
}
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
const report = out.join('\n');
if (st) st.textContent = '';
try {
window.openModal('🔍 VIP 播放诊断结果', report, null, { noInput: true, textarea: true, textareaRows: 14, big: true });
} catch(e) {
alert(report);
}
console.log('[VIP-Diag] 诊断报告:\n' + report);
});
});
const kvEl = document.getElementById('nea-keep-vip');
if (kvEl) kvEl.addEventListener('change', () => {
neaSetKeepVip(kvEl.checked);
syncKeepVipTools();
toast(kvEl.checked ? '已保留会员歌曲：播放将走你的后端直链' : '已关闭保留：会员歌曲会被自动清理');
});
if (user && neaLoadedPls === null) loadPlaylistsInto();
};
let _curQr = '';
const startQr = () => {
if (neaPanelApi) { neaPanelApi.stop(); neaPanelApi = null; }
_curQr = '';
render({ phase: 'qr', qrimg: '' });
neaPanelApi = neaQrLogin((st) => {
if (st.phase === 'qr') render({ phase: 'qr', qrimg: st.qrimg });
else if (st.phase === 'wait') render({ phase: 'wait' });
else if (st.phase === 'scanned') render({ phase: 'scanned' });
else if (st.phase === 'ok') { neaPanelApi = null; render({ phase: 'loggedin' }); toast('登录成功'); }
else if (st.phase === 'err' || st.phase === 'expired') { neaPanelApi = null; render({ phase: st.phase, msg: st.msg }); }
});
};
const _origRender = render;
function renderWrap(st) {
if (st && st.qrimg) _curQr = st.qrimg;
_origRender(st);
}
render = renderWrap;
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
function removeBatchVipSongs(tracks) {
if (!tracks || !tracks.length) return;
if (neaKeepVip()) return;
const vipIds = tracks.map(m => m.id);
library = library.filter(x => vipIds.indexOf(x.id) < 0);
if (currentId && vipIds.indexOf(currentId) >= 0) { teardownAudio(); currentId = null; updatePlayerBar(); renderLibrary(); }
saveLibrary();
renderPage();
toast('已自动移除 ' + tracks.length + ' 首 VIP/付费歌曲（网页外链无法播放）');
}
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
function fetchV6Durations(id, cb) {
const apiUrl = 'https://music.163.com/api/v6/playlist/detail?id=' + encodeURIComponent(String(id)) + '&n=1000&s=8';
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
setTimeout(finish, 7000);
}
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
var playable = !!(r.redirected || /^audio\//i.test(ct));
done(playable ? 0 : 1); // 0=免费可播；1=不可播（会员/付费/失效）——响应头即同步记账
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
setTimeout(function () { finish(probed > 0); }, 30000);
}
let vipCleanBusy = false; // #254 逐首探测在大库上可持续数十秒，防连点叠加多轮请求
function syncKeepVipTools() {
const btn = document.getElementById('music-vip-clean');
if (btn) btn.style.display = neaKeepVip() ? 'none' : '';
}
function openVipClean() {
if (vipCleanBusy) { toast('正在探测中，请稍候…'); return; }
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
try { tmp.referrerPolicy = 'no-referrer'; } catch (e) {}
tmp.preload = 'metadata';
tmp.onloadedmetadata = function () { finish(tmp.duration || 0); };
tmp.onerror = function () {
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
libSongsFor(libFilter).slice(0, libRenderShown).forEach(m => { if (m && m.neteaseId && !m.duration) enqueueDurProbe(m); });
}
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
libSongsFor(libFilter).slice(0, libRenderShown).forEach(m => {
if (!m) return;
if (m.neteaseId && !m.cover) enqueueCoverFetch(m);
else if (m.cover && COVER_PROXY_RE.test(m.cover)) enqueueCovMig(m);
});
playlists.forEach(pl => { if (pl && pl.cover && COVER_PROXY_RE.test(pl.cover)) enqueueCovMig(pl); });
}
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
const OTHER_APP_LINK_HINT = '<b>✕ 不支持其他 App 的分享链接：</b>QQ音乐 / 酷狗 / 酷我 / 咪咕 / B站 / YouTube / Spotify / Apple Music 等 App 的「分享」链接，点开是网页、不是音频文件，导进来也放不出声。要用这些歌，得先把音频文件拿到手机里（走「上传音乐」）。<br>';
const PLAYLIST_LINK_REMIND = '<b style="color:var(--danger-ink,#a32d2d)">⚠ 直接导入网易云歌单链接即可</b><br>';
function triggerUpload() {
if (!window.openTCPanel) { localPlId = 'default'; }
window.openTCPanel('添加本地音乐', '' +
'<div class="sm-form">' +
'<div class="sm-fld"><label>上传到播放列表</label><select class="tc-input" id="sm-local-pl">' + targetPlOptions() + '</select></div>' +
'<div class="sm-fld-hint">选择一首或多首本地音频（mp3 / m4a / aac / ogg / wav / flac）存放进上面的歌单；选「新建歌单」可先建一个歌单再上传。<br>整首音乐已经存在手机里（自己转换 / 无版权保护的下载 / 录音等）时用这里；如果歌还在别的 App 里（QQ音乐 / 酷狗 / B站 等），App 的「分享」链接不能直接导入。<br><span style="color:var(--danger-ink,#a32d2d)"><b>⚠ 文件必须是不加密的标准音频：</b>音乐 App 里下载 / 缓存的歌曲文件大多带了加密，即使扩展名是 .mp3 / .flac / .m4a 也放不出声；无损 .m4a（ALAC 编码）部分浏览器也不支持。举例：QQ音乐和网易云里下载的歌曲都是有加密的，不在QQ音乐和网易云音乐本体应用里播放是无法播放的，只能自己转格式破解后才能在别的应用和本地播放。上传后点一下播放试试，放不出来的建议转成 <b>mp3</b>（兼容性最好）再上传。</span></div>' +
'</div>' +
'<div class="mail-actions"><button class="cc-tool" id="sm-local-cancel">取消</button><button class="cc-tool" id="sm-local-ok">选择文件上传</button></div>');
document.getElementById('sm-local-cancel').addEventListener('click', () => { document.getElementById('tc-mask').hidden = true; });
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
let idx = 0;
let probeBad = 0; // #700：导入时浏览器就解不动的文件数（加密格式/编码不支持）
const done = () => {
saveLibrary(); renderPage();
if (probeBad) toast('已上传 ' + list.length + ' 首音乐，其中 ' + probeBad + ' 首本机浏览器可能放不了（加密格式或编码不支持）——放不了的建议转成 mp3 再重新上传');
else toast('已上传 ' + list.length + ' 首音乐（点歌曲右侧 ⋯ 可设置封面）');
};
const readFile = (file, cb, failCb) => {
const r1 = new FileReader();
r1.onload = () => { if (r1.result instanceof ArrayBuffer) cb(r1.result, true); else cb(r1.result, false); };
r1.onerror = () => {
const r2 = new FileReader();
r2.onload = () => cb(r2.result, false);
r2.onerror = failCb;
try { r2.readAsDataURL(file); } catch (e) { failCb(); }
};
try { r1.readAsArrayBuffer(file); } catch (e) { failCb(); }
};
const storePayload = (id, file, buf) => {
const payload = buf instanceof ArrayBuffer ? new Blob([buf], { type: localFileMime(file, buf) }) : buf;
const key = MUSIC_PREFIX + ':music-file:' + id;
const toDataUrl = (cb) => {
const fr = new FileReader();
fr.onload = () => cb(fr.result);
fr.onerror = () => cb(null);
const src = payload instanceof Blob ? payload : new Blob([buf], { type: localFileMime(file, buf) });
try { fr.readAsDataURL(src); } catch (e) { cb(null); }
};
const saveToLocal = (dv) => {
if (!dv) { saveLibrarySoon(); return; }
try {
localStorage.setItem(key, dv);
} catch (e) {
try { toast('存储空间不足，部分音乐可能无法播放'); } catch (e2) {}
}
saveLibrarySoon();
};
const saveStrFallback = (dv) => {
if (!dv) { saveLibrarySoon(); return; }
if (window.idbSet) {
window.idbSet(key, dv).then(ok2 => { if (ok2) saveLibrarySoon(); else saveToLocal(dv); }).catch(() => saveToLocal(dv));
} else {
saveToLocal(dv);
}
};
if (!window.indexedDB || !window.idbSet) {
toDataUrl(saveToLocal);
return;
}
window.idbSet(key, payload).then(ok => {
if (ok) { saveLibrarySoon(); return; }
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
storePayload(id, file, buf);
}, function () { next(); });
};
next();
}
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
function targetPlOptions() {
return '<option value="default">我的音乐库</option>' +
playlists.map(p => '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('') +
'<option value="__new__">＋ 新建歌单…</option>';
}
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
let name = readCeInput('sm-url-name');
const artist = readCeInput('sm-url-artist');
const raw = readCeInput('sm-url-link');
if (!raw) { toast('请输入网易云ID或音乐链接'); return; }
resolveTargetPlaylist((targetPl) => {
const lines = raw.split(/\r?\n+/).map(s => s.trim()).filter(Boolean);
if (!lines.length) { toast('请输入网易云ID或音乐链接'); return; }
const isBatch = lines.length > 1;
const playlistIds = [];
const trackLines = [];
lines.forEach(ln => {
const plId = extractPlaylistId(ln);
if (plId) { if (playlistIds.indexOf(plId) < 0) playlistIds.push(plId); }
else trackLines.push(ln);
});
const addLinkLines = (lins, batchMode) => {
let added = 0;
lins.forEach((ln, li) => {
const neteaseId = extractNeteaseSongId(ln);
let url = ln;
let nm = batchMode ? '' : name;
if (neteaseId) {
url = neteaseMetingUrl(neteaseId);
if (!nm) nm = '网易云音乐-' + neteaseId;
}
if (!neteaseId && /^http:\/\//i.test(url)) url = url.replace(/^http:\/\//i, 'https://');
if (!/^(https?:\/\/|file:\/\/|data:|\/)/i.test(url)) return;
const id = 'sm_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6) + '_' + li;
const item = { id: id, neteaseId: neteaseId || '', name: nm, artist: batchMode ? '' : artist, url: url, source: 'url', duration: 0, playlistId: targetPl || 'default', addedAt: Date.now() };
library.push(item);
added++;
if (neteaseId) {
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
resolveNetShortLink(ln, rid => {
if (!rid) {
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
const rawLines = raw.split(/\r?\n+/).map(s => s.trim()).filter(Boolean);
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
const neteaseId = extractNeteaseSongId(url);
if (neteaseId) {
url = neteaseMetingUrl(neteaseId);
if (!name) name = '网易云音乐-' + neteaseId; // 只填数字时自动补默认名
}
if (!name) {
const fn = (url.match(/\/([^/?#]+?)(?:\.[^/.?#]+)?$/) || [])[1];
name = fn || '链接音乐';
}
if (!/^(https?:\/\/|file:\/\/|data:|\/)/i.test(url)) return;
if (!neteaseId && /^http:\/\//i.test(url)) url = url.replace(/^http:\/\//i, 'https://');
const nid = 'sm_batch_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6) + '_' + ui;
const item = { id: nid, neteaseId: neteaseId || '', name: name, artist: artist, url: url, source: 'url', duration: 0, playlistId: targetPl || 'default', addedAt: Date.now() };
library.push(item);
added++;
if (neteaseId) {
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
function renderPlaylists() {
const el = document.getElementById('music-pl-list');
if (!el) return;
const pls = playlists.slice();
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
window.mochiFilePick({ id: 'mochi-pl-cover-pick', accept: 'image/*', noClick: true, onFiles: covPickOpts.onFiles });
const pickCover = () => { try { window.mochiFilePick(covPickOpts); } catch (e) {} };
const onPickBtn = (btn) => {
if (!btn) return;
if (window.mochiFilePickLabel) window.mochiFilePickLabel(btn, document.getElementById('mochi-pl-cover-pick'));
btn.addEventListener('click', (e) => {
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
let musicBatch = false;
const batchSel = new Set();
let libFilter = 'all';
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
const renderSongs = songs.slice(0, libRenderShown);
listEl.innerHTML = renderSongs.length
? renderSongs.map(m => {
const active = m.id === currentId;
const icon = active && audio && !audio.paused
? '<path d="M7 5.5h3.5v13H7zM13.5 5.5H17v13h-3.5z"/>'
: '<path d="M8 5.5v13l11-6.5z"/>';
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
function renderLibFilter() {
const wrap = document.getElementById('music-lib-filter');
if (!wrap) return;
const unclassified = library.filter(m => !m.playlistId || m.playlistId === 'default');
if (libFilter === 'default' && !unclassified.length) libFilter = 'all';
if (libFilter !== 'all' && libFilter !== 'default' && !playlists.some(p => p.id === libFilter)) libFilter = 'all';
wrap.hidden = !library.length;
const chip = (key, name, count) =>
'<button class="mlf-chip' + (libFilter === key ? ' sel' : '') + '" data-mlf="' + key + '">' +
'<span class="mlf-name">' + name + '</span><span class="mlf-cnt">' + count + '</span></button>';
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
const pb = document.getElementById('sm-player-bar');
if (pb) pb.hidden = true;
updateBatchCount();
}
function exitBatch() {
musicBatch = false;
batchSel.clear();
const bar = document.getElementById('music-batch-bar');
if (bar) bar.hidden = true;
const pb = document.getElementById('sm-player-bar');
if (pb) pb.hidden = !(currentId && audio);
renderLibrary();
}
function updateBatchCount() {
const el = document.getElementById('music-batch-count');
if (el) el.textContent = '已选 ' + batchSel.size + ' 首';
}
function renderHistoryItem(x) {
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
let curObjectUrl = null;
function revokeObjectUrl() {
if (curObjectUrl) { try { URL.revokeObjectURL(curObjectUrl); } catch (e) {} curObjectUrl = null; }
}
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
function blobToDataUrl(blob) {
return new Promise((resolve) => {
const fr = new FileReader();
fr.onload = () => resolve(fr.result || '');
fr.onerror = () => resolve('');
try { fr.readAsDataURL(blob); } catch (e) { resolve(''); }
});
}
function playLocal(m, v) {
if (currentId !== m.id) return;
if (!(v instanceof Blob) && !validAudioSrc(v)) {
toast('播放失败：音频数据无效'); wantPlay = false; clearBgResume(); currentId = null; updatePlayerBar(); renderLibrary();
return;
}
let failoverUsed = false; // 防止 blob:↔dataURL 之间无限切换
let lastErrCode = 0;
const failMsg = () => lastErrCode === 4
? '放不了这个文件：编码不被本机浏览器支持（常见于加密格式或无损 m4a）——建议转成 mp3 再重新上传'
: '播放失败：浏览器无法加载音频';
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
const dataUrlP = (v instanceof Blob) ? blobToDataUrl(v) : Promise.resolve(v);
dataUrlP.then(dataUrl => {
if (currentId !== m.id) return;
if (!dataUrl) { toast('播放失败：浏览器无法加载音频'); currentId = null; updatePlayerBar(); renderLibrary(); return; }
startWithSrc(dataUrl, false);
});
} else {
const blobP = (v instanceof Blob) ? Promise.resolve(v) : dataUrlToBlob(v);
blobP.then(blob => {
if (currentId !== m.id) return;
try { startWithSrc(URL.createObjectURL(blob), true); } catch (e) { toast('播放失败：浏览器无法加载音频'); }
}).catch(() => { toast('播放失败：浏览器无法加载音频'); currentId = null; updatePlayerBar(); renderLibrary(); });
}
}, 4000);
if (audio) audio.addEventListener('play', () => { if (wd) { clearTimeout(wd); wd = null; } }, { once: true });
}
if (v instanceof Blob) {
try { startWithSrc(URL.createObjectURL(v), true); } catch (e) { toast('播放失败：浏览器无法加载音频'); }
} else {
startWithSrc(v, false);
}
}
let liveAudioEls = [];
function killAudioEl(a) {
try { a.onended = null; a.onerror = null; a.onloadedmetadata = null; a.onplay = null; a.onpause = null; a.pause(); a.removeAttribute('src'); a.load(); } catch (e) {}
try { if (a.parentNode) a.parentNode.removeChild(a); } catch (e) {}
}
function createAudio() {
liveAudioEls.forEach(killAudioEl);
liveAudioEls = [];
const a = new Audio();
try { a.style.display = 'none'; document.body.appendChild(a); } catch (e) {}
liveAudioEls.push(a);
try { window.__mochiMusic = { el: a, want: function () { return !!wantPlay; } }; } catch (e) {}
return a;
}
function validAudioSrc(v) {
return typeof v === 'string' &&
(/^https?:\/\//i.test(v) || /^blob:/i.test(v) || /^data:/i.test(v));
}
function plausibleLocalValue(v) {
if (v instanceof Blob) return true;
if (typeof v === 'string') return v.length >= 10;
return false;
}
function purgeLocalFile(m) {
try { if (localBlobCache) delete localBlobCache[m.id]; } catch (e) {}
try { store.remove('music-file:' + m.id); } catch (e) {} // 内存缓存+LS+IDB(default 前缀)
try { localStorage.removeItem('xy-home-v2:music-file:' + m.id); } catch (e) {} // 旧 uid 前缀
try { if (window.idbDelete) window.idbDelete('xy-home-v2:music-file:' + m.id); } catch (e) {}
}
function teardownAudio() {
if (audio) { killAudioEl(audio); audio = null; }
if (!wantPlay) { try { ensureMusicKeepAlive(false); } catch (e) {} }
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
clearTaFavTimer();
cancelTaPause();
if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
setTimeout(function () {
if (!audio && !currentId) {
try { if (navigator.mediaSession) navigator.mediaSession.playbackState = 'none'; } catch (e) {}
try { document.dispatchEvent(new Event('music-media-release')); } catch (e) {}
}
}, 0);
}
function seedIdxOf(m) {
const seedId = m ? String(m.neteaseId || '') : '';
if (seedId === '2613048732') return 0;
if (seedId === '27538343') return 1;
return -1;
}
let demoFallbackBusy = false; // 防止外链失败 → demo 失败 → 再走 demo 的递归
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
function startPlayback(m) {
if (!audio) return;
const el = audio; // #795：本条链路的所有异步回调只认这个元素（切歌后旧元素的拒绝回调不得动新歌）
el.preload = 'auto';
setupHandlers(m);
if (callHoldPending) { try { syncPlayIcons(false); } catch (e) {} return; }
wantPlay = true; // v3.10.x：用户点播/切歌＝意图播放（外部打断时自动续播的依据）
try { ensureMusicKeepAlive(true); } catch (e) {}
taLyricMaybeSchedule(m); // 歌词若已就绪，在这里起「他挑句」计时；未就绪由长歌词回调补
const p = el.play();
if (p && p.catch) {
p.catch((err) => {
if (!audio || el !== audio) return;
if (err && err.name !== 'NotAllowedError') {
if (httpsRetrying || demoFallbackBusy) return;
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
scheduleTaFavCheck(m);
scheduleTaPauseIfLucky();
updateMediaSession(true);
}
let autoResumeArmed = false;
function armAutoResume() {
if (autoResumeArmed) return;
autoResumeArmed = true;
const retry = function () {
disarmAutoResume();
if (!currentId) return;
if (httpsRetrying || demoFallbackBusy) return;
const m = findTrack(currentId);
if (!m) return;
if (m.source === 'local' || (!m.url && m.source !== 'url')) {
try { playTrack(currentId); } catch (e) {}
return;
}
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
let wantPlay = false;
let bgBrokeAudio = false;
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
function keepBgResumeAlive() {
if (!wantPlay || callHoldPending) return;
scheduleBgResume();
}
function scheduleBgResume() {
clearBgResume();
[300, 1500, 5000, 12000].forEach(function (d) {
bgResumeTimers.push(setTimeout(function () { tryResumePlayback(); }, d));
});
bgResumeTimers.push(setTimeout(keepBgResumeAlive,12000));
}
function tryResumePlayback() {
if (!wantPlay || callHoldPending) return;
if (bgResumeFails >= 6) {
if (Date.now() - bgResumeFailAt < 60000) return;
bgResumeFails = 0;
}
if (taPauseActive) return;
if (httpsRetrying || demoFallbackBusy) return;
const m = findTrack(currentId);
if (!m) { wantPlay = false; return; }
if (!audio || audio.ended) {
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
function resumeOnForeground() {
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
setInterval(function () {
try { if (document.hidden) tryResumePlayback(); } catch (e) {}
}, 10000);
let lastGestureAt = 0;
['pointerdown', 'touchend', 'keydown', 'mousedown'].forEach(function (ev) {
document.addEventListener(ev, function () { lastGestureAt = Date.now(); }, { capture: true, passive: true });
});
function recentUserGesture() { return Date.now() - lastGestureAt < 4000; }
function handlePlayReject(err) {
playRejected = true;
if (httpsRetrying || demoFallbackBusy) return;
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
let stallTimer = null;
let playRejected = false;
function mediaStillLoading(a) {
if (!a) return false;
try {
return a.readyState > 0 || (a.buffered && a.buffered.length > 0) || a.networkState === 2;
} catch (e) { return false; }
}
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
try {
if (mediaStillLoading(audio)) {
syncPlayIcons(true); // 补一次刷新：让守卫与界面每次都回到同一口径
armStallGuard(m);
return;
}
} catch (e) {}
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
function neteaseMetingUrl(id) {
return 'https://api.injahow.cn/meting/?type=url&id=' + encodeURIComponent(String(id));
}
function resolveNeteaseDirectUrl(m, cb) {
try {
let controller;
try { controller = new AbortController(); } catch (e) { controller = null; }
const timer = setTimeout(() => { try { controller && controller.abort(); } catch (e) {} }, 8000);
fetch(neteaseMetingUrl(m.neteaseId), controller ? { signal: controller.signal } : undefined)
.then(function (r) {
clearTimeout(timer);
var ct = '';
try { ct = (r.headers && r.headers.get('content-type')) || ''; } catch (e) {}
var ok = !!(r.redirected || /^audio\//i.test(ct));
var finalUrl = ok ? ((r.url || '').replace(/^http:/i, 'https:')) : null;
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
function neteaseOuterUrl(id) {
return 'https://music.163.com/song/media/outer/url?id=' + encodeURIComponent(String(id));
}
function retryWithHttpsUrl(m) {
if (httpsRetrying || !m || !m.neteaseId || m._httpsRetried) return false;
m._httpsRetried = true;
httpsRetrying = true;
toast('正在获取完整版直链…');
try {
if (audio) { audio.onerror = null; audio.onended = null; audio.onloadedmetadata = null; }
} catch (e) {}
teardownAudio();
const playResolved = function (directUrl) {
httpsRetrying = false;
if (currentId !== m.id) { demoFallbackOrError(m); return; }
if (!wantPlay || callHoldPending) { teardownAudio(); try { syncPlayIcons(false); } catch (e) {} return; }
audio = createAudio();
try { audio.referrerPolicy = 'no-referrer'; } catch (e) {}
if (directUrl) {
audio.src = directUrl;
} else {
audio.src = neteaseOuterUrl(m.neteaseId);
}
startPlayback(m);
};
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
httpsRetrying = false;
skipTrialTrack(m, res);
} else {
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
function offerRemoveDamagedSong(m) {
if (!m) return;
if (document.hidden) { bgBrokeAudio = true; return; } // v3.26.x：后台冻结/断流误触发 onerror，不弹「移出」窗不计数；v3.29.x：标记后台断流，切回前台重建
wantPlay = false; clearBgResume(); // v3.10.x：真失败＝停止意图，不再自动续播
try { if (audio) audio.pause(); } catch (e) {}
try { syncPlayIcons(false); } catch (e) {}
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
let trialSkipStreak = 0;
let trialToastAt = 0;
function skipTrialTrack(m, res) {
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
let endedHandled = false;
function handleEnded() {
if (endedHandled) return;
endedHandled = true;
revokeObjectUrl();
if (playQueue.length) {
const firstQ = findTrack(playQueue[0]);
if (!roamActive || (firstQ && firstQ.playlistId !== 'fm')) { next(); return; }
}
let handled = false;
try { handled = maybeTAAutoAction(); } catch(e) {}
if (handled) return;
if (mode === 'single' && currentId) { playTrack(currentId); return; }
next();
}
function checkAutoEnd() {
if (!audio || endedHandled || audio.paused) return;
if (audio.ended) { handleEnded(); return; }
const d = audio.duration;
if (!d || !isFinite(d)) {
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
const el = audio;
el.onended = function () { if (el !== audio) return; handleEnded(); };
el.onerror = function () {
if (el !== audio) return;
if (document.hidden) bgBrokeAudio = true;
if (m && m.neteaseId && !httpsRetrying) {
if (retryWithHttpsUrl(m)) return;
}
if (httpsRetrying) return; // 正在拉直链，等结果
demoFallbackOrError(m);
};
el.onloadedmetadata = function () {
if (el !== audio) return;
const dur = el.duration || 0;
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
el.ontimeupdate = function () { if (el !== audio) return; try { syncMediaPosition(); } catch (e) {} try { lyricTick(); } catch (e2) {} };
el.addEventListener('waiting', function () { if (el !== audio) return; bufferLatchEl = el; syncPlayIcons(!el.paused); });
el.addEventListener('stalled', function () { if (el !== audio) return; bufferLatchEl = el; syncPlayIcons(!el.paused); });
el.addEventListener('playing', function () { if (el !== audio) return; bufferLatchEl = null; syncPlayIcons(true); });
el.addEventListener('canplay', function () { if (el !== audio) return; bufferLatchEl = null; syncPlayIcons(!el.paused); });
el.onplay = function () { if (el !== audio) return; try { ensureMusicKeepAlive(true); } catch (e) {} playRejected = false; bgResumeFails = 0; bufferLatchEl = null; clearStallGuard(); disarmAutoResume(); clearBgResume(); bgBrokeAudio = false; wantPlay = true; syncPlayIcons(true); if (m) failMap[m.id] = 0; try { if (navigator.mediaSession) navigator.mediaSession.playbackState = 'playing'; } catch (e) {} try { window.__musicPlaying = true; } catch (e) {} // #700：真播出来＝导入时的「放不了」探测是误报，自愈清除
if (m && m.probeFail) { try { delete m.probeFail; saveLibrary(); renderLibrary(); } catch (e) {} }; // v3.28.x：每次真正出声都重新绑定歌曲媒体条——后台短暂打断被 bg-keep 接管媒体会话（元数据换成「Mochi 后台保活」）后，恢复播放时若不重设歌曲元数据，通知栏媒体条会停在保活条或直接消失
try { updateMediaSession(true); } catch (e) {} };
el.onpause = function () { if (el !== audio) return; syncPlayIcons(false); try { if (navigator.mediaSession) navigator.mediaSession.playbackState = (wantPlay && !callHoldPending) ? 'playing' : 'paused'; } catch (e) {} try { window.__musicPlaying = false; } catch (e) {} // v3.28.x：外部打断（还想播）保持 playbackState='playing'，避免 Chrome 把页面当闲置标签冻结、通知栏媒体条消失；仅用户主动暂停才标 'paused'。v3.10.x：非用户暂停（后台省电/音频焦点抢占/系统打断）→ 定时补播反击
if (wantPlay && !callHoldPending && !taPauseActive) scheduleBgResume(); };
}
function playTrack(id, fromWidget) {
const m = findTrack(id);
if (!m) return;
lastPlayAttempt = { id: m.neteaseId || '', name: m.name || '' };
markFloatSource(fromWidget);
if (roamActive && m.playlistId !== 'fm') stopRoamMode();
cancelTaPause();
if (m) m._httpsRetried = false;
currentId = id;
prefetchForTrackId = ''; // #1679：新歌起播，允许预取它的下一首
taLyricBegin(id); // 显式点播/重播同一首也重新起一轮「他挑句」判定
if (m && m.cover) { if (COVER_PROXY_RE.test(m.cover)) enqueueCovMig(m); }
else ensureSongCover(m);
teardownAudio();
if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
updatePlayerBar();
if (m.source === 'local' || (!m.url && m.source !== 'url')) {
const key = MUSIC_PREFIX + ':music-file:' + m.id;
const markFileLost = () => { try { if (!m.fileLost) { m.fileLost = 1; saveLibrary(); } } catch (e) {} };
const loadLocal = (v) => {
if (currentId !== m.id) return;
if (plausibleLocalValue(v)) {
if (m.fileLost) { m.fileLost = 0; try { saveLibrary(); } catch (e) {} }
playLocal(m, v);
return;
}
if (v !== undefined && v !== null && v !== '') purgeLocalFile(m);
const idx = seedIdxOf(m);
if (idx >= 0) {
playDemoFor(m, idx);
return;
}
markFileLost();
toast('音乐文件加载失败，可能已被清理'); wantPlay = false; clearBgResume(); currentId = null; updatePlayerBar(); renderLibrary();
};
{
const cached = localBlobCache[m.id];
if (cached) { loadLocal(cached); return; }
const lsSync = store.get('music-file:' + m.id);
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
cur._netShortDirty = false;
toast('分享链接解析失败（解析服务受限）：可用浏览器打开这条链接，把地址栏里 music.163.com/song?id=数字 的完整链接或数字粘贴导入');
});
return;
}
audio = createAudio();
if (!validAudioSrc(m.url)) {
offerRemoveDamagedSong(m);
return;
}
try { audio.referrerPolicy = 'no-referrer'; } catch (e) {}
if (neaReady() && m.neteaseId) {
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
cancelTaPause();
const p = el.play();
if (p && p.catch) p.catch((err) => {
if (!audio || el !== audio) return; // v3.28.x：判空防 null.play()；#795 收紧成「还是不是我这个元素」
if (err && err.name !== 'NotAllowedError') {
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
let callHoldPlaying = false;
let callHoldFloatShown = false;
let callHoldPending = false;
window.musicHoldForCall = function (hold) {
try {
const el = document.getElementById('sm-float');
if (hold) {
callHoldPlaying = !!(audio && !audio.paused);
callHoldFloatShown = !!(el && !el.hidden);
callHoldPending = !audio && !!currentId;
cancelTaPause();
if (audio && !audio.paused) { wantPlay = false; clearBgResume(); audio.pause(); } // v3.10.x：来电 hold＝清除意图，通话期间不自动续播
if (el) el.hidden = true;
} else {
if (audio && currentId && (callHoldPlaying || callHoldPending)) {
const p = audio.play();
if (p && p.catch) p.catch(() => {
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
if (callHoldFloatShown || (audio && currentId)) {
updatePlayerBar();
}
callHoldFloatShown = false;
}
} catch (e) {}
};
function playableList() {
const m = findTrack(currentId);
const pid = m ? m.playlistId : 'default';
let list = library.filter(x => x.playlistId === pid);
if (!list.length) list = library.slice();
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
function addToQueue(id) {
const m = findTrack(id);
if (!m) return;
if (playQueue.indexOf(id) >= 0) { toast('这首歌已在播放队列'); return; }
if (currentId === id) { toast('这就是正在播放的歌'); return; }
playQueue.push(id);
renderQueueBadge();
}
function renderQueueBadge() {}
function cleanPlayQueue() {
const before = playQueue.length;
playQueue = playQueue.filter(function (id) { return findTrack(id); });
return playQueue.length !== before;
}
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
if (cleanPlayQueue()) { try { renderLibFilter(); } catch (e) {} }
const rowFor = (m, extra, withRm) => '<div class="sm-song' + (extra || '') + '" data-qid="' + m.id + '">' + songIcoHtml(m) +
'<div class="sm-song-info"><div class="sm-song-name">' + esc(m.name || '未知歌曲') + '</div>' +
'<div class="sm-song-sub">' + esc(m.artist || '未知歌手') + '</div></div>' +
(withRm ? '<button class="sm-song-more" data-qrm="' + m.id + '" title="移出队列"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/></svg></button>' : '') + '</div>';
let html = '';
html += '<div class="sm-req-hint" style="padding:2px 0;font-weight:700">待播队列</div>';
if (playQueue.length) {
html += playQueue.map(id => { const m = findTrack(id); return m ? rowFor(m, '', true) : ''; }).join('');
} else {
html += '<div class="sm-req-hint" style="padding:4px 0 2px">还没有排队的歌——在歌曲上点「⋯」选「下一首播放」即可加入</div>';
}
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
while (playQueue.length) {
const qid = playQueue.shift();
if (findTrack(qid)) {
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
const buffering = playing && musicBuffering();
const playPath = playing
? '<path d="M7 5.5h3.5v13H7zM13.5 5.5H17v13h-3.5z"/>'
: '<path d="M8 5.5v13l11-6.5z"/>';
['sm-play-ico', 'sm-f-play-ico', 'sm-f-mini-play-ico'].forEach(id => {
const el = document.getElementById(id);
if (el) el.innerHTML = playPath;
});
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
const wSong = document.getElementById('mw-song');
const wArtist = document.getElementById('mw-artist');
if (wSong) wSong.textContent = m.name || '未知歌曲';
if (wArtist) wArtist.textContent = m.artist || '';
setWidgetCover(m);
renderFloat();
}
function setWidgetCover(m) {
const cover = document.getElementById('mw-cover');
if (!cover) return;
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
if (m && m.neteaseId && !m.cover) ensureSongCover(m);
else if (m && m.cover && COVER_PROXY_RE.test(m.cover)) enqueueCovMig(m);
}
function isFloatOn() { return settings.floatEn && !floatClosed && currentId && audio; }
function markFloatSource(fromWidget) {
floatHideByWidget = !!fromWidget;
}
function applyFloatMin() {
const el = document.getElementById('sm-float');
if (el) el.classList.toggle('min', floatMin);
}
function toggleFloatMin() {
floatMin = !floatMin;
applyFloatMin();
syncPlayIcons(audio && !audio.paused);
}
function floatOwnSurfaceShown() {
try {
const musicPage = document.getElementById('page-music');
if (musicPage && !musicPage.hidden) return true;
const phonePage = document.getElementById('page-phone');
if (!phonePage || phonePage.hidden) return false;
const w = document.getElementById('music-widget');
return !!(w && w.offsetParent !== null);
} catch (e) { return false; }
}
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
['page-phone', 'page-music'].forEach(function (id) {
const p = document.getElementById(id);
if (!p || typeof MutationObserver === 'undefined') return;
try {
new MutationObserver(function () { renderFloat(); })
.observe(p, { attributes: true, attributeFilter: ['hidden'] });
} catch (e) {}
});
window.musicFloatGet = function () { return !!settings.floatEn; };
try { window.__musicTest = { play: playTrack, lib: function () { return library; }, audioSrc: function () { return audio ? String(audio.src || '') : ''; }, keepAlive: function () { return musicKeepEl ? { paused: !!musicKeepEl.paused, loop: !!musicKeepEl.loop, vol: musicKeepEl.volume } : null; } }; } catch (e) {}
window.musicFloatSet = function (en) {
settings.floatEn = !!en;
floatClosed = false;
floatHideByWidget = false; // 用户显式操作悬浮小窗开关 → 清除小组件抑制
saveSettings();
syncFloatToggle();
renderFloat();
};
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
function taMusicSys(text, byUser) { try { if (window.chatAddSystem) window.chatAddSystem(text, { silent: true, rateAllow: byUser === true, nightAllow: true }); } catch (e) {} }
function taMusicSay(text) { try { if (window.chatAddIn) window.chatAddIn(text, { silent: true }); } catch (e) {} }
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
try {
const pos = JSON.parse(store.get('music-float-pos') || 'null');
if (pos && pos.left && pos.top) { el.style.left = pos.left; el.style.top = pos.top; }
} catch(e) {}
let _fpClampT = null;
window.addEventListener('resize', function () {
if (_fpClampT) clearTimeout(_fpClampT);
_fpClampT = setTimeout(function () { _fpClampT = null; floatClampSig = ''; clampFloatPos(); }, 300);
});
}
function addRecord(trackId, triggerType) {
const m = findTrack(trackId);
history.push({ id: 'smh_' + Date.now(), trackId: trackId, trackName: m ? (m.name || '未知歌曲') : '未知歌曲', cover: m ? (m.cover || '') : '', triggerType: triggerType, ts: Date.now() });
if (history.length > 500) history = history.slice(-500);
saveHistory();
renderHistory();
}
function addModeRecord(modeLabel) {
history.push({ id: 'smh_' + Date.now(), trackId: '', trackName: '', triggerType: '他把播放模式换成' + modeLabel, mode: true, ts: Date.now() });
if (history.length > 500) history = history.slice(-500);
saveHistory();
renderHistory();
}
function addMyRecord(trackId) {
const m = findTrack(trackId);
myHistory.push({ id: 'smymh_' + Date.now(), trackId: trackId, trackName: m ? (m.name || '未知歌曲') : '未知歌曲', cover: m ? (m.cover || '') : '', ts: Date.now() });
if (myHistory.length > 500) myHistory = myHistory.slice(-500);
saveMyHistory();
if (curTab === 'his' && hisSubTab === 'mine') renderHistory();
}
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
'<div class="sm-fld"><label>歌曲名称</label><input class="tc-input" id="sm-e-name" value="' + String(m.name || '').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '"></div>' +
'<div class="sm-fld"><label>歌手</label><input class="tc-input" id="sm-e-artist" value="' + String(m.artist || '').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '"></div>' +
'<div class="sm-fld"><label>所属歌单</label><select class="tc-input" id="sm-e-pl"><option value="default">我的音乐库</option>' + plOpts + '</select></div>' +
'<div class="sm-fld"><label>歌曲封面</label>' +
'<div class="sm-cov-row">' +
'<div class="sm-cov-prev' + (m.cover ? ' has-cov' : '') + '" id="sm-e-cov-prev"' + (m.cover ? ' style="background-image:url(\'' + esc(m.cover) + '\')"' : '') + ' title="点击上传封面"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/></svg></div>' +
'<div class="sm-cov-actions"><button class="cc-tool sm-cov-btn" id="sm-e-cov-up">上传封面</button><button class="cc-tool sm-cov-btn" id="sm-e-cov-clear"' + (m.cover ? '' : ' hidden') + '>清除封面</button></div>' +
'</div></div>' +
'<div class="mail-actions"><button class="cc-tool" id="sm-e-del">删除</button><button class="cc-tool" id="sm-e-cancel">取消</button><button class="cc-tool" id="sm-e-ok">保存</button></div>');
const covPrev = document.getElementById('sm-e-cov-prev');
const covUp = document.getElementById('sm-e-cov-up');
const covClear = document.getElementById('sm-e-cov-clear');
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
function inviteStaleToast(name) {
reqData = null;
try { toast('已切换联系人，这份听歌邀请已失效，可以让 ' + name + ' 再邀一次'); } catch (e) {}
}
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
if (!noBtn || !yesBtn) return false;
noBtn.addEventListener('click', () => {
document.getElementById('tc-mask').hidden = true;
if ((window.__activeCid || 'default') !== myCid) { inviteStaleToast(name); return; }
reqData = null;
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
try { toast('《' + trackName + '》已不在音乐库里，无法播放'); } catch (e) {}
return;
}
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
let myInvitePending = false; // 在飞一条＝不再收第二条（回应最远 4s 落地，落定了随时能再邀＝不是掐表不许试）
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
window.maybeMusicRequest = function () {
try {
if (document.hidden) { console.log('[music-req] return: page hidden'); return; }
const prob = (typeof settings.reqProb === 'number' ? settings.reqProb : 5);
console.log('[music-req] called', { libLen: library.length, cooldownAt: cooldownAt, cooldownMs: settings.cooldownMs, reqProb: settings.reqProb, prob: prob, now: Date.now() });
if (!library.length) { console.log('[music-req] return: library empty'); return; }
const now = Date.now();
const cooling = now - cooldownAt < settings.cooldownMs;
if (!cooling) {
const prob = (typeof settings.reqProb === 'number' ? settings.reqProb : 5);
const effProb = window.icProb ? window.icProb(prob) : prob;
if (Math.random() * 100 < effProb) {
console.log('[music-req] TRIGGER');
cooldownAt = now;
const candidates = library.slice();
if (!candidates.length) return;
const track = candidates[Math.floor(Math.random() * candidates.length)];
if (!openMusicInvitePanel(track.id, !!currentId)) { console.log('[music-req] panel open failed'); return; }
prewarmLocalAudio(track.id);
}
return; // 「一起去听」已触发，本次调用不再判断「预订下一首」
}
const rProb = probOf(settings.taReserveProb, 6);
if (currentId && !(now - cooldownAt < settings.cooldownMs) && Math.random() * 100 < rProb && library.length) {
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
function maybeTAAutoAction() {
if (!taActive || !currentId) return false;
const endedId = currentId;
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
const DEF_TA_PAUSE_CARDS = ['先暂停一下，听我说句话', '嘘——让音乐停一会儿', '（他按下了暂停键）'];
const DEF_TA_RESUME_CARDS = ['好啦，继续听吧', '又帮你按了播放，接着听', '（他又按下了播放键）'];
let taPauseActive = false;      // TA 暂停进行中（禁止后台补播/手势补播打扰）
let taPauseFiredId = null;      // 本次互动「已真的暂停过」的歌曲 id（#673：用户介入打断时据它记账）
let taPauseTimer = null;        // 掷骰子命中后的延迟触发定时器
let taPauseResumeTimer = null;  // TA 恢复播放定时器
let taPauseDoneId = null;       // 已互动过的歌曲 id（同一首歌不重复触发）
let taPauseCooldownAt = 0;      // 上次互动完成时间戳（冷却期内不连发）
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
function taPauseSendCard(group, fallback) {
try {
if (window.dcfGet && !(Math.random() * 100 < window.dcfGet('music'))) return;
let arr = window.getLibPool ? window.getLibPool('music', group, fallback) : (fallback || []);
if (window.isDefaultCardOff) arr = arr.filter(c => !window.isDefaultCardOff('music', c));
if (!arr.length) arr = window.gateCardFallback ? window.gateCardFallback('music', fallback) : [];
if (!arr.length) return;
let m = arr[Math.floor(Math.random() * arr.length)];
if (window.taFit) m = window.taFit(m);
taMusicSay(m);
} catch (e) {}
}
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
taPauseResumeTimer = setTimeout(function () {
taPauseResumeTimer = null;
if (!taPauseActive || !audio || !currentId || currentId !== endedId) { taPauseActive = false; taPauseFiredId = null; return; }
taPauseActive = false;
taPauseFiredId = null;
bookTaPauseFired(endedId);
const p2 = audio.play();
if (p2 && p2.catch) p2.catch(function () {
if (!audio) return; // v3.28.x：判空防 null.play()（3.5s 恢复窗口内可能已切歌/停止）
try { audio.muted = true; } catch (e) {}
const p3 = audio.play();
if (p3 && p3.then) p3.then(function () { try { if (audio) audio.muted = false; } catch (e) {} }).catch(function () {
try { syncPlayIcons(false); } catch (e) {}
try { armAutoResume(); } catch (e) {}
});
});
try { const nm = partnerName(); taMusicSys(nm + ' 又播放了音乐'); } catch (e) {}
taPauseSendCard('他恢复播放', DEF_TA_RESUME_CARDS);
}, 3500);
}, 10000 + Math.floor(Math.random() * 15000));
}
function MUSIC_FILE_PREFIX() { return MUSIC_PREFIX + ':music-file:'; }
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
const mb = bytes / 1048576;
return (mb < 0.01 ? '0.01' : mb.toFixed(1)) + ' MB';
}
function refreshStorageUse() {
const el = document.getElementById('sm-storage-use');
if (!el) return;
el.textContent = '计算中…';
calcStorageBytes().then(b => { const e = document.getElementById('sm-storage-use'); if (e) e.textContent = fmtStorageMB(b); });
}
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
if (!openMusicInvitePanel(track.id, false)) { toast('邀请面板没能打开，请重进音乐页再试'); return; }
prewarmLocalAudio(track.id);
});
});
const clearBtn = document.getElementById('sm-clear-cache');
if (clearBtn) clearBtn.addEventListener('click', clearLocalAudioCache);
refreshStorageUse();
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
function bindWidget() {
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
const fHeart = document.getElementById('sm-f-heart');
if (fHeart) {
fHeart.addEventListener('click', () => {
const m = findTrack(currentId);
if (!m) { toast('请先播放一首歌'); return; }
const liked = toggleFav(m.id);
toast(liked ? '已收藏' : '已取消收藏');
});
}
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
const wSong = document.getElementById('mw-song');
if (wSong && !currentId) wSong.textContent = '未在播放';
const wArtist = document.getElementById('mw-artist');
if (wArtist && !currentId) wArtist.textContent = '音乐';
}
const musicApp = document.querySelector('.app[data-app="music"]');
const musicPage = document.getElementById('page-music');
if (musicApp && musicPage) {
musicApp.addEventListener('click', () => {
const editing = Array.from(document.querySelectorAll('.app-grid')).some(g => g.classList.contains('editing'));
if (editing) return;
document.querySelectorAll('.page').forEach(p => p.hidden = true);
musicPage.hidden = false;
renderPage();
probeAllMissingDurations();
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
const fPlay = document.getElementById('sm-f-play');
if (fPlay) fPlay.addEventListener('click', () => toggle());
const fPrev = document.getElementById('sm-f-prev');
if (fPrev) fPrev.addEventListener('click', () => prev());
const fNext = document.getElementById('sm-f-next');
if (fNext) fNext.addEventListener('click', () => next());
const fQueue = document.getElementById('sm-f-queue');
if (fQueue) fQueue.addEventListener('click', openQueuePanel);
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
function bootMusic() {
loadAll();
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
document.addEventListener('contact-switched', function () {
try {
taActive = false;
cooldownAt = 0;
reqData = null;
myInvitePending = false; // 我方那条「在飞」闸同属互动状态：旧桌面的在飞不许把新桌口的邀请挡掉
libFilter = 'all';
libRenderShown = LIB_RENDER_LIMIT; // 切联系人时重置窗口化渲染计数
clearTaFavTimer();
try { renderFloat(); } catch (e) {}
try { syncTaFavTab(); renderTaFavList(); } catch (e) {}
} catch (e) {}
});
})();
if (window.__mochiLoaded) window.__mochiLoaded.push("music-player.js");
} catch (__e) { if (window.__mochiErrLoaded) window.__mochiErrLoaded.push("music-player.js"); try { console.error("[JS] music-player.js", __e && __e.message || __e); } catch (x) {} if (window.__jsErrors) window.__jsErrors.push("[music-player.js] " + String(__e && __e.message || __e)); } })();