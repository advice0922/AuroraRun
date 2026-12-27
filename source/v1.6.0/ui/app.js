/* ══════════════════════════════════════════════════════════
   AuroraRun · 前端逻辑
   ══════════════════════════════════════════════════════════ */

const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const S = {
  loggedIn: false,
  profile: null,
  faces: [],
  face: '',
  logSeq: 0,
  logPollTimer: null,
  jobPollTimer: null,
  currentJob: null,
  dist: 1200,
  moliDir: '',
};

/* ─────────── 工具 ─────────── */

async function api(path, opt = {}) {
  const conf = { headers: { 'Content-Type': 'application/json' }, ...opt };
  if (conf.body && typeof conf.body !== 'string') conf.body = JSON.stringify(conf.body);
  const r = await fetch(path, conf);
  let j;
  try { j = await r.json(); } catch { throw new Error(`HTTP ${r.status}`); }
  if (!j.ok) {
    if (j.needLicense) toLicense(j.error || '需要卡密');
    throw new Error(j.error || '请求失败');
  }
  return j;
}

let toastTimer = null;
function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast on ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast ' + kind; }, 2600);
}

const LV_NAME = { ok: 'OK', err: 'ERR', warn: 'WARN', run: 'RUN', info: 'INFO', dim: '·' };

function logLine(e, withTime = true) {
  const t = withTime ? `<span class="t">${e.t}</span>` : '';
  const cls = `lv-${e.level}`;
  return `<div class="row">${t}<span class="lv ${cls}">${LV_NAME[e.level] || ''}</span><span class="x">${esc(e.text)}</span></div>`;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ─────────── 日志轮询 ─────────── */

async function pollLogs() {
  try {
    const j = await api(`/api/logs?since=${S.logSeq}`);
    if (!j.logs.length) return;
    S.logSeq = j.logs[j.logs.length - 1].id;

    const full = $('#fullLog');
    const mini = $('#miniLog');
    const follow = $('#autoScroll').checked;

    for (const e of j.logs) {
      full.insertAdjacentHTML('beforeend', logLine(e));
      mini.insertAdjacentHTML('beforeend',
        `<div class="ln"><span class="t">${e.t}</span><span class="x">${esc(e.text)}</span></div>`);
    }

    // 裁剪，避免 DOM 无限增长
    while (full.children.length > 600) full.removeChild(full.firstChild);
    while (mini.children.length > 120) mini.removeChild(mini.firstChild);

    if (follow) full.scrollTop = full.scrollHeight;
    mini.scrollTop = mini.scrollHeight;

    const n = full.children.length;
    $('#logCount').textContent = `${n} 条`;
  } catch { /* 忽略瞬时失败 */ }
}

function startLogPolling() {
  if (S.logPollTimer) return;
  S.logPollTimer = setInterval(pollLogs, 1200);
  pollLogs();
}

/* ─────────── 登录 ─────────── */

async function doLogin() {
  const btn = $('#btnLogin');
  const msg = $('#loginMsg');
  const user = $('#inUser').value.trim();
  const pass = $('#inPass').value;
  const school = $('#inSchool').value.trim() || '216';
  const fresh = $('#inFresh').checked;

  if (!user || !pass) {
    msg.className = 'msg on';
    msg.textContent = '学号和密码都要填';
    return;
  }

  btn.disabled = true;
  $('.btn-txt', btn).textContent = '连接中…';
  msg.className = 'msg';
  msg.textContent = '';

  try {
    const j = await api('/api/login', { method: 'POST', body: { user, password: pass, schoolCode: school, freshDevice: fresh } });
    S.profile = j.profile;
    S.loggedIn = true;
    enterShell();
    toast(`欢迎回来，${j.profile.realName}`, 'ok');
  } catch (e) {
    msg.className = 'msg on';
    msg.textContent = e.message;
  } finally {
    btn.disabled = false;
    $('.btn-txt', btn).textContent = '连接学校';
  }
}

function enterShell() {
  $('#loginScreen').classList.add('hidden');
  $('#shell').classList.remove('hidden');

  const p = S.profile || {};
  $('#uName').textContent = p.realName || p.user || '—';
  $('#uSchool').textContent = p.school || '—';
  $('#avatar').textContent = (p.realName || p.user || '?').slice(0, 1).toUpperCase();

  // 跑区下拉
  const sel = $('#selArea');
  sel.innerHTML = '';
  const areas = p.runAreas || [];
  if (!areas.length) {
    sel.innerHTML = '<option value="">（本账号无跑区）</option>';
  } else {
    areas.forEach(a => {
      const o = document.createElement('option');
      o.value = a; o.textContent = a;
      sel.appendChild(o);
    });
    $('#tagArea').textContent = areas[0].length > 12 ? areas[0].slice(0, 12) + '…' : areas[0];
  }

  // 设置页信息
  $('#setName').textContent = p.realName || '—';
  $('#setUser').textContent = p.user || '—';
  $('#setSchool').textContent = p.school || '—';
  $('#setCode').textContent = p.schoolCode || '—';
  $('#setDev').textContent = p.deviceName || '—';
  $('#setUuid').textContent = p.uuid || '—';
  $('#setMoli').textContent = S.moliDir || '—';

  updateLaunchMeta();
  loadFaces();
  startLogPolling();
}

/* ─────────── 学校列表 ─────────── */

async function loadSchools() {
  const panel = $('#schoolPanel');
  const list = $('#spList');
  panel.classList.remove('hidden');
  list.innerHTML = '<div style="padding:20px;text-align:center;color:#4E5A70">正在拉取…</div>';

  try {
    const j = await api('/api/schools');
    renderSchools(j.schools);
    $('#spSearch').oninput = () => renderSchools(j.schools, $('#spSearch').value.trim());
  } catch (e) {
    list.innerHTML = `<div style="padding:20px;text-align:center;color:#FB7185">${esc(e.message)}</div>`;
  }
}

function renderSchools(arr, kw = '') {
  const list = $('#spList');
  const f = kw ? arr.filter(s => (s.schoolName || '').includes(kw) || String(s.schoolCode || '').includes(kw)) : arr;
  if (!f.length) {
    list.innerHTML = '<div style="padding:20px;text-align:center;color:#4E5A70">无匹配</div>';
    return;
  }
  list.innerHTML = f.map(s =>
    `<div class="sp-item" data-code="${esc(s.schoolCode)}" data-name="${esc(s.schoolName)}">
       <span>${esc(s.schoolName)}</span><code>${esc(s.schoolCode)}</code>
     </div>`
  ).join('');

  $$('.sp-item', list).forEach(el => {
    el.onclick = () => {
      $('#inSchool').value = el.dataset.code;
      $('#schoolPanel').classList.add('hidden');
      toast(`已选：${el.dataset.name}`, 'ok');
    };
  });
}

/* ─────────── 距离 ─────────── */

function fmtDist(v) {
  return (Number.isInteger(v) ? String(v) : v.toFixed(1)) + ' m';
}

function setDist(v) {
  v = Number(v);
  if (!Number.isFinite(v)) return;
  v = Math.round(v * 10) / 10;
  v = Math.max(100, Math.min(20000, v));
  S.dist = v;
  const inp = $('#distNum');
  if (document.activeElement !== inp) inp.value = Number.isInteger(v) ? String(v) : v.toFixed(1);
  $('#distRange').value = Math.min(5000, Math.max(400, v));
  // 环：400~5000 映射到 0~578 周长
  const pct = Math.max(0, Math.min(1, (v - 400) / (5000 - 400)));
  const C = 2 * Math.PI * 92;
  $('#ringFg').style.strokeDasharray = C;
  $('#ringFg').style.strokeDashoffset = C * (1 - pct * 0.92 - 0.02);
  $$('.preset').forEach(b => b.classList.toggle('on', Math.abs(+b.dataset.d - v) < 0.05));
  updateLaunchMeta();
}

function updateLaunchMeta() {
  $('#lmDist').textContent = fmtDist(S.dist);
  const a = $('#selArea').value;
  $('#lmArea').textContent = a || '—';
  const shortA = a ? (a.length > 12 ? a.slice(0, 12) + '…' : a) : '未选跑区';
  $('#tagArea').textContent = shortA;
}

/* ─────────── 双滑块 ─────────── */

function bindDual(loId, hiId, fillId, valId, min, max, fmt) {
  const lo = $('#' + loId), hi = $('#' + hiId), fill = $('#' + fillId), val = $('#' + valId);

  function paint() {
    let a = +lo.value, b = +hi.value;
    if (a > b) { [a, b] = [b, a]; lo.value = a; hi.value = b; }
    const p1 = (a - min) / (max - min) * 100;
    const p2 = (b - min) / (max - min) * 100;
    fill.style.marginLeft = p1 + '%';
    fill.style.width = (p2 - p1) + '%';
    val.textContent = fmt(a, b);
  }
  lo.oninput = paint;
  hi.oninput = paint;
  paint();
  return () => ({ lo: +$('#' + loId).value, hi: +$('#' + hiId).value });
}

/* ─────────── 人脸 ─────────── */

async function loadFaces() {
  try {
    const j = await api('/api/faces');
    S.faces = j.faces;
    $('#faceCount').textContent = `${j.faces.length} 张`;
    $('#setFaceDir').textContent = j.dir;
    renderFaces();
  } catch { /* ignore */ }
}

function renderFaces() {
  const box = $('#faceBox');
  if (!S.faces.length) {
    box.innerHTML = `<div class="face-empty">
      <svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="9" r="3.4" stroke="currentColor" stroke-width="1.6"/><path d="M5 20c1.4-3.6 4-5.2 7-5.2s5.6 1.6 7 5.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
      <p>未上传</p></div>`;
    return;
  }
  box.innerHTML = '<div class="face-thumbs">' + S.faces.slice(0, 8).map(f =>
    `<img class="face-thumb" src="/api/face-thumb/${encodeURIComponent(f.name)}" title="${esc(f.name)}" alt="">`
  ).join('') + '</div>';
}

async function uploadFaces(files) {
  for (const f of files) {
    const fd = new FormData();
    fd.append('file', f);
    try {
      await fetch('/api/faces', { method: 'POST', body: fd }).then(r => r.json()).then(j => {
        if (!j.ok) throw new Error(j.error);
      });
    } catch (e) { toast(e.message, 'err'); }
  }
  await loadFaces();
  toast(`已入库 ${files.length} 张`, 'ok');
}

/* ─────────── 跑步 ─────────── */

async function startRun() {
  const btn = $('#btnRun');
  const pace = { lo: +$('#paceLo').value, hi: +$('#paceHi').value };
  const cad = { lo: +$('#cadLo').value, hi: +$('#cadHi').value };

  // 开跑前先过一遍预检：block 直接拦下，warn 让用户自己决定
  try {
    const q = `distance=${S.dist}&paceLo=${pace.lo}&paceHi=${pace.hi}&cadLo=${cad.lo}&cadHi=${cad.hi}`;
    const c = await api('/api/run/precheck?' + q);
    const chk = c.precheck;
    if (chk.level === 'block') {
      toast(chk.issues.filter(i => i.level === 'block').map(i => i.text).join('；'), 'err');
      return;
    }
    if (chk.level === 'warn') {
      const lines = chk.issues.map(i => i.text).join('；');
      toast(`预检提示：${lines}`, 'warn');
    }
  } catch { /* 预检本身失败不挡提交 */ }

  btn.disabled = true;
  $('.br-txt', btn).textContent = '提交中…';

  try {
    const j = await api('/api/run', {
      method: 'POST',
      body: {
        distance: S.dist,
        raName: $('#selArea').value || '',
        face: S.face,
        pace: [pace.lo, pace.hi],
        cadence: [cad.lo, cad.hi],
        attempts: 3,
      },
    });
    S.currentJob = j.job;
    $('#jobIdTag').textContent = j.job.id;
    setPill('run', '运行中');
    startJobPolling(j.job.id);
    toast(`任务 ${j.job.id} 已提交${j.job.maxAttempts > 1 ? `，失败自动重试至 ${j.job.maxAttempts} 次` : ''}`, 'ok');
  } catch (e) {
    toast(e.message, 'err');
    $('.br-txt', btn).textContent = '开始上报';
    btn.disabled = false;
  }
}

function startJobPolling(jid) {
  clearInterval(S.jobPollTimer);
  S.jobPollTimer = setInterval(async () => {
    try {
      const j = await api(`/api/job/${jid}`);
      const job = j.job;
      S.currentJob = job;

      $('#progFill').style.width = job.progress + '%';
      $('#progPct').textContent = Math.round(job.progress) + '%';
      const tries = job.maxAttempts > 1 && job.state === 'running'
        ? `　第 ${job.attempt}/${job.maxAttempts} 次尝试`
        : '';
      $('#progStage').textContent = job.stage + tries;
      $('#psState').textContent = job.state === 'running' ? '上报中' : job.state === 'done' ? '成功' : job.state === 'failed' ? '失败' : '排队';
      $('#psTime').textContent = job.elapsed.toFixed(1) + 's';
      $('#psDist').textContent = fmtDist(job.distance);

      if (job.state === 'done' || job.state === 'failed') {
        clearInterval(S.jobPollTimer);
        S.jobPollTimer = null;
        const btn = $('#btnRun');
        btn.disabled = false;
        $('.br-txt', btn).textContent = '开始上报';

        if (job.state === 'done') {
          setPill('ok', '上报成功');
          const retried = job.attempt > 1 ? `（第 ${job.attempt} 次尝试成功）` : '';
          toast(`上报成功 · ${fmtDist(job.distance)}${retried}`, 'ok');
        } else {
          setPill('err', '上报失败');
          toast(job.error || '上报失败', 'err');
        }
      }
    } catch { /* ignore */ }
  }, 1000);
}

function setPill(kind, text) {
  const p = $('#netPill');
  p.className = 'pill pill-' + kind;
  $('span', p).textContent = text;
}

/* ─────────── 记录 ─────────── */

async function loadRecords() {
  const wrap = $('#recWrap');
  const stat = $('#recStat');
  wrap.innerHTML = '<div class="empty-state"><p>正在拉取…</p></div>';
  stat.innerHTML = '';
  document.querySelectorAll('.local-bar').forEach(el => el.remove());

  // 本机台账走本地文件，跟登录态无关：先拉，outdated 也照样能看
  let stats = null;
  try { const sr = await api('/api/stats'); stats = (sr && sr.stats) || null; } catch (_) {}

  try {
    const res = await Promise.all([
      api('/api/records'),
      api('/api/sport').catch(() => null),
    ]);
    const j = res[0];
    // 上游结构：{ ok, data: { msg, code, data: { sumKm, sumNumber, morningNum, rank:[...] } } }
    const payload = (j && j.data && j.data.data) ? j.data.data : (j.data || {});
    const sportStat = (res[1] && res[1].data && res[1].data.stat) ? res[1].data.stat : null;
    renderRecords(payload, sportStat, stats);
    if (j && j.stale) {
      $('#recHint').textContent = `云端拉取失败 · 显示本地快照（${j.snapshotAt || '时间未知'}）`;
    } else {
      $('#recHint').textContent = '已刷新 · ' + new Date().toLocaleTimeString('zh-CN');
    }
  } catch (e) {
    wrap.innerHTML = `<div class="empty-state"><p style="color:#FB7185">${esc(e.message)}</p></div>`;
    $('#recHint').textContent = '拉取失败';
    paintLocalStats(stats);
  }
}

/* 本机台账一行：只统计这台电脑成功提交过的次数，跟云端成绩分开看 */
function paintLocalStats(stats) {
  document.querySelectorAll('.local-bar').forEach(el => el.remove());
  if (!stats) return;
  const runs = Number(stats.runs || 0);
  if (!runs) return;
  const bar = document.createElement('div');
  bar.className = 'local-bar';
  bar.style.cssText = 'margin-top:10px;padding:10px 14px;border-radius:10px;'
    + 'background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);'
    + 'font-size:13px;color:#9aa4b2;line-height:1.7';
  bar.innerHTML = '<span style="color:#6ee7b7">本机台账</span>　'
    + `${runs} 次 · ${Number(stats.totalKm || 0).toFixed(2)} km · `
    + `成功率 ${Number(stats.successRate || 0).toFixed(1)}% · `
    + `重试救回 ${Number(stats.retrySaved || 0)} 次 · `
    + `最长连续 ${Number(stats.streakBest || 0)} 天 · `
    + `今日 ${Number(stats.todayRuns || 0)}/${Number(stats.dailyMax || 0)} 次`;
  const anchor = document.querySelector('.goal-bar') || $('#recStat');
  if (anchor && anchor.parentNode) anchor.insertAdjacentElement('afterend', bar);
}

function renderRecords(d, sport, stats) {
  const wrap = $('#recWrap');
  const stat = $('#recStat');
  const rank = (d && d.rank) || [];
  const sumKm = Number(d && d.sumKm != null ? d.sumKm : 0);

  let qualified = 0, total = 0;
  rank.forEach(g => (g.rankList || []).forEach(it => {
    total += 1;
    if (String(it.isQualified) === '1') qualified += 1;
  }));

  if (!rank.length) {
    stat.innerHTML = '';
    wrap.innerHTML = '<div class="empty-state"><p>本学期还没有运动记录</p></div>';
    paintLocalStats(stats);
    return;
  }

  const avg = qualified ? (sumKm / qualified) : 0;
  stat.innerHTML = `
    <div class="rs-cell"><span>学期总里程</span><b>${sumKm.toFixed(2)}<em>km</em></b></div>
    <div class="rs-cell"><span>有效次数</span><b>${qualified}<em>次</em></b></div>
    <div class="rs-cell"><span>记录总数</span><b>${total}<em>条</em></b></div>
    <div class="rs-cell"><span>单次均距</span><b>${avg.toFixed(2)}<em>km</em></b></div>`;

  // 先清掉上一轮的进度块，避免重复刷新叠加
  document.querySelectorAll('.goal-bar').forEach(el => el.remove());

  if (sport) {
    // 顶层只有 raTargetNum；raMileageNum 藏在 cralist[0]（各跑区规则）
    const cr = (Array.isArray(sport.cralist) && sport.cralist[0]) ? sport.cralist[0] : {};
    const tNum = Number(sport.raTargetNum || cr.raTargetNum || 0);
    const tKm = Number(sport.raMileageNum || cr.raMileageNum || 0);
    const cNum = Number(sport.qualifiedCount != null ? sport.qualifiedCount : qualified);
    const cKm = Number(sport.distance != null ? sport.distance : sumKm);
    const p1 = tNum ? Math.min(100, cNum / tNum * 100) : 0;
    const p2 = tKm ? Math.min(100, cKm / tKm * 100) : 0;
    stat.insertAdjacentHTML('afterend', `
      <div class="goal-bar">
        <div class="goal-head">
          <span>本学期达标进度</span>
          <b>${cNum} / ${tNum} 次 · ${cKm.toFixed(2)} / ${tKm.toFixed(0)} km</b>
        </div>
        <div class="goal-row"><span>次数</span><div class="gbar"><i style="width:${p1.toFixed(1)}%"></i></div><em>${p1.toFixed(0)}%</em></div>
        <div class="goal-row"><span>里程</span><div class="gbar"><i style="width:${p2.toFixed(1)}%"></i></div><em>${p2.toFixed(0)}%</em></div>
      </div>`);
  }

  const fmtTime = (s) => {
    if (!s) return '—';
    const t = String(s).trim();
    return t.length >= 16 ? t.slice(5, 16) : t;
  };

  wrap.innerHTML = rank.map(g => {
    const list = g.rankList || [];
    const rows = list.map(it => {
      const ok = String(it.isQualified) === '1';
      const km = Number(it.recordMileage || 0).toFixed(2);
      const pace = Number(it.recodePace || 0);
      return `<div class="rec-item${ok ? '' : ' rec-bad'}">
        <div class="rec-date">${esc(fmtTime(it.recordEndTime))}</div>
        <div class="rec-main">
          <strong>${esc(it.raName || '跑步')}</strong>
          <small>${esc(it.runYearMonth || '')}${pace > 0 ? ' · 配速 ' + pace.toFixed(2) : ''}</small>
        </div>
        <div class="rec-metrics">
          <div><span>距离</span><b>${km}</b></div>
          <div><span>状态</span><b class="${ok ? 'ok' : 'bad'}">${ok ? '达标' : '未达标'}</b></div>
        </div>
      </div>`;
    }).join('');
    return `<div class="rec-group">
      <div class="rec-group-head">
        <span class="rg-month">${esc(g.month)} 月</span>
        <span class="rg-km">${esc(String(g.monthKm != null ? g.monthKm : '0'))} km</span>
        <span class="rg-cnt">${list.length} 次</span>
      </div>
      ${rows}
    </div>`;
  }).join('');

  paintLocalStats(stats);
}

/* ─────────── 轨迹绘制（高德地图） ─────────── */

const MAP = {
  cfg: { key: '', security: '' },
  sdk: null, map: null, poly: null, fence: null,
  mk: [], pts: [], drawing: false, satellite: false,
  area: '', code: '', loaded: false,
};

const DEFAULT_CENTER = [116.397428, 39.90923];   // 中性默认视野，跟具体学校无关；设置页填好坐标后会自动定位

function loadAMapSDK() {
  return new Promise((res, rej) => {
    if (window.AMap) return res();
    if (!MAP.cfg.key) return rej(new Error('NO_KEY'));
    if (MAP.cfg.security) window._AMapSecurityConfig = { securityJsCode: MAP.cfg.security };
    const s = document.createElement('script');
    s.src = 'https://webapi.amap.com/maps?v=2.0&key=' + encodeURIComponent(MAP.cfg.key)
          + '&plugin=AMap.Scale,AMap.ToolBar,AMap.Geocoder';
    s.async = true;
    s.onload = () => res();
    s.onerror = () => rej(new Error('高德 SDK 加载失败，检查 Key 是否为 Web端(JS API) 类型'));
    document.head.appendChild(s);
  });
}

async function mapConfig() {
  try {
    const r = await (await fetch('/api/map/config')).json();
    if (r.ok) MAP.cfg = { key: r.key || '', security: r.security || '' };
  } catch (e) { /* 忽略 */ }
  return MAP.cfg;
}

async function schoolCenter() {
  try {
    const r = await (await fetch('/api/geo/schools')).json();
    if (r.ok) {
      MAP.code = r.schoolCode || MAP.code;
      const hit = (r.schools || {})[MAP.code];
      if (hit && hit.lng) return [hit.lng, hit.lat];
    }
  } catch (e) { /* 忽略 */ }
  return DEFAULT_CENTER;
}

function tip(msg, kind) {
  const el = $('#mapTip');
  if (!el) return;
  if (!msg) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  el.className = 'map-tip' + (kind ? ' ' + kind : '');
  el.innerHTML = msg;
}

async function mapInit() {
  if (MAP.ready) { if (MAP.map) MAP.map.resize(); return; }
  await mapConfig();
  const center = await schoolCenter();
  if (!MAP.cfg.key) {
    tip('未配置高德 Key · 到「设置 → 地图」填入 Web端(JS API) Key 后重试', 'warn');
    if (!MAP.loaded) await loadBaseTrack();
    else renderTrackStats();
    return;
  }
  tip('地图加载中…');
  try {
    await loadAMapSDK();
  } catch (e) {
    tip(e.message === 'NO_KEY' ? '未配置高德 Key' : e.message, 'warn');
    return;
  }
  MAP.sdk = window.AMap;
  MAP.map = new MAP.sdk.Map('mapBox', {
    zoom: 17, center, viewMode: '2D', mapStyle: 'amap://styles/normal',
    resizeEnable: true,
  });
  MAP.map.addControl(new MAP.sdk.Scale());
  MAP.poly = new MAP.sdk.Polyline({
    path: [], strokeColor: '#f0836a', strokeWeight: 5, lineJoin: 'round',
    lineCap: 'round', showDir: true, bubble: true,
  });
  MAP.map.add(MAP.poly);
  MAP.fence = new MAP.sdk.Polygon({
    path: [], strokeColor: '#2e9b64', strokeWidth: 2, strokeStyle: 'dashed',
    fillOpacity: 0.06, fillColor: '#2e9b64', bubble: true,
  });
  MAP.map.add(MAP.fence);
  MAP.map.on('click', e => {
    if (!MAP.drawing) return;
    MAP.pts.push([e.lnglat.getLng(), e.lnglat.getLat()]);
    redrawMap();
  });
  MAP.ready = true;
  tip('');
  if (!MAP.loaded) await loadBaseTrack();
}

function redrawMap() {
  if (!MAP.map) { renderTrackStats(); return; }
  const path = MAP.pts.slice();
  if (path.length > 2 && (path[0][0] !== path[path.length - 1][0] || path[0][1] !== path[path.length - 1][1])) {
    path.push(path[0]);
  }
  MAP.poly.setPath(path);
  MAP.mk.forEach(m => MAP.map.remove(m));
  const n = MAP.pts.length;
  const step = Math.max(1, Math.round((n - 1) / 5));
  let k = 0;
  MAP.mk = MAP.pts.map((p, i) => {
    const last = i === n - 1;
    let label = '', cls = ' small';
    if (i === 0) { label = '起'; cls = ' mk-start'; }
    else if (last) { label = '末'; cls = ' mk-end'; }
    else if (i % step === 0) { label = String(++k); cls = ''; }
    const m = new MAP.sdk.Marker({
      position: p, bubble: true, zIndex: 120,
      content: `<div class="mk-dot${cls}">${label}</div>`,
    });
    MAP.map.add(m);
    return m;
  });
  MAP.fence.setPath(path.length > 2 ? path : []);
  if (path.length > 2) MAP.map.setFitView([MAP.poly], true, [70, 70, 70, 150], 17);
  renderTrackStats();
}

function haversine(a, b) {
  const R = 6378137, rad = Math.PI / 180;
  const p1 = a[1] * rad, p2 = b[1] * rad;
  const dp = p2 - p1, dl = (b[0] - a[0]) * rad;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function trackMeters(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += haversine(pts[i - 1], pts[i]);
  if (pts.length > 2) s += haversine(pts[pts.length - 1], pts[0]);
  return s;
}

function renderTrackStats() {
  const pts = MAP.pts;
  const n = pts.length;
  if (!n) {
    $('#trackStats').innerHTML = `
      <div class="stat-row"><span>绘制点</span><b class="mono">0</b></div>
      <div class="stat-row"><span>闭合里程</span><b class="mono">—</b></div>
      <div class="stat-row"><span>状态</span><b>空</b></div>`;
    $('#trackTag').textContent = '未载入';
    return;
  }
  const dist = trackMeters(pts);
  const closure = n > 1 ? haversine(pts[n - 1], pts[0]) : 0;
  const lngs = pts.map(p => p[0]), lats = pts.map(p => p[1]);
  const wm = (Math.max(...lngs) - Math.min(...lngs)) * 111320 * Math.cos(lats[0] * Math.PI / 180);
  const hm = (Math.max(...lats) - Math.min(...lats)) * 111320;
  const closed = closure < Math.max(8, dist * 0.01);
  $('#trackStats').innerHTML = `
    <div class="stat-row"><span>绘制点</span><b class="mono">${n}</b></div>
    <div class="stat-row"><span>闭合里程</span><b class="mono">${dist.toFixed(0)} m</b></div>
    <div class="stat-row"><span>首尾距离</span><b class="mono">${closure.toFixed(1)} m</b></div>
    <div class="stat-row"><span>包围盒</span><b class="mono">${wm.toFixed(0)} × ${hm.toFixed(0)} m</b></div>
    <div class="stat-row"><span>闭合判定</span><b>${closed ? '✅ 闭合' : '⚠ 未闭合'}</b></div>
    <div class="stat-row"><span>本机文件</span><b class="mono small">${MAP.area ? MAP.area + '.json' : '—'}</b></div>`;
  $('#trackTag').textContent = closed ? `已闭合 · ${dist.toFixed(0)} m` : `未闭合 · ${dist.toFixed(0)} m`;
}

async function loadBaseTrack() {
  const ra = MAP.area || ($('#trackArea') && $('#trackArea').value) || '';
  if (!ra) { renderTrackStats(); return; }
  try {
    const r = await (await fetch('/api/track/base?ra=' + encodeURIComponent(ra))).json();
    if (r.ok && r.exists && Array.isArray(r.points) && r.points.length) {
      MAP.pts = r.points.map(p => [Number(p[0]), Number(p[1])]);
      MAP.loaded = true;
      if (MAP.map) redrawMap(); else renderTrackStats();
      tip(`已载入本地轨迹 ${MAP.pts.length} 个点（清空重画或直接覆盖保存）`, 'ok');
    } else {
      MAP.pts = []; MAP.loaded = true;
      if (MAP.map) redrawMap(); else renderTrackStats();
      tip('本校该跑区还没有底座轨迹，点「开始绘制」在地图上落点', 'warn');
    }
  } catch (e) {
    tip('读取底座失败：' + e.message, 'warn');
  }
}

async function fillTrackAreas() {
  const sel = $('#trackArea');
  if (!sel) return;
  const srcSel = $('#selArea');
  let areas = srcSel ? [...srcSel.options].map(o => o.value).filter(Boolean) : [];
  if (!areas.length && srcSel && srcSel.value) areas = [srcSel.value];
  if (!areas.length) areas = ['男生跑'];
  const cur = MAP.area || sel.value;
  sel.innerHTML = areas.map(a => `<option>${a}</option>`).join('');
  MAP.area = areas.includes(cur) ? cur : areas[0];
  sel.value = MAP.area;
  sel.onchange = () => { MAP.area = sel.value; MAP.loaded = false; loadBaseTrack(); };
}

async function saveTrack() {
  const ra = MAP.area || ($('#trackArea') && $('#trackArea').value) || '';
  if (!ra) { toast('先选跑区'); return; }
  if (MAP.pts.length < 3) { toast('至少 3 个点'); return; }
  const dist = trackMeters(MAP.pts);
  if (dist < 50) { toast('轨迹太短，闭合后不足 50 m'); return; }
  try {
    const r = await (await fetch('/api/track/base', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ra, points: MAP.pts }),
    })).json();
    if (!r.ok) { toast(r.error || '保存失败'); return; }
    toast(`已保存 ${r.file} · ${r.points} 点 · ${r.bytes} B`);
    MAP.loaded = true;
  } catch (e) { toast('保存异常：' + e.message); }
}

function checkTrack() {
  const pts = MAP.pts;
  if (pts.length < 3) { tip('至少 3 个点才谈得上闭合校验', 'warn'); return; }
  const dist = trackMeters(pts);
  const closure = haversine(pts[pts.length - 1], pts[0]);
  const okClose = closure < Math.max(8, dist * 0.01);
  const gaps = [];
  for (let i = 1; i < pts.length; i++) {
    const d = haversine(pts[i - 1], pts[i]);
    if (d > 120) gaps.push(`${i}→${i + 1} ${d.toFixed(0)}m`);
  }
  const lines = [
    `闭合里程 ${dist.toFixed(0)} m`,
    `首尾距离 ${closure.toFixed(1)} m ${okClose ? '（自动闭合）' : '（保存时会补一段直线）'}`,
    gaps.length ? `跨度过大 ${gaps.join('，')}` : '相邻点间距正常',
  ];
  tip(lines.join(' · '), (okClose && !gaps.length) ? 'ok' : 'warn');
}

/* ══════════ 导入轨迹弹窗：本地轨迹库分页浏览 ══════════ */

const IMP = { open: false, items: [], page: 1, size: 5, code: '' };

function fmtTrackTime(t) {
  const d = new Date(Number(t) * 1000);
  if (!Number.isFinite(d.getTime())) return '—';
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
         ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function openImportDlg() {
  const mask = $('#importModal');
  if (!mask) { toast('弹窗未挂载'); return; }
  mask.hidden = false;
  IMP.open = true;
  IMP.page = 1;
  loadImportList();
}

function closeImportDlg() {
  const mask = $('#importModal');
  if (mask) mask.hidden = true;
  IMP.open = false;
}

async function loadImportList() {
  const box = $('#impList');
  if (box) box.innerHTML = '<p class="imp-empty">列表读取中…</p>';
  try {
    const r = await (await fetch('/api/track/list?code=' + encodeURIComponent(IMP.code))).json();
    if (!r.ok) throw new Error(r.error || '读取失败');
    IMP.items = Array.isArray(r.items) ? r.items : [];
    renderImportList();
  } catch (e) {
    if (box) box.innerHTML = '<p class="imp-empty">读取失败：' + e.message + '</p>';
    const t = $('#impTotal');
    if (t) t.textContent = '0 条';
  }
}

function renderImportList() {
  const box = $('#impList');
  if (!box) return;
  const total = IMP.items.length;
  const pages = Math.max(1, Math.ceil(total / IMP.size));
  if (IMP.page > pages) IMP.page = pages;
  if (IMP.page < 1) IMP.page = 1;
  const start = (IMP.page - 1) * IMP.size;
  const slice = IMP.items.slice(start, start + IMP.size);

  const t = $('#impTotal');
  if (t) t.textContent = total + ' 条';
  const pg = $('#impPage');
  if (pg) pg.textContent = IMP.page + '/' + pages;
  const prev = $('#impPrev');
  if (prev) prev.disabled = IMP.page <= 1;
  const next = $('#impNext');
  if (next) next.disabled = IMP.page >= pages;

  if (!slice.length) {
    box.innerHTML = '<p class="imp-empty">本地轨迹库还是空的，点右上「添加轨迹」把 json 放进来</p>';
    return;
  }

  box.innerHTML = slice.map(it => {
    const badge = it.src === 'base'
      ? '<span class="imp-badge base">本校底座</span>'
      : '<span class="imp-badge preset">预设</span>';
    const km = (Number(it.meters) || 0) / 1000;
    return '<div class="imp-row" data-id="' + it.id + '">' +
             '<div class="imp-name">' + it.name + badge + '</div>' +
             '<div class="imp-meters">' + km.toFixed(2) + 'km</div>' +
             '<div class="imp-meta"><b>' + fmtTrackTime(it.mtime) + '</b> · ' +
               it.points + ' 点 · ' + it.size + ' B</div>' +
           '</div>';
  }).join('');

  [...box.querySelectorAll('.imp-row')].forEach(el => {
    el.onclick = () => pickImport(el.dataset.id);
  });
}

async function pickImport(id) {
  if (!id) return;
  try {
    const r = await (await fetch('/api/track/pick', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id, code: IMP.code }),
    })).json();
    if (!r.ok) { toast(r.error || '导入失败'); return; }
    MAP.pts = (r.points || []).map(p => [Number(p[0]), Number(p[1])]);
    MAP.loaded = true;
    closeImportDlg();
    if (MAP.map) redrawMap(); else renderTrackStats();
    tip('已导入 ' + r.file + ' · ' + r.pointCount + ' 点 · ' + Math.round(r.meters) + ' m', 'ok');
  } catch (e) { toast('导入异常：' + e.message); }
}

function bindImportUI() {
  const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };

  on('#impClose', 'click', closeImportDlg);
  on('#impPrev', 'click', () => { if (IMP.page > 1) { IMP.page -= 1; renderImportList(); } });
  on('#impNext', 'click', () => { IMP.page += 1; renderImportList(); });
  on('#impAdd', 'click', () => { const f = $('#impAddFile'); if (f) f.click(); });

  on('#impAddFile', 'change', e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const fr = new FileReader();
    fr.onload = async () => {
      let pts = [];
      try {
        const arr = JSON.parse(fr.result);
        const raw = Array.isArray(arr) ? arr : (Array.isArray(arr.points) ? arr.points : []);
        pts = raw
          .map(p => Array.isArray(p) ? [Number(p[0]), Number(p[1])] : [Number(p.lng), Number(p.lat)])
          .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));
      } catch (err) { toast('解析失败：' + err.message); return; }
      if (pts.length < 3) { toast('有效坐标不足 3 个'); return; }
      try {
        const r = await (await fetch('/api/track/add', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: f.name.replace(/\.json$/i, ''), points: pts }),
        })).json();
        if (!r.ok) { toast(r.error || '入库失败'); return; }
        toast('已加入本地轨迹库 · ' + (r.item && r.item.name ? r.item.name : f.name));
        loadImportList();
      } catch (err) { toast('入库异常：' + err.message); }
    };
    fr.readAsText(f);
  });

  const mask = $('#importModal');
  if (mask) mask.addEventListener('click', ev => { if (ev.target === mask) closeImportDlg(); });
}

function bindTrackUI() {
  $('#btnDrawStart').onclick = () => {
    MAP.drawing = !MAP.drawing;
    $('#btnDrawStart').classList.toggle('accent', MAP.drawing);
    $('#btnDrawStart').textContent = MAP.drawing ? '绘制中…点地图落点' : '开始绘制';
    if (MAP.drawing) MAP.pts = [];
    redrawMap();
  };
  $('#btnDrawUndo').onclick = () => { MAP.pts.pop(); redrawMap(); };
  $('#btnDrawClear').onclick = () => { MAP.pts = []; MAP.loaded = false; redrawMap(); tip('已清空，可重新落点', 'warn'); };
  $('#btnDrawCheck').onclick = checkTrack;
  $('#btnImportTrack').onclick = openImportDlg;
  bindImportUI();
  $('#trackFileIn').onchange = e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const fr = new FileReader();
    fr.onload = () => {
      try {
        const arr = JSON.parse(fr.result);
        if (!Array.isArray(arr) || arr.length < 3) { toast('文件里不足 3 个点'); return; }
        MAP.pts = arr.map(p => Array.isArray(p) ? [Number(p[0]), Number(p[1])] : [Number(p.lng), Number(p.lat)])
                      .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));
        if (MAP.pts.length < 3) { toast('坐标解析后不足 3 个点'); return; }
        redrawMap();
        tip(`已从文件导入 ${MAP.pts.length} 个点`, 'ok');
      } catch (err) { toast('解析失败：' + err.message); }
    };
    fr.readAsText(f);
  };
  $('#btnSaveTrack').onclick = saveTrack;
  $('#btnMapStyle').onclick = () => {
    if (!MAP.map) { toast('地图还没加载'); return; }
    MAP.satellite = !MAP.satellite;
    if (MAP.satellite) {
      MAP.map.add(new MAP.sdk.TileLayer.Satellite());
      MAP.map.add(new MAP.sdk.TileLayer.RoadNet());
      $('#btnMapStyle').textContent = '标准';
    } else {
      MAP.map.remove(MAP.sdk.TileLayer.Satellite);
      $('#btnMapStyle').textContent = '卫星';
    }
  };
}

/* 批量把全部学校名解析成坐标，存进本机 school_geo.json */
async function buildSchoolGeo() {
  const hint = $('#geoHint');
  const say = (t) => { if (hint) hint.textContent = t; };
  await mapConfig();
  if (!MAP.cfg.key) { toast('先在「地图」里填高德 Web端(JS API) Key'); return; }
  say('加载高德 SDK…');
  try { await loadAMapSDK(); } catch (e) { say(e.message); return; }

  const AMap = window.AMap;
  const geocoder = new AMap.Geocoder({ city: '全国', radius: 50000 });
  say('拉取学校列表…');
  let list = [];
  try {
    const r = await (await fetch('/api/schools')).json();
    if (!r.ok) { say(r.error || '学校列表拉取失败'); return; }
    list = (r.schools || []).map(s => ({
      code: String(s.schoolCode || s.code || '').trim(),
      name: String(s.schoolName || s.name || '').trim(),
    })).filter(x => x.code && x.name);
  } catch (e) { say('学校列表异常：' + e.message); return; }

  let lib = {};
  try {
    const g = await (await fetch('/api/geo/schools')).json();
    if (g.ok) lib = g.schools || {};
  } catch (e) { /* 忽略 */ }

  const todo = list.filter(x => !lib[x.code]);
  say(`共 ${list.length} 所，已有 ${list.length - todo.length} 所，待解析 ${todo.length} 所…`);

  const done = {};
  let ok = 0, fail = 0, i = 0;

  await new Promise(resolve => {
    const step = () => {
      if (i >= todo.length) { resolve(); return; }
      const item = todo[i++];
      geocoder.getLocation(item.name, (status, result) => {
        if (status === 'complete' && result.geocodes && result.geocodes.length) {
          const loc = result.geocodes[0].location;
          done[item.code] = { name: item.name, lng: loc.lng, lat: loc.lat, src: 'amap' };
          ok++;
        } else {
          fail++;
        }
        say(`解析中 ${i}/${todo.length}｜成功 ${ok}｜失败 ${fail}`);
        setTimeout(step, 260);
      });
    };
    if (!todo.length) { resolve(); return; }
    step();
  });

  if (Object.keys(done).length) {
    try {
      const r = await (await fetch('/api/geo/schools', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: done }),
      })).json();
      if (!r.ok) { say('写入失败：' + (r.error || '')); return; }
      say(`学校定位库已更新 ${r.updated} 条，累计 ${r.total} 条${fail ? `｜${fail} 所未解析` : ''}`);
      toast('学校定位库已生成');
    } catch (e) { say('写入异常：' + e.message); }
  } else {
    say(`没有解析出结果（失败 ${fail} 所），检查 Key 是否为 Web端(JS API) 类型`);
  }
}

/* ─────────── 导航 ─────────── */

const VIEW_META = {
  dash:     ['控制台', '实时追踪与上报'],
  records:  ['记录', '本学期运动数据'],
  track:    ['轨迹', '高德地图绘制与底座管理'],
  logs:     ['日志', '内核运行明细'],
  settings: ['设置', '账号与环境信息'],
};

function go(view) {
  $$('.rail-item').forEach(b => b.classList.toggle('on', b.dataset.nav === view));
  $$('.view').forEach(v => v.classList.toggle('on', v.dataset.view === view));
  const [t, s] = VIEW_META[view] || ['', ''];
  $('#viewTitle').textContent = t;
  $('#viewSub').textContent = s;
  if (view === 'track') setTimeout(() => { fillTrackAreas(); mapInit(); }, 40);
}

/* ─────────── 绑定 ─────────── */

function bind() {
  // 登录
  $('#btnLogin').onclick = doLogin;
  $('#inPass').onkeydown = e => { if (e.key === 'Enter') doLogin(); };
  $('#btnSchools').onclick = loadSchools;
  $('#spClose').onclick = () => $('#schoolPanel').classList.add('hidden');

  // 导航
  $$('.rail-item').forEach(b => b.onclick = () => go(b.dataset.nav));
  $$('[data-nav]').forEach(el => {
    if (el.classList.contains('rail-item')) return;
    el.onclick = () => go(el.dataset.nav);
  });

  // 退出
  $('#btnLogout').onclick = async () => {
    await api('/api/logout', { method: 'POST' }).catch(() => {});
    location.reload();
  };

  // 距离
  $('#distRange').oninput = e => setDist(+e.target.value);
  $$('.preset').forEach(b => b.onclick = () => setDist(+b.dataset.d));

  // 环形数字：支持直接键入小数
  const distNum = $('#distNum');
  distNum.addEventListener('input', e => {
    const raw = e.target.value.trim();
    if (!/^\d*\.?\d*$/.test(raw)) { e.target.value = raw.replace(/[^\d.]/g, ''); return; }
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return;
    S.dist = Math.round(n * 10) / 10;
    $('#distRange').value = Math.min(5000, Math.max(400, S.dist));
    const C = 2 * Math.PI * 92;
    const pct = Math.max(0, Math.min(1, (S.dist - 400) / (5000 - 400)));
    $('#ringFg').style.strokeDasharray = C;
    $('#ringFg').style.strokeDashoffset = C * (1 - pct * 0.92 - 0.02);
    $$('.preset').forEach(b => b.classList.toggle('on', Math.abs(+b.dataset.d - S.dist) < 0.05));
    updateLaunchMeta();
  });
  distNum.addEventListener('blur', e => setDist(e.target.value === '' ? S.dist : e.target.value));
  distNum.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
  });

  // 跑区
  $('#selArea').onchange = updateLaunchMeta;

  // 双滑块
  bindDual('paceLo', 'paceHi', 'paceFill', 'paceVal', 3, 12, (a, b) => `${a.toFixed(1)} – ${b.toFixed(1)}`);
  bindDual('cadLo', 'cadHi', 'cadFill', 'cadVal', 120, 220, (a, b) => `${a} – ${b}`);

  $('#btnResetParams').onclick = () => {
    $('#paceLo').value = 5.5; $('#paceHi').value = 6.5;
    $('#cadLo').value = 165;  $('#cadHi').value = 180;
    $('#paceLo').dispatchEvent(new Event('input'));
    $('#cadLo').dispatchEvent(new Event('input'));
    $('#cadHi').dispatchEvent(new Event('input'));
    $('#paceHi').dispatchEvent(new Event('input'));
    toast('参数已重置');
  };

  // 人脸
  $('#btnFace').onclick = () => $('#faceInput').click();
  $('#faceInput').onchange = e => {
    const files = [...e.target.files];
    if (files.length) uploadFaces(files);
    e.target.value = '';
  };
  $('#faceBox').onclick = () => $('#faceInput').click();

  // 跑步
  $('#btnRun').onclick = startRun;

  // 记录
  $('#btnLoadRec').onclick = loadRecords;

  // 轨迹（高德地图绘制）
  bindTrackUI();

  // 地图设置
  $('#btnMapSave').onclick = async () => {
    const key = ($('#inMapKey').value || '').trim();
    const sec = ($('#inMapSec').value || '').trim();
    const r = await (await fetch('/api/map/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, security: sec }),
    })).json();
    if (!r.ok) { toast(r.error || '保存失败'); return; }
    MAP.cfg = { key: r.key, security: r.security };
    MAP.ready = false;
    toast(key ? '高德 Key 已保存，重进轨迹页生效' : '高德 Key 已清空');
  };
  $('#btnGeoBuild').onclick = buildSchoolGeo;

  // 日志
  $('#btnClearLog').onclick = async () => {
    await api('/api/logs/clear', { method: 'POST' }).catch(() => {});
    $('#fullLog').innerHTML = '';
    $('#miniLog').innerHTML = '';
    S.logSeq = 0;
    toast('日志已清空');
  };

  // 设置
  $('#btnClearSession').onclick = async () => {
    await api('/api/logout', { method: 'POST' }).catch(() => {});
    location.reload();
  };
  $('#btnOpenFaceDir').onclick = () => toast('素材目录：data\\faces（在资源管理器打开）');

  // 窗口尺寸变化时重绘地图
  let rt = null;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      if ($('.view[data-view="track"]').classList.contains('on') && MAP.map) MAP.map.resize();
    }, 220);
  });

  // 支持 #track 之类的直接落到指定页
  const h = (location.hash || '').replace('#', '').trim();
  if (h && VIEW_META[h]) go(h);
}

/* ─────────── 卡密门禁 ─────────── */

const LIC = { state: null, busy: false };

function fmtLeft(sec) {
  const s = Math.max(0, Number(sec) || 0);
  if (s <= 0) return '已过期';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} 天 ${h} 小时`;
  if (h > 0) return `${h} 小时 ${m} 分`;
  return `${m} 分`;
}

function licMsg(text, kind = 'err') {
  const el = $('#licMsg');
  if (!text) { el.className = 'msg'; el.textContent = ''; return; }
  el.className = 'msg on';
  el.textContent = text;
  el.style.color = kind === 'ok' ? 'rgba(142,240,190,.92)'
                 : kind === 'dim' ? 'rgba(190,208,240,.55)' : '';
}

/** 切到卡密屏 */
function toLicense(reason = '') {
  if (LIC.busy) return;
  $('#shell').classList.add('hidden');
  $('#loginScreen').classList.add('hidden');
  $('#licenseScreen').classList.remove('hidden');
  if (reason) licMsg(reason, 'dim');
  setTimeout(() => $('#inCard').focus(), 60);
}

/** 卡密通过 → 进登录屏 */
function toLogin() {
  $('#licenseScreen').classList.add('hidden');
  $('#shell').classList.add('hidden');
  $('#loginScreen').classList.remove('hidden');
  setTimeout(() => $('#inUser').focus(), 60);
}

function renderTicket(st) {
  const box = $('#licTicket');
  const card = st.card || LIC.state?.card || '';
  const left = Number(st.left || 0);
  const total = Number(st.exp || 0) - Number(st.next_check || 0) || 1;

  $('#licCard').textContent = card || '—';
  $('#licLeft').textContent = fmtLeft(left);

  // 进度条按票据总时长（next_check→exp）算
  let pct = 100;
  if (st.next_check && st.exp && st.exp > st.next_check) {
    pct = Math.max(2, Math.min(100, (left / (st.exp - st.next_check)) * 100));
  } else {
    pct = Math.max(2, Math.min(100, (left / (7 * 86400)) * 100));
  }
  $('#licBar').style.width = pct.toFixed(1) + '%';

  box.classList.remove('hidden');
}

/** 读本机授权状态 */
async function loadLicense() {
  try {
    const j = await api('/api/license/status');
    LIC.state = j;
    // 门禁总开关关着 → 跳过卡密屏，交给后续会话逻辑决定显示哪个屏
    if (j.enabled === false) return true;
    if (j.licensed) {
      toLogin();
      return true;
    }
    toLicense(j.why || '');
    if (j.card) renderTicket(j);
    return false;
  } catch (e) {
    toLicense('读取授权状态失败：' + e.message);
    return false;
  }
}

/** 提交卡密 */
async function doActivate() {
  if (LIC.busy) return;
  const card = ($('#inCard').value || '').trim().toUpperCase();
  if (!card) { licMsg('请先填卡密'); $('#inCard').focus(); return; }

  const btn = $('#btnActivate');
  LIC.busy = true;
  btn.classList.add('busy');
  $('.btn-txt', btn).textContent = '验证中';
  licMsg('');

  try {
    const j = await api('/api/license/activate', { method: 'POST', body: { card } });
    LIC.state = j;
    $('.license-card').classList.remove('shake');
    licMsg(`激活成功 · 票据 ${fmtLeft(j.left)}`, 'ok');
    renderTicket(j);
    LIC.busy = false;
    btn.classList.remove('busy');
    $('.btn-txt', btn).textContent = '验证卡密';
    setTimeout(toLogin, 620);
    return;
  } catch (e) {
    licMsg(e.message || '卡密无效');
    const c = $('.license-card');
    c.classList.remove('shake');
    void c.offsetWidth;
    c.classList.add('shake');
  }
  LIC.busy = false;
  btn.classList.remove('busy');
  $('.btn-txt', btn).textContent = '验证卡密';
}

/** 服务器设置面板 */
async function openLicCfg() {
  const p = $('#licCfgPanel');
  p.classList.remove('hidden');
  try {
    const j = await api('/api/license/config');
    $('#inLicBase').value = j.config?.base || '';
    $('#inLicApp').value = j.config?.app_id || '';
  } catch { /* 读不到就让用户自己填 */ }
  setTimeout(() => $('#inLicBase').focus(), 50);
}

async function saveLicCfg() {
  const base = ($('#inLicBase').value || '').trim();
  const appId = ($('#inLicApp').value || '').trim();
  if (!base || !appId) { licMsg('服务器地址和应用 ID 都要填'); return; }
  try {
    await api('/api/license/config', { method: 'POST', body: { base, app_id: appId } });
    licMsg('服务器已切换', 'ok');
    $('#licCfgPanel').classList.add('hidden');
  } catch (e) {
    licMsg(e.message);
  }
}

function bindLicense() {
  $('#btnActivate').addEventListener('click', doActivate);
  $('#inCard').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); doActivate(); }
  });
  // 输入框不做任何改写：逐字重设 value 会吞字符。
  // 大写与去分隔符统一在提交时做，后端也会 code_norm 归一化。
  $('#btnLicCfg').addEventListener('click', openLicCfg);
  $('#btnLicCfgSave').addEventListener('click', saveLicCfg);
  $('#btnLicCfgBack').addEventListener('click', () => {
    $('#licCfgPanel').classList.add('hidden');
    licMsg('');
  });
}

/* ─────────── 温馨提示弹窗（必须连点 3 次才关） ─────────── */
const NOTICE_TOTAL = 3;
let noticeLeft = NOTICE_TOTAL;

function bindNotice() {
  const mask = $('#noticeModal');
  const btn = $('#noticeClose');
  const num = $('#noticeCount');
  const total = $('#noticeTotal');
  if (!mask || !btn) return;

  if (total) total.textContent = String(NOTICE_TOTAL);
  noticeLeft = NOTICE_TOTAL;
  if (num) { num.textContent = String(noticeLeft); num.classList.remove('done'); }

  btn.addEventListener('click', () => {
    noticeLeft -= 1;

    if (noticeLeft > 0) {
      if (num) num.textContent = String(noticeLeft);
      btn.classList.remove('shake');
      void btn.offsetWidth;          // 强制重排，让动画能重复播放
      btn.classList.add('shake');
      return;
    }

    if (num) { num.textContent = '0'; num.classList.add('done'); }
    mask.classList.remove('show');
    setTimeout(() => { mask.style.display = 'none'; }, 320);
  });
}

function showNotice() {
  const mask = $('#noticeModal');
  if (!mask) return;
  mask.style.display = 'flex';
  requestAnimationFrame(() => requestAnimationFrame(() => mask.classList.add('show')));
}

/* ─────────── 启动 ─────────── */

/* ─────────── 协议自检 ─────────── */

async function probeProtocol() {
  try {
    const r = await api('/api/protocol');
    const p = r.probe || {};
    if (p.verdict === 'suspect') {
      setPill('err', '协议异常');
      toast('云运动疑似已改版，当前版本可能对不上，先看日志页再决定要不要继续', 'err');
    }
  } catch { /* 探针本身失败不打扰使用 */ }
}

async function boot() {
  bind();
  bindLicense();
  bindNotice();
  showNotice();
  setDist(1200);
  setPill('idle', '待机');

  // 第一道门：卡密。没过这道门，后面一个接口都不发。
  const passed = await loadLicense();
  if (!passed) return;

  try {
    const j = await api('/api/session');
    S.moliDir = j.moliDir || '';
    if (j.loggedIn) {
      S.profile = j.profile;
      S.loggedIn = true;
      enterShell();
      probeProtocol();
    } else {
      toLogin();
      startLogPolling();
    }
  } catch (e) {
    toast('本地服务未就绪：' + e.message, 'err');
  }
}

boot();
