/* 五张报表视图。依赖 app.js 暴露的 window.KQ。 */
(function () {
'use strict';

function K() { return window.KQ; }
const $ = (s, r) => (r || document).querySelector(s);
/* 人民币展示：负数把负号放在 ¥ 前面（−¥1,234.00），避免出现 ¥-1,234.00 */
function yuan(x) {
  const n = Number(x) || 0;
  return (n < 0 ? '−¥' : '¥') + K().money(Math.abs(n));
}

/* ============================ 报表 1：按月统计劳务出勤 ============================ */
const R1 = { month: null, kw: '', data: null };

function jumpToPerson(wid) {
  R3.workerId = wid;
  K().go('r-person');
}
function jumpToProject(pid) {
  R2.projectId = pid;
  K().go('r-project');
}

async function viewMonth(box) {
  const { S, api, qs, esc, money, plain, WEEK, exportCSV, localToday, liveSearch } = K();
  if (!R1.month) R1.month = S.meta.default_month || new Date().getMonth() + 1;
  const d = await api('/api/report/month?' + qs({ year: S.year, month: R1.month }));
  R1.data = d;

  const kw = (R1.kw || '').trim().toLowerCase();
  const wMap = {};
  (S.meta.workers || []).forEach(w => { wMap[w.id] = w; });
  const rowsFiltered = kw ? d.rows.filter(r => {
    const w = wMap[r.worker_id] || {};
    return (r.worker_name || '').toLowerCase().includes(kw)
      || (r.worker_code || '').toLowerCase().includes(kw)
      || (w.pinyin || '').toLowerCase().includes(kw);
  }) : d.rows;

  const dim = d.days_in_month;
  let h1 = '', h2 = '';
  for (let i = 1; i <= dim; i++) {
    const wd = new Date(S.year, R1.month - 1, i).getDay();
    const wknd = wd === 0 || wd === 6;
    h1 += `<th class="${wknd ? 'wknd' : ''}">${i}</th>`;
    h2 += `<th class="${wknd ? 'wknd' : ''}">${WEEK[wd]}</th>`;
  }

  const body = rowsFiltered.map(r => {
    let c1 = '', c2 = '';
    for (let i = 1; i <= dim; i++) {
      const c = r.cells[i];
      const days = c ? c.days : 0, ot = c ? c.ot : 0;
      const cls = days === 1 ? 'd1' : days === 0.5 ? 'dh' : '';
      c1 += `<td class="cell ${cls} ${c && c.warn ? 'warn' : ''}"
        title="${c ? esc((c.projects || []).join(' / ')) + ' · 单价 ' + plain(c.rate) : ''}">${days === 1 ? '√' : days === 0.5 ? '半' : ''}</td>`;
      c2 += `<td class="cell otcell">${ot ? plain(ot) : ''}</td>`;
    }
    return `<tr class="day-row">
        <td class="hd"><button class="link-btn" data-r1w="${r.worker_id}" title="查看全年个人结算">${esc(r.worker_name)}</button>
          <span style="color:#98a2ad;font-size:11.5px"> ${esc(r.worker_code)}</span>
          ${r.warn ? '<span class="chip chip-err" style="margin-left:4px">异常</span>' : ''}</td>
        ${c1}<td class="sum">${plain(r.days)}</td></tr>
      <tr class="ot-row"><td class="hd" style="padding-left:22px;color:#98a2ad;font-size:11.5px">加班</td>
        ${c2}<td class="sum">${plain(r.ot_hours)}</td></tr>`;
  }).join('');

  const totDays = rowsFiltered.reduce((s, r) => s + r.days, 0);
  const totOt = rowsFiltered.reduce((s, r) => s + r.ot_hours, 0);
  const totCost = rowsFiltered.reduce((s, r) => s + r.cost, 0);

  box.innerHTML = `
    <div class="print-only"><h2>${S.year} 年 ${R1.month} 月劳务出勤表</h2>
      <div class="pm">打印日期：${localToday()}　共 ${rowsFiltered.length} 人</div></div>
    <div class="stat-row">
      <div class="stat"><div class="k">${R1.month} 月出勤人数</div><div class="v">${rowsFiltered.length}</div></div>
      <div class="stat"><div class="k">合计出勤</div><div class="v">${plain(totDays)}</div><div class="s">天（工）</div></div>
      <div class="stat"><div class="k">合计加班</div><div class="v">${plain(totOt)}</div><div class="s">小时</div></div>
      <div class="stat"><div class="k">当月劳务工资</div><div class="v">¥${money(totCost)}</div></div>
    </div>

    <div class="card"><div class="card-b">
      <div class="filter">
        <div class="fld"><label>月份</label>
          <div class="month-nav">
            <button class="btn sm" id="r1Prev">‹</button>
            <select id="r1Month">${Array.from({ length: 12 }, (_, i) =>
              `<option value="${i + 1}" ${i + 1 === R1.month ? 'selected' : ''}>${i + 1} 月</option>`).join('')}</select>
            <button class="btn sm" id="r1Next">›</button>
          </div>
        </div>
        <div class="fld"><label>筛选人员（姓名 / 编号 / 拼音）</label>
          <input id="r1Kw" value="${esc(R1.kw)}" placeholder="快速找人核对" style="width:180px"></div>
        <div class="fld" style="flex:1"></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r1Export">导出 Excel(CSV)</button></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r1Print">打印</button></div>
      </div>
      <div class="help" style="margin-bottom:12px">
        <b>个人口径</b>：同一个人同一天在几个项目都记了考勤，这里<b>只算 1 天</b>；加班合计超过 8 小时的按 8 小时算。
        工人来核对时，就用这张表对着日历一天天对。点击姓名可跳到个人全年结算。红色格子表示那天有重复或加班超限。
      </div>
      ${rowsFiltered.length ? `<div class="att-wrap"><table class="att"><thead>
          <tr><th class="hd" rowspan="2" style="text-align:left">姓名 / 编号</th>${h1}<th rowspan="2">出勤</th></tr>
          <tr class="wk">${h2}</tr></thead><tbody>${body}</tbody></table></div>`
        : '<div class="empty">没有符合条件的考勤数据</div>'}
    </div></div>`;

  $('#r1Month', box).onchange = e => { R1.month = +e.target.value; viewMonth(box); };
  $('#r1Prev', box).onclick = () => { if (R1.month > 1) { R1.month--; viewMonth(box); } };
  $('#r1Next', box).onclick = () => { if (R1.month < 12) { R1.month++; viewMonth(box); } };
  liveSearch($('#r1Kw', box), () => {
    R1.kw = $('#r1Kw', box).value;
    return viewMonth(box);
  });
  box.querySelectorAll('[data-r1w]').forEach(b => b.onclick = () => jumpToPerson(+b.dataset.r1w));
  $('#r1Print', box).onclick = () => window.print();
  $('#r1Export', box).onclick = () => {
    const head = ['姓名', '编号', '工种', '项目部'];
    for (let i = 1; i <= dim; i++) head.push(i + '日');
    head.push('出勤天数', '加班小时', '金额');
    const rows = [head];
    rowsFiltered.forEach(r => {
      const a = [r.worker_name, r.worker_code, r.job || '', r.dept || ''];
      for (let i = 1; i <= dim; i++) {
        const c = r.cells[i];
        a.push(c ? (c.days === 1 ? '√' : c.days === 0.5 ? '半' : '') : '');
      }
      a.push(r.days, r.ot_hours, r.cost);
      rows.push(a);
      const b = ['  加班', '', '', ''];
      for (let i = 1; i <= dim; i++) { const c = r.cells[i]; b.push(c && c.ot ? c.ot : ''); }
      b.push('', r.ot_hours, '');
      rows.push(b);
    });
    exportCSV(`${S.year}年${R1.month}月劳务出勤表.csv`, rows);
  };
}

/* ============================ 报表 2：按项目统计年度出勤 ============================ */
const R2 = { projectId: null, data: null, showDetail: false };

async function viewProject(box) {
  const { S, api, qs, esc, money, plain, exportCSV, attachProjectPicker, localToday } = K();
  if (!R2.projectId || !S.meta.projects.some(p => p.id === R2.projectId)) {
    R2.projectId = S.meta.projects.length ? S.meta.projects[0].id : null;
  }
  if (!R2.projectId) { box.innerHTML = '<div class="empty">还没有项目</div>'; return; }
  const d = await api('/api/report/project?' + qs({ year: S.year, project_id: R2.projectId }));
  R2.data = d;

  const maxCost = Math.max(1, ...d.rows.map(r => r.cost));
  const mHead = Array.from({ length: 12 }, (_, i) =>
    `<th class="num">${i + 1}月</th>`).join('');

  box.innerHTML = `
    <div class="print-only"><h2>${S.year} 年 ${esc(d.project.name)} 出勤明细表</h2>
      <div class="pm">打印日期：${localToday()}　投入 ${d.total.people} 人　全年用工 ${plain(d.total.days)} 天</div></div>
    <div class="stat-row">
      <div class="stat"><div class="k">项目</div><div class="v" style="font-size:18px">${esc(d.project.name)}</div>
        <div class="s">编号 ${esc(d.project.code)}</div></div>
      <div class="stat"><div class="k">投入人数</div><div class="v">${d.total.people}</div></div>
      <div class="stat"><div class="k">全年用工</div><div class="v">${plain(d.total.days)}</div><div class="s">工（天）</div></div>
      <div class="stat"><div class="k">全年加班</div><div class="v">${plain(d.total.ot_hours)}</div><div class="s">小时</div></div>
      <div class="stat"><div class="k">全年劳务成本</div><div class="v">¥${money(d.total.cost)}</div></div>
    </div>

    <div class="card"><div class="card-b">
      <div class="filter">
        <div class="fld"><label>项目（可输编号/名称直达）</label>
          <div style="display:flex;gap:6px;align-items:center">
            <select id="r2Proj" style="min-width:200px">${S.meta.projects.map(p =>
              `<option value="${p.id}" ${p.id === R2.projectId ? 'selected' : ''}>${esc(p.code)} · ${esc(p.name)}</option>`).join('')}</select>
            <div style="position:relative"><input id="r2ProjPick" style="width:130px" placeholder="编号直达"></div>
          </div>
        </div>
        <div class="fld" style="flex:1"></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r2Export">导出 Excel(CSV)</button></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r2Print">打印</button></div>
      </div>

      <div class="sect-title">1-12 月用工量</div>
      <div class="tw" style="margin-bottom:16px"><table>
        <thead><tr>${mHead}<th class="num">合计</th></tr></thead>
        <tbody>
          <tr>${Array.from({ length: 12 }, (_, i) =>
            `<td class="num">${plain(d.by_month[i + 1].days) || ''}</td>`).join('')}
            <td class="num"><b>${plain(d.total.days)}</b></td></tr>
          <tr style="background:#fcfdfe">${Array.from({ length: 12 }, (_, i) =>
            `<td class="num" style="color:#6b7785;font-size:12px">${d.by_month[i + 1].ot_hours || ''}</td>`).join('')}
            <td class="num" style="color:#6b7785;font-size:12px">${plain(d.total.ot_hours)}</td></tr>
        </tbody></table></div>
      <div class="muted" style="font-size:12px;margin:-10px 0 16px">第一行 = 出勤天数，第二行 = 加班小时</div>

      <div class="sect-title">人员出勤明细（按用工量排序，点击姓名查看个人全年结算）</div>
      ${d.rows.length ? `<div class="tw"><table>
        <thead><tr><th>编号</th><th>姓名</th>${mHead}
          <th class="num">出勤天数</th><th class="num">加班小时</th><th class="num">金额</th>
          <th class="num">面积工资</th><th>占比</th></tr></thead>
        <tbody>${d.rows.map(r => `<tr>
          <td>${esc(r.worker_code)}</td><td><button class="link-btn" data-r2w="${r.worker_id}">${esc(r.worker_name)}</button></td>
          ${Array.from({ length: 12 }, (_, i) => {
            const bm = r.by_month[i + 1];
            return `<td class="num">${bm.days ? plain(bm.days) : ''}${bm.ot_hours
              ? `<div style="color:#98a2ad;font-size:11px">${plain(bm.ot_hours)}h</div>` : ''}</td>`;
          }).join('')}
          <td class="num"><b>${plain(r.days)}</b></td>
          <td class="num">${plain(r.ot_hours)}</td>
          <td class="num">${money(r.cost)}</td>
          <td class="num">${r.area_amount ? money(r.area_amount) : ''}</td>
          <td><div class="bar"><i style="width:${(r.cost / maxCost * 100).toFixed(1)}%"></i></div></td>
        </tr>`).join('')}
        <tr class="total-row"><td colspan="2">合计 ${d.rows.length} 人</td>
          ${Array.from({ length: 12 }, (_, i) =>
            `<td class="num">${plain(d.by_month[i + 1].days) || ''}</td>`).join('')}
          <td class="num">${plain(d.total.days)}</td>
          <td class="num">${plain(d.total.ot_hours)}</td>
          <td class="num">${money(d.total.cost)}</td>
          <td class="num">${money(d.total.area_amount || 0)}</td><td></td></tr>
        </tbody></table></div>` : '<div class="empty">这个项目还没有考勤数据</div>'}
    </div></div>`;

  $('#r2Proj', box).onchange = e => { R2.projectId = +e.target.value; viewProject(box); };
  attachProjectPicker($('#r2ProjPick', box), S.meta.projects, p => { R2.projectId = p.id; viewProject(box); }, '输编号/名');
  box.querySelectorAll('[data-r2w]').forEach(b => b.onclick = () => jumpToPerson(+b.dataset.r2w));
  $('#r2Print', box).onclick = () => window.print();
  $('#r2Export', box).onclick = () => {
    const head = ['编号', '姓名'];
    for (let i = 1; i <= 12; i++) head.push(i + '月出勤', i + '月加班');
    head.push('出勤天数', '加班小时', '金额', '面积工资');
    const rows = [head];
    d.rows.forEach(r => {
      const a = [r.worker_code, r.worker_name];
      for (let i = 1; i <= 12; i++) { const bm = r.by_month[i]; a.push(bm.days || '', bm.ot_hours || ''); }
      a.push(r.days, r.ot_hours, r.cost, r.area_amount || 0);
      rows.push(a);
    });
    rows.push([]);
    rows.push(['合计', '', ...Array.from({ length: 12 }, (_, i) =>
      [d.by_month[i + 1].days, d.by_month[i + 1].ot_hours]).flat(),
      d.total.days, d.total.ot_hours, d.total.cost, d.total.area_amount || 0]);
    exportCSV(`${S.year}年_${d.project.name}_出勤明细.csv`, rows);
  };
}

/* ============================ 报表 3：按个人统计 ============================ */
const R3 = { workerId: null, data: null };

async function viewPerson(box) {
  const { S, api, qs, esc, money, plain, exportCSV, attachPicker, toast, localToday } = K();
  if (!R3.workerId || !S.meta.workers.some(w => w.id === R3.workerId)) {
    R3.workerId = S.meta.workers.length ? S.meta.workers[0].id : null;
  }
  if (!R3.workerId) { box.innerHTML = '<div class="empty">还没有员工</div>'; return; }
  const d = await api('/api/report/person?' + qs({ year: S.year, worker_id: R3.workerId }));
  R3.data = d;
  const w = d.worker;

  const fundRows = (items, label) => items.length
    ? `<div class="tw"><table><thead><tr><th>日期</th><th class="num">金额</th><th>方式</th>
        <th>经办人</th><th>备注</th></tr></thead><tbody>
      ${items.map(x => `<tr><td>${esc(x.pay_date)}</td><td class="num">${money(x.amount)}</td>
        <td>${esc(x.method || '')}</td><td>${esc(x.handler || '')}</td>
        <td>${esc(x.note || '')}</td></tr>`).join('')}
      <tr class="total-row"><td>${label}合计</td><td class="num">${money(items.reduce((s, x) => s + x.amount, 0))}</td>
        <td colspan="3"></td></tr></tbody></table></div>`
    : `<div class="muted" style="padding:8px 0">全年没有${label}记录</div>`;

  box.innerHTML = `
    <div class="print-only"><h2>${S.year} 年 ${esc(w.name)} 个人工资结算表</h2>
      <div class="pm">打印日期：${localToday()}　编号 ${esc(w.code)}</div></div>
    <div class="card"><div class="card-b">
      <div class="filter">
        <div class="fld"><label>选择人员（打姓名首字母即可）</label>
          <div style="position:relative"><input id="r3Pick" style="width:260px" value="${esc(w.name)}"></div></div>
        <div class="fld" style="flex:1"></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r3Export">导出 Excel(CSV)</button></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r3Print">打印</button></div>
      </div>
      <div class="kv" style="margin-bottom:4px">
        <span class="k">姓名 / 编号</span><span><b style="font-size:15px">${esc(w.name)}</b>　${esc(w.code)}</span>
        <span class="k">工种 / 项目部</span><span>${esc(w.job || '—')}　${esc(w.dept || '—')}</span>
        <span class="k">电话</span><span>${esc(w.phone || '—')}</span>
        <span class="k">身份证号</span><span>${esc(w.idcard || '—')}</span>
        <span class="k">银行卡</span><span>${esc(w.bank_no || '—')}　${esc(w.bank_name || '')}</span>
      </div>
    </div></div>

    <div class="stat-row">
      <div class="stat"><div class="k">全年出勤</div><div class="v">${plain(d.total_days)}</div><div class="s">天</div></div>
      <div class="stat"><div class="k">全年加班</div><div class="v">${plain(d.total_ot)}</div><div class="s">小时</div></div>
      <div class="stat"><div class="k">点工应发</div><div class="v">¥${money(d.day_wage || 0)}</div></div>
      <div class="stat"><div class="k">按面积结算</div><div class="v">¥${money(d.area_amount || 0)}</div>
        <div class="s">${plain(d.area || 0)} ㎡</div></div>
      <div class="stat"><div class="k">应发合计</div><div class="v">¥${money(d.payable)}</div></div>
      <div class="stat"><div class="k">借支（扣）</div><div class="v" style="color:#c0392b">−¥${money(d.advance)}</div></div>
      <div class="stat"><div class="k">垫款（加）</div><div class="v" style="color:#1a7f4b">+¥${money(d.expense)}</div></div>
      <div class="stat"><div class="k">实发工资</div><div class="v" style="color:#1f6feb">¥${money(d.actual)}</div></div>
    </div>

    <div class="card"><div class="card-b">
      <div class="sect-title">1-12 月出勤与工资</div>
      <div class="tw" style="margin-bottom:16px"><table>
        <thead><tr><th>月份</th>${Array.from({ length: 12 }, (_, i) =>
          `<th class="num">${i + 1}月</th>`).join('')}<th class="num">合计</th></tr></thead>
        <tbody>
          <tr><td>出勤天数</td>${d.months.map(m =>
            `<td class="num">${m.days ? plain(m.days) : ''}${m.warn ? ' <span class="chip chip-err">!</span>' : ''}</td>`).join('')}
            <td class="num"><b>${plain(d.total_days)}</b></td></tr>
          <tr><td>加班小时</td>${d.months.map(m =>
            `<td class="num">${m.ot_hours ? plain(m.ot_hours) : ''}</td>`).join('')}
            <td class="num"><b>${plain(d.total_ot)}</b></td></tr>
          <tr><td>点工金额</td>${d.months.map(m =>
            `<td class="num">${m.cost ? money(m.cost) : ''}</td>`).join('')}
            <td class="num"><b>${money(d.day_wage || 0)}</b></td></tr>
          <tr><td>面积工资</td>${d.months.map(m =>
            `<td class="num">${m.area_amount ? money(m.area_amount) : ''}</td>`).join('')}
            <td class="num"><b>${money(d.area_amount || 0)}</b></td></tr>
          <tr><td>应发合计</td>${d.months.map(m =>
            `<td class="num">${m.payable ? money(m.payable) : ''}</td>`).join('')}
            <td class="num"><b>${money(d.payable)}</b></td></tr>
        </tbody></table></div>

      <div class="sect-title">按面积结算明细（并入应发）</div>
      ${(d.area_rows || []).length ? `<div class="tw" style="margin-bottom:16px"><table>
        <thead><tr><th>日期</th><th>项目</th><th>内容</th><th class="num">面积(㎡)</th>
          <th class="num">单价(元/㎡)</th><th class="num">金额</th><th>备注</th></tr></thead>
        <tbody>${d.area_rows.map(x => `<tr><td>${esc(x.work_date)}</td>
          <td>${esc(x.project_code)} · ${esc(x.project_name)}</td>
          <td>${esc(x.content || '')}</td>
          <td class="num">${plain(x.area)}</td><td class="num">${money(x.unit_price)}</td>
          <td class="num"><b>${money(x.amount)}</b></td><td>${esc(x.note || '')}</td></tr>`).join('')}
        <tr class="total-row"><td colspan="3">合计 ${plain(d.area || 0)} ㎡</td><td></td><td></td>
          <td class="num">${money(d.area_amount || 0)}</td><td></td></tr></tbody></table></div>`
        : '<div class="muted" style="margin-bottom:16px">全年没有按面积结算记录</div>'}

      <div class="sect-title">参与的项目（点击项目查看项目全年明细）</div>
      ${d.projects.length ? `<div class="tw" style="margin-bottom:16px"><table>
        <thead><tr><th>项目</th><th class="num">出勤天数</th><th class="num">加班小时</th><th class="num">金额</th></tr></thead>
        <tbody>${d.projects.map(p => `<tr><td><button class="link-btn" data-r3p="${p.project_id}">${esc(p.project_name)}</button>
          <span class="muted"> ${esc(p.project_code)}</span></td>
          <td class="num">${plain(p.days)}</td><td class="num">${plain(p.ot_hours)}</td>
          <td class="num">${money(p.cost)}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="muted" style="margin-bottom:16px">全年没有考勤记录</div>'}

      <div class="sect-title">借支明细（从工资里扣）</div>
      <div style="margin-bottom:16px">${fundRows(d.advance_items, '借支')}</div>
      <div class="sect-title">垫款明细（加到工资里）</div>
      <div style="margin-bottom:16px">${fundRows(d.expense_items, '垫款')}</div>

      <div class="sect-title">逐日明细（工人核对用）</div>
      ${d.days_detail.length ? `<div class="tw" style="max-height:420px"><table>
        <thead><tr><th>日期</th><th class="num">出勤</th><th class="num">加班(h)</th>
          <th class="num">日单价</th><th class="num">小时单价</th><th class="num">金额</th><th>所在项目</th></tr></thead>
        <tbody>${d.days_detail.map(x => `<tr>
          <td>${esc(x.date)}</td>
          <td class="num">${plain(x.days)}${x.raw_days > x.days
            ? ` <span class="chip chip-err" title="原始记录 ${plain(x.raw_days)} 天，已按 1 天封顶">原${plain(x.raw_days)}</span>` : ''}</td>
          <td class="num">${plain(x.ot_hours)}${x.raw_ot > x.ot_hours
            ? ` <span class="chip chip-err" title="原始记录 ${plain(x.raw_ot)}h，已按 8h 封顶">原${plain(x.raw_ot)}</span>` : ''}</td>
          <td class="num">${money(x.day_rate)}</td><td class="num">${money(x.hour_rate)}</td>
          <td class="num">${money(x.cost)}</td>
          <td>${esc((x.projects || []).join(' / '))}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="muted">全年没有出勤记录</div>'}
    </div></div>`;

  attachPicker($('#r3Pick', box), S.meta.workers, w2 => { R3.workerId = w2.id; viewPerson(box); });
  box.querySelectorAll('[data-r3p]').forEach(b => b.onclick = () => jumpToProject(+b.dataset.r3p));
  $('#r3Print', box).onclick = () => window.print();
  $('#r3Export', box).onclick = () => {
    const rows = [[`${w.name} ${S.year}年工资结算汇总表`], [],
      ['姓名', w.name, '编号', w.code, '工种', w.job || '', '项目部', w.dept || ''],
      ['电话', w.phone || '', '身份证', w.idcard || '', '银行卡', w.bank_no || '', '开户行', w.bank_name || ''],
      [], ['月份', '出勤天数', '加班小时', '点工金额', '面积工资', '应发合计']];
    d.months.forEach(m => rows.push([m.month + '月', m.days, m.ot_hours, m.cost, m.area_amount, m.payable]));
    rows.push(['合计', d.total_days, d.total_ot, d.day_wage || 0, d.area_amount || 0, d.payable]);
    rows.push([], ['借支明细'], ['日期', '金额', '方式', '经办人', '备注']);
    d.advance_items.forEach(x => rows.push([x.pay_date, x.amount, x.method, x.handler, x.note]));
    rows.push(['借支合计', d.advance], [], ['垫款明细'], ['日期', '金额', '方式', '经办人', '备注']);
    d.expense_items.forEach(x => rows.push([x.pay_date, x.amount, x.method, x.handler, x.note]));
    rows.push(['垫款合计', d.expense], [], ['按面积结算明细'], ['日期', '项目', '内容', '面积(㎡)', '单价', '金额', '备注']);
    (d.area_rows || []).forEach(x => rows.push([x.work_date, x.project_name, x.content || '', x.area, x.unit_price, x.amount, x.note || '']));
    rows.push(['点工应发', d.day_wage || 0, '面积工资', d.area_amount || 0,
      '应发合计', d.payable, '借支', d.advance, '垫款', d.expense, '实发工资', d.actual]);
    rows.push([], ['逐日明细'], ['日期', '出勤', '加班小时', '日单价', '小时单价', '金额', '项目']);
    d.days_detail.forEach(x => rows.push([x.date, x.days, x.ot_hours, x.day_rate,
      x.hour_rate, x.cost, (x.projects || []).join(' / ')]));
    exportCSV(`${S.year}年_${w.name}_工资结算汇总.csv`, rows);
  };
}

/* ============================ 报表 4：年度项目劳务成本 ============================ */
async function viewCost(box) {
  const { S, api, qs, esc, money, plain, exportCSV, localToday, liveSearch } = K();
  const d = await api('/api/report/cost?' + qs({ year: S.year }));
  const maxCost = Math.max(1, ...d.rows.map(r => r.cost));

  box.innerHTML = `
    <div class="print-only"><h2>${S.year} 年年度项目劳务成本汇总表</h2>
      <div class="pm">打印日期：${localToday()}　共 ${d.total.projects} 个项目</div></div>
    <div class="stat-row">
      <div class="stat"><div class="k">有劳务投入的项目</div><div class="v">${d.total.projects}</div></div>
      <div class="stat"><div class="k">参与人数</div><div class="v">${d.total.people}</div></div>
      <div class="stat"><div class="k">全年总用工</div><div class="v">${plain(d.total.days)}</div><div class="s">工（天）</div></div>
      <div class="stat"><div class="k">全年总加班</div><div class="v">${plain(d.total.ot_hours)}</div><div class="s">小时</div></div>
      <div class="stat"><div class="k">全年劳务总成本</div><div class="v" style="color:#1f6feb">¥${money(d.total.cost)}</div></div>
    </div>

    <div class="card"><div class="card-b">
      <div class="filter">
        <div class="fld" style="flex:1"></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r4Export">导出 Excel(CSV)</button></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r4Print">打印</button></div>
      </div>
      <div class="help" style="margin-bottom:12px">
        这张表给工程部经理看：每个项目在劳务这一块的总成本。<br>
        金额 = 该项目下所有人员的「出勤天数 × 日单价 + 加班小时 × 小时单价 + 面积 × 面积单价」。
        同一人同一天跨项目重复的，已按比例分摊，<b>各项目相加 = 个人应发合计</b>，不会重复计钱。
      </div>
      ${d.rows.length ? `<div class="tw"><table>
        <thead><tr><th>编号</th><th>项目名称（点击看明细）</th><th class="num">人数</th>
          <th class="num">出勤天数</th><th class="num">加班小时</th><th class="num">面积(㎡)</th>
          <th class="num">面积工资</th><th class="num">劳务成本</th>
          <th class="num">占总成本</th><th style="width:120px">占比</th></tr></thead>
        <tbody>${d.rows.map(r => `<tr>
          <td>${esc(r.project_code)}</td><td><button class="link-btn" data-r4p="${r.project_id}">${esc(r.project_name)}</button></td>
          <td class="num">${r.people}</td>
          <td class="num">${plain(r.days)}</td><td class="num">${plain(r.ot_hours)}</td>
          <td class="num">${r.area ? plain(r.area) : ''}</td>
          <td class="num">${r.area_amount ? money(r.area_amount) : ''}</td>
          <td class="num"><b>${money(r.cost)}</b></td>
          <td class="num">${(d.total.cost ? (r.cost / d.total.cost * 100).toFixed(1) : '0.0')}%</td>
          <td><div class="bar"><i style="width:${(r.cost / maxCost * 100).toFixed(1)}%"></i></div></td>
        </tr>`).join('')}
        <tr class="total-row"><td colspan="2">合计</td><td class="num">${d.total.people}</td>
          <td class="num">${plain(d.total.days)}</td><td class="num">${plain(d.total.ot_hours)}</td>
          <td class="num">${plain(d.total.area || 0)}</td>
          <td class="num">${money(d.total.area_amount || 0)}</td>
          <td class="num">${money(d.total.cost)}</td><td class="num">100%</td><td></td></tr>
        </tbody></table></div>` : '<div class="empty">这一年还没有考勤数据</div>'}

      ${d.rows.length ? `<div class="sect-title" style="margin-top:22px">各项目 1-12 月成本分布</div>
      <div class="tw"><table><thead><tr><th>项目</th>${Array.from({ length: 12 }, (_, i) =>
        `<th class="num">${i + 1}月</th>`).join('')}<th class="num">合计</th></tr></thead>
        <tbody>${d.rows.map(r => `<tr><td><button class="link-btn" data-r4p="${r.project_id}">${esc(r.project_name)}</button></td>
          ${Array.from({ length: 12 }, (_, i) =>
            `<td class="num">${r.by_month[i + 1].cost ? money(r.by_month[i + 1].cost) : ''}</td>`).join('')}
          <td class="num"><b>${money(r.cost)}</b></td></tr>`).join('')}
        </tbody></table></div>` : ''}
    </div></div>`;

  box.querySelectorAll('[data-r4p]').forEach(b => b.onclick = () => jumpToProject(+b.dataset.r4p));
  $('#r4Print', box).onclick = () => window.print();
  $('#r4Export', box).onclick = () => {
    const rows = [['编号', '项目名称', '人数', '出勤天数', '加班小时', '面积(㎡)', '面积工资', '劳务成本', '占比']];
    d.rows.forEach(r => rows.push([r.project_code, r.project_name, r.people, r.days,
      r.ot_hours, r.area || 0, r.area_amount || 0, r.cost,
      (d.total.cost ? (r.cost / d.total.cost * 100).toFixed(1) : '0.0') + '%']));
    rows.push(['合计', '', d.total.people, d.total.days, d.total.ot_hours,
      d.total.area || 0, d.total.area_amount || 0, d.total.cost, '100%']);
    rows.push([], ['各项目月度成本'], ['项目', ...Array.from({ length: 12 }, (_, i) => (i + 1) + '月'), '合计']);
    d.rows.forEach(r => rows.push([r.project_name,
      ...Array.from({ length: 12 }, (_, i) => r.by_month[i + 1].cost || ''), r.cost]));
    exportCSV(`${S.year}年_项目劳务成本汇总.csv`, rows);
  };
}

/* ============================ 报表 5：年度应发工资 ============================ */
const R5 = { dept: '', projectId: '', kw: '' };

async function viewPayroll(box) {
  const { S, api, qs, esc, money, plain, exportCSV, localToday, liveSearch } = K();
  const d = await api('/api/report/payroll?' + qs({ year: S.year,
    dept: R5.dept || null, project_id: R5.projectId || null }));

  const kw = (R5.kw || '').trim().toLowerCase();
  const wMap = {};
  (S.meta.workers || []).forEach(w => { wMap[w.id] = w; });
  const rows = kw ? d.rows.filter(r => {
    const w = wMap[r.worker_id] || {};
    return (r.worker_name || '').toLowerCase().includes(kw)
      || (r.worker_code || '').toLowerCase().includes(kw)
      || (w.pinyin || '').toLowerCase().includes(kw);
  }) : d.rows;

  const totDays = rows.reduce((s, r) => s + r.days, 0);
  const totOt = rows.reduce((s, r) => s + r.ot_hours, 0);
  const totPayable = rows.reduce((s, r) => s + r.payable, 0);
  const totAdv = rows.reduce((s, r) => s + r.advance, 0);
  const totExp = rows.reduce((s, r) => s + r.expense, 0);
  const totActual = rows.reduce((s, r) => s + r.actual, 0);
  const deptLabel = R5.dept === '__none__' ? '未分组' : (R5.dept || '全部班组');
  const projObj = S.meta.projects.find(p => String(p.id) === String(R5.projectId));
  const projLabel = projObj ? `${projObj.code} · ${projObj.name}` : '全部项目';
  const hasChanged = rows.some(r => r.rate_changed);

  box.innerHTML = `
    <div class="print-only"><h2>${S.year} 年年度应发个人劳务工资表</h2>
      <div class="pm">范围：${esc(deptLabel)} / ${esc(projLabel)}　人数：${rows.length}　打印日期：${localToday()}</div></div>
    <div class="stat-row">
      <div class="stat"><div class="k">结算人数</div><div class="v">${rows.length}</div></div>
      <div class="stat"><div class="k">出勤总天数</div><div class="v">${plain(totDays)}</div></div>
      <div class="stat"><div class="k">应发总额</div><div class="v">¥${money(totPayable)}</div></div>
      <div class="stat"><div class="k">借支总额</div><div class="v" style="color:#c0392b">−¥${money(totAdv)}</div></div>
      <div class="stat"><div class="k">垫款总额</div><div class="v" style="color:#1a7f4b">+¥${money(totExp)}</div></div>
      <div class="stat"><div class="k">实发总额</div><div class="v" style="color:${totActual < 0 ? '#c0392b' : '#1f6feb'}">${yuan(totActual)}</div></div>
    </div>

    <div class="card"><div class="card-b">
      <div class="filter">
        <div class="fld"><label>按项目部 / 班组筛选</label>
          <select id="r5Dept" style="min-width:150px">
            <option value="">全部</option>
            <option value="__none__" ${R5.dept === '__none__' ? 'selected' : ''}>未分组</option>
            ${S.meta.depts.map(x => `<option ${R5.dept === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}
          </select></div>
        <div class="fld"><label>按项目筛选（只算在这个项目干过的人）</label>
          <select id="r5Proj" style="min-width:190px"><option value="">全部</option>
            ${S.meta.projects.map(p => `<option value="${p.id}" ${String(R5.projectId) === String(p.id) ? 'selected' : ''}>${esc(p.code)} · ${esc(p.name)}</option>`).join('')}</select></div>
        <div class="fld"><label>搜索人员</label>
          <input id="r5Kw" value="${esc(R5.kw)}" placeholder="姓名 / 编号 / 拼音" style="width:160px"></div>
        <div class="fld" style="flex:1"></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r5Export">导出 Excel(CSV)</button></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r5Print">打印</button></div>
      </div>
      <div class="help" style="margin-bottom:12px">
        <b>应发 = 出勤工资 + 加班工资 + 面积工资　实发 = 应发 + 垫款 − 借支</b>（点击姓名可跳到个人全年明细核对）。
        导出后可直接发给项目经理 / 包工头核对，签字栏留给他们签字。
        ${hasChanged ? '<br><span style="color:#b25e09">标有「调价」的人员年中调整过单价，出勤工资/加班工资已按各自考勤当天的生效单价分段累计，与应发金额严格一致。</span>' : ''}
        ${S.meta.depts.length ? '' : `<br><span style="color:#c0392b">
          还没有设置班组，暂时只能按项目筛选。到<b>「员工与单价」</b>勾选人员 →
          点<b>「批量设置班组」</b>，就能在这里按包工头单独拉出一组人。</span>`}
      </div>
      ${rows.length ? `<div class="tw"><table>
        <thead><tr><th>编号</th><th>姓名</th><th>工种</th><th>项目部</th><th>电话</th>
          <th class="num">日单价</th><th class="num">小时单价</th>
          <th class="num">出勤天数</th><th class="num">加班小时</th>
          <th class="num">出勤工资</th><th class="num">加班工资</th>
          <th class="num">面积(㎡)</th><th class="num">面积工资</th><th class="num">应发</th>
          <th class="num">借支</th><th class="num">垫款</th><th class="num">实发</th>
          <th>银行卡号</th><th>开户行</th><th style="min-width:80px">签字确认</th></tr></thead>
        <tbody>${rows.map(r => `<tr>
          <td>${esc(r.worker_code)}</td>
          <td><button class="link-btn" data-r5w="${r.worker_id}">${esc(r.worker_name)}</button>
            ${r.rate_changed ? '<span class="badge-miss" title="年中调整过单价，已分段累计">调价</span>' : ''}</td>
          <td>${esc(r.job || '')}</td><td>${esc(r.dept || '')}</td><td>${esc(r.phone || '')}</td>
          <td class="num">${money(r.day_rate)}</td><td class="num">${money(r.hour_rate)}</td>
          <td class="num">${plain(r.days)}</td><td class="num">${plain(r.ot_hours)}</td>
          <td class="num">${money(r.day_wage)}</td><td class="num">${money(r.ot_wage)}</td>
          <td class="num">${r.area ? plain(r.area) : ''}</td>
          <td class="num">${r.area_amount ? money(r.area_amount) : ''}</td>
          <td class="num"><b>${money(r.payable)}</b></td>
          <td class="num" style="color:#c0392b">${r.advance ? money(r.advance) : ''}</td>
          <td class="num" style="color:#1a7f4b">${r.expense ? money(r.expense) : ''}</td>
          <td class="num"><b style="color:#1f6feb">${money(r.actual)}</b></td>
          <td>${esc(r.bank_no || '')}</td><td>${esc(r.bank_name || '')}</td><td></td>
        </tr>`).join('')}
        <tr class="total-row"><td colspan="7">合计 ${rows.length} 人</td>
          <td class="num">${plain(totDays)}</td>
          <td class="num">${plain(totOt)}</td><td></td><td></td>
          <td class="num">${plain(rows.reduce((s, r) => s + r.area, 0))}</td>
          <td class="num">${money(rows.reduce((s, r) => s + r.area_amount, 0))}</td>
          <td class="num">${money(totPayable)}</td>
          <td class="num">${money(totAdv)}</td>
          <td class="num">${money(totExp)}</td>
          <td class="num">${money(totActual)}</td><td colspan="3"></td></tr>
        </tbody></table></div>` : '<div class="empty">没有符合条件的记录</div>'}
    </div></div>`;

  $('#r5Dept', box).onchange = e => { R5.dept = e.target.value; viewPayroll(box); };
  $('#r5Proj', box).onchange = e => { R5.projectId = e.target.value; viewPayroll(box); };
  liveSearch($('#r5Kw', box), () => {
    R5.kw = $('#r5Kw', box).value;
    return viewPayroll(box);
  });
  box.querySelectorAll('[data-r5w]').forEach(b => b.onclick = () => jumpToPerson(+b.dataset.r5w));
  $('#r5Print', box).onclick = () => window.print();
  $('#r5Export', box).onclick = () => {
    const out = [['编号', '姓名', '工种', '项目部', '电话', '日单价', '小时单价',
      '出勤天数', '加班小时', '出勤工资', '加班工资', '面积(㎡)', '面积工资', '应发金额',
      '借支金额', '垫款金额', '实发金额', '银行卡号', '开户行', '签字确认', '备注']];
    rows.forEach(r => out.push([r.worker_code, r.worker_name, r.job, r.dept, r.phone,
      r.day_rate, r.hour_rate, r.days, r.ot_hours, r.day_wage, r.ot_wage,
      r.area, r.area_amount, r.payable, r.advance, r.expense, r.actual,
      r.bank_no, r.bank_name, '', r.note]));
    out.push(['合计', '', '', '', '', '', '', plain(totDays), plain(totOt), '', '',
      plain(rows.reduce((s, r) => s + r.area, 0)), money(rows.reduce((s, r) => s + r.area_amount, 0)),
      money(totPayable), money(totAdv), money(totExp), money(totActual), '', '', '', '']);
    exportCSV(`${S.year}年_年度工资发放表.csv`, out);
  };
}

/* ====================== 报表 6：月度应发工资（每月单独结清，发当月工资用） ====================== */
const R6 = { month: null, dept: '', projectId: '', kw: '' };

async function viewMonthlyPayroll(box) {
  const { S, api, qs, esc, money, plain, exportCSV, localToday, liveSearch } = K();
  if (!R6.month) R6.month = S.meta.default_month || new Date().getMonth() + 1;
  const d = await api('/api/report/monthly_payroll?' + qs({ year: S.year, month: R6.month,
    dept: R6.dept || null, project_id: R6.projectId || null }));

  const kw = (R6.kw || '').trim().toLowerCase();
  const wMap = {};
  (S.meta.workers || []).forEach(w => { wMap[w.id] = w; });
  const rows = kw ? d.rows.filter(r => {
    const w = wMap[r.worker_id] || {};
    return (r.worker_name || '').toLowerCase().includes(kw)
      || (r.worker_code || '').toLowerCase().includes(kw)
      || (w.pinyin || '').toLowerCase().includes(kw);
  }) : d.rows;

  const totDays = rows.reduce((s, r) => s + r.days, 0);
  const totPayable = rows.reduce((s, r) => s + r.payable, 0);
  const totAdv = rows.reduce((s, r) => s + r.advance, 0);
  const totExp = rows.reduce((s, r) => s + r.expense, 0);
  const totActual = rows.reduce((s, r) => s + r.actual, 0);
  const deptLabel = R6.dept === '__none__' ? '未分组' : (R6.dept || '全部班组');
  const projObj = S.meta.projects.find(p => String(p.id) === String(R6.projectId));
  const projLabel = projObj ? `${projObj.code} · ${projObj.name}` : '全部项目';
  const hasChanged = rows.some(r => r.rate_changed);

  const fundTip = items => (items && items.length)
    ? items.map(x => `${x.pay_date}  ${money(x.amount)}${x.method ? '（' + x.method + '）' : ''}`
      + `${x.handler ? ' ' + x.handler : ''}${x.note ? ' ' + x.note : ''}`).join('\n')
    : '';
  const areaTip = items => (items && items.length)
    ? items.map(x => `${x.work_date}  ${x.project_name}${x.content ? ' · ' + x.content : ''}  ${plain(x.area)}㎡ × ${money(x.unit_price)} = ${money(x.amount)}`
      + `${x.note ? ' ' + x.note : ''}`).join('\n')
    : '';

  box.innerHTML = `
    <div class="print-only"><h2>${S.year} 年 ${R6.month} 月月度劳务工资发放表</h2>
      <div class="pm">范围：${esc(deptLabel)} / ${esc(projLabel)}　人数：${rows.length}　打印日期：${localToday()}</div></div>
    <div class="stat-row">
      <div class="stat"><div class="k">${R6.month} 月结算人数</div><div class="v">${rows.length}</div></div>
      <div class="stat"><div class="k">当月出勤总天数</div><div class="v">${plain(totDays)}</div></div>
      <div class="stat"><div class="k">当月应发总额</div><div class="v">¥${money(totPayable)}</div></div>
      <div class="stat"><div class="k">当月借支（扣）</div><div class="v"${totAdv ? ' style="color:#c0392b"' : ''}>${totAdv ? '−¥' + money(totAdv) : '¥0.00'}</div></div>
      <div class="stat"><div class="k">当月垫款（加）</div><div class="v"${totExp ? ' style="color:#1a7f4b"' : ''}>${totExp ? '+¥' + money(totExp) : '¥0.00'}</div></div>
      <div class="stat"><div class="k">当月实发总额</div><div class="v" style="color:${totActual < 0 ? '#c0392b' : '#1f6feb'}">${yuan(totActual)}</div></div>
    </div>

    <div class="card"><div class="card-b">
      <div class="filter">
        <div class="fld"><label>发哪个月的工资</label>
          <div class="month-nav">
            <button class="btn sm" id="r6Prev">‹</button>
            <select id="r6Month">${Array.from({ length: 12 }, (_, i) => {
              const m = i + 1;
              return `<option value="${m}" ${m === R6.month ? 'selected' : ''}>${S.year} 年 ${m} 月</option>`;
            }).join('')}</select>
            <button class="btn sm" id="r6Next">›</button>
          </div>
        </div>
        <div class="fld"><label>按项目部 / 班组筛选</label>
          <select id="r6Dept" style="min-width:130px">
            <option value="">全部</option>
            <option value="__none__" ${R6.dept === '__none__' ? 'selected' : ''}>未分组</option>
            ${S.meta.depts.map(x => `<option ${R6.dept === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}
          </select></div>
        <div class="fld"><label>按项目筛选（只算当月在这个项目干过的人）</label>
          <select id="r6Proj" style="min-width:170px"><option value="">全部</option>
            ${S.meta.projects.map(p => `<option value="${p.id}" ${String(R6.projectId) === String(p.id) ? 'selected' : ''}>${esc(p.code)} · ${esc(p.name)}</option>`).join('')}</select></div>
        <div class="fld"><label>搜索人员</label>
          <input id="r6Kw" value="${esc(R6.kw)}" placeholder="姓名 / 编号 / 拼音" style="width:150px"></div>
        <div class="fld" style="flex:1"></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r6Export">导出 Excel(CSV)</button></div>
        <div class="fld"><label>&nbsp;</label><button class="btn" id="r6Print">打印</button></div>
      </div>
      <div class="help" style="margin-bottom:12px">
        <b>当月实发 = 当月应发 + 当月垫款 − 当月借支</b>（每月单独结清，不跨月累计）。
        应发 = 当月出勤工资 + 当月加班工资 + 当月面积工资；借支、垫款按<b>发生日期</b>归入当月，鼠标停在借支/垫款/面积工资上可看明细。
        只发借支/垫款、当月没出勤的人也会列出来（实发为负数，表示当月应扣回）。
        ${hasChanged ? '<br><span style="color:#b25e09">标有「调价」的人员当月调整过单价，出勤工资/加班工资已按各自考勤当天的生效单价分段累计，与应发金额严格一致；表内单价列为月末执行单价。</span>' : ''}
        ${(!R6.dept && !R6.projectId && !d.rows.some(r => r.advance || r.expense) && d.fund_months.length)
          ? `<br><span style="color:#b25e09">提示：${R6.month} 月没有借支/垫款记录，所以本月只发应发工资。${S.year} 年的借支/垫款只登记在 ${d.fund_months.map(m => m + ' 月').join('、')}，借支/垫款按发生日期归入当月；如果某笔实际发生在 ${R6.month} 月，请到「借支 / 垫款」页把日期改成实际发生日期。</span>`
          : ''}
        <br>点击姓名可跳到个人全年明细核对；月份在左侧「当前年度」切换年份后这里会跟着换年。
      </div>
      ${rows.length ? `<div class="tw"><table>
        <thead><tr><th>编号</th><th>姓名</th><th>工种</th><th>项目部</th><th>电话</th>
          <th class="num">日单价</th><th class="num">小时单价</th>
          <th class="num">出勤天数</th><th class="num">加班小时</th>
          <th class="num">出勤工资</th><th class="num">加班工资</th>
          <th class="num">面积(㎡)</th><th class="num">面积工资</th><th class="num">当月应发</th>
          <th class="num">当月借支</th><th class="num">当月垫款</th><th class="num">当月实发</th>
          <th>银行卡号</th><th>开户行</th><th style="min-width:80px">签字确认</th></tr></thead>
        <tbody>${rows.map(r => `<tr>
          <td>${esc(r.worker_code)}</td>
          <td><button class="link-btn" data-r6w="${r.worker_id}">${esc(r.worker_name)}</button>
            ${r.rate_changed ? '<span class="badge-miss" title="当月调整过单价，已分段累计">调价</span>' : ''}
            ${r.warn ? '<span class="chip chip-err" title="当月有重复考勤或加班超 8 小时，已按封顶计算" style="margin-left:4px">异常</span>' : ''}</td>
          <td>${esc(r.job || '')}</td><td>${esc(r.dept || '')}</td><td>${esc(r.phone || '')}</td>
          <td class="num">${money(r.day_rate)}</td><td class="num">${money(r.hour_rate)}</td>
          <td class="num">${plain(r.days)}</td><td class="num">${plain(r.ot_hours)}</td>
          <td class="num">${money(r.day_wage)}</td><td class="num">${money(r.ot_wage)}</td>
          <td class="num">${r.area ? plain(r.area) : ''}</td>
          <td class="num" ${r.area_amount ? `title="${esc(areaTip(r.area_items))}"` : ''}>${r.area_amount ? money(r.area_amount) : ''}</td>
          <td class="num"><b>${money(r.payable)}</b></td>
          <td class="num" style="color:#c0392b" ${r.advance ? `title="${esc(fundTip(r.advance_items))}"` : ''}>${r.advance ? money(r.advance) : ''}</td>
          <td class="num" style="color:#1a7f4b" ${r.expense ? `title="${esc(fundTip(r.expense_items))}"` : ''}>${r.expense ? money(r.expense) : ''}</td>
          <td class="num"><b style="color:#1f6feb">${money(r.actual)}</b></td>
          <td>${esc(r.bank_no || '')}</td><td>${esc(r.bank_name || '')}</td><td></td>
        </tr>`).join('')}
        <tr class="total-row"><td colspan="7">合计 ${rows.length} 人</td>
          <td class="num">${plain(totDays)}</td>
          <td class="num">${plain(rows.reduce((s, r) => s + r.ot_hours, 0))}</td><td></td><td></td>
          <td class="num">${plain(rows.reduce((s, r) => s + r.area, 0))}</td>
          <td class="num">${money(rows.reduce((s, r) => s + r.area_amount, 0))}</td>
          <td class="num">${money(totPayable)}</td>
          <td class="num">${money(totAdv)}</td>
          <td class="num">${money(totExp)}</td>
          <td class="num">${money(totActual)}</td><td colspan="3"></td></tr>
        </tbody></table></div>` : `<div class="empty">${S.year} 年 ${R6.month} 月没有考勤、面积结算、借支或垫款记录</div>`}
    </div></div>`;

  $('#r6Month', box).onchange = e => { R6.month = +e.target.value; viewMonthlyPayroll(box); };
  $('#r6Prev', box).onclick = () => { if (R6.month > 1) { R6.month--; viewMonthlyPayroll(box); } };
  $('#r6Next', box).onclick = () => { if (R6.month < 12) { R6.month++; viewMonthlyPayroll(box); } };
  $('#r6Dept', box).onchange = e => { R6.dept = e.target.value; viewMonthlyPayroll(box); };
  $('#r6Proj', box).onchange = e => { R6.projectId = e.target.value; viewMonthlyPayroll(box); };
  liveSearch($('#r6Kw', box), () => {
    R6.kw = $('#r6Kw', box).value;
    return viewMonthlyPayroll(box);
  });
  box.querySelectorAll('[data-r6w]').forEach(b => b.onclick = () => jumpToPerson(+b.dataset.r6w));
  $('#r6Print', box).onclick = () => window.print();
  $('#r6Export', box).onclick = () => {
    const out = [[`${S.year}年${R6.month}月月度劳务工资发放表（范围：${deptLabel} / ${projLabel}）`], [],
      ['编号', '姓名', '工种', '项目部', '电话', '日单价', '小时单价',
        '出勤天数', '加班小时', '出勤工资', '加班工资', '面积(㎡)', '面积工资', '当月应发',
        '当月借支', '当月垫款', '当月实发', '银行卡号', '开户行', '签字确认', '备注']];
    rows.forEach(r => out.push([r.worker_code, r.worker_name, r.job, r.dept, r.phone,
      r.day_rate, r.hour_rate, r.days, r.ot_hours, r.day_wage, r.ot_wage,
      r.area, r.area_amount, r.payable, r.advance, r.expense, r.actual,
      r.bank_no, r.bank_name, '', r.note]));
    out.push(['合计', '', '', '', '', '', '', plain(totDays),
      plain(rows.reduce((s, r) => s + r.ot_hours, 0)), '', '',
      plain(rows.reduce((s, r) => s + r.area, 0)), money(rows.reduce((s, r) => s + r.area_amount, 0)),
      money(totPayable), money(totAdv), money(totExp), money(totActual), '', '', '', '']);
    exportCSV(`${S.year}年${R6.month}月_月度工资发放表.csv`, out);
  };
}

window.KQReports = { viewMonth, viewProject, viewPerson, viewCost, viewPayroll, viewMonthlyPayroll };

})();
