/* 工地考勤工资管理 · 前端
   零依赖原生 JS。所有数据都来自本机 127.0.0.1 的本地服务。 */
(function () {
'use strict';

/* ============================ 基础工具 ============================ */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d) => { const n = parseFloat(v); return isNaN(n) ? (d || 0) : n; };
const money = v => (Math.round(num(v) * 100) / 100).toLocaleString('zh-CN',
  { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plain = v => { const n = Math.round(num(v) * 100) / 100; return String(n); };
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

const S = { year: new Date().getFullYear(), meta: null, view: 'attendance', cache: {} };

async function api(path, data) {
  const opt = data ? { method: 'POST', headers: { 'Content-Type': 'application/json' },
                       body: JSON.stringify(data) } : {};
  const r = await fetch(path, opt);
  const j = await r.json().catch(() => ({ error: '返回内容无法解析' }));
  if (!r.ok || j.error) throw new Error(j.error || ('请求失败 ' + r.status));
  return j;
}
const qs = o => Object.keys(o).filter(k => o[k] !== undefined && o[k] !== null && o[k] !== '')
  .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(o[k])).join('&');

/* 搜索框防抖 + 中文输入法保护：避免拼字时候选词被整表重建打断 */
function liveSearch(inp, onCommit) {
  let timer = null, composing = false;
  const fire = () => {
    clearTimeout(timer);
    if (composing) return;
    timer = setTimeout(() => {
      if (composing) return;
      const pos = inp.selectionStart;
      Promise.resolve(onCommit()).then(() => {
        const fresh = document.getElementById(inp.id);
        if (fresh) {
          fresh.focus();
          try { fresh.setSelectionRange(pos, pos); } catch (_) {}
        }
      });
    }, 180);
  };
  inp.addEventListener('compositionstart', () => { composing = true; });
  inp.addEventListener('compositionend', () => { composing = false; fire(); });
  inp.addEventListener('input', fire);
}

let toastTimer = null;
function toast(msg, kind) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast ' + (kind || '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), kind === 'err' ? 4200 : 2000);
}

function modal(html, opts) {
  opts = opts || {};
  const m = $('#modal');
  $('#modalCard').className = 'modal-card' + (opts.wide ? ' wide' : '');
  $('#modalCard').innerHTML = html;
  m.classList.remove('hidden');
  if (opts.onMount) opts.onMount($('#modalCard'));
}
function closeModal() { $('#modal').classList.add('hidden'); $('#modalCard').innerHTML = ''; }
document.addEventListener('click', e => {
  if (e.target.id === 'modal' || e.target.classList.contains('x')) closeModal();
  const t = e.target.closest && e.target.closest('[data-tpl]');
  if (t) { e.preventDefault(); downloadTemplate(t.getAttribute('data-tpl')); }
});

const TPL_FILES = {
  attendance: '考勤导入模板.xlsx',
  attendance_wide: '考勤宽表模板.xlsx',
  advances: '借支导入模板.xlsx',
  expenses: '垫款导入模板.xlsx',
  area: '面积结算导入模板.xlsx'
};
async function downloadTemplate(kind) {
  const url = '/api/template/' + kind;
  const fname = TPL_FILES[kind] || '导入模板.xlsx';
  try {
    const resp = await fetch(url, { credentials: 'same-origin' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const blob = await resp.blob();
    if (!blob.size) throw new Error('empty');
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl; a.download = fname; a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { document.body.removeChild(a); URL.revokeObjectURL(objUrl); } catch (e) {} }, 5000);
    toast('模板已开始下载：' + fname + '（如浏览器未自动保存，可右键下方链接另存为）');
  } catch (err) {
    window.open(url, '_blank');
    toast('已打开模板新窗口，请另存为', 'err');
  }
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

function confirmBox(title, msg, okText, onOk) {
  modal(`<div class="mh"><h3>${esc(title)}</h3><span class="x">×</span></div>
    <div class="mb"><div style="font-size:14px;line-height:1.8">${msg}</div></div>
    <div class="mf"><button class="btn" id="cbCancel">取消</button>
    <button class="btn danger" id="cbOk">${esc(okText || '确定')}</button></div>`,
    { onMount: c => {
      $('#cbCancel', c).onclick = closeModal;
      $('#cbOk', c).onclick = async () => { closeModal(); await onOk(); };
    } });
}

/* ============================ 拼音首字母检索 ============================ */
/* 与后端一致的映射在服务端生成，前端只做匹配；这里直接用后端返回的 pinyin 字段。 */
function workerLabel(w) { return `${esc(w.name)}（${esc(w.code)}）`; }

function workerSearch(list, kw, showAll) {
  kw = (kw || '').trim().toLowerCase();
  // 默认只取前 30 条（下拉联想用）；员工页传 showAll=true 时显示全部
  const cap = showAll ? list.length : 30;
  if (!kw) return list.slice(0, cap);
  const out = [];
  for (const w of list) {
    const name = (w.name || '').toLowerCase();
    const code = (w.code || '').toLowerCase();
    const py = (w.pinyin || '').toLowerCase();
    let score = -1;
    if (py === kw || name === kw || code === kw) score = 0;
    else if (py.startsWith(kw)) score = 1;
    else if (name.startsWith(kw)) score = 2;
    else if (code.startsWith(kw)) score = 3;
    else if (py.indexOf(kw) >= 0) score = 4;
    else if (name.indexOf(kw) >= 0) score = 5;
    else if (code.indexOf(kw) >= 0) score = 6;
    if (score >= 0) out.push([score, w]);
  }
  out.sort((a, b) => a[0] - b[0] || (a[1].code || '').localeCompare(b[1].code || ''));
  return out.slice(0, cap).map(x => x[1]);
}

const round2 = v => Math.round(num(v) * 100) / 100;
/* 出勤格与加班格共用同一预警判定，避免点击刷新后标红不一致 */
const cellWarn = (oth, days, ot) =>
  !!(oth && (num(oth.days) + num(days) > 1 || num(oth.ot) + num(ot) > 8));

/* 红点悬浮说明：优先用后端带项目名的冲突明细，未保存的本地改动用本地数值兜底 */
function cellWarnTip(wid, day, oth, days, ot) {
  const od = num(oth ? oth.days : 0), oo = num(oth ? oth.ot : 0);
  const d = num(days), h = num(ot);
  const reasons = [];
  if (od + d > 1) reasons.push(
    `跨项目出勤合计 ${plain(round2(od + d))} 天 > 1 天（本项目 ${plain(d)} 天 + 其他项目 ${plain(od)} 天）`);
  if (oo + h > 8) reasons.push(
    `当日加班合计 ${plain(round2(oo + h))} 小时 > 8 小时（本项目 ${plain(h)}h + 其他项目 ${plain(oo)}h）`);
  const ds = String(day).padStart(2, '0');
  const serverTip = (ATT.conflictTips || {})[`${wid}|${S.year}-${String(ATT.month).padStart(2, '0')}-${ds}`];
  if (reasons.length) return serverTip ||
    ('⚠ 异常原因：\n' + reasons.join('\n') + '\n汇总按封顶计算（出勤 1 天 / 加班 8 小时），成本按比例分摊。');
  return oth && (od || oo) ? `其他项目：${plain(od)} 天 / 加班 ${plain(oo)}h（未超上限）` : '';
}
/* 刚保存完把后端返回的冲突明细（带项目名）合并进悬浮提示，
   这样新产生的跨项目重复不用刷新页面，悬浮就能看到「生物基地 1天 + 招商蛇口 1天」 */
function mergeConflictTips(w) {
  if (!w) return;
  const tips = ATT.conflictTips || (ATT.conflictTips = {});
  const lines = {};
  (w.duplicate_days || []).forEach(x => {
    const detail = (x.projects || []).map(p => `${p.project_name} ${plain(p.days)}天`).join(' + ');
    (lines[`${x.worker_id}|${x.date}`] = lines[`${x.worker_id}|${x.date}`] || [])
      .push(`跨项目出勤合计 ${plain(x.total_days)} 天 > 1 天（${detail}）`);
  });
  (w.overtime_over || []).forEach(x => {
    const detail = (x.projects || []).map(p => `${p.project_name} ${plain(p.ot_hours)}h`).join(' + ');
    (lines[`${x.worker_id}|${x.date}`] = lines[`${x.worker_id}|${x.date}`] || [])
      .push(`当日加班合计 ${plain(x.total_ot)} 小时 > 8 小时（${detail}）`);
  });
  Object.keys(lines).forEach(k => {
    tips[k] = '⚠ 异常原因：\n' + lines[k].join('\n') +
      '\n汇总按封顶计算（出勤 1 天 / 加班 8 小时），成本按比例分摊。';
  });
}

function localToday() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function codeCmp(a, b) {
  const sa = String(a || '').trim(), sb = String(b || '').trim();
  const na = /^\d+$/.test(sa), nb = /^\d+$/.test(sb);
  if (na && nb) return Number(sa) - Number(sb);
  if (na) return -1;
  if (nb) return 1;
  return sa.localeCompare(sb, 'zh-CN');
}

/* 可搜索下拉：输入框 + 下拉列表（支持方向键 ↑↓ 选择、回车确认） */
function attachPicker(input, list, onPick, placeholder) {
  input.setAttribute('placeholder', placeholder || '姓名 / 编号 / 拼音首字母');
  input.autocomplete = 'off';
  let box = null, items = [], active = 0;
  function close() { if (box) { box.remove(); box = null; items = []; active = 0; } }
  function paintActive() {
    if (!box) return;
    $$('.picker-item', box).forEach((x, i) => x.classList.toggle('act', i === active));
    const cur = $(`.picker-item[data-i="${active}"]`, box);
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  function open() {
    close();
    items = workerSearch(list, input.value);
    active = 0;
    box = document.createElement('div');
    box.className = 'picker-box';
    if (!items.length) {
      box.innerHTML = '<div style="padding:12px 14px;color:#98a2ad;font-size:13px">没有匹配的人员</div>';
    } else {
      box.innerHTML = items.map((w, i) => `<div class="picker-item${i === 0 ? ' act' : ''}" data-i="${i}">
        <span><b>${esc(w.name)}</b></span>
        <span style="color:#98a2ad">${esc(w.code)}${w.dept ? ' · ' + esc(w.dept) : ''}</span></div>`).join('');
      box.addEventListener('mousedown', e => {
        const d = e.target.closest('[data-i]');
        if (!d) return;
        e.preventDefault();
        const w = items[+d.dataset.i];
        input.value = '';
        close();
        onPick(w);
      });
      box.addEventListener('mouseover', e => {
        const d = e.target.closest('[data-i]');
        if (d) { active = +d.dataset.i; paintActive(); }
      });
    }
    const wrap = input.parentElement;
    if (getComputedStyle(wrap).position === 'static') wrap.style.position = 'relative';
    wrap.appendChild(box);
  }
  input.addEventListener('input', open);
  input.addEventListener('focus', open);
  input.addEventListener('blur', () => setTimeout(close, 140));
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' && items.length) {
      e.preventDefault(); active = (active + 1) % items.length; paintActive();
    } else if (e.key === 'ArrowUp' && items.length) {
      e.preventDefault(); active = (active - 1 + items.length) % items.length; paintActive();
    } else if (e.key === 'Escape') {
      close();
    } else if (e.key === 'Enter') {
      const curItems = items.length ? items : workerSearch(list, input.value);
      if (curItems.length) {
        e.preventDefault();
        const chosen = curItems[Math.min(active, curItems.length - 1)];
        input.value = '';
        close();
        onPick(chosen);
      }
    }
  });
}

/* 可搜索项目下拉：输入项目编号或名称关键字快速直达 */
function projectSearch(list, kw) {
  kw = (kw || '').trim().toLowerCase();
  if (!kw) return list.slice(0, 40);
  const out = [];
  for (const p of list) {
    const code = (p.code || '').toLowerCase();
    const name = (p.name || '').toLowerCase();
    let score = -1;
    if (code === kw || name === kw) score = 0;
    else if (code.startsWith(kw)) score = 1;
    else if (name.startsWith(kw)) score = 2;
    else if (name.indexOf(kw) >= 0) score = 3;
    else if (code.indexOf(kw) >= 0) score = 4;
    if (score >= 0) out.push([score, p]);
  }
  out.sort((a, b) => a[0] - b[0] || codeCmp(a[1].code, b[1].code));
  return out.slice(0, 40).map(x => x[1]);
}

function attachProjectPicker(input, list, onPick, placeholder) {
  input.setAttribute('placeholder', placeholder || '输入项目编号或名称');
  input.autocomplete = 'off';
  let box = null, items = [], active = 0;
  function close() { if (box) { box.remove(); box = null; items = []; active = 0; } }
  function paintActive() {
    if (!box) return;
    $$('.picker-item', box).forEach((x, i) => x.classList.toggle('act', i === active));
    const cur = $(`.picker-item[data-i="${active}"]`, box);
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  function open() {
    close();
    items = projectSearch(list, input.value);
    active = 0;
    box = document.createElement('div');
    box.className = 'picker-box';
    if (!items.length) {
      box.innerHTML = '<div style="padding:12px 14px;color:#98a2ad;font-size:13px">没有匹配的项目</div>';
    } else {
      box.innerHTML = items.map((p, i) => `<div class="picker-item${i === 0 ? ' act' : ''}" data-i="${i}">
        <span><b>${esc(p.name)}</b></span>
        <span style="color:#98a2ad">${esc(p.code)}</span></div>`).join('');
      box.addEventListener('mousedown', e => {
        const d = e.target.closest('[data-i]');
        if (!d) return;
        e.preventDefault();
        const p = items[+d.dataset.i];
        input.value = '';
        close();
        onPick(p);
      });
      box.addEventListener('mouseover', e => {
        const d = e.target.closest('[data-i]');
        if (d) { active = +d.dataset.i; paintActive(); }
      });
    }
    const wrap = input.parentElement;
    if (getComputedStyle(wrap).position === 'static') wrap.style.position = 'relative';
    wrap.appendChild(box);
  }
  input.addEventListener('input', open);
  input.addEventListener('focus', open);
  input.addEventListener('blur', () => setTimeout(close, 140));
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' && items.length) {
      e.preventDefault(); active = (active + 1) % items.length; paintActive();
    } else if (e.key === 'ArrowUp' && items.length) {
      e.preventDefault(); active = (active - 1 + items.length) % items.length; paintActive();
    } else if (e.key === 'Escape') {
      close();
    } else if (e.key === 'Enter') {
      const curItems = items.length ? items : projectSearch(list, input.value);
      if (curItems.length) {
        e.preventDefault();
        const chosen = curItems[Math.min(active, curItems.length - 1)];
        input.value = '';
        close();
        onPick(chosen);
      }
    }
  });
}

/* ============================ 导航 ============================ */
const VIEWS = {
  'attendance': { title: '考勤录入', render: b => viewAttendance(b) },
  'funds': { title: '借支 / 垫款登记', render: b => viewFunds(b) },
  'area': { title: '按面积结算', render: b => viewArea(b) },
  'r-month': { title: '按月统计劳务出勤', render: b => window.KQReports.viewMonth(b) },
  'r-project': { title: '按项目统计年度出勤', render: b => window.KQReports.viewProject(b) },
  'r-person': { title: '按个人统计出勤与工资', render: b => window.KQReports.viewPerson(b) },
  'r-cost': { title: '年度项目劳务成本汇总', render: b => window.KQReports.viewCost(b) },
  'r-monthly-pay': { title: '月度应发劳务工资（当月发放）', render: b => window.KQReports.viewMonthlyPayroll(b) },
  'r-payroll': { title: '年度应发个人劳务工资', render: b => window.KQReports.viewPayroll(b) },
  'workers': { title: '员工与单价', render: b => viewWorkers(b) },
  'projects': { title: '项目', render: b => viewProjects(b) },
  'backup': { title: '备份与恢复', render: b => viewBackup(b) },
};

async function go(view) {
  if (!VIEWS[view]) view = 'attendance';
  S.view = view;
  $$('.nav-item').forEach(a => a.classList.toggle('on', a.dataset.view === view));
  $('#viewTitle').textContent = VIEWS[view].title;
  const box = $('#view');
  box.classList.toggle('view-att', view === 'attendance');
  box.innerHTML = '<div class="empty">加载中…</div>';
  try {
    await VIEWS[view].render(box);
  } catch (e) {
    box.innerHTML = `<div class="card"><div class="card-b"><div class="chip chip-err">出错了</div>
      <div style="margin-top:10px">${esc(e.message)}</div></div></div>`;
  }
  refreshAlertChip();
}

function renderYearOptions() {
  const sel = $('#globalYear');
  if (!S.meta || !sel) return;
  sel.innerHTML = S.meta.years.map(y =>
    `<option value="${y}" ${+y === S.year ? 'selected' : ''}>${y} 年</option>`).join('');
}

async function loadMeta() {
  S.meta = await api('/api/meta?' + qs({ year: S.year }));
  if (!S.yearLocked && S.meta.default_year && S.meta.default_year !== S.year) {
    // 首次启动：以服务器当前自然年为准（避免本机时钟不准）
    S.year = S.meta.default_year;
    if (S.meta.year !== S.year) S.meta = await api('/api/meta?' + qs({ year: S.year }));
  }
  renderYearOptions();
}

// 页面长期开着跨年、或从后台切回来时刷新年份列表，保证新一年自动出现、数据可随时刷新
async function refreshYears() {
  try {
    const m = await api('/api/meta?' + qs({ year: S.year }));
    const listChanged = JSON.stringify(m.years) !== JSON.stringify((S.meta && S.meta.years) || []);
    const rollover = !S.yearLocked && m.default_year && m.default_year !== S.year;
    if (!listChanged && !rollover) return;
    S.meta = m;
    if (rollover) {
      S.year = m.default_year;
      ATT.added = []; ATT.cur = null;
      if (m.year_last_month) ATT.month = m.year_last_month;
      await go(S.view);
    }
    renderYearOptions();
  } catch (e) { /* 忽略瞬时网络异常 */ }
}

async function refreshAlertChip() {
  try {
    const o = await api('/api/overview?' + qs({ year: S.year }));
    S.overview = o;
    const chip = $('#alertChip');
    const bad = o.dup_count + o.ot_over_count + o.missing_rate;
    if (bad > 0) {
      chip.className = 'chip chip-warn';
      chip.textContent = `${o.dup_count} 处重复考勤 · ${o.ot_over_count} 处加班超8小时 · ${o.missing_rate} 人缺单价`;
      chip.style.cursor = 'pointer';
      chip.onclick = showConflicts;
    } else {
      chip.className = 'chip chip-ok';
      chip.textContent = '数据无异常';
      chip.onclick = null;
    }
  } catch (e) { /* 忽略 */ }
}

/* ============================ 查重面板 ============================ */
async function showConflicts() {
  const c = await api('/api/conflicts?' + qs({ year: S.year }));
  const block = (title, arr, fmt, empty) => `
    <div class="sect-title">${title} <span class="chip ${arr.length ? 'chip-err' : 'chip-ok'}">${arr.length}</span></div>
    ${arr.length ? `<div class="tw" style="margin-bottom:6px"><table>
      <thead><tr><th>日期</th><th>姓名</th><th>明细（点击项目直接去修改）</th></tr></thead><tbody>
      ${arr.map(fmt).join('')}</tbody></table></div>` : `<div class="muted" style="margin-bottom:6px">${empty}</div>`}`;

  const fmtProjLink = (p, date, wid) => {
    const m = parseInt(String(date).slice(5, 7), 10);
    const label = `${esc(p.project_name)} 记 ${plain(p.days)} 天` + (p.ot_hours ? ` / 加班 ${plain(p.ot_hours)}h` : '');
    return `<button class="link-btn" data-jump="${p.project_id}" data-jm="${m}" data-jw="${wid}" title="跳转到考勤录入修改">${label}</button>`;
  };
  const fmtDup = x => `<tr><td>${esc(x.date)}</td><td><b>${esc(x.worker_name)}</b></td>
    <td>${x.projects.map(p => fmtProjLink(p, x.date, x.worker_id)).join('；')}
      <span class="chip chip-err" style="margin-left:6px">合计 ${plain(x.total_days)} 天 → 按 1 天计</span></td></tr>`;
  const fmtOt = x => `<tr><td>${esc(x.date)}</td><td><b>${esc(x.worker_name)}</b></td>
    <td>${x.projects.map(p => fmtProjLink(p, x.date, x.worker_id)).join('；')}
      <span class="chip chip-err" style="margin-left:6px">合计 ${plain(x.total_ot)}h → 按 8h 计</span></td></tr>`;
  const fmtRate = x => `<tr><td>—</td><td><b>${esc(x.worker_name)}</b>（${esc(x.worker_code)}）</td>
    <td><span class="chip chip-warn">未设置日/小时单价</span>
      <button class="link-btn" style="margin-left:8px" data-rate-jump="${esc(x.worker_name)}">去补录单价</button></td></tr>`;

  modal(`<div class="mh"><h3>${S.year} 年数据查重检查</h3><span class="x">×</span></div>
    <div class="mb">
      <div class="help" style="margin-bottom:14px">
        <b>规则：</b>同一个人同一天最多记 <b>1 天</b>考勤；同一天加班合计最多 <b>8 小时</b>。
        超出部分系统会自动截断并在这里列出，<b>点击项目名称可直接跳到考勤录入页修改</b>。
        项目成本按各项目原始记录的比例分摊，所以<b>项目成本合计 = 个人应发合计</b>，不会重复计钱。
      </div>
      ${block('重复考勤（同一天多个项目）', c.duplicate_days, fmtDup, '没有重复考勤')}
      ${block('加班超过 8 小时', c.overtime_over, fmtOt, '没有超时的加班记录')}
      ${block('缺单价', c.missing_rate, fmtRate, '所有出勤人员都已设置单价')}
    </div>
    <div class="mf"><button class="btn primary" id="cfClose">知道了</button></div>`,
    { wide: true, onMount: m => {
      $('#cfClose', m).onclick = closeModal;
      $$('[data-jump]', m).forEach(b => b.onclick = () => {
        closeModal();
        jumpToAttendance(+b.dataset.jump, +b.dataset.jm, +b.dataset.jw);
      });
      $$('[data-rate-jump]', m).forEach(b => b.onclick = () => {
        closeModal();
        workerKw = b.dataset.rateJump || '';
        workerFilter = 'no_rate';
        go('workers');
      });
    } });
}

/* 跨页面跳转辅助 */
function jumpToAttendance(projectId, month, workerId) {
  ATT.projectId = projectId || ATT.projectId;
  ATT.month = month || ATT.month;
  ATT.focusWid = workerId || null;
  ATT.added = [];
  go('attendance');
}

/* ============================ 视图：考勤录入 ============================ */
const ATT = { projectId: null, month: new Date().getMonth() + 1, rows: [], days: 31,
              added: [], cur: null, saving: false, showAll: false, sel: new Set(),
              otherAll: {}, prevWorkerIds: [], conflictTips: {}, focusWid: null,
              brush: null };

async function viewAttendance(box) {
  const meta = S.meta;
  if (!ATT.projectId || !meta.projects.some(p => p.id === ATT.projectId)) {
    ATT.projectId = meta.projects.length ? meta.projects[0].id : null;
  }
  box.innerHTML = `
    <div class="card"><div class="card-b">
      <div class="att-toolbar">
        <div class="fld"><label>项目（可搜编号/名称）</label>
          <div style="display:flex;gap:6px;align-items:center">
            <select id="attProject" style="min-width:190px;max-width:260px"></select>
            <div style="position:relative"><input id="attProjPick" style="width:130px" placeholder="编号直达"></div>
          </div>
        </div>
        <div class="fld"><label>月份</label>
          <div class="month-nav">
            <button class="btn sm" id="attPrevM" title="上个月">‹</button>
            <select id="attMonth">${Array.from({ length: 12 }, (_, i) =>
              `<option value="${i + 1}" ${i + 1 === ATT.month ? 'selected' : ''}>${i + 1} 月</option>`).join('')}</select>
            <button class="btn sm" id="attNextM" title="下个月">›</button>
          </div>
        </div>
        <div class="fld"><label>添加人员（打姓名首字母即可）</label>
          <div style="position:relative"><input id="attAdd" style="width:200px"></div></div>
        <div class="fld"><label>&nbsp;</label>
          <button class="btn sm" id="attImportPrev" title="把上个月在这个项目干活的人员一键加进来">引入上月人员</button></div>
        <div class="fld"><label>&nbsp;</label>
          <div class="btn-row" style="gap:5px">
            <a class="btn sm" href="/api/template/attendance" data-tpl="attendance" style="text-decoration:none">下载模板</a>
            <button class="btn sm" id="attImport">导入 Excel</button>
            <button class="btn sm" id="attBatch">批量操作</button>
          </div></div>
        <div class="fld" style="flex:1"></div>
        <div class="fld"><label>&nbsp;</label>
          <span id="attStatus" class="muted"></span></div>
      </div>

      ${(() => { let d = false; try { d = localStorage.getItem('kq_att_guide_done') === '1'; } catch (e) {} return d ? '' : `
      <div id="attGuide" class="card" style="margin:10px 0 0;background:#f0f7ff;border:1px solid #cfe3ff">
        <div class="card-b" style="padding:10px 14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div style="font-size:13px;line-height:1.7">
            <b style="color:#1f528f">考勤模板已简化：一人一天一行，只填 4 列</b>
            <span class="muted">（日期、项目、姓名、出勤；加班有才填，休息不用写）</span>
            <div style="margin-top:6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <a class="btn sm primary" href="/api/template/attendance" data-tpl="attendance" style="text-decoration:none">下载极简模板</a>
              <button class="btn sm" id="attGuideDemo" type="button">看一行填写示例</button>
              <span class="muted" style="font-size:12px">填好点「导入 Excel」即可</span>
            </div>
          </div>
          <span class="x" id="attGuideClose" title="不再显示" style="cursor:pointer;color:#98a2ad;font-size:16px">×</span>
        </div></div>`; })()}

      <div class="quick">
        <span class="tip"><b>快速录入</b>　勾选左侧方框（或点一下姓名），再输入日期范围：</span>
        <input id="qRange" style="width:170px" placeholder="例：1-5 或 1-5,8,10-12">
        <select id="qMode">
          <option value="1">记全天 √</option>
          <option value="0.5">记半天 半</option>
          <option value="0">清除出勤（保留加班）</option>
          <option value="ot">加班小时</option>
        </select>
        <input id="qOt" class="hidden" placeholder="加班小时" style="width:92px">
        <button class="btn primary sm" id="qApply">应用</button>
        <button class="btn sm" id="qAllFull" title="给选中的人整月标全勤">整月全勤</button>
        <button class="btn sm" id="qWeekdays" title="给选中的人工作日（周一至周五）标全勤">工作日全勤</button>
        <span class="brush-bar" id="brushBar" title="先选一种画笔，再到表格里按住鼠标横向拖动，拖过的格子全部涂成这一种（再点一次退出）">
          <span class="bl">拖动涂抹</span>
          <button type="button" class="brush-chip ${ATT.brush === 1 ? 'on' : ''}" data-brush="1">√ 全天</button>
          <button type="button" class="brush-chip ${ATT.brush === 0.5 ? 'on' : ''}" data-brush="0.5">半 半天</button>
          <button type="button" class="brush-chip ${ATT.brush === 'clear' ? 'on' : ''}" data-brush="clear">清空</button>
        </span>
        <span class="brush-tip hidden" id="brushTip"></span>
        <button class="btn sm" id="attHelp" title="查看所有快捷录入技巧">? 快捷技巧</button>
        <span class="tip" id="qTarget">当前：未选中</span>
      </div>

      <div class="mini-stats" id="attStats"></div>

      <div class="att-wrap" id="attWrap"></div>

      <div class="help" style="margin-top:10px;display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap">
        <span><b>快捷操作</b>　· 单击格子：空 → <b>√</b> 全天 → <b>半</b> 半天 → 空　· 右键 = 直接半天
          · <b>拖动涂抹</b>：先点上面「√ 全天 / 半 半天 / 清空」选画笔，再按住鼠标横向拖，<b>一拖一片</b>
          · 红格 = 跨项目重复或加班超 8 小时，悬浮看原因</span>
        <button class="link-btn" id="attHelp2" style="white-space:nowrap">查看全部快捷技巧 →</button>
      </div>
    </div></div>`;

  const ps = $('#attProject');
  ps.innerHTML = meta.projects.length
    ? meta.projects.map(p => `<option value="${p.id}" ${p.id === ATT.projectId ? 'selected' : ''}>${esc(p.code)} · ${esc(p.name)}</option>`).join('')
    : '<option value="">（还没有项目）</option>';
  ps.onchange = () => { ATT.projectId = +ps.value || null; ATT.added = []; loadGrid(); };
  attachProjectPicker($('#attProjPick'), meta.projects, p => {
    ATT.projectId = p.id; ps.value = String(p.id); ATT.added = []; loadGrid();
  }, '输编号/名');

  $('#attMonth').onchange = e => { ATT.month = +e.target.value; ATT.added = []; loadGrid(); };
  $('#attPrevM').onclick = () => {
    if (ATT.month > 1) { ATT.month--; $('#attMonth').value = String(ATT.month); ATT.added = []; loadGrid(); }
  };
  $('#attNextM').onclick = () => {
    if (ATT.month < 12) { ATT.month++; $('#attMonth').value = String(ATT.month); ATT.added = []; loadGrid(); }
  };

  $('#attImport').onclick = () => importDialog('attendance', '考勤', '先清空模板中涉及项目对应月份的原有考勤', loadGrid);
  $('#attBatch').onclick = () => attBatchDialog(loadGrid);
  if ($('#attGuideDemo')) $('#attGuideDemo').onclick = attDemoDialog;
  if ($('#attGuideClose')) $('#attGuideClose').onclick = () => {
    try { localStorage.setItem('kq_att_guide_done', '1'); } catch (e) {}
    const g = $('#attGuide'); if (g) g.remove();
  };

  $('#attImportPrev').onclick = () => {
    const existing = new Set(ATT.rows.concat(ATT.added).map(r => r.worker_id));
    const missing = (ATT.prevWorkerIds || []).filter(id => !existing.has(id));
    if (!missing.length) { toast('上月人员已全部在本表中'); return; }
    let n = 0;
    missing.forEach(wid => {
      const w = meta.workers.find(x => x.id === wid);
      if (!w) return;
      ATT.added.push({
        worker_id: w.id, worker_code: w.code, worker_name: w.name,
        job: w.job, dept: w.dept, cells: {},
        other: (ATT.otherAll && ATT.otherAll[String(w.id)]) || {},
        days: 0, ot: 0,
      });
      n++;
    });
    if (n) { renderGrid(); toast(`已引入上月 ${n} 人`, 'ok'); }
  };

  attachPicker($('#attAdd'), meta.workers, w => {
    if (ATT.rows.concat(ATT.added).some(r => r.worker_id === w.id)) {
      const tr = $(`tr[data-wid="${w.id}"]`);
      if (tr) { tr.scrollIntoView({ block: 'center' }); flashRow(w.id); }
      ATT.cur = w.id; updateTarget();
      toast(w.name + ' 已在本表');
      return;
    }
    ATT.added.push({
      worker_id: w.id, worker_code: w.code, worker_name: w.name,
      job: w.job, dept: w.dept, cells: {},
      other: (ATT.otherAll && ATT.otherAll[String(w.id)]) || {},
      days: 0, ot: 0,
    });
    ATT.cur = w.id;
    renderGrid();
    const tr = $(`tr[data-wid="${w.id}"]`);
    if (tr) tr.scrollIntoView({ block: 'center' });
    flashRow(w.id);
  });

  $('#qMode').onchange = e => $('#qOt').classList.toggle('hidden', e.target.value !== 'ot');
  $('#qApply').onclick = applyQuick;
  $('#qAllFull').onclick = () => {
    if (!attTargets().length) { toast('请先勾选左侧方框，或点一下姓名', 'err'); return; }
    $('#qRange').value = `1-${ATT.days}`;
    $('#qMode').value = '1';
    $('#qOt').classList.add('hidden');
    applyQuick();
  };
  $('#qWeekdays').onclick = () => {
    if (!attTargets().length) { toast('请先勾选左侧方框，或点一下姓名', 'err'); return; }
    const wds = [];
    for (let d = 1; d <= ATT.days; d++) {
      const wd = new Date(S.year, ATT.month - 1, d).getDay();
      if (wd !== 0 && wd !== 6) wds.push(d);
    }
    $('#qRange').value = wds.join(',');
    $('#qMode').value = '1';
    $('#qOt').classList.add('hidden');
    applyQuick();
  };
  $('#qRange').addEventListener('keydown', e => { if (e.key === 'Enter') applyQuick(); });
  $('#qOt').addEventListener('keydown', e => { if (e.key === 'Enter') applyQuick(); });

  // 拖动涂抹画笔：选一种，按住鼠标横向拖，拖过的格子全涂成这一种（再点一次退出）
  const syncBrush = () => {
    $$('#brushBar .brush-chip').forEach(b =>
      b.classList.toggle('on', String(ATT.brush) === b.dataset.brush));
    const tip = $('#brushTip');
    const wrap = $('#attWrap');
    if (wrap) wrap.classList.toggle('brush-mode', !!ATT.brush);
    if (tip) {
      if (!ATT.brush) { tip.classList.add('hidden'); tip.textContent = ''; }
      else {
        const nm = ATT.brush === 1 ? '√ 全天' : ATT.brush === 0.5 ? '半 半天' : '清空';
        tip.classList.remove('hidden');
        tip.innerHTML = `画笔：<b>${nm}</b> · 在表格里按住鼠标横向拖（再点按钮退出）`;
      }
    }
  };
  $$('#brushBar .brush-chip').forEach(b => {
    b.onclick = () => {
      const v = b.dataset.brush === 'clear' ? 'clear' : Number(b.dataset.brush);
      ATT.brush = (ATT.brush === v) ? null : v;
      syncBrush();
    };
  });
  syncBrush();
  $('#attHelp').onclick = attHelpDialog;
  if ($('#attHelp2')) $('#attHelp2').onclick = attHelpDialog;

  if (!meta.projects.length) {
    $('#attWrap').innerHTML = '<div class="empty">还没有项目，请先到「项目」里添加</div>';
    return;
  }
  await loadGrid();
}

function flashRow(wid) {
  const tr = $(`tr[data-wid="${wid}"]`);
  if (!tr) return;
  tr.style.transition = 'background .5s';
  $$('td', tr).forEach(td => td.style.background = '#fff8e8');
  setTimeout(() => $$('td', tr).forEach(td => td.style.background = ''), 900);
}

async function loadGrid() {
  const st = $('#attStatus');
  if (st) st.textContent = '加载中…';
  const d = await api('/api/attendance?' + qs({
    year: S.year, month: ATT.month, project_id: ATT.projectId,
    show_all: ATT.showAll ? 1 : 0,
  }));
  ATT.days = d.days_in_month;
  ATT.rows = d.rows.map(r => normalizeRow(r));
  ATT.otherAll = d.other_all || {};
  ATT.prevWorkerIds = d.prev_worker_ids || [];
  ATT.conflictTips = d.conflict_tips || {};
  ATT.added = ATT.added.filter(a => !ATT.rows.some(r => r.worker_id === a.worker_id));
  ATT.sel = new Set([...ATT.sel].filter(id =>
    ATT.rows.concat(ATT.added).some(r => r.worker_id === id)));
  ATT.added.forEach(a => { a.other = ATT.otherAll[String(a.worker_id)] || {}; });
  ATT.cur = ATT.focusWid || null;
  renderGrid();
  if (ATT.focusWid) {
    const tr = $(`tr[data-wid="${ATT.focusWid}"]`);
    if (tr) { tr.scrollIntoView({ block: 'center' }); flashRow(ATT.focusWid); }
    ATT.focusWid = null;
  }
  if (st) st.textContent = '';
}

function normalizeRow(r) {
  r.cells = r.cells || {};
  r.other = r.other || {};
  return r;
}

function updateAttStats() {
  const el = $('#attStats');
  if (!el) return;
  const rows = ATT.rows.concat(ATT.added);
  const totDays = round2(rows.reduce((s, r) => s + num(r.days), 0));
  const totOt = round2(rows.reduce((s, r) => s + num(r.ot), 0));
  let warns = 0;
  rows.forEach(r => {
    for (let d = 1; d <= ATT.days; d++) {
      const c = r.cells[d] || {};
      const oth = r.other[d];
      if (cellWarn(oth, num(c.days), num(c.ot))) warns++;
    }
  });
  const btnPrev = $('#attImportPrev');
  if (btnPrev) {
    const existing = new Set(rows.map(r => r.worker_id));
    const miss = (ATT.prevWorkerIds || []).filter(id => !existing.has(id)).length;
    btnPrev.textContent = miss ? `引入上月人员 (${miss})` : '引入上月人员';
    btnPrev.disabled = !miss;
  }
  el.innerHTML = `
    <span>本项目人数 <b>${rows.length}</b></span>
    <span>合计出勤 <b>${plain(totDays)}</b> 天</span>
    <span>合计加班 <b>${plain(totOt)}</b> h</span>
    ${warns ? `<span class="err-txt">异常格 <b>${warns}</b></span>` : '<span style="color:var(--ok)">无跨项目冲突</span>'}
    <span style="flex:1"></span>
    <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer">
      <input type="checkbox" id="attShowAll" ${ATT.showAll ? 'checked' : ''}>
      显示本月其他项目人员
    </label>`;
  const cb = $('#attShowAll');
  if (cb) cb.onchange = e => { ATT.showAll = e.target.checked; loadGrid(); };
}

function renderGrid() {
  const wrap = $('#attWrap');
  if (!wrap) return;
  const rows = ATT.rows.concat(ATT.added);
  updateAttStats();
  if (!rows.length) {
    const hasPrev = (ATT.prevWorkerIds || []).length > 0;
    wrap.innerHTML = `<div class="empty">这个项目 ${ATT.month} 月还没有考勤。<br>
      ${hasPrev ? '可以点击上方「<b>引入上月人员</b>」一键带入，或' : '请在'}上方「添加人员」里输入姓名或拼音首字母（例如打 <b>gyc</b> 找龚友超）把人加进来。</div>`;
    updateTarget();
    return;
  }
  const dim = ATT.days;
  const rateMap = {};
  (S.meta.workers || []).forEach(w => { rateMap[w.id] = (w.day_rate > 0 || w.hour_rate > 0); });
  let h1 = '', h2 = '';
  for (let d = 1; d <= dim; d++) {
    const wd = new Date(S.year, ATT.month - 1, d).getDay();
    const wknd = wd === 0 || wd === 6;
    h1 += `<th class="${wknd ? 'wknd' : ''}">${d}</th>`;
    h2 += `<th class="${wknd ? 'wknd' : ''}">${WEEK[wd]}</th>`;
  }

  const body = rows.map(r => {
    let c1 = '', c2 = '';
    for (let d = 1; d <= dim; d++) {
      const cell = r.cells[d] || {};
      const oth = r.other[d];
      const days = num(cell.days);
      const ot = num(cell.ot);
      const cls = days === 1 ? 'd1' : days === 0.5 ? 'dh' : '';
      const mk = days === 1 ? '√' : days === 0.5 ? '半' : '';
      const warn = cellWarn(oth, days, ot);
      const tip = cellWarnTip(r.worker_id, d, oth, days, ot);
      c1 += `<td class="cell ${cls} ${warn ? 'warn' : ''}" data-wid="${r.worker_id}" data-day="${d}"
        data-kind="days" data-tip="${esc(tip)}">${warn ? '<i class="wdot"></i>' : ''}<span class="mk">${mk}</span></td>`;
      c2 += `<td class="cell otcell ${warn ? 'warn' : ''}" data-wid="${r.worker_id}" data-day="${d}"
        data-kind="ot" data-tip="${esc(tip)}">
        <input type="text" inputmode="decimal" data-wid="${r.worker_id}" data-day="${d}"
          value="${ot ? plain(ot) : ''}" placeholder=""></td>`;
    }
    const picked = ATT.sel.has(r.worker_id);
    const curCls = ATT.cur === r.worker_id ? 'style="box-shadow:inset 3px 0 0 #1f6feb"' : '';
    const missRate = !rateMap[r.worker_id];
    const pcls = (picked ? ' picked' : '') + (ATT.cur === r.worker_id ? ' is-cur' : '');
    return `<tr class="day-row${pcls}" data-wid="${r.worker_id}">
        <td class="hd" ${curCls} data-pick="${r.worker_id}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <span><input type="checkbox" class="att-ck" data-wid="${r.worker_id}"
              ${ATT.sel.has(r.worker_id) ? 'checked' : ''} title="勾选用于批量操作" style="margin-right:4px">
              <b style="font-size:13.5px">${esc(r.worker_name)}</b>
              <span style="color:#98a2ad;font-size:11.5px"> ${esc(r.worker_code)}</span>
              ${missRate ? '<span class="badge-miss" title="未设置单价">缺价</span>' : ''}</span>
            <span class="x" data-del="${r.worker_id}" title="清空此人本月考勤" style="font-size:15px">×</span>
          </div>
        </td>
        ${c1}<td class="sum" data-sum="days">${plain(r.days)}</td>
      </tr>
      <tr class="ot-row${picked ? ' picked' : ''}" data-wid="${r.worker_id}">
        <td class="hd" style="padding-left:22px;color:#98a2ad;font-size:11.5px">加班小时</td>
        ${c2}<td class="sum" data-sum="ot">${plain(r.ot)}</td>
      </tr>`;
  }).join('');

  wrap.innerHTML = `<table class="att"><thead>
      <tr><th class="hd" rowspan="2" style="text-align:left">
        <label style="display:flex;align-items:center;gap:5px;cursor:pointer;white-space:nowrap">
          <input type="checkbox" id="attAllCk" title="全选 / 取消全选">姓名 / 编号</label></th>${h1}<th rowspan="2">出勤</th></tr>
      <tr class="wk">${h2}</tr>
    </thead><tbody>${body}</tbody></table>`;
  bindGrid();
  syncAttAllCk();
  updateTarget();
}

/* 勾选状态 = 快速录入 / 批量操作的对象：勾了就直接作用于这些人，不必再点姓名 */
function attTargets() {
  const all = ATT.rows.concat(ATT.added);
  let ids = all.filter(r => ATT.sel.has(r.worker_id)).map(r => r.worker_id);
  if (!ids.length && ATT.cur && all.some(r => r.worker_id === ATT.cur)) ids = [ATT.cur];
  return ids;
}

function syncAttAllCk() {
  const ck = $('#attAllCk');
  if (!ck) return;
  const all = ATT.rows.concat(ATT.added).map(r => r.worker_id);
  const n = all.filter(id => ATT.sel.has(id)).length;
  ck.checked = all.length > 0 && n === all.length;
  ck.indeterminate = n > 0 && n < all.length;
}

/* 勾选/取消后，只更新相关行的样式与“将应用到”提示，不重绘表格 */
function markPicked() {
  $$('#attWrap tr.day-row, #attWrap tr.ot-row').forEach(tr => {
    tr.classList.toggle('picked', ATT.sel.has(+tr.dataset.wid));
  });
  syncAttAllCk();
  updateTarget();
}

function updateTarget() {
  const el = $('#qTarget');
  if (!el) return;
  const all = ATT.rows.concat(ATT.added);
  const checked = all.filter(r => ATT.sel.has(r.worker_id));
  if (checked.length) {
    const names = checked.slice(0, 3).map(r => r.worker_name).join('、');
    el.innerHTML = `<span class="tgt-on">已选 <b>${checked.length}</b> 人：${esc(names)}${checked.length > 3 ? ' 等' : ''}</span>`
      + ` <a href="javascript:;" id="qUnpick" style="color:#1f6feb;text-decoration:underline">取消勾选</a>`;
    const un = $('#qUnpick');
    if (un) un.onclick = () => {
      ATT.sel.clear(); ATT.cur = null;
      $$('#attWrap .att-ck').forEach(c => { c.checked = false; });
      $$('#attWrap .hd').forEach(h => { h.style.boxShadow = ''; });
      markPicked();
    };
    return;
  }
  const r = all.find(x => x.worker_id === ATT.cur);
  el.innerHTML = r
    ? `<span class="tgt-on">已选：<b>${esc(r.worker_name)}</b></span>`
    : '<span class="tgt-off">未选中：勾选左侧方框，或点一下姓名</span>';
}

function findRow(wid) {
  return ATT.rows.concat(ATT.added).find(r => r.worker_id === +wid);
}

function setCell(wid, day, kind, val) {
  const r = findRow(wid);
  if (!r) return;
  const c = r.cells[day] || (r.cells[day] = { days: 0, ot: 0 });
  if (kind === 'days') c.days = val; else c.ot = val;
  r.days = round2(Object.values(r.cells).reduce((s, x) => s + num(x.days), 0));
  r.ot = round2(Object.values(r.cells).reduce((s, x) => s + num(x.ot), 0));
}

function refreshCell(td) {
  const wid = +td.dataset.wid, day = +td.dataset.day;
  const r = findRow(wid);
  if (!r) return;
  const c = r.cells[day] || { days: 0, ot: 0 };
  const oth = r.other[day];
  const warn = cellWarn(oth, num(c.days), num(c.ot));
  const tip = cellWarnTip(wid, day, oth, num(c.days), num(c.ot));
  if (td.dataset.kind === 'days') {
    const days = num(c.days);
    td.className = 'cell ' + (days === 1 ? 'd1' : days === 0.5 ? 'dh' : '') +
      (warn ? ' warn' : '');
    td.dataset.tip = tip;
    td.innerHTML = (warn ? '<i class="wdot"></i>' : '') +
      `<span class="mk">${days === 1 ? '√' : days === 0.5 ? '半' : ''}</span>`;
  } else {
    td.classList.toggle('warn', warn);
    td.dataset.tip = tip;
  }
  // 同步这一行两行的合计
  $$(`tr[data-wid="${wid}"]`).forEach(t => {
    const s = $('[data-sum]', t);
    if (s) s.textContent = plain(t.classList.contains('ot-row') ? r.ot : r.days);
  });
}

/* 保存一批单元格 */
let saveChain = Promise.resolve();
function saveCells(changes) {
  // 兜底：丢弃不合法（缺日期/缺人员）的条目，避免把 day=null 发给后端造成整批保存失败
  const ok = (changes || []).filter(c => c && Number.isFinite(+c.day) && +c.day >= 1 && +c.day <= 31
    && Number.isFinite(+c.worker_id) && +c.worker_id > 0);
  if (!ok.length) return Promise.resolve();
  changes = ok;
  const st = $('#attStatus');
  if (st) st.innerHTML = '<span class="chip chip-info">保存中…</span>';
  saveChain = saveChain.then(async () => {
    try {
      const res = await api('/api/attendance/save', {
        project_id: ATT.projectId, year: S.year, month: ATT.month, cells: changes });
      const w = res.warnings || {};
      mergeConflictTips(w);
      // 刚保存的异常格：立刻把悬浮提示刷新成带项目名的明细（否则要等下次点击/刷新）
      const ym = `${S.year}-${String(ATT.month).padStart(2, '0')}`;
      [...(w.duplicate_days || []), ...(w.overtime_over || [])].forEach(x => {
        if (!x.date || String(x.date).slice(0, 7) !== ym) return;
        if (!findRow(x.worker_id)) return;
        const day = +String(x.date).slice(8, 10);
        ['days', 'ot'].forEach(kind => {
          const td = $(`.cell[data-kind="${kind}"][data-wid="${x.worker_id}"][data-day="${day}"]`);
          if (td) refreshCell(td);
        });
      });
      const n = (w.duplicate_days || []).length + (w.overtime_over || []).length;
      if (st) st.innerHTML = n
        ? `<span class="chip chip-warn" style="cursor:pointer">已保存 · ${n} 处异常</span>`
        : '<span class="chip chip-ok">已保存</span>';
      if (st && n) st.firstChild.onclick = showConflicts;
      refreshAlertChip();
      return res;
    } catch (e) {
      // 保存失败必须把界面回滚到数据库真实状态，否则格子显示已改、库里却没存
      try { await loadGrid(); } catch (_) {}
      if (st) st.innerHTML = `<span class="chip chip-err">保存失败：${esc(e.message)}</span>`;
      toast('保存失败：' + e.message, 'err');
    }
  });
  return saveChain;
}

/* 事件用委托，只在容器上绑定一次。renderGrid 会反复重绘表格内容，
   如果每次都重新 addEventListener，一次点击会被处理多次（0→1→0.5→0）。
   所以这里用 __kqBound 标记，document 上的 mouseup 也只保留一个。 */
let _mouseupHandler = null;

function bindGrid() {
  const wrap = $('#attWrap');
  if (!wrap || wrap.__kqBound) return;
  wrap.__kqBound = true;
  let paint = null;   // {kind, val, wid, cells}

  // 异常格悬浮气泡：即时显示具体原因（含涉及的项目与数值），不依赖系统 title 的延迟
  let tipEl = null;
  const hideTip = () => { if (tipEl) tipEl.style.display = 'none'; };
  const showTip = (td, x, y) => {
    const txt = td.dataset.tip || '';
    if (!txt) { hideTip(); return; }
    if (!tipEl) {
      tipEl = document.createElement('div');
      tipEl.id = 'cellTip';
      tipEl.style.cssText = 'position:fixed;z-index:9999;pointer-events:none;max-width:380px;' +
        'background:#243040;color:#fff;font-size:12px;line-height:1.65;padding:9px 12px;' +
        'border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,.22);white-space:pre-line;display:none';
      document.body.appendChild(tipEl);
    }
    tipEl.textContent = txt;
    tipEl.style.display = 'block';
    const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    let left = x + 14, top = y + 14;
    if (left + w > window.innerWidth - 8) left = x - w - 14;
    if (top + h > window.innerHeight - 8) top = y - h - 14;
    tipEl.style.left = Math.max(8, left) + 'px';
    tipEl.style.top = Math.max(8, top) + 'px';
  };
  // 把经过的格子涂成当前画笔/起点状态（同一行内连续涂抹）
  const paintOver = td => {
    if (!paint || !td || td.dataset.kind !== 'days') return;
    const wid = +td.dataset.wid, day = +td.dataset.day;
    if (wid !== paint.wid) return;
    const last = paint.cells[paint.cells.length - 1];
    const step = day >= last ? 1 : -1;
    for (let d = last + step; d !== day + step; d += step) {
      if (d < 1 || d > ATT.days || paint.cells.indexOf(d) >= 0) continue;
      paint.cells.push(d);
      setCell(wid, d, 'days', paint.val);
      const cellTd = wrap.querySelector(`.cell[data-kind="days"][data-wid="${wid}"][data-day="${d}"]`);
      if (cellTd) refreshCell(cellTd);
    }
  };

  wrap.addEventListener('mousemove', e => {
    if (paint) {
      hideTip();
      paintOver(e.target.closest('.cell'));
      return;
    }
    const td = e.target.closest('.cell.warn');
    if (td) showTip(td, e.clientX, e.clientY);
    else hideTip();
  });
  wrap.addEventListener('mouseleave', hideTip);

  wrap.oncontextmenu = e => { if (e.target.closest('.cell')) e.preventDefault(); };

  // 开始涂一格：画笔模式下固定涂成画笔值（全天/半天/清空），否则保持原来的点击循环 空→√→半→空
  const startPaint = (td, isRight) => {
    const wid = +td.dataset.wid, day = +td.dataset.day;
    const r = findRow(wid);
    if (!r) return;
    const cur = num((r.cells[day] || {}).days);
    let next;
    if (isRight) next = cur === 0.5 ? 0 : 0.5;
    else if (ATT.brush) next = ATT.brush === 'clear' ? 0 : ATT.brush;
    else next = cur === 0 ? 1 : cur === 1 ? 0.5 : 0;
    ATT.cur = wid;
    if (!ATT.sel.size) updateTarget();
    paint = { kind: 'days', val: next, wid, cells: [day] };
    setCell(wid, day, 'days', next);
    refreshCell(td);
  };

  wrap.addEventListener('mousedown', e => {
    if (e.target.tagName === 'INPUT') return;
    const pick = e.target.closest('[data-pick]');
    if (pick) {
      if (e.target.dataset.del) return;
      const wid = +pick.dataset.pick;
      ATT.cur = wid;
      // 点姓名 = 只选这一个人（其余勾选自动取消，方框同步打勾），保证“看到的选中 = 实际作用对象”
      ATT.sel.clear(); ATT.sel.add(wid);
      $$('#attWrap .hd').forEach(h => { h.style.boxShadow = ''; });
      pick.style.boxShadow = 'inset 3px 0 0 #1f6feb';
      $$('#attWrap .att-ck').forEach(c => { c.checked = (+c.dataset.wid === wid); });
      markPicked();
      return;
    }
    const td = e.target.closest('.cell');
    if (!td || td.dataset.kind !== 'days') return;
    e.preventDefault();
    startPaint(td, e.button === 2);
  });

  /* 触屏：只有选中了画笔才拦截滑动（涂色），否则保持页面正常滚动 */
  wrap.addEventListener('touchstart', e => {
    if (!ATT.brush || !e.touches[0]) return;
    const el = document.elementFromPoint(e.touches[0].clientX, e.touches[0].clientY);
    const td = el && el.closest ? el.closest('.cell') : null;
    if (!td || td.dataset.kind !== 'days') return;
    e.preventDefault();
    startPaint(td, false);
  }, { passive: false });
  wrap.addEventListener('touchmove', e => {
    if (!paint || !e.touches[0]) return;
    e.preventDefault();
    const el = document.elementFromPoint(e.touches[0].clientX, e.touches[0].clientY);
    const td = el && el.closest ? el.closest('.cell') : null;
    if (td) paintOver(td);
  }, { passive: false });
  wrap.addEventListener('touchend', () => {
    if (!paint) return;
    if (_mouseupHandler) _mouseupHandler();
  });

  if (_mouseupHandler) document.removeEventListener('mouseup', _mouseupHandler);
  _mouseupHandler = () => {
    if (!paint) return;
    const p = paint; paint = null;
    const r = findRow(p.wid);
    if (!r) return;
    const changes = p.cells.map(d => ({ worker_id: p.wid, day: d,
      days: num((r.cells[d] || {}).days), ot: num((r.cells[d] || {}).ot) }));
    saveCells(changes);
  };
  document.addEventListener('mouseup', _mouseupHandler);

  wrap.addEventListener('change', e => {
    const inp = e.target;
    // 只处理「加班小时」输入框：复选框没有 data-day，误当成加班格会发出 day=NaN 的保存请求
    if (inp.tagName !== 'INPUT' || inp.type === 'checkbox' || !inp.dataset.day) return;
    const wid = +inp.dataset.wid, day = +inp.dataset.day;
    let v = Number(inp.value);
    if (!isFinite(v) || v < 0) { v = 0; toast('加班小时请输入非负数字', 'err'); }
    if (v > 24) { v = 24; toast('单日加班上限 24 小时，已修正'); }
    setCell(wid, day, 'ot', v);
    inp.value = v ? plain(v) : '';
    refreshCell(inp.closest('td'));
    const r = findRow(wid);
    saveCells([{ worker_id: wid, day, days: num((r.cells[day] || {}).days), ot: v }]);
  });

  // 方向键 / 回车在加班格之间移动
  wrap.addEventListener('keydown', e => {
    const inp = e.target;
    if (inp.tagName !== 'INPUT' || inp.type === 'checkbox' || !inp.dataset.day) return;
    if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const tr = inp.closest('tr');
      const idx = $$('input', tr).indexOf(inp);
      const target = e.key === 'ArrowUp' ? tr.previousElementSibling
        : tr.nextElementSibling;
      if (target) {
        const list = $$('input', target);
        if (list[idx]) list[idx].focus();
      }
    }
  });

  wrap.addEventListener('change', e => {
    if (e.target.id === 'attAllCk') {
      const all = ATT.rows.concat(ATT.added).map(r => r.worker_id);
      if (e.target.checked) all.forEach(id => ATT.sel.add(id)); else ATT.sel.clear();
      $$('.att-ck', wrap).forEach(c => { c.checked = e.target.checked; });
      markPicked();
      return;
    }
    const ck = e.target.closest('.att-ck');
    if (!ck) return;
    const wid = +ck.dataset.wid;
    if (ck.checked) ATT.sel.add(wid); else ATT.sel.delete(wid);
    markPicked();
  });
  wrap.addEventListener('click', e => {
    const del = e.target.closest('[data-del]');
    if (!del) return;
    const wid = +del.dataset.del;
    const r = findRow(wid);
    confirmBox('清空考勤', `确定清空 <b>${esc(r.worker_name)}</b> 在本项目 ${ATT.month} 月的全部考勤和加班记录吗？`,
      '清空', async () => {
        await api('/api/attendance/clear_row', { project_id: ATT.projectId, worker_id: wid,
          year: S.year, month: ATT.month });
        ATT.added = ATT.added.filter(a => a.worker_id !== wid);
        await loadGrid();
        refreshAlertChip();
        toast('已清空', 'ok');
      });
  });
}

/* 解析 "1-5,8,10-12" -> [1,2,3,4,5,8,10,11,12] */
function parseRange(text, dim) {
  const out = [];
  const bad = [];
  (text || '').split(/[,，、\s]+/).forEach(part => {
    if (!part) return;
    const m = part.match(/^(\d{1,2})\s*[-~至到]\s*(\d{1,2})$/);
    let a, b;
    if (m) { a = +m[1]; b = +m[2]; }
    else if (/^\d{1,2}$/.test(part)) { a = b = +part; }
    else { bad.push(part); return; }
    if (a > b) { const t = a; a = b; b = t; }
    if (a < 1 || b > dim) { bad.push(part); return; }
    for (let d = a; d <= b; d++) out.push(d);
  });
  return { days: Array.from(new Set(out)).sort((x, y) => x - y), bad };
}

async function applyQuick() {
  const targets = attTargets().map(findRow).filter(Boolean);
  if (!targets.length) {
    toast('请先勾选左侧方框，或点一下姓名，再点「应用」', 'err'); return;
  }
  const text = $('#qRange').value.trim();
  if (!text) { toast('请输入日期范围，例如 1-5', 'err'); return; }
  const mode = $('#qMode').value;
  const { days, bad } = parseRange(text, ATT.days);
  if (bad.length) toast('忽略无法识别的部分：' + bad.join('、'), 'err');
  if (!days.length) return;

  const changes = [];
  let otHours = null;
  if (mode === 'ot') {
    const rawOt = $('#qOt').value.trim();
    const h = Number(rawOt);
    if (rawOt === '' || !isFinite(h) || h < 0 || h > 24) {
      toast('请输入 0-24 之间的加班小时数', 'err'); return;
    }
    otHours = h;
  }
  targets.forEach(r => {
    days.forEach(d => {
      if (mode === 'ot') {
        setCell(r.worker_id, d, 'ot', otHours);
        const inp = $(`input[data-wid="${r.worker_id}"][data-day="${d}"]`);
        if (inp) { inp.value = otHours ? plain(otHours) : ''; refreshCell(inp.closest('td')); }
      } else {
        const v = num(mode);
        setCell(r.worker_id, d, 'days', v);
        const td = $(`.cell[data-kind="days"][data-wid="${r.worker_id}"][data-day="${d}"]`);
        if (td) refreshCell(td);
      }
      changes.push({ worker_id: r.worker_id, day: d,
        days: num((r.cells[d] || {}).days), ot: num((r.cells[d] || {}).ot) });
    });
  });
  $('#qRange').value = '';
  updateAttStats();
  const res = await saveCells(changes);
  if (res && res.ok) {
    toast(targets.length === 1
      ? `${targets[0].worker_name}：已设置 ${days.length} 天`
      : `已为 ${targets.length} 人各设置 ${days.length} 天`, 'ok');
  }
}

/* ============================ 视图：借支 / 垫款 ============================ */
const FUND = { tab: 'advances', month: '', workerId: '', lastDate: '', rows: [], sel: new Set() };

async function viewFunds(box) {
  box.innerHTML = `
    <div id="fStats" class="stat-row"></div>
    <div class="card">
      <div class="card-h">
        <h2>借支 / 垫款登记</h2>
        <div class="btn-row">
          <button class="btn sm ${FUND.tab === 'advances' ? 'primary' : ''}" data-tab="advances">借支（从工资里扣）</button>
          <button class="btn sm ${FUND.tab === 'expenses' ? 'primary' : ''}" data-tab="expenses">垫款（加到工资里）</button>
        </div>
      </div>
      <div class="card-b">
        <div class="help" style="margin-bottom:14px">
          <b>借支</b> = 平时发给劳务的生活费，年底结算时从工资里<b>扣除</b>。<br>
          <b>垫款</b> = 劳务个人先垫付的耗材款，报销时<b>加回</b>工资。<br>
          实发工资 = 考勤应发 + 垫款 − 借支
        </div>
        <div class="filter">
          <div class="fld"><label>月份</label>
            <select id="fMonth"><option value="">全年</option>${Array.from({ length: 12 }, (_, i) =>
              `<option value="${i + 1}" ${String(FUND.month) === String(i + 1) ? 'selected' : ''}>${i + 1} 月</option>`).join('')}</select></div>
          <div class="fld"><label>人员</label>
            <div style="position:relative"><input id="fWorker" style="width:220px"
              value="${esc(workerName(FUND.workerId))}" placeholder="姓名 / 编号 / 拼音首字母"></div></div>
          <div class="fld"><label>&nbsp;</label><button class="btn sm" id="fClear">清除筛选</button></div>
          <div class="fld" style="flex:1"></div>
          <div class="fld"><label>&nbsp;</label>
            <div class="btn-row" style="gap:5px">
              <a class="btn sm" href="/api/template/${FUND.tab}" data-tpl="${FUND.tab}" style="text-decoration:none">下载模板</a>
              <button class="btn sm" id="fImport">导入 Excel</button>
              <button class="btn sm" id="fBatchEdit">批量修改</button>
              <button class="btn sm danger" id="fBatchDel">批量删除</button>
            </div></div>
          <div class="fld"><label>&nbsp;</label><button class="btn" id="fExport">导出 Excel(CSV)</button></div>
          <div class="fld"><label>&nbsp;</label>
            <button class="btn primary" id="fNew">+ 登记一笔</button></div>
        </div>
        <div id="fList"></div>
      </div>
    </div>`;

  $$('[data-tab]', box).forEach(b => b.onclick = () => { FUND.tab = b.dataset.tab; viewFunds(box); });
  $('#fMonth').onchange = e => { FUND.month = e.target.value; loadFunds(); };
  $('#fClear').onclick = () => { FUND.month = ''; FUND.workerId = ''; viewFunds(box); };
  $('#fNew').onclick = () => fundEditor(null);
  const isAdv = FUND.tab === 'advances';
  const fLabel = isAdv ? '借支' : '垫款';
  $('#fImport').onclick = () => importDialog(FUND.tab, fLabel,
    '先清空模板中涉及月份的原有' + fLabel + '记录', loadFunds);
  $('#fBatchEdit').onclick = () => {
    const ids = Array.from(FUND.sel).filter(id => FUND.rows.some(r => r.id === id));
    if (!ids.length) { toast('请先勾选要修改的记录', 'err'); return; }
    batchFundsDialog(ids, loadFunds);
  };
  $('#fBatchDel').onclick = () => {
    const ids = Array.from(FUND.sel).filter(id => FUND.rows.some(r => r.id === id));
    if (!ids.length) { toast('请先勾选要删除的记录', 'err'); return; }
    batchFundsDelete(ids, loadFunds);
  };
  $('#fExport').onclick = () => {
    const label = FUND.tab === 'advances' ? '借支明细' : '垫款明细';
    if (!FUND.rows.length) { toast('没有可导出的记录', 'err'); return; }
    const rows = [['日期', '编号', '姓名', '金额', '方式', '经办人', '备注']];
    FUND.rows.forEach(r => rows.push([r.pay_date, r.worker_code, r.worker_name, r.amount,
      r.method || '', r.handler || '', r.note || '']));
    const tot = round2(FUND.rows.reduce((s, r) => s + num(r.amount), 0));
    rows.push(['合计', '', `${FUND.rows.length} 笔`, tot, '', '', '']);
    exportCSV(`${S.year}年_${FUND.month ? FUND.month + '月_' : ''}${label}.csv`, rows);
  };
  attachPicker($('#fWorker'), S.meta.workers, w => { FUND.workerId = w.id; $('#fWorker').value = w.name; loadFunds(); });
  await loadFunds();
}

function workerName(id) {
  const w = (S.meta.workers || []).find(x => x.id === +id);
  return w ? w.name : '';
}

async function loadFunds() {
  const p = qs({ year: S.year, month: FUND.month || null, worker_id: FUND.workerId || null });
  const [d, advD, expD] = await Promise.all([
    api('/api/' + FUND.tab + '?' + p),
    api('/api/advances?' + p),
    api('/api/expenses?' + p),
  ]);
  FUND.rows = d.rows || [];
  const stats = $('#fStats');
  if (stats) {
    const scope = (FUND.month ? `${FUND.month}月` : '全年') + (FUND.workerId ? ` · ${esc(workerName(FUND.workerId))}` : '');
    const net = round2(num(expD.total) - num(advD.total));
    stats.innerHTML = `
      <div class="stat"><div class="k">${scope}借支（扣）</div><div class="v" style="color:#c0392b">¥${money(advD.total)}</div>
        <div class="s">${(advD.rows || []).length} 笔</div></div>
      <div class="stat"><div class="k">${scope}垫款（加）</div><div class="v" style="color:#1a7f4b">¥${money(expD.total)}</div>
        <div class="s">${(expD.rows || []).length} 笔</div></div>
      <div class="stat"><div class="k">净影响（垫款 − 借支）</div>
        <div class="v" style="color:${net >= 0 ? '#1a7f4b' : '#c0392b'}">${net >= 0 ? '+' : ''}¥${money(net)}</div></div>`;
  }
  const el = $('#fList');
  if (!el) return;
  if (!d.rows.length) {
    el.innerHTML = '<div class="empty">还没有记录，点右上角「+ 登记一笔」</div>';
    return;
  }
  FUND.sel = new Set([...FUND.sel].filter(id => d.rows.some(r => r.id === id)));
  el.innerHTML = `<div class="tw"><table>
    <thead><tr><th style="width:34px"><input type="checkbox" id="fAll" title="全选当前列表"></th>
      <th>日期</th><th>姓名</th><th class="num">金额</th><th>方式</th>
      <th>经办人</th><th>备注</th><th></th></tr></thead><tbody>
    ${d.rows.map(r => `<tr>
      <td><input type="checkbox" class="f-ck" data-id="${r.id}" ${FUND.sel.has(r.id) ? 'checked' : ''}></td>
      <td>${esc(r.pay_date)}</td>
      <td><b>${esc(r.worker_name)}</b> <span class="muted">${esc(r.worker_code)}</span></td>
      <td class="num"><b>${money(r.amount)}</b></td>
      <td>${r.method ? esc(r.method) : '<span class="muted">—</span>'}</td>
      <td>${r.handler ? esc(r.handler) : '<span class="muted">—</span>'}</td>
      <td>${esc(r.note || '')}</td>
      <td><button class="btn sm" data-edit="${r.id}">改</button>
        <button class="btn sm danger" data-del="${r.id}">删</button></td>
    </tr>`).join('')}
    <tr class="total-row"><td colspan="3">合计（${d.rows.length} 笔）</td>
      <td class="num">${money(d.total)}</td><td colspan="4"></td></tr>
    </tbody></table></div>`;

  const all = $('#fAll', el);
  if (all) all.onchange = e => {
    FUND.sel = e.target.checked ? new Set(d.rows.map(r => r.id)) : new Set();
    $$('.f-ck', el).forEach(c => { c.checked = e.target.checked; });
  };
  $$('.f-ck', el).forEach(c => c.onchange = () => {
    const id = +c.dataset.id;
    if (c.checked) FUND.sel.add(id); else FUND.sel.delete(id);
    if (all) all.checked = FUND.sel.size === d.rows.length;
  });
  $$('[data-edit]', el).forEach(b => b.onclick = () =>
    fundEditor(d.rows.find(x => x.id === +b.dataset.edit)));
  $$('[data-del]', el).forEach(b => b.onclick = () => {
    const r = d.rows.find(x => x.id === +b.dataset.del);
    confirmBox('删除记录', `确定删除 <b>${esc(r.worker_name)}</b> ${esc(r.pay_date)} 的 ${money(r.amount)} 元记录吗？`, '删除', async () => {
      await api('/api/' + FUND.tab + '/delete', { id: r.id });
      toast('已删除', 'ok'); loadFunds(); refreshAlertChip();
    });
  });
}

function fundEditor(row) {
  const isAdv = FUND.tab === 'advances';
  const methods = ['现金', '微信', '支付宝', '银行', '报销'];
  const defDate = row ? row.pay_date : (FUND.lastDate || localToday());
  let picked = row ? row.worker_id : (FUND.workerId || null);
  modal(`<div class="mh"><h3>${row ? '修改' : '登记'}${isAdv ? '借支' : '垫款'}</h3><span class="x">×</span></div>
    <div class="mb"><div class="form-grid">
      <div><label class="fl">人员 *</label>
        <div style="position:relative"><input id="feWorker" style="width:100%"
          value="${esc(row ? row.worker_name : workerName(picked))}" placeholder="姓名 / 拼音首字母"></div>
        <input type="hidden" id="feWid" value="${picked || ''}"></div>
      <div><label class="fl">日期 *</label><input type="date" id="feDate" value="${esc(defDate)}" style="width:100%"></div>
      <div><label class="fl">金额（元）*</label><input type="number" step="0.01" id="feAmount"
        value="${row ? row.amount : ''}" placeholder="0.00" style="width:100%"></div>
      <div><label class="fl">${isAdv ? '借款' : '垫款'}方式</label>
        <input id="feMethod" list="feMethodList" value="${esc(row ? row.method : '')}"
          placeholder="现金 / 微信 / 支付宝 / 银行 / 报销" style="width:100%">
        <datalist id="feMethodList">${methods.map(m => `<option value="${m}"></option>`).join('')}</datalist></div>
      <div><label class="fl">经办人</label><input id="feHandler" value="${esc(row ? row.handler : '')}" style="width:100%"></div>
      <div class="span2"><label class="fl">备注</label><input id="feNote" value="${esc(row ? row.note : '')}" style="width:100%"></div>
    </div></div>
    <div class="mf"><button class="btn" id="feCancel">取消</button>
      ${row ? '' : '<button class="btn" id="feNext">保存并继续登记</button>'}
      <button class="btn primary" id="feOk">保存</button></div>`,
    { onMount: m => {
      attachPicker($('#feWorker', m), S.meta.workers, w => {
        $('#feWid', m).value = w.id; $('#feWorker', m).value = w.name;
      });
      async function doSave(keepOpen) {
        const wid = $('#feWid', m).value;
        const typed = $('#feWorker', m).value.trim();
        // 防止手改了姓名文字却没从下拉选人，导致隐藏的 wid 指向别的员工
        if (!wid || typed !== workerName(wid)) {
          toast('请从下拉列表中选择人员（可输入姓名或拼音首字母）', 'err');
          $('#feWorker', m).focus();
          return;
        }
        const amount = $('#feAmount', m).value;
        if (!num(amount) || num(amount) <= 0) { toast('请输入大于 0 的金额', 'err'); $('#feAmount', m).focus(); return; }
        const payDate = $('#feDate', m).value;
        try {
          await api('/api/' + FUND.tab + '/save', {
            id: row ? row.id : null, worker_id: +wid,
            pay_date: payDate, amount: num(amount),
            method: $('#feMethod', m).value, handler: $('#feHandler', m).value,
            note: $('#feNote', m).value });
          FUND.lastDate = payDate;
          toast('已保存', 'ok');
          loadFunds();
          refreshAlertChip();
          if (keepOpen) {
            $('#feWid', m).value = '';
            $('#feWorker', m).value = '';
            $('#feAmount', m).value = '';
            $('#feNote', m).value = '';
            $('#feWorker', m).focus();
          } else {
            closeModal();
          }
        } catch (e) { toast(e.message, 'err'); }
      }
      $('#feCancel', m).onclick = closeModal;
      $('#feOk', m).onclick = () => doSave(false);
      const nextBtn = $('#feNext', m);
      if (nextBtn) nextBtn.onclick = () => doSave(true);
      setTimeout(() => (picked ? $('#feAmount', m) : $('#feWorker', m)).focus(), 50);
    } });
}

/* ============================ 视图：按面积结算 ============================ */
const AREA = { month: '', projectId: '', workerId: '', rows: [], sel: new Set() };

async function viewArea(box) {
  const meta = S.meta;
  let guideDone = false;
  try { guideDone = localStorage.getItem('kq_area_guide_done') === '1'; } catch (e) {}
  box.innerHTML = `
    <div id="aStats" class="stat-row"></div>
    ${guideDone ? '' : `<div id="aGuide" class="card" style="margin-bottom:12px;background:#f0f7ff;border:1px solid #cfe3ff">
      <div class="card-b" style="padding:12px 14px">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <b style="color:#1f528f">新功能 · 3 步完成面积结算</b>
          <span class="x" id="aGuideClose" title="不再显示" style="cursor:pointer;color:#98a2ad;font-size:16px">×</span>
        </div>
        <div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:8px;font-size:13px;line-height:1.6">
          <div><b>① 下载模板</b>：点右上角「下载模板」</div>
          <div><b>② 只填 5 列</b>：项目、名称、内容、面积、单价（总价自动算，日期可不填）</div>
          <div><b>③ 导入 Excel</b>：上传即自动并入工资表与成本</div>
        </div>
        <div style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <a class="btn sm primary" href="/api/template/area" data-tpl="area" style="text-decoration:none">下载模板</a>
          <button class="btn sm" id="aGuideDemo">看一行填写示例</button>
          <span class="muted" style="font-size:12px">支持直接上传原来的表（项目/名称/内容/面积/单价/总价/备注），不用改列名</span>
        </div>
      </div></div>`}
    <div class="card">
      <div class="card-h"><h2>按面积结算登记</h2>
        <div class="btn-row">
          <a class="btn sm" href="/api/template/area" data-tpl="area" style="text-decoration:none">下载模板</a>
          <button class="btn sm" id="aImport">导入 Excel</button>
          <button class="btn primary" id="aNew">+ 新增一笔</button>
        </div></div>
      <div class="card-b">
        <div class="help" style="margin-bottom:14px">
          <b>按面积结算工资公式：应发 = 面积 × 单价（替代点工考勤），实发 = 应发 + 垫款 − 借支</b>。<br>
          只填「项目、名称、内容、面积、单价」5 列即可，总价自动算；按面积结算的人员<b>不需要录点工考勤</b>，
          面积工资自动并入当月应发、月度工资表、年度工资表与项目劳务成本。
        </div>
        <div class="filter">
          <div class="fld"><label>月份</label>
            <select id="aMonth"><option value="">全年</option>${Array.from({ length: 12 }, (_, i) =>
              `<option value="${i + 1}" ${String(AREA.month) === String(i + 1) ? 'selected' : ''}>${i + 1} 月</option>`).join('')}</select></div>
          <div class="fld"><label>项目</label>
            <select id="aProject" style="min-width:180px"><option value="">全部项目</option>
              ${meta.projects.map(p => `<option value="${p.id}" ${String(AREA.projectId) === String(p.id) ? 'selected' : ''}>${esc(p.code)} · ${esc(p.name)}</option>`).join('')}</select></div>
          <div class="fld"><label>人员</label>
            <div style="position:relative"><input id="aWorker" style="width:190px"
              value="${esc(workerName(AREA.workerId))}" placeholder="姓名 / 编号 / 拼音首字母"></div></div>
          <div class="fld"><label>&nbsp;</label><button class="btn sm" id="aClear">清除筛选</button></div>
          <div class="fld" style="flex:1"></div>
          <div class="fld"><label>&nbsp;</label>
            <div class="btn-row" style="gap:5px">
              <button class="btn sm" id="aBatchEdit">批量修改</button>
              <button class="btn sm danger" id="aBatchDel">批量删除</button>
              <button class="btn sm" id="aExport">导出 Excel(CSV)</button>
            </div></div>
        </div>
        <div id="aList"></div>
      </div>
    </div>`;

  $('#aMonth', box).onchange = e => { AREA.month = e.target.value; loadArea(); };
  $('#aProject', box).onchange = e => { AREA.projectId = e.target.value; loadArea(); };
  attachPicker($('#aWorker', box), meta.workers, w => {
    AREA.workerId = w.id; $('#aWorker', box).value = w.name; loadArea();
  });
  $('#aClear', box).onclick = () => { AREA.month = ''; AREA.projectId = ''; AREA.workerId = ''; viewArea(box); };
  if ($('#aGuideClose', box)) $('#aGuideClose', box).onclick = () => {
    try { localStorage.setItem('kq_area_guide_done', '1'); } catch (e) {}
    $('#aGuide', box).remove();
  };
  if ($('#aGuideDemo', box)) $('#aGuideDemo', box).onclick = () => {
    const p = (meta.projects[0] || {}).name || '生物基地';
    const w = (meta.workers[0] || {}).name || '龚友超';
    modal(`<div class="mh"><h3>填写示例（照着填 5 列就行）</h3><span class="x">×</span></div>
      <div class="mb">
        <div class="tw"><table><thead><tr>
          <th>项目</th><th>名称</th><th>内容</th><th class="num">面积</th><th class="num">单价</th><th class="num">总价(自动)</th>
        </tr></thead><tbody>
          <tr><td>${esc(p)}</td><td>${esc(w)}</td><td>外墙抹灰</td><td class="num">120.5</td>
            <td class="num">35</td><td class="num"><b>¥4,217.50</b></td></tr>
        </tbody></table></div>
        <div class="help" style="margin-top:12px">
          <b>总价不用填</b>，系统自动算 120.5 × 35 = ¥4,217.50；<b>日期也不用填</b>，默认归到导入时选的月份。<br>
          「项目」可填名称或编号，「名称」填员工姓名或编号，「内容」写做的什么活，方便以后核对。<br>
          您原来的表（项目/名称/内容/面积/单价/总价/备注）可以直接上传，不用改列名。
        </div>
      </div>
      <div class="mf"><button class="btn primary" id="adOk">知道了</button></div>`,
      { onMount: m => { $('#adOk', m).onclick = closeModal; } });
  };
  $('#aImport', box).onclick = () => importDialog('area', '按面积结算', '先清空原有全部面积结算记录', loadArea);
  $('#aNew', box).onclick = () => areaEditor(null);
  $('#aExport', box).onclick = () => {
    if (!AREA.rows.length) { toast('没有可导出的记录', 'err'); return; }
    const rows = [['日期', '项目编号', '项目名称', '员工编号', '姓名', '内容', '面积(㎡)', '单价(元/㎡)', '金额', '备注']];
    AREA.rows.forEach(r => rows.push([r.work_date, r.project_code, r.project_name, r.worker_code,
      r.worker_name, r.content || '', r.area, r.unit_price, r.amount, r.note || '']));
    rows.push(['合计', '', '', '', '', '', round2(AREA.rows.reduce((s, r) => s + num(r.area), 0)), '',
      round2(AREA.rows.reduce((s, r) => s + num(r.amount), 0)), '']);
    exportCSV(`${S.year}年_${AREA.month ? AREA.month + '月_' : ''}按面积结算明细.csv`, rows);
  };
  $('#aBatchEdit', box).onclick = () => {
    const ids = Array.from(AREA.sel).filter(id => AREA.rows.some(r => r.id === id));
    if (!ids.length) { toast('请先勾选要修改的记录', 'err'); return; }
    areaBatchDialog(ids, loadArea);
  };
  $('#aBatchDel', box).onclick = () => {
    const ids = Array.from(AREA.sel).filter(id => AREA.rows.some(r => r.id === id));
    if (!ids.length) { toast('请先勾选要删除的记录', 'err'); return; }
    confirmBox('批量删除', `确定删除选中的 <b>${ids.length}</b> 笔面积结算记录吗？`, '全部删除', async () => {
      await api('/api/area_settlements/batch_delete', { ids });
      toast('已删除', 'ok'); loadArea(); refreshAlertChip();
    });
  };
  await loadArea();
}

async function loadArea() {
  const p = qs({ year: S.year, month: AREA.month || null,
                 project_id: AREA.projectId || null, worker_id: AREA.workerId || null });
  const d = await api('/api/area_settlements?' + p);
  AREA.rows = d.rows || [];
  AREA.sel = new Set([...AREA.sel].filter(id => AREA.rows.some(r => r.id === id)));
  const scope = (AREA.month ? AREA.month + '月' : '全年');
  const st = $('#aStats');
  if (st) st.innerHTML = `
    <div class="stat"><div class="k">${scope}结算笔数</div><div class="v">${d.count}</div></div>
    <div class="stat"><div class="k">${scope}完成面积</div><div class="v">${plain(d.area)}</div><div class="s">㎡</div></div>
    <div class="stat"><div class="k">${scope}面积工资合计</div><div class="v" style="color:#1f6feb">¥${money(d.total)}</div>
      <div class="s">已并入应发与项目成本</div></div>`;
  const el = $('#aList');
  if (!el) return;
  if (!d.rows.length) {
    el.innerHTML = '<div class="empty">还没有面积结算记录，点右上角「+ 新增一笔」或「导入 Excel」</div>';
    return;
  }
  el.innerHTML = `<div class="tw"><table>
    <thead><tr><th style="width:34px"><input type="checkbox" id="aAll" title="全选当前列表"></th>
      <th>日期</th><th>项目</th><th>姓名</th><th>内容</th><th class="num">面积(㎡)</th>
      <th class="num">单价(元/㎡)</th><th class="num">金额</th><th>备注</th><th></th></tr></thead><tbody>
    ${d.rows.map(r => `<tr>
      <td><input type="checkbox" class="a-ck" data-id="${r.id}" ${AREA.sel.has(r.id) ? 'checked' : ''}></td>
      <td>${esc(r.work_date)}</td>
      <td>${esc(r.project_code)} · ${esc(r.project_name)}</td>
      <td><b>${esc(r.worker_name)}</b> <span class="muted">${esc(r.worker_code)}</span></td>
      <td>${esc(r.content || '')}</td>
      <td class="num">${plain(r.area)}</td><td class="num">${money(r.unit_price)}</td>
      <td class="num"><b>${money(r.amount)}</b></td>
      <td>${esc(r.note || '')}</td>
      <td><button class="btn sm" data-edit="${r.id}">改</button>
        <button class="btn sm danger" data-del="${r.id}">删</button></td>
    </tr>`).join('')}
    <tr class="total-row"><td colspan="5">合计（${d.rows.length} 笔）</td>
      <td class="num">${plain(d.area)}</td><td></td><td class="num">${money(d.total)}</td><td colspan="2"></td></tr>
    </tbody></table></div>`;
  const all = $('#aAll', el);
  if (all) all.onchange = e => {
    AREA.sel = e.target.checked ? new Set(d.rows.map(r => r.id)) : new Set();
    $$('.a-ck', el).forEach(c => { c.checked = e.target.checked; });
  };
  $$('.a-ck', el).forEach(c => c.onchange = () => {
    const id = +c.dataset.id;
    if (c.checked) AREA.sel.add(id); else AREA.sel.delete(id);
    if (all) all.checked = AREA.sel.size === d.rows.length;
  });
  $$('[data-edit]', el).forEach(b => b.onclick = () =>
    areaEditor(d.rows.find(x => x.id === +b.dataset.edit)));
  $$('[data-del]', el).forEach(b => b.onclick = () => {
    const r = d.rows.find(x => x.id === +b.dataset.del);
    confirmBox('删除记录', `确定删除 <b>${esc(r.worker_name)}</b> ${esc(r.work_date)} 的 ${plain(r.area)} ㎡（${money(r.amount)} 元）记录吗？`,
      '删除', async () => {
        await api('/api/area_settlements/delete', { id: r.id });
        toast('已删除', 'ok'); loadArea(); refreshAlertChip();
      });
  });
}

function areaEditor(row) {
  let picked = row ? row.worker_id : (AREA.workerId || null);
  const pid = row ? row.project_id : (AREA.projectId || (S.meta.projects[0] || {}).id || '');
  modal(`<div class="mh"><h3>${row ? '修改' : '新增'}按面积结算</h3><span class="x">×</span></div>
    <div class="mb"><div class="form-grid">
      <div><label class="fl">日期 *</label><input type="date" id="aeDate"
        value="${esc(row ? row.work_date : localToday())}" style="width:100%"></div>
      <div><label class="fl">项目 *</label><select id="aeProject" style="width:100%">
        ${S.meta.projects.map(p => `<option value="${p.id}" ${String(pid) === String(p.id) ? 'selected' : ''}>${esc(p.code)} · ${esc(p.name)}</option>`).join('')}</select></div>
      <div><label class="fl">人员 *</label>
        <div style="position:relative"><input id="aeWorker" style="width:100%"
          value="${esc(row ? row.worker_name : workerName(picked))}" placeholder="姓名 / 拼音首字母"></div>
        <input type="hidden" id="aeWid" value="${picked || ''}"></div>
      <div><label class="fl">面积（㎡）*</label><input type="number" step="0.01" id="aeArea"
        value="${row ? row.area : ''}" placeholder="0.00" style="width:100%"></div>
      <div><label class="fl">单价（元/㎡）*</label><input type="number" step="0.01" id="aePrice"
        value="${row ? row.unit_price : ''}" placeholder="0.00" style="width:100%"></div>
      <div><label class="fl">金额（自动）</label><input id="aeAmount" readonly
        value="${row ? money(row.amount) : ''}" style="width:100%;background:#f4f6f9"></div>
      <div><label class="fl">内容（做什么活）</label><input id="aeContent"
        value="${esc(row ? row.content : '')}" placeholder="如：外墙抹灰" style="width:100%"></div>
      <div><label class="fl">备注</label><input id="aeNote"
        value="${esc(row ? row.note : '')}" style="width:100%"></div>
    </div></div>
    <div class="mf"><button class="btn" id="aeCancel">取消</button>
      <button class="btn primary" id="aeOk">保存</button></div>`,
    { onMount: m => {
      attachPicker($('#aeWorker', m), S.meta.workers, w => {
        $('#aeWid', m).value = w.id; $('#aeWorker', m).value = w.name;
      });
      const calc = () => {
        const a = num($('#aeArea', m).value), p = num($('#aePrice', m).value);
        $('#aeAmount', m).value = (a && p) ? money(round2(a * p)) : '';
      };
      $('#aeArea', m).oninput = calc; $('#aePrice', m).oninput = calc;
      $('#aeCancel', m).onclick = closeModal;
      $('#aeOk', m).onclick = async () => {
        const wid = $('#aeWid', m).value;
        const typed = $('#aeWorker', m).value.trim();
        if (!wid || typed !== workerName(wid)) {
          toast('请从下拉列表中选择人员（可输入姓名或拼音首字母）', 'err');
          $('#aeWorker', m).focus(); return;
        }
        const area = num($('#aeArea', m).value);
        const price = num($('#aePrice', m).value);
        if (!area || area < 0) { toast('请输入面积', 'err'); $('#aeArea', m).focus(); return; }
        if (!price || price < 0) { toast('请输入单价', 'err'); $('#aePrice', m).focus(); return; }
        try {
          await api('/api/area_settlements/save', {
            id: row ? row.id : null, project_id: +$('#aeProject', m).value,
            worker_id: +wid, work_date: $('#aeDate', m).value,
            area, unit_price: price, content: $('#aeContent', m).value, note: $('#aeNote', m).value });
          closeModal(); toast('已保存', 'ok'); loadArea(); refreshAlertChip();
        } catch (e) { toast(e.message, 'err'); }
      };
    } });
}

function areaBatchDialog(ids, onDone) {
  modal(`<div class="mh"><h3>批量修改面积结算（已选 ${ids.length} 笔）</h3><span class="x">×</span></div>
    <div class="mb"><div class="help" style="margin-bottom:10px">留空的字段不修改；面积或单价改动后金额会自动重新计算。</div>
      <div class="form-grid">
        <div><label class="fl">日期</label><input type="date" id="ab2Date" style="width:100%"></div>
        <div><label class="fl">项目</label><select id="ab2Proj" style="width:100%">
          <option value="">不改变</option>
          ${S.meta.projects.map(p => `<option value="${p.id}">${esc(p.code)} · ${esc(p.name)}</option>`).join('')}</select></div>
        <div><label class="fl">面积（㎡）</label><input type="number" step="0.01" id="ab2Area" placeholder="留空不改" style="width:100%"></div>
        <div><label class="fl">单价（元/㎡）</label><input type="number" step="0.01" id="ab2Price" placeholder="留空不改" style="width:100%"></div>
        <div><label class="fl">内容</label><input id="ab2Content" placeholder="留空不改" style="width:100%"></div>
        <div><label class="fl">备注</label><input id="ab2Note" placeholder="留空不改" style="width:100%"></div>
      </div></div>
    <div class="mf"><button class="btn" id="ab2Cancel">取消</button>
      <button class="btn primary" id="ab2Ok">保存修改</button></div>`,
    { onMount: m => {
      $('#ab2Cancel', m).onclick = closeModal;
      $('#ab2Ok', m).onclick = async () => {
        const fields = {};
        if ($('#ab2Date', m).value) fields.work_date = $('#ab2Date', m).value;
        if ($('#ab2Proj', m).value) fields.project_id = +$('#ab2Proj', m).value;
        if ($('#ab2Area', m).value !== '') fields.area = num($('#ab2Area', m).value);
        if ($('#ab2Price', m).value !== '') fields.unit_price = num($('#ab2Price', m).value);
        if ($('#ab2Content', m).value) fields.content = $('#ab2Content', m).value;
        if ($('#ab2Note', m).value) fields.note = $('#ab2Note', m).value;
        if (!Object.keys(fields).length) { toast('请至少填写一项要修改的内容', 'err'); return; }
        try {
          await api('/api/area_settlements/batch_update', { ids, fields });
          closeModal(); toast(`已修改 ${ids.length} 笔`, 'ok'); if (onDone) await onDone();
        } catch (e) { toast(e.message, 'err'); }
      };
    } });
}

/* ============================ 视图：员工与单价 ============================ */
let workerKw = '';
let workerFilter = 'all';    // all | no_rate | no_dept | attended
let workerSel = new Set();   // 员工页勾选的员工 id，用于批量分组
let workerShowAll = false;   // 员工页是否显示全部（默认只显示前 30 人）
async function viewWorkers(box) {
  const attSet = new Set(S.meta.attended_worker_ids || []);
  const allWorkers = S.meta.workers || [];
  const cntNoRate = allWorkers.filter(w => !w.day_rate && !w.hour_rate).length;
  const cntNoDept = allWorkers.filter(w => !(w.dept || '').trim()).length;
  const cntAtt = allWorkers.filter(w => attSet.has(w.id)).length;
  const baseList = allWorkers.filter(w => {
    if (workerFilter === 'no_rate') return !w.day_rate && !w.hour_rate;
    if (workerFilter === 'no_dept') return !(w.dept || '').trim();
    if (workerFilter === 'attended') return attSet.has(w.id);
    return true;
  });
  const list = workerSearch(baseList, workerKw, workerShowAll || workerFilter !== 'all');
  // 只保留仍然存在的员工，避免删人后残留选中项
  workerSel = new Set([...workerSel].filter(id => allWorkers.some(w => w.id === id)));
  const allPicked = list.length > 0 && list.every(w => workerSel.has(w.id));
  const noDept = !S.meta.depts.length;
  const truncated = workerFilter === 'all' && list.length < baseList.length && !workerKw.trim();
  const fchip = (k, label) => `<button class="fchip ${workerFilter === k ? 'on' : ''}" data-wf="${k}">${label}</button>`;
  box.innerHTML = `
    <div class="card">
      <div class="card-h">
        <h2>员工与单价（${allWorkers.length} 人）</h2>
        <div class="btn-row">
          <input id="wSearch" value="${esc(workerKw)}" placeholder="姓名 / 编号 / 拼音首字母" style="width:230px">
          <button class="btn" id="wBatch" style="min-width:176px">批量设置班组（<span id="wBatchN">${workerSel.size}</span> 人）</button>
          ${truncated ? '<button class="btn" id="wExpand">显示全部</button>' : ''}
          ${workerShowAll && workerFilter === 'all' ? '<button class="btn" id="wMore">只看前 30 人</button>' : ''}
          <button class="btn primary" id="wNew">+ 新增员工</button>
        </div>
      </div>
      <div class="filter-chips">
        ${fchip('all', `全部 ${allWorkers.length}`)}
        ${fchip('attended', `${S.year}年有考勤 ${cntAtt}`)}
        ${fchip('no_rate', `未设单价 ${cntNoRate}`)}
        ${fchip('no_dept', `未分组 ${cntNoDept}`)}
      </div>
      <div class="card-b tight">
        ${noDept ? `<div class="help" style="margin:12px 16px">
          还没有人设置<b>项目部 / 班组</b>。勾选左边的小方框 → 点「批量设置班组」，
          就能把一个包工头手下的人分成一组，之后在<b>「年度应发工资」</b>报表里可以单独拉出这一组。
        </div>` : ''}
        ${list.length ? `<div class="tw"><table>
          <thead><tr><th style="width:34px"><input type="checkbox" id="wAll" ${allPicked ? 'checked' : ''}
            title="全选当前表格里显示的 ${list.length} 人"></th>
            <th>编号</th><th>姓名</th><th>工种</th><th>项目部</th>
            <th class="num">日工资</th><th class="num">小时单价</th><th>单价生效日</th>
            <th>电话</th><th>银行卡号</th><th></th></tr></thead><tbody>
          ${list.map(w => `<tr>
            <td><input type="checkbox" class="wPick" data-id="${w.id}" ${workerSel.has(w.id) ? 'checked' : ''}></td>
            <td>${esc(w.code)}</td><td><b>${esc(w.name)}</b></td>
            <td>${esc(w.job || '')}</td><td>${esc(w.dept || '')}</td>
            <td class="num">${w.day_rate ? money(w.day_rate) : '<span class="chip chip-warn">未设</span>'}</td>
            <td class="num">${w.hour_rate ? money(w.hour_rate) : '<span class="chip chip-warn">未设</span>'}</td>
            <td class="muted">${esc(w.eff_from || '')}</td>
            <td>${esc(w.phone || '')}</td><td>${esc(w.bank_no || '')}</td>
            <td><button class="btn sm" data-edit="${w.id}">编辑</button>
              <button class="btn sm" data-rate="${w.id}">单价历史</button>
              <button class="btn sm danger" data-del="${w.id}">删</button></td>
          </tr>`).join('')}</tbody></table></div>
          ${truncated ? `<div class="help" style="margin:12px 16px">
            当前只显示前 <b>${list.length}</b> 人，共 <b>${allWorkers.length}</b> 人。
            <a href="#" id="wMore2" style="color:var(--brand)">显示全部</a>（分组时建议先点开），
            或用上面的搜索框按姓名 / 编号 / 拼音找人。
          </div>` : ''}`
        : '<div class="empty">没有匹配的员工</div>'}
      </div>
    </div>`;

  $$('[data-wf]', box).forEach(b => b.onclick = () => { workerFilter = b.dataset.wf; viewWorkers(box); });
  liveSearch($('#wSearch'), () => {
    workerKw = $('#wSearch').value;
    return viewWorkers(box);
  });
  $('#wNew').onclick = () => workerEditor(null);
  $('#wBatch').onclick = () => batchDeptEditor(box);
  const expand = $('#wExpand'); if (expand) expand.onclick = () => { workerShowAll = true; viewWorkers(box); };
  const more = $('#wMore'); if (more) more.onclick = () => { workerShowAll = false; viewWorkers(box); };
  const more2 = $('#wMore2'); if (more2) more2.onclick = e => { e.preventDefault(); workerShowAll = true; viewWorkers(box); };
  // 全选 / 取消全选只针对当前筛选出来的这批人
  const wAllEl = $('#wAll');
  if (wAllEl) wAllEl.onchange = e => {
    list.forEach(w => { if (e.target.checked) workerSel.add(w.id); else workerSel.delete(w.id); });
    viewWorkers(box);
  };
  // 单行勾选只更新按钮里的人数，不重建表格，也不改变按钮宽度，避免表格跳动
  $$('.wPick', box).forEach(cb => cb.onchange = e => {
    const id = +cb.dataset.id;
    if (cb.checked) workerSel.add(id); else workerSel.delete(id);
    const n = $('#wBatchN'); if (n) n.textContent = workerSel.size;
  });
  $$('[data-edit]', box).forEach(b => b.onclick = () =>
    workerEditor(S.meta.workers.find(w => w.id === +b.dataset.edit)));
  $$('[data-rate]', box).forEach(b => b.onclick = () =>
    rateHistory(S.meta.workers.find(w => w.id === +b.dataset.rate)));
  $$('[data-del]', box).forEach(b => b.onclick = () => {
    const w = S.meta.workers.find(x => x.id === +b.dataset.del);
    confirmBox('删除员工', `确定删除 <b>${esc(w.name)}</b>（${esc(w.code)}）吗？<br>
      该员工的考勤、借支、垫款记录会一并删除，此操作不可撤销。`, '删除', async () => {
      try {
        await api('/api/worker/delete', { id: w.id, force: true });
        workerSel.delete(w.id);
        await loadMeta(); toast('已删除', 'ok'); viewWorkers(box);
      } catch (e) { toast(e.message, 'err'); }
    });
  });
}

function batchDeptEditor(box) {
  if (!workerSel.size) { toast('请先在表格左侧勾选要分组的员工', 'err'); return; }
  const picked = S.meta.workers.filter(w => workerSel.has(w.id));
  modal(`<div class="mh"><h3>批量设置项目部 / 班组</h3><span class="x">×</span></div>
    <div class="mb">
      <div class="help" style="margin-bottom:12px">
        已选 <b>${picked.length}</b> 人：${esc(picked.map(w => w.name).join('、'))}<br>
        设置后，在<b>「年度应发工资」</b>报表里就能按班组单独拉出这一批人。
      </div>
      <label class="fl">项目部 / 班组名称</label>
      <input id="bdDept" list="bdDeptList" placeholder="如 郭林春班组；留空 = 清除这些人的分组" style="width:100%">
      <datalist id="bdDeptList">
        ${S.meta.depts.map(d => `<option value="${esc(d)}"></option>`).join('')}
      </datalist>
      ${(S.meta.handler_hints || []).length ? `<div style="margin-top:14px">
        <label class="fl">快捷填入 —— 借支记录里出现过的经办人，很可能就是班组长（请自行确认）</label>
        <div class="btn-row" style="flex-wrap:wrap">
          ${S.meta.handler_hints.map(h => `<button class="btn sm" data-hint="${esc(h.handler)}">${esc(h.handler)} · ${h.n} 笔</button>`).join('')}
        </div>
      </div>` : ''}
    </div>
    <div class="mf"><button class="btn" id="bdCancel">取消</button>
      <button class="btn primary" id="bdOk">保存</button></div>`,
    { onMount: m => {
      $('#bdCancel', m).onclick = closeModal;
      $$('[data-hint]', m).forEach(b => b.onclick = () => {
        $('#bdDept', m).value = b.dataset.hint + '班组';
      });
      $('#bdOk', m).onclick = async () => {
        try {
          const r = await api('/api/worker/batch_dept',
            { ids: [...workerSel], dept: $('#bdDept', m).value.trim() });
          closeModal(); workerSel.clear();
          await loadMeta();
          toast(`已把 ${r.count} 人设为「${r.dept || '未分组'}」`, 'ok');
          go(S.view);
        } catch (e) { toast(e.message, 'err'); }
      };
      setTimeout(() => $('#bdDept', m).focus(), 50);
    } });
}

function workerEditor(w) {
  const isNew = !w;
  const nextCode = isNew ? suggestCode('workers') : w.code;
  modal(`<div class="mh"><h3>${isNew ? '新增员工' : '编辑员工：' + esc(w.name)}</h3><span class="x">×</span></div>
    <div class="mb">
      <div class="form-grid">
        <div><label class="fl">员工编号 *</label><input id="weCode" value="${esc(nextCode)}" style="width:100%"></div>
        <div><label class="fl">姓名 *</label><input id="weName" value="${esc(w ? w.name : '')}" style="width:100%"></div>
        <div><label class="fl">工种</label><input id="weJob" value="${esc(w ? w.job : '')}" placeholder="如 木工 / 钢筋工" style="width:100%"></div>
        <div><label class="fl">项目部 / 班组</label><input id="weDept" value="${esc(w ? w.dept : '')}" placeholder="如 郭林春班组" style="width:100%"></div>
        <div><label class="fl">电话</label><input id="wePhone" value="${esc(w ? w.phone : '')}" style="width:100%"></div>
        <div><label class="fl">身份证号</label><input id="weIdcard" value="${esc(w ? w.idcard : '')}" style="width:100%"></div>
        <div><label class="fl">银行卡号</label><input id="weBankNo" value="${esc(w ? w.bank_no : '')}" style="width:100%"></div>
        <div><label class="fl">开户行</label><input id="weBankName" value="${esc(w ? w.bank_name : '')}" style="width:100%"></div>
        <div class="span2"><label class="fl">备注</label><input id="weNote" value="${esc(w ? w.note : '')}" style="width:100%"></div>
      </div>
      <div class="sect-title">单价</div>
      <div class="help" style="margin-bottom:12px">
        单价可以随时补录或调整。系统按<b>考勤当天生效的单价</b>计算，所以年中才定单价、年中调价都不会算错已过去的月份。<br>
        补录往年单价时，建议把「生效日期」填成对应的历史日期；若只填今天，系统也会把该单价沿用在此之前的考勤上，不会算成 0 元。
      </div>
      <div class="form-grid">
        <div><label class="fl">日工资单价（元/天）</label><input type="number" step="0.01" id="weDay"
          value="${w && w.day_rate ? w.day_rate : ''}" placeholder="如 260" style="width:100%"></div>
        <div><label class="fl">小时单价（元/小时，加班用）</label><input type="number" step="0.01" id="weHour"
          value="${w && w.hour_rate ? w.hour_rate : ''}" placeholder="如 40" style="width:100%"></div>
        <div><label class="fl">生效日期（改日期 = 新增分段，不改 = 修正原单价）</label><input type="date" id="weEff"
          value="${esc(w && w.eff_from ? w.eff_from : localToday())}" style="width:100%"></div>
      </div>
    </div>
    <div class="mf"><button class="btn" id="weCancel">取消</button>
      <button class="btn primary" id="weOk">保存</button></div>`,
    { onMount: m => {
      $('#weCancel', m).onclick = closeModal;
      $('#weOk', m).onclick = async () => {
        const payload = {
          id: w ? w.id : null, code: $('#weCode', m).value.trim(),
          name: $('#weName', m).value.trim(), job: $('#weJob', m).value,
          dept: $('#weDept', m).value, phone: $('#wePhone', m).value,
          idcard: $('#weIdcard', m).value, bank_no: $('#weBankNo', m).value,
          bank_name: $('#weBankName', m).value, note: $('#weNote', m).value,
        };
        if (!payload.code || !payload.name) { toast('编号和姓名必填', 'err'); return; }
        const dv = $('#weDay', m).value, hv = $('#weHour', m).value;
        if (dv !== '' || hv !== '') {
          payload.day_rate = num(dv); payload.hour_rate = num(hv);
          payload.eff_from = $('#weEff', m).value;
        }
        try {
          await api('/api/worker/save', payload);
          closeModal(); await loadMeta(); toast('已保存', 'ok');
          go(S.view);
        } catch (e) { toast(e.message, 'err'); }
      };
      setTimeout(() => $('#weName', m).focus(), 50);
    } });
}

function suggestCode(table) {
  let mx = 0;
  (table === 'workers' ? S.meta.workers : S.meta.projects).forEach(x => {
    const m = /^\s*(\d+)\s*$/.exec(x.code || '');
    if (m) mx = Math.max(mx, +m[1]);
  });
  return String(mx + 1);
}

async function rateHistory(w) {
  const rows = await api('/api/worker_rates?' + qs({ worker_id: w.id }));
  modal(`<div class="mh"><h3>${esc(w.name)} 的单价历史</h3><span class="x">×</span></div>
    <div class="mb">
      <div class="help" style="margin-bottom:12px">考勤按<b>当天生效的单价</b>计算。删除某条记录后，该时间段会沿用更早的单价。</div>
      ${rows.length ? `<div class="tw"><table><thead><tr><th>生效日期</th><th class="num">日工资</th>
        <th class="num">小时单价</th><th>备注</th><th></th></tr></thead><tbody>
        ${rows.map(r => `<tr><td>${esc(r.eff_from)}</td><td class="num">${money(r.day_rate)}</td>
          <td class="num">${money(r.hour_rate)}</td><td>${esc(r.note || '')}</td>
          <td><button class="btn sm danger" data-rdel="${r.id}">删</button></td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty">还没有单价记录，在员工编辑里填写即可</div>'}
    </div>
    <div class="mf"><button class="btn primary" id="rhClose">关闭</button></div>`,
    { onMount: m => {
      $('#rhClose', m).onclick = closeModal;
      $$('[data-rdel]', m).forEach(b => b.onclick = async () => {
        await api('/api/rate/delete', { id: +b.dataset.rdel });
        toast('已删除', 'ok'); closeModal(); await loadMeta(); go(S.view);
      });
    } });
}

/* ============================ 视图：项目 ============================ */
async function viewProjects(box) {
  box.innerHTML = `
    <div class="card">
      <div class="card-h"><h2>项目（${S.meta.projects.length} 个）</h2>
        <button class="btn primary" id="pNew">+ 新增项目</button></div>
      <div class="card-b tight">
        ${S.meta.projects.length ? `<div class="tw"><table>
          <thead><tr><th>编号</th><th>项目名称</th><th>备注</th><th></th></tr></thead><tbody>
          ${S.meta.projects.map(p => `<tr><td>${esc(p.code)}</td><td><b>${esc(p.name)}</b></td>
            <td>${esc(p.note || '')}</td>
            <td><button class="btn sm" data-edit="${p.id}">编辑</button>
              <button class="btn sm danger" data-del="${p.id}">删</button></td></tr>`).join('')}
          </tbody></table></div>` : '<div class="empty">还没有项目</div>'}
      </div>
    </div>`;
  $('#pNew').onclick = () => projectEditor(null);
  $$('[data-edit]', box).forEach(b => b.onclick = () =>
    projectEditor(S.meta.projects.find(p => p.id === +b.dataset.edit)));
  $$('[data-del]', box).forEach(b => b.onclick = () => {
    const p = S.meta.projects.find(x => x.id === +b.dataset.del);
    confirmBox('删除项目', `确定删除项目 <b>${esc(p.name)}</b> 吗？<br>该项目下的考勤记录会一并删除，不可撤销。`,
      '删除', async () => {
        try {
          await api('/api/project/delete', { id: p.id, force: true });
          await loadMeta(); toast('已删除', 'ok'); go('projects');
        } catch (e) { toast(e.message, 'err'); }
      });
  });
}

function projectEditor(p) {
  modal(`<div class="mh"><h3>${p ? '编辑项目' : '新增项目'}</h3><span class="x">×</span></div>
    <div class="mb"><div class="form-grid">
      <div><label class="fl">项目编号 *</label><input id="peCode"
        value="${esc(p ? p.code : suggestCode('projects'))}" style="width:100%"></div>
      <div class="span2"><label class="fl">项目名称 *</label><input id="peName"
        value="${esc(p ? p.name : '')}" placeholder="如 招商蛇口" style="width:100%"></div>
      <div class="span2"><label class="fl">备注</label><input id="peNote" value="${esc(p ? p.note : '')}" style="width:100%"></div>
    </div></div>
    <div class="mf"><button class="btn" id="peCancel">取消</button>
      <button class="btn primary" id="peOk">保存</button></div>`,
    { onMount: m => {
      $('#peCancel', m).onclick = closeModal;
      $('#peOk', m).onclick = async () => {
        try {
          await api('/api/project/save', { id: p ? p.id : null,
            code: $('#peCode', m).value.trim(), name: $('#peName', m).value.trim(),
            note: $('#peNote', m).value });
          closeModal(); await loadMeta(); toast('已保存', 'ok'); go('projects');
        } catch (e) { toast(e.message, 'err'); }
      };
      setTimeout(() => $('#peName', m).focus(), 50);
    } });
}

/* ============================ 视图：备份 ============================ */
async function viewBackup(box) {
  const d = await api('/api/backup/list');
  const manual = (d.rows || []).filter(r => r.kind !== 'auto');
  const latest = manual.length ? manual[0] : ((d.rows && d.rows.length) ? d.rows[0] : null);
  let staleTip = '';
  if (!latest) {
    staleTip = `<div class="help" style="margin-bottom:12px;border-color:#f0c4bf;background:var(--err-l);color:var(--err)">
      还没有创建过备份，建议现在点击右上角「<b>立即备份</b>」。</div>`;
  } else {
    const days = Math.floor((Date.now() - new Date(latest.mtime.replace(' ', 'T')).getTime()) / 86400000);
    if (days >= 30) {
      staleTip = `<div class="help" style="margin-bottom:12px;border-color:#f3d2a4;background:var(--warn-l);color:var(--warn)">
        距离上次备份已过去 <b>${days} 天</b>，建议顺手点一下「立即备份」。</div>`;
    }
  }
  box.innerHTML = `
    <div class="card"><div class="card-h"><h2>备份与恢复</h2>
      <button class="btn primary" id="bkNow">立即备份</button></div>
      <div class="card-b">
        ${staleTip}
        <div class="help" style="margin-bottom:14px">
          所有数据都保存在本机 <code>data/kaoqing.db</code> 这一个文件里。备份已采用 SQLite 在线快照，确保最新修改完整写入。<br>
          <b>建议每月备份一次</b>，点「下载」把备份文件拷到 U 盘或网盘，电脑坏了也不丢数据。<br>
          恢复会先用当前数据另存一份再覆盖，随时可以退回。
        </div>
        <div class="tw"><table><thead><tr><th>备份文件</th><th>类型</th><th>时间</th><th class="num">大小</th><th>操作</th></tr></thead>
        <tbody>${d.rows.length ? d.rows.map(r => `<tr><td>${esc(r.name)}</td>
          <td>${r.kind === 'auto' ? '<span class="chip chip-warn">恢复前自动备份</span>' : '<span class="chip chip-ok">手动备份</span>'}</td>
          <td>${esc(r.mtime)}</td>
          <td class="num">${(r.size / 1024).toFixed(0)} KB</td>
          <td><a class="btn sm" href="/api/backup/download?name=${encodeURIComponent(r.name)}" style="text-decoration:none">下载</a>
            <button class="btn sm" data-rs="${esc(r.name)}">恢复</button>
            <button class="btn sm danger" data-bdel="${esc(r.name)}">删</button></td></tr>`).join('')
          : '<tr><td colspan="5" class="muted" style="text-align:center;padding:20px">还没有备份</td></tr>'}
        </tbody></table></div>
      </div></div>`;
  $('#bkNow').onclick = async () => {
    const r = await api('/api/backup', {});
    toast('已备份：' + r.name, 'ok'); viewBackup(box);
  };
  $$('[data-rs]', box).forEach(b => b.onclick = () => {
    confirmBox('恢复数据', `确定用备份 <b>${esc(b.dataset.rs)}</b> 覆盖当前数据吗？<br>
      系统会先把当前数据另存为一份备份，可以退回。`, '恢复', async () => {
      try {
        const r = await api('/api/restore', { name: b.dataset.rs });
        await loadMeta(); toast('已恢复（退回备份：' + r.safety + '）', 'ok'); go('backup');
      } catch (e) { toast(e.message, 'err'); }
    });
  });
  $$('[data-bdel]', box).forEach(b => b.onclick = () => {
    confirmBox('删除备份', `确定删除备份文件 <b>${esc(b.dataset.bdel)}</b> 吗？`, '删除', async () => {
      try {
        await api('/api/backup/delete', { name: b.dataset.bdel });
        toast('已删除', 'ok'); viewBackup(box);
      } catch (e) { toast(e.message, 'err'); }
    });
  });
}

/* ============================ 模板导入与批量操作（共用） ============================ */
function attDemoDialog() {
  const p = (S.meta && S.meta.projects && S.meta.projects[0]) ? S.meta.projects[0] : { code: '1', name: '一号项目' };
  const w = (S.meta && S.meta.workers && S.meta.workers) || [];
  const n1 = (w[0] && w[0].name) || '张明';
  const n2 = (w[1] && w[1].name) || '李强';
  const pn = p.code + ' · ' + p.name;
  const d1 = localToday().slice(0, 8) + '01';
  const d2 = localToday().slice(0, 8) + '02';
  modal(`<div class="mh"><h3>考勤模板就这么填：一人一天一行</h3><span class="x">×</span></div>
    <div class="mb">
      <div class="help" style="margin-bottom:10px">只填 <b>日期、项目、姓名、出勤</b> 4 列；<b>加班小时</b>有加班才填，<b>备注</b>可留空；休息那天不用写。</div>
      <div class="tw"><table>
        <thead><tr><th>日期</th><th>项目</th><th>姓名</th><th>出勤</th><th>加班小时</th><th>备注</th></tr></thead>
        <tbody>
          <tr><td>${esc(d1)}</td><td>${esc(pn)}</td><td>${esc(n1)}</td><td><b>√</b></td><td></td><td></td></tr>
          <tr><td>${esc(d1)}</td><td>${esc(pn)}</td><td>${esc(n2)}</td><td><b>半</b></td><td>2</td><td>下午请假</td></tr>
          <tr><td>${esc(d2)}</td><td>${esc(pn)}</td><td>${esc(n1)}</td><td><b>√</b></td><td></td><td></td></tr>
        </tbody></table></div>
      <div class="muted" style="font-size:12px;margin-top:8px">
        · 出勤：<b>√</b> 或 <b>1</b> = 全天，<b>半</b> 或 <b>0.5</b> = 半天，不写 = 没来<br>
        · 日期写 <b>12/1</b> 或只写 <b>1</b> 都行，导入时选好「归属月份」即可；写 <b>2026-12-01</b> 最保险<br>
        · 项目、姓名直接写名称（不用编号）；填错了导入时会逐行提示，不会写错数据
      </div>
    </div>
    <div class="mf"><button class="btn primary" id="adOk">知道了</button></div>`);
  $('#adOk').onclick = closeModal;
}

function attHelpDialog() {
  const items = [
    ['<b>单击格子</b>：空 → <b>√ 全天</b> → <b>半 半天</b> → 空，循环切换（改动立刻自动保存，不用点保存）。'],
    ['<b>右键格子</b>：直接记半天（空→半，再右键→空；全天右键→半）。'],
    ['<b>拖动涂抹（新）</b>：在蓝色「快速录入」栏点选一个画笔 <b>√ 全天</b> / <b>半 半天</b> / <b>清空</b>，再到表格里<b>按住鼠标横向拖</b>，拖过的格子全部变成本次选择的状态，<b>再点一次按钮退出</b>。<span class="muted">想连着记几天全天，选「√ 全天」一拖就是一片，最快。</span>'],
    ['<b>日期范围快填</b>：<b>勾选</b>姓名前的方框（可多选），或点一下姓名只选他 → 在「例：1-5 或 1-5,8,10-12」里输入日期（可写区间和逗号）→ 选「记全天 / 记半天 / 清除出勤 / 加班小时」→ 点「应用」。勾选了几个人，就一次全部填好，栏里会显示「已选 N 人」。'],
    ['<b>整月全勤 / 工作日全勤</b>：勾选（或点姓名）后点按钮，一键把这个月（或只把周一到周五）填满全天，勾多少人就填多少人。'],
    ['<b>记加班</b>：每个人下面那行「加班小时」格子里直接输入小时数，回车或点开就自动保存。'],
    ['<b>引入上月人员</b>：点「引入上月人员」，把上个月在这个项目干过活的人一键加进来。'],
    ['<b>批量操作</b>：勾选姓名前的复选框（表头方框 = 全选）→ 点「批量操作」：批量设置出勤/加班、批量清除指定日期、清空选中人员本月考勤。'],
    ['<b>导入 Excel</b>：点「导入 Excel」→「下载模板」填好（一人一天一行，只填日期/项目/姓名/出勤 4 列）→ 选文件导入；导入时会让你确认归属月份。']
  ];
  modal(`<div class="mh"><h3>考勤快捷录入小抄</h3><span class="x">×</span></div>
    <div class="mb">
      <div class="help" style="margin-bottom:14px">
        <b>三种最常用的方式：</b>① 单击格子循环（空→√→半→空）　② 右键 = 半天　③ <b>选画笔后拖动涂抹</b>，一拖一片最快。
        下面 9 条全部是快捷操作，照做即可。
      </div>
      <div class="tut-list">
        ${items.map((t, i) => `<div class="tut-item"><span class="tut-n">${i + 1}</span><div>${t}</div></div>`).join('')}
      </div>
    </div>
    <div class="mf"><button class="btn primary" id="ahOk">知道了</button></div>`);
  $('#ahOk').onclick = closeModal;
}

function importDialog(kind, label, clearLabel, onDone) {
  const isArea = kind === 'area';
  const isAtt = kind === 'attendance';
  const isFund = kind === 'advances' || kind === 'expenses';
  const m0 = isAtt ? (ATT.month || (new Date().getMonth() + 1))
    : (AREA.month || S.meta.default_month || (new Date().getMonth() + 1));
  const defMonth = S.year + '-' + String(m0).padStart(2, '0');
  const tplKind = isAtt ? 'attendance' : kind;
  const helpHtml = isAtt
    ? `1) 先 <a href="/api/template/attendance" data-tpl="attendance" style="color:#1f6feb;font-weight:600;cursor:pointer">下载考勤模板</a>（极简版：一人一天一行，只填 4 列）；<br>
       2) 照着填，选好文件点「开始导入」；日期只写 <b>5</b> 或 <b>12/5</b> 时，按下面「归属月份」自动补年月；<br>
       3) 导入结果与逐行错误会显示在下方，有问题的行不会写入。
       <div style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
         <button class="btn sm" id="imDemo" type="button">看一行填写示例</button>
         <span class="muted" style="font-size:12px">习惯「一人一行、1日~31日横着填」？<a href="/api/template/attendance_wide" data-tpl="attendance_wide" style="color:#1f6feb;cursor:pointer">下载宽表模板</a></span>
       </div>`
    : isArea
      ? `1) 先 <a href="/api/template/area" data-tpl="area" style="color:#1f6feb;font-weight:600;cursor:pointer">下载面积结算模板</a>，只填 <b>项目、名称、内容、面积、单价</b> 5 列，总价自动算；<br>
         2) <b>您原来的表（项目/名称/内容/面积/单价/总价/备注）不用改列名可直接上传</b>，系统自动识别；<br>
         3) 表里没填日期的，自动归到下面选的月份；结果与逐行错误会显示在下方，有问题的数据不会写入。`
      : `1) 先 <a href="/api/template/${kind}" data-tpl="${kind}" style="color:#1f6feb;font-weight:600;cursor:pointer">下载${esc(label)} Excel 模板</a>，按第一张工作表的表头填写（另一张表有填写示例和说明）；<br>
         2) 选好填完的 <b>.xlsx</b>（也支持同表头的 <b>.csv</b>），点「开始导入」；<br>
         3) 导入结果与逐行错误会显示在下方，有问题的数据不会写入。`;
  modal(`<div class="mh"><h3>导入${label}</h3><span class="x">×</span></div>
    <div class="mb">
      <div class="help" style="margin-bottom:12px">
        ${helpHtml}
        <div style="margin-top:6px;font-size:12px" class="muted">如果没自动下载：<a href="/api/template/${tplKind}" target="_blank" style="color:#1f6feb">在新窗口打开模板</a>（可右键另存为）</div>
      </div>
      <div class="form-grid">
        <div class="span2"><label class="fl">选择文件 *</label>
          <input type="file" id="imFile" accept=".xlsx,.csv" style="width:100%"></div>
        ${(isArea || isAtt) ? `<div><label class="fl">${isAtt ? '归属月份（日期没写年月时用）' : '归属月份（表里没填日期时用）'}</label>
          <input type="month" id="imMonth" value="${defMonth}" style="width:100%"></div>` : ''}
        <div class="span2"><label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer">
          <input type="checkbox" id="imClear"> ${esc(clearLabel)}</label></div>
      </div>
      <div id="imResult" style="margin-top:12px"></div>
    </div>
    <div class="mf"><button class="btn" id="imCancel">取消</button>
      <button class="btn primary" id="imOk">开始导入</button></div>`,
    { onMount: m => {
      $('#imCancel', m).onclick = closeModal;
      if ($('#imDemo', m)) $('#imDemo', m).onclick = attDemoDialog;
      $('#imOk', m).onclick = () => {
        const f = $('#imFile', m).files[0];
        if (!f) { toast('请先选择文件', 'err'); return; }
        if (f.size > 5 * 1024 * 1024) { toast('文件不能超过 5MB', 'err'); return; }
        $('#imOk', m).disabled = true;
        $('#imResult', m).innerHTML = '<span class="muted">正在导入…</span>';
        const reader = new FileReader();
        reader.onerror = () => {
          $('#imOk', m).disabled = false;
          $('#imResult', m).innerHTML = '<div class="chip chip-err">文件读取失败</div>';
        };
        reader.onload = async () => {
          try {
            const raw = String(reader.result).split(',')[1];
            const payload = { filename: f.name, data: raw, clear: $('#imClear', m).checked };
            if ((isArea || isAtt) && $('#imMonth', m)) payload.month = $('#imMonth', m).value;
            const r = await api('/api/import/' + kind, payload);
            const msg = `导入完成：新增 ${r.added} 条，更新 ${r.updated} 条，跳过 ${r.skipped} 条`
              + (r.recalced ? `；总价已按面积×单价重算 ${r.recalced} 条` : '')
              + (r.errors && r.errors.length ? `；有 ${r.errors.length} 行未通过校验` : '');
            $('#imResult', m).innerHTML = `<div class="chip ${r.errors && r.errors.length ? 'chip-warn' : 'chip-ok'}">${esc(msg)}</div>`
              + (r.errors && r.errors.length
                ? `<div class="tw" style="max-height:180px;margin-top:8px"><table><tbody>
                    ${r.errors.map(e => `<tr><td>${esc(e)}</td></tr>`).join('')}</tbody></table></div>` : '');
            toast(msg, r.errors && r.errors.length ? 'err' : 'ok');
            if (onDone) await onDone();
          } catch (e) {
            $('#imResult', m).innerHTML = `<div class="chip chip-err">${esc(e.message)}</div>`;
            toast(e.message, 'err');
          }
          $('#imOk', m).disabled = false;
        };
        reader.readAsDataURL(f);
      };
    } });
}

function batchFundsDialog(ids, onDone) {
  const isAdv = FUND.tab === 'advances';
  modal(`<div class="mh"><h3>批量修改${isAdv ? '借支' : '垫款'}（已选 ${ids.length} 笔）</h3><span class="x">×</span></div>
    <div class="mb"><div class="help" style="margin-bottom:10px">留空的字段不修改；填写的字段将统一应用到选中的 ${ids.length} 笔记录。</div>
      <div class="form-grid">
        <div><label class="fl">日期</label><input type="date" id="bfDate" style="width:100%"></div>
        <div><label class="fl">金额（元）</label><input type="number" step="0.01" id="bfAmount" placeholder="留空不改" style="width:100%"></div>
        <div><label class="fl">方式</label><input id="bfMethod" placeholder="留空不改" style="width:100%"></div>
        <div><label class="fl">经办人</label><input id="bfHandler" placeholder="留空不改" style="width:100%"></div>
        <div class="span2"><label class="fl">备注</label><input id="bfNote" placeholder="留空不改" style="width:100%"></div>
      </div></div>
    <div class="mf"><button class="btn" id="bfCancel">取消</button>
      <button class="btn primary" id="bfOk">保存修改</button></div>`,
    { onMount: m => {
      $('#bfCancel', m).onclick = closeModal;
      $('#bfOk', m).onclick = async () => {
        const fields = {};
        if ($('#bfDate', m).value) fields.pay_date = $('#bfDate', m).value;
        if ($('#bfAmount', m).value !== '') fields.amount = num($('#bfAmount', m).value);
        if ($('#bfMethod', m).value) fields.method = $('#bfMethod', m).value;
        if ($('#bfHandler', m).value) fields.handler = $('#bfHandler', m).value;
        if ($('#bfNote', m).value) fields.note = $('#bfNote', m).value;
        if (!Object.keys(fields).length) { toast('请至少填写一项要修改的内容', 'err'); return; }
        try {
          await api('/api/' + FUND.tab + '/batch_update', { ids, fields });
          closeModal(); toast(`已修改 ${ids.length} 笔`, 'ok'); if (onDone) await onDone();
        } catch (e) { toast(e.message, 'err'); }
      };
    } });
}

function batchFundsDelete(ids, onDone) {
  const isAdv = FUND.tab === 'advances';
  confirmBox('批量删除', `确定删除选中的 <b>${ids.length}</b> 笔${isAdv ? '借支' : '垫款'}记录吗？此操作不可撤销。`,
    '全部删除', async () => {
      await api('/api/' + FUND.tab + '/batch_delete', { ids });
      toast('已删除', 'ok'); if (onDone) await onDone();
    });
}

function attBatchDialog(onDone) {
  const ids = Array.from(ATT.sel || []).filter(id => findRow(id));
  if (!ids.length && ATT.cur && findRow(ATT.cur)) ids.push(ATT.cur);
  if (!ids.length) { toast('请先勾选左侧方框（或点一下姓名），再点「批量操作」', 'err'); return; }
  const names = ids.map(id => (findRow(id) || {}).worker_name || '').join('、');
  modal(`<div class="mh"><h3>考勤批量操作（已选 ${ids.length} 人）</h3><span class="x">×</span></div>
    <div class="mb">
      <div class="help" style="margin-bottom:10px">${esc(names.slice(0, 120))}${names.length > 120 ? '…' : ''}</div>
      <div class="form-grid">
        <div class="span2"><label class="fl">操作方式</label>
          <select id="abAction">
            <option value="set_range">批量修改（设出勤 / 加班）</option>
            <option value="clear_cells">批量清除指定日期</option>
            <option value="clear_rows">清空选中人员本月全部考勤</option>
          </select></div>
        <div class="span2" id="abRangeWrap"><label class="fl">日期范围（如 1-5,8,10-12）</label>
          <input id="abRange" placeholder="1-5,8,10-12" style="width:100%"></div>
        <div id="abDaysWrap"><label class="fl">出勤状态</label>
          <select id="abDays">
            <option value="">不改变</option>
            <option value="1">全天 √</option>
            <option value="0.5">半天 半</option>
            <option value="0">清除出勤（保留加班）</option>
          </select></div>
        <div id="abOtWrap"><label class="fl">加班小时（0-24）</label>
          <input id="abOt" type="number" step="0.5" min="0" max="24" placeholder="留空不改变" style="width:100%"></div>
      </div>
    </div>
    <div class="mf"><button class="btn" id="abCancel">取消</button>
      <button class="btn primary" id="abOk">执行</button></div>`,
    { onMount: m => {
      $('#abCancel', m).onclick = closeModal;
      const sync = () => {
        const a = $('#abAction', m).value;
        $('#abRangeWrap', m).style.display = a === 'clear_rows' ? 'none' : '';
        $('#abDaysWrap', m).style.display = $('#abOtWrap', m).style.display = a === 'set_range' ? '' : 'none';
      };
      $('#abAction', m).onchange = sync; sync();
      $('#abOk', m).onclick = async () => {
        const action = $('#abAction', m).value;
        const payload = { action, project_id: ATT.projectId, year: S.year,
                          month: ATT.month, worker_ids: ids };
        if (action !== 'clear_rows') {
          const { days, bad } = parseRange($('#abRange', m).value, ATT.days);
          if (bad.length) { toast('日期格式不对：' + bad.join('、'), 'err'); return; }
          if (!days.length) { toast('请输入日期范围', 'err'); return; }
          payload.days_list = days;
        }
        if (action === 'set_range') {
          const d = $('#abDays', m).value;
          const o = $('#abOt', m).value;
          if (d !== '') payload.days = +d;
          if (o !== '') payload.ot = +o;
          if (d === '' && o === '') { toast('请选择出勤状态或填写加班小时', 'err'); return; }
        }
        try {
          const r = await api('/api/attendance/batch', payload);
          closeModal(); toast(`已处理 ${r.count} 个格子`, 'ok');
          ATT.sel.clear();
          if (onDone) await onDone();
        } catch (e) { toast(e.message, 'err'); }
      };
    } });
}

/* ============================ 导出 CSV ============================ */
function exportCSV(filename, rows) {
  const csv = rows.map(r => r.map(c => {
    const s = String(c == null ? '' : c);
    // 15~19 位纯数字（银行卡号 / 身份证号）用 ="..." 强制 Excel 按文本显示，避免科学计数法
    if (/^\d{15,19}$/.test(s)) return '="' + s + '"';
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(',')).join('\r\n');
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('已导出 ' + filename, 'ok');
}

/* ============================ 报表视图（见 reports.js） ============================ */
window.KQ = { $, $$, esc, num, money, plain, WEEK, S, api, qs, toast, modal, closeModal,
  confirmBox, go, loadMeta, refreshAlertChip, showConflicts, exportCSV, liveSearch,
  workerSearch, attachPicker, attachProjectPicker, workerName, round2, localToday,
  codeCmp, jumpToAttendance };

/* ============================ 新手引导 ============================ */
const TOUR_KEY = 'kq_tour_done';
const TOUR_STEPS = [
  {
    sel: '#nav',
    title: '三步走流程：录入 → 统计 → 资料',
    body: '左侧按日常操作顺序分好三组：平时在「录入」记考勤和借支/垫款，发薪查账在「查询统计」看各类报表，人员单价和备份在「基础资料」。',
    tip: '底部可切换当前年度，随时点击「新手引导」可重新查看本提示。'
  },
  {
    sel: '.att-toolbar',
    title: '选项目、切月份、加人员',
    body: '输入项目编号或名称可直达对应工地，点 ‹ / › 快速切月。添加人员支持姓名、编号、拼音首字母搜索，也可以一键「引入上月人员」省去重复添加。',
    tip: '顶部工具栏固定不动，上下滚动表格也一直能切项目/月份；默认只显示当前项目本月人员，勾选「显示本月其他项目人员」可汇总查看。'
  },
  {
    sel: '.quick',
    title: '快捷录入：单击、右键、拖动涂抹、日期快填',
    body: '① 单击格子：空→√全天→半→空；② 右键格子：直接半天；③ 拖动涂抹：先在这里点选画笔「√ 全天 / 半 半天 / 清空」，再到表格里按住鼠标横向拖，拖过的格子全部涂成这一种，一拖一片；④ 日期范围（如 1-5,8）或「整月全勤 / 工作日全勤」：勾选姓名前的方框（可多选，或点一下姓名只选他）→ 输入日期 → 点「应用」，勾几个人就填几个人，快捷栏右侧会显示「已选 N 人」。',
    tip: '点旁边「? 快捷技巧」可以看全部 9 条快捷操作和加班、批量操作、模板导入。所有修改自动保存。'
  },
  {
    sel: '.nav-item[data-view="funds"]',
    title: '借支 / 垫款与单价管理',
    body: '发薪前在这里登记借支（扣款）和垫款（加款），个人结算和工资表会自动汇总。如员工调价或漏设单价，在「员工与单价」中补录或分段设置即可。',
    tip: '表格中出现「缺价」提示时，先补单价再核对工资总额。'
  },
  {
    sel: '.nav-item[data-view="area"]',
    title: '按面积结算：只填 5 列就能导入',
    body: '按「面积 × 单价」计酬的劳务在这里登记。点「下载模板」只填项目、名称、内容、面积、单价，总价自动算；您原来的表（项目/名称/内容/面积/单价/总价/备注）不用改列名就能直接上传。',
    tip: '面积工资自动并入月度工资表、年度工资表与项目劳务成本，按面积结算的人不用录点工考勤。'
  },
  {
    sel: '.nav-item[data-view="attendance"]',
    title: '模板导入 + 批量修改，省去手工录入',
    body: '考勤、借支、垫款、按面积结算右上角都有「下载模板 / 导入 Excel」；勾上行前复选框，还能一次批量修改或批量删除，不用一条条点。',
    tip: '导入前建议先到「备份与恢复」做一次备份，随时可以回退。'
  },
  {
    sel: '#btnCheck',
    title: '发薪前一键查重检查',
    body: '点击这里可检查跨项目同日重复出勤、单日超时以及缺少单价的员工。发现问题后，点击对应项目名称就能直接跳回考勤表修改。',
    tip: '快捷键：← / → 切换引导步骤，Enter 下一步，Esc 退出引导。'
  }
];

let TOUR = null;
function endTour(markDone) {
  if (!TOUR) return;
  document.removeEventListener('keydown', TOUR.onKey);
  window.removeEventListener('resize', TOUR.onPos);
  window.removeEventListener('scroll', TOUR.onPos, true);
  TOUR.mask.remove(); TOUR.spot.remove(); TOUR.card.remove();
  TOUR = null;
  if (markDone) { try { localStorage.setItem(TOUR_KEY, '1'); } catch (e) {} }
}

async function startTour(force) {
  if (!force) {
    try { if (localStorage.getItem(TOUR_KEY)) return; } catch (e) {}
    if (S.view !== 'attendance') return;   // 用户已切到别的页面时不强行拉回考勤页
  }
  if (TOUR) endTour(false);
  if (S.view !== 'attendance') await go('attendance');

  const mask = document.createElement('div'); mask.className = 'tour-mask';
  const spot = document.createElement('div'); spot.className = 'tour-spot';
  const card = document.createElement('div'); card.className = 'tour-card';
  document.body.append(mask, spot, card);

  const state = { idx: 0, mask, spot, card };
  const pad = 6;

  function place() {
    const step = TOUR_STEPS[state.idx];
    const el = $(step.sel);
    const vw = window.innerWidth, vh = window.innerHeight;
    const cw = Math.min(330, vw - 24);
    const ch = card.offsetHeight || 220;
    if (!el) {
      spot.style.display = 'none';
      card.style.left = Math.max(12, (vw - cw) / 2) + 'px';
      card.style.top = Math.max(12, (vh - ch) / 2) + 'px';
      return;
    }
    spot.style.display = '';
    const r = el.getBoundingClientRect();
    const sr = {
      top: Math.max(4, r.top - pad),
      left: Math.max(4, r.left - pad),
      width: Math.min(vw - 8, r.width + pad * 2),
      height: Math.min(vh - 8, r.height + pad * 2)
    };
    spot.style.top = sr.top + 'px';
    spot.style.left = sr.left + 'px';
    spot.style.width = sr.width + 'px';
    spot.style.height = sr.height + 'px';

    let left, top;
    if (sr.left + sr.width + 14 + cw <= vw - 12) {
      left = sr.left + sr.width + 14;
      top = sr.top;
    } else if (sr.top + sr.height + 12 + ch <= vh - 12) {
      left = sr.left;
      top = sr.top + sr.height + 12;
    } else if (sr.top - ch - 12 >= 12) {
      left = sr.left;
      top = sr.top - ch - 12;
    } else if (sr.left - cw - 14 >= 12) {
      left = sr.left - cw - 14;
      top = sr.top;
    } else {
      left = (vw - cw) / 2;
      top = vh - ch - 16;
    }
    left = Math.max(12, Math.min(left, vw - cw - 12));
    top = Math.max(12, Math.min(top, vh - ch - 12));
    card.style.left = left + 'px';
    card.style.top = top + 'px';
  }

  function render() {
    const total = TOUR_STEPS.length;
    const step = TOUR_STEPS[state.idx];
    const el = $(step.sel);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });

    const dots = TOUR_STEPS.map((_, i) => `<i${i === state.idx ? ' class="on"' : ''}></i>`).join('');
    const isLast = state.idx === total - 1;
    card.innerHTML = `
      <div class="tour-head">
        <span class="tour-step">${state.idx + 1} / ${total}</span>
        <button class="tour-skip" data-t="skip">跳过引导</button>
      </div>
      <div class="tour-title">${esc(step.title)}</div>
      <p class="tour-body">${esc(step.body)}</p>
      <div class="tour-tip">${esc(step.tip)}</div>
      <div class="tour-foot">
        <div class="tour-dots">${dots}</div>
        <div class="tour-btns">
          ${state.idx > 0 ? '<button class="btn ghost sm" data-t="prev">上一步</button>' : ''}
          <button class="btn primary sm" data-t="next">${isLast ? '开始使用' : '下一步'}</button>
        </div>
      </div>`;
    const skip = $('[data-t="skip"]', card);
    const prev = $('[data-t="prev"]', card);
    const next = $('[data-t="next"]', card);
    if (skip) skip.onclick = () => endTour(true);
    if (prev) prev.onclick = () => { state.idx--; render(); };
    if (next) next.onclick = () => {
      if (isLast) endTour(true);
      else { state.idx++; render(); }
    };
    requestAnimationFrame(place);
  }

  state.onKey = e => {
    if (e.key === 'Escape') { e.preventDefault(); endTour(true); }
    else if (e.key === 'ArrowRight' || e.key === 'Enter') {
      e.preventDefault();
      if (state.idx === TOUR_STEPS.length - 1) endTour(true);
      else { state.idx++; render(); }
    } else if (e.key === 'ArrowLeft' && state.idx > 0) {
      e.preventDefault(); state.idx--; render();
    }
  };
  state.onPos = () => place();
  mask.onclick = () => endTour(true);
  document.addEventListener('keydown', state.onKey);
  window.addEventListener('resize', state.onPos);
  window.addEventListener('scroll', state.onPos, true);

  TOUR = state;
  render();
}

/* ============================ 启动 ============================ */
async function boot() {
  $('#todayLabel').textContent = new Date().toLocaleDateString('zh-CN',
    { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
  $$('.nav-item').forEach(a => a.onclick = () => go(a.dataset.view));
  $('#btnCheck').onclick = showConflicts;
  const bt = $('#btnTour'); if (bt) bt.onclick = () => startTour(true);
  $('#globalYear').onchange = async e => {
    S.year = +e.target.value; S.yearLocked = true; ATT.added = []; ATT.cur = null;
    await loadMeta();
    if (S.meta.year_last_month) ATT.month = S.meta.year_last_month;
    go(S.view);
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshYears(); });
  setInterval(() => { if (!document.hidden) refreshYears(); }, 5 * 60 * 1000);
  await loadMeta();
  if (S.meta.default_month) ATT.month = S.meta.default_month;
  await go('attendance');
  let tourDone = false;
  try { tourDone = !!localStorage.getItem(TOUR_KEY); } catch (e) {}
  if (!tourDone) setTimeout(() => startTour(false), 350);
}
boot().catch(e => {
  $('#view').innerHTML = `<div class="card"><div class="card-b">
    <div class="chip chip-err">启动失败</div><div style="margin-top:10px">${esc(e.message)}</div>
    </div></div>`;
});

})();
