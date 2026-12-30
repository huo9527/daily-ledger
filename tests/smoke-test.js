'use strict'
/** 端到端冒烟测试：node tests/smoke-test.js [baseUrl] */
const BASE = process.argv[2] || 'http://127.0.0.1:3000'

async function req(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch (_) { json = text }
  if (!res.ok || (json && json.ok === false)) throw new Error(`${opts.method || 'GET'} ${path} => ${res.status}: ${JSON.stringify(json)}`)
  return json
}

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败：' + msg)
}

;(async () => {
  try {
  const health = await req('/api/health')
  assert(health.ok === true && health.version === '1.1.0', '健康检查与版本')
  console.log('✓ /api/health', health.version)

  const today = new Date().toLocaleDateString('sv-SE')
  const month = today.slice(0, 7)
  const base = (await req(`/api/summary?month=${month}`)).summary

  const expense = await req('/api/expenses', {
    method: 'POST',
    body: JSON.stringify({ type: 'expense', amount: 200, category: '购物', date: today, note: '冒烟测试网购', payment: '信用卡' })
  })
  const expenseId = expense.item.id
  assert(expense.item.type === 'expense' && expense.item.payment === '信用卡', '信用卡支出')
  console.log('✓ POST 支出（信用卡）', expenseId)

  const income = await req('/api/expenses', {
    method: 'POST',
    body: JSON.stringify({ type: 'income', amount: 8000, category: '工资', date: today, note: '冒烟测试工资' })
  })
  assert(income.item.type === 'income' && income.item.category === '工资', '进项工资')
  console.log('✓ POST 进项（工资）', income.item.id)

  const refund = await req('/api/expenses', {
    method: 'POST',
    body: JSON.stringify({ type: 'refund', amount: 50, category: '购物', date: today, refundOf: expenseId, note: '部分退货' })
  })
  assert(refund.item.refundOf === expenseId, '退款关联原支出')
  console.log('✓ POST 退款抵扣', refund.item.id)

  const list = await req(`/api/expenses?month=${month}&type=refund`)
  assert(list.items.some(e => e.id === refund.item.id), '按类型筛选')
  console.log('✓ GET /api/expenses?type=refund')

  const updated = await req(`/api/expenses/${expenseId}`, {
    method: 'PUT',
    body: JSON.stringify({ amount: 220, note: '冒烟测试更新' })
  })
  assert(updated.item.amount === 220 && updated.item.type === 'expense', '更新保留类型')
  console.log('✓ PUT /api/expenses/:id')

  const settings = await req('/api/settings', { method: 'PUT', body: JSON.stringify({ monthlyBudget: 5000 }) })
  assert(settings.settings.monthlyBudget === 5000, '预算保存')
  console.log('✓ PUT /api/settings')

  const summary = await req(`/api/summary?month=${month}`)
  const s = summary.summary
  const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100
  assert(r2(s.grossExpense - base.grossExpense) === 220 && r2(s.refund - base.refund) === 50 && r2(s.total - base.total) === 170, '净支出 = 支出 - 退款')
  assert(r2(s.income - base.income) === 8000 && r2(s.balance - base.balance) === 7830, '进项与结余')
  assert(s.offsets[expenseId] === 50, '原支出抵扣映射')
  assert(typeof s.prevMonthTotal === 'number' && 'momChange' in s, '月度对比字段')
  console.log('✓ GET /api/summary 净支出/进项/结余/抵扣', s.total, s.income, s.balance)

  const trend = await req('/api/trend?months=6')
  assert(trend.items.length === 6 && trend.items[5].income === s.income && trend.items[5].total === s.total, '收支趋势')
  console.log('✓ GET /api/trend 收支双序列')

  const csv = await req('/api/export?format=csv')
  assert(csv.includes('日期,类型,金额,分类,备注,支付方式,关联单号'), 'CSV 新表头')
  assert(csv.includes('信用卡') && csv.includes('进项') && csv.includes('退款'), 'CSV 含新类型与支付方式')
  console.log('✓ GET /api/export?format=csv')

  const xlsxRes = await fetch(`${BASE}/api/export/xlsx?month=${month}&type=refund`)
  const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer())
  assert(xlsxRes.status === 200 && xlsxBuf.slice(0, 2).toString() === 'PK' && xlsxBuf.length > 1500, 'XLSX 导出为有效 ZIP')
  assert(xlsxRes.headers.get('content-type').includes('spreadsheetml.sheet'), 'XLSX MIME 类型')
  console.log('✓ GET /api/export/xlsx', xlsxBuf.length, 'bytes')

  const imported = await req('/api/import', {
    method: 'POST',
    body: JSON.stringify({ format: 'csv', content: '日期,类型,金额,分类,备注,支付方式\n' + today + ',进项,10.5,转账收入,测试收款,微信\n' + today + ',支出,8,交通,测试公交,信用卡', mode: 'append' })
  })
  assert(imported.imported === 2, 'CSV 导入类型列')
  console.log('✓ POST /api/import（含类型列）')

  const oldCsv = await req('/api/import', {
    method: 'POST',
    body: JSON.stringify({ format: 'csv', content: '日期,金额,分类,备注,支付方式\n' + today + ',12,餐饮,旧版格式,微信', mode: 'append' })
  })
  assert(oldCsv.imported === 1, '兼容旧版 CSV')
  console.log('✓ POST /api/import（兼容旧版无类型列）')

  const sync = await req('/api/sync', { method: 'POST', body: JSON.stringify({}) })
  assert(Array.isArray(sync.expenses) && sync.expenses.length >= 6, '同步推送')
  console.log('✓ POST /api/sync', sync.expenses.length)

  await cleanup()
  console.log('✓ DELETE 与测试数据清理')

  console.log('\n全部冒烟测试通过 ✅')
  } catch (err) {
    await cleanup().catch(() => {})
    throw err
  }
})().catch(err => { console.error('测试失败 ❌', err); process.exit(1) })

async function cleanup() {
  const all = await req('/api/state')
  const targets = all.expenses.filter(e => !e.demo && (
    (e.note && (e.note.includes('冒烟测试') || e.note === '部分退货' || e.note === '测试公交' || e.note === '测试收款' || e.note === '旧版格式'))
  ))
  for (const e of targets) await req(`/api/expenses/${e.id}?hard=1`, { method: 'DELETE' })
}
