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
  const health = await req('/api/health')
  assert(health.ok === true, '健康检查')
  console.log('✓ /api/health', health.version)

  const today = new Date().toLocaleDateString('sv-SE')
  const month = today.slice(0, 7)
  const created = await req('/api/expenses', {
    method: 'POST',
    body: JSON.stringify({ amount: 38.5, category: '餐饮', date: today, note: '冒烟测试午餐', payment: '微信' })
  })
  const id = created.item.id
  assert(created.item.amount === 38.5, '新增金额回读')
  console.log('✓ POST /api/expenses', id)

  const list = await req(`/api/expenses?month=${month}&q=%E5%86%92%E7%83%9F`)
  assert(list.items.some(e => e.id === id), '条件查询命中')
  console.log('✓ GET /api/expenses 筛选命中', list.total)

  const updated = await req(`/api/expenses/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ amount: 42.8, note: '冒烟测试更新' })
  })
  assert(updated.item.amount === 42.8 && updated.item.note === '冒烟测试更新', '更新回读')
  console.log('✓ PUT /api/expenses/:id')

  const settings = await req('/api/settings', { method: 'PUT', body: JSON.stringify({ monthlyBudget: 5000 }) })
  assert(settings.settings.monthlyBudget === 5000, '预算保存')
  console.log('✓ PUT /api/settings')

  const summary = await req(`/api/summary?month=${month}`)
  assert(summary.summary.total >= 42.8 && summary.summary.byCategory.length > 0, '汇总统计')
  assert(summary.summary.daily.length >= 28, '每日序列')
  console.log('✓ GET /api/summary', summary.summary.total, summary.summary.count)

  const trend = await req('/api/trend?months=6')
  assert(trend.items.length === 6, '6 个月趋势')
  console.log('✓ GET /api/trend')

  const csv = await req('/api/export?format=csv')
  assert(csv.includes('日期,金额,分类,备注,支付方式'), 'CSV 导出')
  console.log('✓ GET /api/export?format=csv')

  const imported = await req('/api/import', {
    method: 'POST',
    body: JSON.stringify({ format: 'csv', content: '日期,金额,分类,备注,支付方式\n' + today + ',15.5,交通,测试公交,支付宝', mode: 'append' })
  })
  assert(imported.imported === 1, 'CSV 导入')
  console.log('✓ POST /api/import')

  const sync = await req('/api/sync', { method: 'POST', body: JSON.stringify({}) })
  assert(Array.isArray(sync.expenses) && sync.expenses.length >= 2, '同步推送')
  console.log('✓ POST /api/sync', sync.expenses.length)

  const del = await req(`/api/expenses/${id}?hard=1`, { method: 'DELETE' })
  assert(del.ok === true, '删除记录')
  const csvExp = await req('/api/export?format=csv')
  const rows = csvExp.trim().split(/\r?\n/).filter(r => r.includes('测试公交'))
  assert(rows.length === 1, '清理测试记录后剩余导入记录')
  await req('/api/expenses?demo=1', { method: 'DELETE' })
  console.log('✓ DELETE 与示例数据清理')

  console.log('\n全部冒烟测试通过 ✅')
})().catch(err => { console.error('测试失败 ❌', err); process.exit(1) })
