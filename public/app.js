'use strict'

const VIEW_TITLES = {
  overview: ['总览看板', '掌握每一笔收支，预算心中有数'],
  add: ['快速记账', '支出、进项、退货抵扣统一记录，实时入库'],
  records: ['收支明细', '按月份、类型和分类检索全部账目'],
  budget: ['预算管理', '设定月度与分类预算，及时掌握超支风险'],
  categories: ['分类管理', '分别管理支出与进项分类'],
  sync: ['数据与同步', '多设备共享同一账本，支持备份与导入导出']
}

const TYPE_LABEL = { expense: '支出', income: '进项', refund: '退款' }

const state = {
  view: 'overview',
  month: new Date().toISOString().slice(0, 7),
  entryType: 'expense',
  expenses: [],
  categories: [],
  settings: {},
  summary: null,
  trend: [],
  selectedCategories: { expense: '餐饮', income: '工资', refund: '购物' },
  filters: { q: '', category: '', type: '' },
  apiBase: localStorage.getItem('expense_api_base') || '',
  pin: localStorage.getItem('expense_pin') || '',
  lastSync: null
}

const $ = id => document.getElementById(id)
const fmt = n => `¥${Number(n || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const today = () => new Date().toLocaleDateString('sv-SE')
const pctText = v => v === null || v === undefined ? '—' : `${v > 0 ? '↑' : v < 0 ? '↓' : ''}${Math.abs(v).toFixed(1)}%`

let toastTimer
function toast(msg, isErr) {
  const el = $('toast')
  el.textContent = msg
  el.className = 'toast show' + (isErr ? ' err' : '')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { el.className = 'toast' }, 2800)
}

function setOnline(ok, label) {
  $('dot').classList.toggle('off', !ok)
  $('sync-label').textContent = label
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) }
  if (state.pin) headers['X-PIN'] = state.pin
  let res
  try {
    res = await fetch(state.apiBase + path, { ...options, headers })
  } catch (err) {
    setOnline(false, '无法连接服务')
    throw new Error('无法连接开支服务，请检查服务是否启动或服务器地址是否正确')
  }
  let data
  try { data = await res.json() } catch (_) { throw new Error('服务返回格式异常') }
  if (!res.ok || data.ok === false) throw new Error(data.error || `请求失败（${res.status}）`)
  setOnline(true, state.apiBase ? '已同步远程服务' : '已连接本地服务')
  return data
}

function catInfo(name, kind = 'expense') {
  return state.categories.find(c => c.name === name && (!kind || c.kind === kind)) ||
    state.categories.find(c => c.name === name) || { name, icon: '📌', color: '#64748b', budget: 0 }
}

function switchView(view) {
  state.view = view
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view))
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${view}`))
  $('view-title').textContent = VIEW_TITLES[view][0]
  $('view-desc').textContent = VIEW_TITLES[view][1]
  if (view === 'budget') $('monthly-budget').value = state.settings.monthlyBudget || 0
  if (view === 'sync') {
    $('server-url').value = state.apiBase
    $('sync-detail').textContent = `上次同步：${state.lastSync ? new Date(state.lastSync).toLocaleString('zh-CN') : '—'}`
  }
}

async function loadAll() {
  const [s, sum, trend] = await Promise.all([
    api('/api/state'),
    api(`/api/summary?month=${state.month}`),
    api(`/api/trend?months=6&end=${state.month}`)
  ])
  state.expenses = s.expenses
  state.categories = s.categories
  state.settings = s.settings
  state.summary = sum.summary
  state.trend = trend.items
  state.lastSync = s.serverTime
  renderAll()
}

function renderAll() {
  renderOverview()
  renderFormCategories()
  renderRefundOptions()
  renderRecords()
  renderBudget()
  renderCategories()
  $('demo-banner').classList.toggle('hidden', !state.expenses.some(e => e.demo))
}

function renderOverview() {
  const s = state.summary
  if (!s) return
  $('kpi-total').textContent = fmt(s.total)
  $('kpi-count').textContent = `${s.expenseCount} 笔支出` + (s.refundCount ? ` · ${s.refundCount} 笔退款抵扣 ${fmt(s.refund)}` : '')
  $('kpi-income').textContent = fmt(s.income)
  const incomePct = s.incomeMomChange === null ? '—' : `环比 ${pctText(s.incomeMomChange)}`
  $('kpi-income-sub').textContent = `${s.incomeCount} 笔进项 · ${incomePct}`
  const bal = $('kpi-balance')
  bal.textContent = fmt(s.balance)
  bal.className = 'kpi-value ' + (s.balance < 0 ? 'pos' : s.balance > 0 ? 'neg' : '')
  $('kpi-savings').textContent = s.savingsRate === null ? '本月暂无进项' : `储蓄率 ${s.savingsRate.toFixed(1)}%`
  $('kpi-remain').textContent = fmt(s.budgetRemaining)
  $('kpi-remain').className = 'kpi-value ' + (s.budgetRemaining < 0 ? 'pos' : '')
  $('kpi-budget').textContent = `月度预算 ${fmt(s.budget)}`

  $('compare-month-label').textContent = `${s.month} 月 vs ${shiftMonthStr(s.month, -1)} 月`
  const momPct = s.momChange === null ? '—' : pctText(s.momChange)
  $('compare-grid').innerHTML = [
    compareBox('净支出', s.total, s.prevMonthTotal, momPct, s.total > s.prevMonthTotal, '#6366f1'),
    compareBox('进项', s.income, s.prevMonthIncome, s.incomeMomChange === null ? '—' : pctText(s.incomeMomChange), s.income > s.prevMonthIncome, '#059669'),
    compareBox('结余', s.balance, s.prevMonthBalance, '本月 = 进项 − 净支出', s.balance < s.prevMonthBalance, '#0ea5e9')
  ].join('')

  const pct = Math.min(100, s.budgetUsage)
  const bar = $('budget-bar')
  bar.style.width = `${pct}%`
  bar.className = 'progress-fill' + (s.budgetUsage > 100 ? ' over' : s.budgetUsage > 80 ? ' warn' : '')
  $('budget-pct-text').textContent = `${s.budgetUsage.toFixed(1)}%`
  $('budget-used').textContent = `已用 ${fmt(s.total)}`
  $('budget-left').textContent = s.budgetRemaining < 0 ? `超支 ${fmt(-s.budgetRemaining)}` : `剩余 ${fmt(s.budgetRemaining)}`

  $('cat-month-label').textContent = `${s.month} 月`
  renderDonut(s.byCategory, s.total)
  renderDaily(s.daily, s.month)
  renderTrend(state.trend)

  const recent = state.expenses.slice(0, 6)
  $('recent-list').innerHTML = recent.length ? recent.map(e => {
    const c = catInfo(e.category, e.type === 'income' ? 'income' : 'expense')
    const signed = e.type === 'expense' ? `-${fmt(e.amount)}` : `+${fmt(e.amount)}`
    const cls = e.type === 'expense' ? 'amount-expense' : e.type === 'income' ? 'amount-income' : 'amount-refund'
    const offset = state.summary.offsets[e.id]
    const tag = offset ? `<span class="offset-tag">已抵扣 ${fmt(offset)}</span>` : ''
    return `<div class="recent-row">
      <div class="cat-badge" style="background:${c.color}1a">${esc(c.icon)}</div>
      <div class="recent-info">
        <div class="recent-title"><span class="type-badge ${e.type || 'expense'}">${TYPE_LABEL[e.type || 'expense']}</span> ${esc(e.category)}${e.note ? ' · ' + esc(e.note) : ''}${tag}</div>
        <div class="recent-meta">${esc(e.date)} · ${esc(e.payment || '未标注')}</div>
      </div>
      <div class="recent-amount ${cls}">${signed}</div>
    </div>`
  }).join('') : '<div class="empty">本月还没有记录，点击右上角「记一笔」开始吧</div>'
}

function compareBox(title, cur, prev, delta, worse, color) {
  const max = Math.max(cur, prev, 1)
  const curW = Math.round(cur / max * 100)
  const prevW = Math.round(prev / max * 100)
  return `<div class="compare-box">
    <div class="compare-title"><span>${title}</span><span class="${worse ? 'pos' : 'neg'}" style="font-weight:600">${esc(delta)}</span></div>
    <div class="compare-cur">${fmt(cur)}</div>
    <div class="compare-prev">上月 ${fmt(prev)}</div>
    <div class="compare-bars">
      <div class="mini-bar-row"><span>本月</span><div class="mini-bar"><span class="cur" style="width:${curW}%;background:${color}"></span></div></div>
      <div class="mini-bar-row"><span>上月</span><div class="mini-bar"><span class="prev" style="width:${prevW}%"></span></div></div>
    </div>
  </div>`
}

function shiftMonthStr(month, delta) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function renderDonut(byCategory, total) {
  const el = $('donut-chart')
  if (!byCategory.length || !total) {
    el.innerHTML = '<div class="empty">暂无分类数据</div>'
    return
  }
  const top = byCategory.slice(0, 6)
  const rest = byCategory.slice(6)
  const slices = rest.length ? [...top, { name: '其他分类', amount: rest.reduce((s, x) => s + x.amount, 0), color: '#94a3b8', icon: '📦' }] : top
  const r = 68, c = 2 * Math.PI * r
  let offset = 0
  const circles = slices.map(sl => {
    const len = (sl.amount / total) * c
    const out = `<circle cx="90" cy="90" r="${r}" fill="none" stroke="${sl.color}" stroke-width="24"
      stroke-dasharray="${len} ${c - len}" stroke-dashoffset="${-offset}" transform="rotate(-90 90 90)"><title>${esc(sl.name)} ${fmt(sl.amount)} (${(sl.amount / total * 100).toFixed(1)}%)</title></circle>`
    offset += len
    return out
  }).join('')
  const legend = slices.map(sl => `<div class="legend-item">
    <span class="legend-dot" style="background:${sl.color}"></span>
    <span class="legend-name">${esc(sl.name)}</span>
    <span class="legend-val">${fmt(sl.amount)}</span>
  </div>`).join('')
  el.innerHTML = `<svg width="180" height="180" viewBox="0 0 180 180">
    <circle cx="90" cy="90" r="${r}" fill="none" stroke="#eef0f6" stroke-width="24"/>
    ${circles}
    <text x="90" y="84" text-anchor="middle" font-size="11" fill="#929bad">本月净支出</text>
    <text x="90" y="106" text-anchor="middle" font-size="16" font-weight="700" fill="#1e2433">${fmt(total)}</text>
  </svg><div class="donut-legend">${legend}</div>`
}

function renderDaily(daily, month) {
  const el = $('daily-chart')
  const max = Math.max(1, ...daily.map(d => d.amount))
  const isCur = month === new Date().toISOString().slice(0, 7)
  const shown = isCur ? daily.slice(0, Math.max(1, new Date().getDate())) : daily
  const w = 620, h = 200, padL = 42, padB = 26, padT = 12
  const innerW = w - padL - 12, innerH = h - padB - padT
  const slot = innerW / shown.length
  const bw = Math.max(4, Math.min(18, slot * 0.65))
  const grid = [0, .5, 1].map(f => {
    const y = padT + innerH * (1 - f)
    return `<line x1="${padL}" y1="${y}" x2="${w - 8}" y2="${y}" stroke="#eef0f6"/>
      <text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="#929bad">${Math.round(max * f)}</text>`
  }).join('')
  const bars = shown.map((d, i) => {
    const bh = d.amount ? Math.max(3, (d.amount / max) * innerH) : 0
    const x = padL + i * slot + (slot - bw) / 2
    const y = padT + innerH - bh
    const label = (d.day === 1 || d.day % 5 === 0 || d.day === shown.length)
      ? `<text x="${padL + i * slot + slot / 2}" y="${h - 7}" text-anchor="middle" font-size="10" fill="#929bad">${d.day}</text>` : ''
    return bh ? `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="3" fill="#6366f1" opacity=".88"><title>${d.date} ${fmt(d.amount)}</title></rect>${label}` : label
  }).join('')
  el.innerHTML = `<svg width="100%" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet">${grid}${bars}</svg>`
}

function renderTrend(items) {
  const el = $('trend-chart')
  if (!items || !items.length) return
  const max = Math.max(1, ...items.map(x => Math.max(x.total, x.income || 0)))
  const w = 900, h = 210, padL = 48, padB = 32, padT = 22
  const innerW = w - padL - 20, innerH = h - padB - padT
  const slot = innerW / items.length
  const bw = Math.min(26, slot * 0.28)
  let html = ''
  ;[0, .5, 1].forEach(f => {
    const y = padT + innerH * (1 - f)
    html += `<line x1="${padL}" y1="${y}" x2="${w - 12}" y2="${y}" stroke="#eef0f6"/>
      <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="10" fill="#929bad">${Math.round(max * f)}</text>`
  })
  items.forEach((it, i) => {
    const base = padL + i * slot + (slot - bw * 2 - 4) / 2
    const hExp = it.total ? Math.max(3, it.total / max * innerH) : 0
    const hInc = (it.income || 0) ? Math.max(3, it.income / max * innerH) : 0
    const yExp = padT + innerH - hExp
    const yInc = padT + innerH - hInc
    if (hExp) html += `<rect x="${base}" y="${yExp}" width="${bw}" height="${hExp}" rx="4" fill="#6366f1"><title>${it.month} 净支出 ${fmt(it.total)}</title></rect>`
    if (hInc) html += `<rect x="${base + bw + 4}" y="${yInc}" width="${bw}" height="${hInc}" rx="4" fill="#10b981"><title>${it.month} 进项 ${fmt(it.income)}</title></rect>`
    const label = `${it.month.slice(5)}月`
    html += `<text x="${padL + i * slot + slot / 2}" y="${h - 15}" text-anchor="middle" font-size="11" fill="#929bad">${label}</text>`
    html += `<text x="${padL + i * slot + slot / 2}" y="${h - 2}" text-anchor="middle" font-size="10" fill="${it.balance >= 0 ? '#059669' : '#e11d48'}">结余 ${fmt(it.balance)}</text>`
  })
  el.innerHTML = `<svg width="100%" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet">${html}</svg>`
}

function renderFormCategories() {
  const kind = state.entryType === 'income' ? 'income' : 'expense'
  const list = state.categories.filter(c => c.kind === kind)
  const key = state.entryType
  if (!list.some(c => c.name === state.selectedCategories[key])) {
    state.selectedCategories[key] = list.length ? list[0].name : ''
  }
  $('f-categories').innerHTML = list.map(c => `<button type="button" class="cat-chip ${c.name === state.selectedCategories[key] ? 'active' : ''}" data-cat="${esc(c.name)}">
    <span>${esc(c.icon)}</span><span>${esc(c.name)}</span></button>`).join('')
  $('f-categories').querySelectorAll('.cat-chip').forEach(b => b.addEventListener('click', () => {
    state.selectedCategories[key] = b.dataset.cat
    $('f-categories').querySelectorAll('.cat-chip').forEach(x => x.classList.toggle('active', x === b))
  }))
  $('f-cat-label').textContent = state.entryType === 'income' ? '选择进项分类' : state.entryType === 'refund' ? '退款所属分类' : '选择支出分类'
  $('f-refund-wrap').hidden = state.entryType !== 'refund'
  $('f-payment-group').hidden = state.entryType === 'income'
  $('submit-expense').textContent = state.entryType === 'income' ? '保存进项' : state.entryType === 'refund' ? '确认退款抵扣' : '保存支出'

  const expenseOpts = state.categories.filter(c => c.kind === 'expense').map(c => `<option value="${esc(c.name)}">${esc(c.icon)} ${esc(c.name)}</option>`).join('')
  const incomeOpts = state.categories.filter(c => c.kind === 'income').map(c => `<option value="${esc(c.name)}">${esc(c.icon)} ${esc(c.name)}</option>`).join('')
  $('cat-filter').innerHTML = `<option value="">全部分类</option><optgroup label="支出分类">${expenseOpts}</optgroup><optgroup label="进项分类">${incomeOpts}</optgroup>`
  $('cat-filter').value = state.filters.category
  $('e-category').innerHTML = `<optgroup label="支出分类">${expenseOpts}</optgroup><optgroup label="进项分类">${incomeOpts}</optgroup>`
}

function renderRefundOptions() {
  const expenses = state.expenses.filter(e => (e.type || 'expense') === 'expense').slice(0, 80)
  const offsets = state.summary ? state.summary.offsets : {}
  $('f-refund-of').innerHTML = '<option value="">不关联（仅记退款）</option>' + expenses.map(e => {
    const remain = Math.max(0, Math.round((e.amount - (offsets[e.id] || 0)) * 100) / 100)
    return `<option value="${esc(e.id)}" data-amount="${remain}" data-cat="${esc(e.category)}">${esc(e.date)} · ${esc(e.category)}${e.note ? ' · ' + esc(e.note) : ''} · ${fmt(e.amount)}${remain < e.amount ? ` (未抵扣 ${fmt(remain)})` : ''}</option>`
  }).join('')
}

function renderRecords() {
  const q = state.filters.q.toLowerCase()
  const list = state.expenses.filter(e => e.date.startsWith(state.month)
    && (!state.filters.type || (e.type || 'expense') === state.filters.type)
    && (!state.filters.category || e.category === state.filters.category)
    && (!q || (e.note || '').toLowerCase().includes(q) || e.category.toLowerCase().includes(q) || (e.payment || '').toLowerCase().includes(q)))
  const expenseSum = list.filter(e => (e.type || 'expense') === 'expense').reduce((s, e) => s + e.amount, 0)
  const incomeSum = list.filter(e => e.type === 'income').reduce((s, e) => s + e.amount, 0)
  const refundSum = list.filter(e => e.type === 'refund').reduce((s, e) => s + e.amount, 0)
  $('records-summary').textContent = `共 ${list.length} 笔 · 支出 ${fmt(expenseSum)} · 进项 ${fmt(incomeSum)} · 退款 ${fmt(refundSum)}`
  $('records-empty').classList.toggle('hidden', list.length > 0)
  const offsets = state.summary ? state.summary.offsets : {}
  $('records-body').innerHTML = list.map(e => {
    const type = e.type || 'expense'
    const c = catInfo(e.category, type === 'income' ? 'income' : 'expense')
    const signed = type === 'expense' ? `-${fmt(e.amount)}` : `+${fmt(e.amount)}`
    const cls = type === 'expense' ? 'amount-expense' : type === 'income' ? 'amount-income' : 'amount-refund'
    const offset = offsets[e.id]
    const offsetTag = offset ? `<span class="offset-tag">已抵扣 ${fmt(offset)}</span>` : ''
    const refundBtn = type === 'expense' && (e.amount - (offset || 0)) > 0.001
      ? `<button class="link-btn" data-refund="${esc(e.id)}">退货抵扣</button>` : ''
    return `<tr>
      <td>${esc(e.date)}</td>
      <td><span class="type-badge ${type}">${TYPE_LABEL[type]}</span></td>
      <td><span class="table-cat"><span class="cat-badge" style="width:26px;height:26px;font-size:14px;background:${c.color}1a">${esc(c.icon)}</span>${esc(e.category)}</span></td>
      <td>${esc(e.note || '—')}${e.demo ? ' <span class="muted">[示例]</span>' : ''}${offsetTag}</td>
      <td>${esc(e.payment || '—')}</td>
      <td class="right ${cls}">${signed}</td>
      <td class="right"><div class="table-actions">
        ${refundBtn}
        <button class="link-btn" data-edit="${esc(e.id)}">编辑</button>
        <button class="link-btn del" data-del="${esc(e.id)}">删除</button>
      </div></td>
    </tr>`
  }).join('')
  $('records-body').querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => openEdit(b.dataset.edit)))
  $('records-body').querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => removeExpense(b.dataset.del)))
  $('records-body').querySelectorAll('[data-refund]').forEach(b => b.addEventListener('click', () => openRefund(b.dataset.refund)))
}

function renderBudget() {
  const s = state.summary
  $('budget-month-label').textContent = `${state.month} 月（净支出）`
  const cats = state.categories.filter(c => c.kind === 'expense' && c.budget > 0)
  const byCat = new Map((s ? s.byCategory : []).map(x => [x.name, x.amount]))
  $('category-budget-list').innerHTML = cats.length ? cats.map(c => {
    const used = byCat.get(c.name) || 0
    const pct = Math.round(used / c.budget * 100)
    return `<div class="budget-item">
      <div class="budget-item-head">
        <strong>${esc(c.icon)} ${esc(c.name)}</strong>
        <span class="muted">${fmt(used)} / ${fmt(c.budget)} · ${pct}%</span>
      </div>
      <div class="progress"><div class="progress-fill ${pct > 100 ? 'over' : pct > 80 ? 'warn' : ''}" style="width:${Math.min(100, pct)}%"></div></div>
    </div>`
  }).join('') : '<div class="empty">尚未设置分类预算，可在「分类管理」中为支出分类添加预算</div>'
}

function renderCategories() {
  const used = new Map()
  state.expenses.forEach(e => used.set(e.category, (used.get(e.category) || 0) + 1))
  const renderGroup = (kind, elId) => {
    const list = state.categories.filter(c => (c.kind || 'expense') === kind)
    $(elId).innerHTML = list.map(c => `<div class="category-card">
      <div class="cat-badge" style="background:${c.color}1a">${esc(c.icon)}</div>
      <div class="category-meta">
        <div class="category-name">${esc(c.name)}</div>
        <div class="category-sub">${used.get(c.name) || 0} 笔${kind === 'expense' ? ` · 预算 ${c.budget ? fmt(c.budget) : '未设'}` : ''}</div>
      </div>
      <button class="link-btn del" data-del-cat="${esc(c.id)}" title="删除分类">✕</button>
    </div>`).join('')
    $(elId).querySelectorAll('[data-del-cat]').forEach(b => b.addEventListener('click', () => removeCategory(b.dataset.delCat)))
  }
  renderGroup('expense', 'category-list')
  renderGroup('income', 'income-category-list')
}

function openEdit(id) {
  const e = state.expenses.find(x => x.id === id)
  if (!e) return
  const type = e.type || 'expense'
  $('e-category').innerHTML = state.categories.filter(c => (c.kind || 'expense') === (type === 'income' ? 'income' : 'expense'))
    .map(c => `<option value="${esc(c.name)}">${esc(c.icon)} ${esc(c.name)}</option>`).join('')
  $('e-id').value = e.id
  $('e-amount').value = e.amount
  $('e-date').value = e.date
  $('e-category').value = e.category
  $('e-payment').value = e.payment || '微信'
  $('e-note').value = e.note || ''
  $('edit-modal').classList.remove('hidden')
}

function closeEdit() { $('edit-modal').classList.add('hidden') }

function openRefund(id) {
  const e = state.expenses.find(x => x.id === id)
  if (!e) return
  const offset = state.summary ? (state.summary.offsets[id] || 0) : 0
  const remain = Math.max(0, Math.round((e.amount - offset) * 100) / 100)
  $('r-of').value = e.id
  $('r-category').value = e.category
  $('r-amount').value = remain
  $('r-date').value = today()
  $('r-note').value = `退货退款：${e.note || e.category}`
  $('r-original').innerHTML = `原支出：<strong>${esc(e.date)} · ${esc(e.category)} · ${fmt(e.amount)}</strong>` +
    (offset ? `，已抵扣 ${fmt(offset)}，剩余可抵扣 <strong>${fmt(remain)}</strong>` : '')
  $('refund-modal').classList.remove('hidden')
}

function closeRefund() { $('refund-modal').classList.add('hidden') }

async function removeExpense(id) {
  if (!confirm('确定删除这条记录吗？关联退款不会自动删除，请按需检查。')) return
  try {
    await api(`/api/expenses/${encodeURIComponent(id)}`, { method: 'DELETE' })
    toast('已删除')
    await loadAll()
  } catch (err) { toast(err.message, true) }
}

async function removeCategory(id) {
  if (!confirm('确定删除该分类吗？')) return
  try {
    await api(`/api/categories/${encodeURIComponent(id)}`, { method: 'DELETE' })
    toast('分类已删除')
    await loadAll()
  } catch (err) { toast(err.message, true) }
}

function shiftMonth(delta) {
  const [y, m] = state.month.split('-').map(Number)
  const d = new Date(y, m - 1 + delta, 1)
  state.month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  $('month-input').value = state.month
  loadAll().catch(err => toast(err.message, true))
}

function bindEvents() {
  document.querySelectorAll('.nav-item').forEach(b => b.addEventListener('click', () => switchView(b.dataset.view)))
  $('quick-add-btn').addEventListener('click', () => switchView('add'))
  $('view-all-btn').addEventListener('click', () => switchView('records'))
  $('prev-month').addEventListener('click', () => shiftMonth(-1))
  $('next-month').addEventListener('click', () => shiftMonth(1))
  $('month-input').addEventListener('change', e => {
    if (!e.target.value) return
    state.month = e.target.value
    loadAll().catch(err => toast(err.message, true))
  })
  $('month-input').value = state.month

  document.querySelectorAll('.type-tab').forEach(b => b.addEventListener('click', () => {
    state.entryType = b.dataset.type
    document.querySelectorAll('.type-tab').forEach(x => x.classList.toggle('active', x === b))
    renderFormCategories()
  }))

  document.querySelectorAll('.quick-amounts button').forEach(b => b.addEventListener('click', () => {
    $('f-amount').value = Number($('f-amount').value || 0) + Number(b.dataset.amt)
  }))
  $('f-date').value = today()
  $('f-refund-of').addEventListener('change', e => {
    const opt = e.target.selectedOptions[0]
    if (!opt || !opt.dataset.amount) return
    $('f-amount').value = opt.dataset.amount
    state.selectedCategories.refund = opt.dataset.cat
    renderFormCategories()
  })

  $('expense-form').addEventListener('submit', async e => {
    e.preventDefault()
    const type = state.entryType
    const payload = {
      type,
      amount: Number($('f-amount').value),
      category: state.selectedCategories[type],
      date: $('f-date').value,
      payment: $('f-payment').value,
      note: $('f-note').value,
      refundOf: type === 'refund' ? ($('f-refund-of').value || null) : null
    }
    try {
      await api('/api/expenses', { method: 'POST', body: JSON.stringify(payload) })
      $('f-amount').value = ''
      $('f-note').value = ''
      $('f-refund-of').value = ''
      toast(type === 'income' ? '进项已保存' : type === 'refund' ? '退款已抵扣原支出' : '支出已保存')
      await loadAll()
      switchView('records')
    } catch (err) { toast(err.message, true) }
  })

  $('q-input').addEventListener('input', e => { state.filters.q = e.target.value; renderRecords() })
  $('cat-filter').addEventListener('change', e => { state.filters.category = e.target.value; renderRecords() })
  $('type-filter').addEventListener('change', e => { state.filters.type = e.target.value; renderRecords() })
  $('reset-filter').addEventListener('click', () => {
    state.filters = { q: '', category: '', type: '' }
    $('q-input').value = ''
    $('cat-filter').value = ''
    $('type-filter').value = ''
    renderRecords()
  })

  $('close-modal').addEventListener('click', closeEdit)
  $('cancel-modal').addEventListener('click', closeEdit)
  $('edit-modal').addEventListener('click', e => { if (e.target === $('edit-modal')) closeEdit() })
  $('edit-form').addEventListener('submit', async e => {
    e.preventDefault()
    const id = $('e-id').value
    try {
      await api(`/api/expenses/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          amount: Number($('e-amount').value),
          date: $('e-date').value,
          category: $('e-category').value,
          payment: $('e-payment').value,
          note: $('e-note').value
        })
      })
      closeEdit()
      toast('修改已保存')
      await loadAll()
    } catch (err) { toast(err.message, true) }
  })

  $('close-refund').addEventListener('click', closeRefund)
  $('cancel-refund').addEventListener('click', closeRefund)
  $('refund-modal').addEventListener('click', e => { if (e.target === $('refund-modal')) closeRefund() })
  $('refund-form').addEventListener('submit', async e => {
    e.preventDefault()
    try {
      await api('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({
          type: 'refund',
          amount: Number($('r-amount').value),
          date: $('r-date').value,
          category: $('r-category').value,
          payment: $('r-payment').value,
          note: $('r-note').value,
          refundOf: $('r-of').value
        })
      })
      closeRefund()
      toast('退款已抵扣原支出')
      await loadAll()
    } catch (err) { toast(err.message, true) }
  })

  $('save-budget').addEventListener('click', async () => {
    try {
      await api('/api/settings', { method: 'PUT', body: JSON.stringify({ monthlyBudget: Number($('monthly-budget').value) }) })
      toast('月度预算已更新')
      await loadAll()
    } catch (err) { toast(err.message, true) }
  })

  $('add-category').addEventListener('click', async () => {
    const name = $('new-cat-name').value.trim()
    const kind = $('new-cat-kind').value
    if (!name) return toast('请输入分类名称', true)
    try {
      await api('/api/categories', {
        method: 'POST',
        body: JSON.stringify({
          name,
          kind,
          icon: $('new-cat-icon').value.trim() || (kind === 'income' ? '💰' : '📌'),
          color: $('new-cat-color').value,
          budget: kind === 'income' ? 0 : (Number($('new-cat-budget').value) || 0)
        })
      })
      $('new-cat-name').value = ''
      $('new-cat-budget').value = ''
      toast('分类已添加')
      await loadAll()
    } catch (err) { toast(err.message, true) }
  })

  $('save-server-url').addEventListener('click', () => {
    const url = $('server-url').value.trim().replace(/\/+$/, '')
    state.apiBase = url
    localStorage.setItem('expense_api_base', url)
    toast(url ? `已切换到 ${url}` : '已恢复同源服务')
    loadAll().catch(err => toast(err.message, true))
  })
  $('reset-server-url').addEventListener('click', () => {
    state.apiBase = ''
    $('server-url').value = ''
    localStorage.removeItem('expense_api_base')
    toast('已恢复同源服务')
    loadAll().catch(err => toast(err.message, true))
  })
  $('sync-now').addEventListener('click', async () => {
    try {
      await api('/api/sync', { method: 'POST', body: JSON.stringify({}) })
      await loadAll()
      $('sync-detail').textContent = `上次同步：${new Date().toLocaleString('zh-CN')}`
      toast('同步完成')
    } catch (err) { toast(err.message, true) }
  })

  $('export-xlsx').addEventListener('click', () => {
    toast('正在生成 Excel 明细（含月度与分类汇总）…')
    window.location.href = state.apiBase + '/api/export/xlsx'
  })
  $('export-xlsx-filtered').addEventListener('click', () => {
    const params = new URLSearchParams({ month: state.month })
    if (state.filters.type) params.set('type', state.filters.type)
    if (state.filters.category) params.set('category', state.filters.category)
    if (state.filters.q.trim()) params.set('q', state.filters.q.trim())
    toast('正在导出当前筛选的表格明细…')
    window.location.href = state.apiBase + '/api/export/xlsx?' + params.toString()
  })
  $('export-csv').addEventListener('click', () => { window.location.href = state.apiBase + '/api/export?format=csv' })
  $('export-json').addEventListener('click', () => { window.location.href = state.apiBase + '/api/export?format=json' })
  $('import-file').addEventListener('change', async e => {
    const file = e.target.files[0]
    if (!file) return
    try {
      const content = await file.text()
      const format = file.name.toLowerCase().endsWith('.csv') ? 'csv' : 'json'
      const res = await api('/api/import', { method: 'POST', body: JSON.stringify({ format, content, mode: 'append' }) })
      toast(`成功导入 ${res.imported} 笔记录`)
      await loadAll()
    } catch (err) { toast(err.message, true) }
    e.target.value = ''
  })

  $('load-demo').addEventListener('click', async () => {
    const now = new Date()
    const items = []
    const demoCats = ['餐饮', '交通', '购物', '居住', '娱乐', '医疗', '学习', '人情', '其他']
    const notes = {
      '餐饮': ['午餐', '早餐', '晚餐', '咖啡', '外卖'],
      '交通': ['地铁', '打车', '公交', '加油'],
      '购物': ['日用品', '衣服', '超市采购', '网购'],
      '居住': ['房租', '水电费', '物业费'],
      '娱乐': ['电影票', '健身', '聚餐'],
      '医疗': ['药店', '门诊'],
      '学习': ['书籍', '课程'],
      '人情': ['随礼', '礼物'],
      '其他': ['杂项', '快递']
    }
    const base = { '餐饮': 35, '交通': 12, '购物': 80, '居住': 350, '娱乐': 60, '医疗': 45, '学习': 60, '人情': 120, '其他': 25 }
    const payments = ['微信', '支付宝', '信用卡', '银行卡', '现金']
    let seq = 0
    const shoppingExpenses = []
    for (let m = 5; m >= 0; m--) {
      const d = new Date(now.getFullYear(), now.getMonth() - m, 1)
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      const days = m === 0 ? now.getDate() : new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
      const count = m === 0 ? Math.max(4, Math.round(days * 0.55)) : 14
      for (let i = 0; i < count; i++) {
        const cat = demoCats[Math.floor(Math.random() * demoCats.length)]
        const note = notes[cat][Math.floor(Math.random() * notes[cat].length)]
        const amount = Math.round(base[cat] * (0.5 + Math.random()) * 100) / 100
        const day = 1 + Math.floor(Math.random() * days)
        const id = `demo_exp_${Date.now()}_${++seq}`
        items.push({
          id,
          type: 'expense',
          date: `${ym}-${String(day).padStart(2, '0')}`,
          amount,
          category: cat,
          note,
          payment: payments[Math.floor(Math.random() * payments.length)],
          demo: true
        })
        if (cat === '购物' && note === '网购' && amount > 40) shoppingExpenses.push({ id, amount, date: `${ym}-${String(day).padStart(2, '0')}`, category: cat })
      }
      // 每月进项：工资 + 转账收入/报销
      const salaryDay = Math.min(days, 10)
      items.push({
        id: `demo_inc_salary_${ym}`,
        type: 'income',
        date: `${ym}-${String(salaryDay).padStart(2, '0')}`,
        amount: 8500 + Math.round(Math.random() * 800),
        category: '工资',
        note: '月度工资',
        payment: '银行卡',
        demo: true
      })
      if (m % 2 === 0) {
        items.push({
          id: `demo_inc_transfer_${ym}`,
          type: 'income',
          date: `${ym}-${String(Math.min(days, 18)).padStart(2, '0')}`,
          amount: 300 + Math.round(Math.random() * 900),
          category: Math.random() > .5 ? '转账收入' : '报销',
          note: '朋友转账 / 费用报销',
          payment: '微信',
          demo: true
        })
      }
    }
    // 网购退货抵扣示例：挑最近 3 笔网购生成退款
    shoppingExpenses.slice(-3).forEach((e, idx) => {
      items.push({
        id: `demo_ref_${Date.now()}_${idx}`,
        type: 'refund',
        refundOf: e.id,
        date: e.date,
        amount: Math.round(e.amount * 100) / 100,
        category: e.category,
        note: '网购退货退款',
        payment: '支付宝',
        demo: true
      })
    })
    try {
      const res = await api('/api/import', { method: 'POST', body: JSON.stringify({ format: 'json', content: JSON.stringify(items), mode: 'append' }) })
      toast(`已载入 ${res.imported} 笔示例数据（含进项与退货抵扣）`)
      await loadAll()
    } catch (err) { toast(err.message, true) }
  })

  $('clear-demo-btn').addEventListener('click', async () => {
    if (!confirm('确定清除全部示例数据吗？真实记账记录不会受影响。')) return
    try {
      const res = await api('/api/expenses?demo=1', { method: 'DELETE' })
      toast(`已清除 ${res.removed} 笔示例数据`)
      await loadAll()
    } catch (err) { toast(err.message, true) }
  })
}

bindEvents()
loadAll().then(() => setOnline(true, state.apiBase ? '已同步远程服务' : '已连接本地服务'))
  .catch(err => { setOnline(false, '连接失败'); toast(err.message, true) })
