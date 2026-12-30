#!/usr/bin/env node
'use strict'

/**
 * 日常开支管理平台 — 零依赖 Node.js 后端
 * 数据持久化于 data/db.json（原子写入 + 写入队列），提供 REST API 与增量同步。
 */

const http = require('http')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const ROOT = __dirname
const PUBLIC_DIR = path.join(ROOT, 'public')
const DATA_DIR = path.join(ROOT, 'data')
const DB_FILE = path.join(DATA_DIR, 'db.json')
const PORT = Number(process.env.PORT) || 3000
const HOST = process.env.HOST || '127.0.0.1'
const PIN = process.env.EXPENSE_PIN || ''
const VERSION = '1.0.0'

const DEFAULT_CATEGORIES = [
  { id: 'cat-food', name: '餐饮', icon: '🍜', color: '#f97316', budget: 1200 },
  { id: 'cat-transport', name: '交通', icon: '🚇', color: '#3b82f6', budget: 300 },
  { id: 'cat-shopping', name: '购物', icon: '🛍️', color: '#ec4899', budget: 800 },
  { id: 'cat-housing', name: '居住', icon: '🏠', color: '#8b5cf6', budget: 2000 },
  { id: 'cat-fun', name: '娱乐', icon: '🎬', color: '#14b8a6', budget: 400 },
  { id: 'cat-medical', name: '医疗', icon: '💊', color: '#ef4444', budget: 200 },
  { id: 'cat-study', name: '学习', icon: '📚', color: '#6366f1', budget: 300 },
  { id: 'cat-social', name: '人情', icon: '🎁', color: '#eab308', budget: 300 },
  { id: 'cat-other', name: '其他', icon: '📦', color: '#64748b', budget: 200 }
]

function nowIso() {
  return new Date().toISOString()
}

function uid(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`
}

function emptyDb() {
  return {
    version: 1,
    updatedAt: nowIso(),
    expenses: [],
    categories: DEFAULT_CATEGORIES.map(c => ({ ...c, builtIn: true, updatedAt: nowIso(), deleted: false })),
    settings: { monthlyBudget: 5000, currency: '¥', updatedAt: nowIso() }
  }
}

function loadDb() {
  try {
    if (!fs.existsSync(DB_FILE)) return emptyDb()
    const raw = fs.readFileSync(DB_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    const base = emptyDb()
    return {
      version: parsed.version || 1,
      updatedAt: parsed.updatedAt || nowIso(),
      expenses: Array.isArray(parsed.expenses) ? parsed.expenses : [],
      categories: Array.isArray(parsed.categories) && parsed.categories.length ? parsed.categories : base.categories,
      settings: { ...base.settings, ...(parsed.settings || {}) }
    }
  } catch (err) {
    console.error('[db] 读取失败，将使用空库并保留损坏文件备份:', err.message)
    try {
      const bak = `${DB_FILE}.broken-${Date.now()}`
      fs.copyFileSync(DB_FILE, bak)
      console.error('[db] 备份位于:', bak)
    } catch (_) {}
    return emptyDb()
  }
}

let db = loadDb()
let writeChain = Promise.resolve()

function saveDb() {
  db.updatedAt = nowIso()
  writeChain = writeChain.then(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    const tmp = `${DB_FILE}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8')
    fs.renameSync(tmp, DB_FILE)
  })
  return writeChain
}

function activeExpenses() {
  return db.expenses.filter(e => !e.deleted)
}

function activeCategories() {
  return db.categories.filter(c => !c.deleted)
}

function isValidDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s))
}

function isValidMonth(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}$/.test(s)
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100
}

function currentMonth() {
  return new Date().toISOString().slice(0, 7)
}

function monthDays(month) {
  const [y, m] = month.split('-').map(Number)
  return new Date(y, m, 0).getDate()
}

function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-PIN',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS'
  })
  res.end(body)
}

function fail(res, status, message) {
  sendJson(res, status, { ok: false, error: message })
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > 8 * 1024 * 1024) {
        reject(new Error('请求体过大（上限 8MB）'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return resolve({})
      try {
        resolve(JSON.parse(text))
      } catch (_) {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

function normalizeExpense(input, existing) {
  const amount = Number(input.amount !== undefined ? input.amount : existing && existing.amount)
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) {
    throw new Error('金额必须是大于 0 的数字')
  }
  const date = input.date !== undefined ? input.date : existing && existing.date
  if (!isValidDate(date)) throw new Error('日期格式应为 YYYY-MM-DD')
  const category = String(input.category !== undefined ? input.category : existing && existing.category || '其他').trim()
  if (!category) throw new Error('分类不能为空')
  const note = String(input.note !== undefined ? input.note : existing && existing.note || '').trim().slice(0, 200)
  const payment = String(input.payment !== undefined ? input.payment : existing && existing.payment || '').trim().slice(0, 30)
  return {
    id: existing ? existing.id : (input.id && typeof input.id === 'string' ? input.id : uid('exp')),
    amount: round2(amount),
    category,
    date,
    note,
    payment,
    demo: Boolean(input.demo !== undefined ? input.demo : existing && existing.demo),
    createdAt: existing ? existing.createdAt : (input.createdAt || nowIso()),
    updatedAt: input.updatedAt || nowIso(),
    deleted: input.deleted !== undefined ? Boolean(input.deleted) : (existing ? Boolean(existing.deleted) : false)
  }
}

function ensureCategory(name) {
  const found = activeCategories().find(c => c.name === name)
  if (found) return found
  const colors = ['#0ea5e9', '#f59e0b', '#10b981', '#8b5cf6', '#f43f5e']
  const created = {
    id: uid('cat'),
    name,
    icon: '📌',
    color: colors[activeCategories().length % colors.length],
    budget: 0,
    builtIn: false,
    updatedAt: nowIso(),
    deleted: false
  }
  db.categories.push(created)
  return created
}

function summaryFor(month) {
  const list = activeExpenses().filter(e => e.date.startsWith(month))
  const total = round2(list.reduce((s, e) => s + e.amount, 0))
  const byCategoryMap = new Map()
  const dailyMap = new Map()
  for (const e of list) {
    byCategoryMap.set(e.category, round2((byCategoryMap.get(e.category) || 0) + e.amount))
    dailyMap.set(e.date, round2((dailyMap.get(e.date) || 0) + e.amount))
  }
  const byCategory = [...byCategoryMap.entries()]
    .map(([name, amount]) => ({
      name,
      amount,
      percent: total ? round2((amount / total) * 100) : 0,
      color: (activeCategories().find(c => c.name === name) || {}).color || '#64748b',
      icon: (activeCategories().find(c => c.name === name) || {}).icon || '📌'
    }))
    .sort((a, b) => b.amount - a.amount)

  const days = monthDays(month)
  const today = new Date().toISOString().slice(0, 10)
  const elapsedDays = month === currentMonth() ? Math.min(days, Number(today.slice(8, 10))) : days
  const daily = []
  for (let d = 1; d <= days; d++) {
    const key = `${month}-${String(d).padStart(2, '0')}`
    daily.push({ date: key, day: d, amount: dailyMap.get(key) || 0 })
  }
  const budget = Number(db.settings.monthlyBudget) || 0
  const prevMonth = shiftMonth(month, -1)
  const prevTotal = round2(activeExpenses().filter(e => e.date.startsWith(prevMonth)).reduce((s, e) => s + e.amount, 0))
  return {
    month,
    total,
    count: list.length,
    avgDaily: round2(total / Math.max(1, elapsedDays)),
    elapsedDays,
    budget,
    budgetRemaining: round2(budget - total),
    budgetUsage: budget ? round2((total / budget) * 100) : 0,
    prevMonthTotal: prevTotal,
    momChange: prevTotal ? round2(((total - prevTotal) / prevTotal) * 100) : null,
    byCategory,
    daily
  }
}

function csvEscape(v) {
  const s = String(v == null ? '' : v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some(c => c.trim() !== '')) rows.push(row)
      row = []
    } else cell += ch
  }
  row.push(cell)
  if (row.some(c => c.trim() !== '')) rows.push(row)
  if (rows.length < 2) throw new Error('CSV 至少需要表头和一行数据')
  const headers = rows[0].map(h => h.trim().toLowerCase())
  const idx = names => headers.findIndex(h => names.includes(h))
  const iDate = idx(['date', '日期'])
  const iAmount = idx(['amount', '金额'])
  const iCategory = idx(['category', '分类'])
  const iNote = idx(['note', '备注', '说明'])
  const iPayment = idx(['payment', '支付方式'])
  if (iDate < 0 || iAmount < 0) throw new Error('CSV 必须包含「日期」和「金额」列（或 date、amount）')
  return rows.slice(1).map(r => ({
    date: (r[iDate] || '').trim().replace(/\//g, '-'),
    amount: Number(String(r[iAmount] || '').replace(/[¥,\s]/g, '')),
    category: iCategory >= 0 ? (r[iCategory] || '').trim() || '其他' : '其他',
    note: iNote >= 0 ? (r[iNote] || '').trim() : '',
    payment: iPayment >= 0 ? (r[iPayment] || '').trim() : ''
  }))
}

function handleApi(req, res, url) {
  const p = url.pathname
  const method = req.method

  if (PIN && p !== '/api/health' && req.headers['x-pin'] !== PIN) {
    return fail(res, 401, '需要访问口令（X-PIN）')
  }

  if (method === 'OPTIONS') return sendJson(res, 204, {})

  if (p === '/api/health' && method === 'GET') {
    return sendJson(res, 200, { ok: true, version: VERSION, time: nowIso(), expenses: activeExpenses().length })
  }

  if (p === '/api/state' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      expenses: activeExpenses().sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)),
      categories: activeCategories(),
      settings: db.settings,
      serverTime: nowIso()
    })
  }

  if (p === '/api/expenses') {
    if (method === 'GET') {
      const month = url.searchParams.get('month')
      const category = url.searchParams.get('category')
      const q = (url.searchParams.get('q') || '').trim().toLowerCase()
      const from = url.searchParams.get('from')
      const to = url.searchParams.get('to')
      let list = activeExpenses()
      if (month) {
        if (!isValidMonth(month)) return fail(res, 400, 'month 格式应为 YYYY-MM')
        list = list.filter(e => e.date.startsWith(month))
      }
      if (category) list = list.filter(e => e.category === category)
      if (from) list = list.filter(e => e.date >= from)
      if (to) list = list.filter(e => e.date <= to)
      if (q) list = list.filter(e => (e.note || '').toLowerCase().includes(q) || e.category.toLowerCase().includes(q) || (e.payment || '').toLowerCase().includes(q))
      list.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
      return sendJson(res, 200, { ok: true, total: list.length, sum: round2(list.reduce((s, e) => s + e.amount, 0)), items: list })
    }
    if (method === 'DELETE' && url.searchParams.get('demo') === '1') {
      return (async () => {
        const removed = db.expenses.filter(e => e.demo).length
        db.expenses = db.expenses.filter(e => !e.demo)
        await saveDb()
        return sendJson(res, 200, { ok: true, removed })
      })()
    }
    if (method === 'POST') {
      return readBody(req).then(async body => {
        try {
          const item = normalizeExpense(body)
          ensureCategory(item.category)
          const existing = db.expenses.find(e => e.id === item.id)
          if (existing) Object.assign(existing, item)
          else db.expenses.push(item)
          await saveDb()
          return sendJson(res, 201, { ok: true, item })
        } catch (err) { return fail(res, 400, err.message) }
      }).catch(err => fail(res, 400, err.message))
    }
  }

  const expMatch = p.match(/^\/api\/expenses\/([^/]+)$/)
  if (expMatch) {
    const id = decodeURIComponent(expMatch[1])
    const existing = db.expenses.find(e => e.id === id)
    if (!existing) return fail(res, 404, '未找到该开支记录')
    if (method === 'PUT') {
      return readBody(req).then(async body => {
        try {
          const item = normalizeExpense(body, existing)
          ensureCategory(item.category)
          Object.assign(existing, item)
          await saveDb()
          return sendJson(res, 200, { ok: true, item })
        } catch (err) { return fail(res, 400, err.message) }
      }).catch(err => fail(res, 400, err.message))
    }
    if (method === 'DELETE') {
      return (async () => {
        if (url.searchParams.get('hard') === '1') {
          db.expenses = db.expenses.filter(e => e.id !== id)
        } else {
          existing.deleted = true
          existing.updatedAt = nowIso()
        }
        await saveDb()
        return sendJson(res, 200, { ok: true, id })
      })()
    }
  }

  if (p === '/api/summary' && method === 'GET') {
    const month = url.searchParams.get('month') || currentMonth()
    if (!isValidMonth(month)) return fail(res, 400, 'month 格式应为 YYYY-MM')
    return sendJson(res, 200, { ok: true, summary: summaryFor(month) })
  }

  if (p === '/api/trend' && method === 'GET') {
    const months = Math.min(24, Math.max(1, Number(url.searchParams.get('months')) || 6))
    const end = url.searchParams.get('end') || currentMonth()
    const items = []
    for (let i = months - 1; i >= 0; i--) {
      const m = shiftMonth(end, -i)
      items.push({ month: m, total: summaryFor(m).total })
    }
    return sendJson(res, 200, { ok: true, items })
  }

  if (p === '/api/categories') {
    if (method === 'GET') return sendJson(res, 200, { ok: true, items: activeCategories() })
    if (method === 'POST') {
      return readBody(req).then(async body => {
        const name = String(body.name || '').trim().slice(0, 20)
        if (!name) return fail(res, 400, '分类名称不能为空')
        if (activeCategories().some(c => c.name === name)) return fail(res, 409, '分类已存在')
        const item = {
          id: uid('cat'),
          name,
          icon: String(body.icon || '📌').slice(0, 8),
          color: /^#[0-9a-fA-F]{6}$/.test(body.color) ? body.color : '#64748b',
          budget: Math.max(0, Number(body.budget) || 0),
          builtIn: false,
          updatedAt: nowIso(),
          deleted: false
        }
        db.categories.push(item)
        await saveDb()
        return sendJson(res, 201, { ok: true, item })
      }).catch(err => fail(res, 400, err.message))
    }
  }

  const catMatch = p.match(/^\/api\/categories\/([^/]+)$/)
  if (catMatch) {
    const id = decodeURIComponent(catMatch[1])
    const existing = db.categories.find(c => c.id === id)
    if (!existing) return fail(res, 404, '未找到该分类')
    if (method === 'PUT') {
      return readBody(req).then(async body => {
        if (body.name !== undefined) {
          const name = String(body.name).trim().slice(0, 20)
          if (!name) return fail(res, 400, '分类名称不能为空')
          if (activeCategories().some(c => c.name === name && c.id !== id)) return fail(res, 409, '分类名称已被占用')
          existing.name = name
        }
        if (body.icon !== undefined) existing.icon = String(body.icon).slice(0, 8)
        if (body.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(body.color)) existing.color = body.color
        if (body.budget !== undefined) existing.budget = Math.max(0, Number(body.budget) || 0)
        existing.updatedAt = nowIso()
        await saveDb()
        return sendJson(res, 200, { ok: true, item: existing })
      }).catch(err => fail(res, 400, err.message))
    }
    if (method === 'DELETE') {
      return (async () => {
        if (activeExpenses().some(e => e.category === existing.name)) {
          return fail(res, 409, '该分类下仍有开支记录，请先转移或删除记录')
        }
        existing.deleted = true
        existing.updatedAt = nowIso()
        await saveDb()
        return sendJson(res, 200, { ok: true, id })
      })()
    }
  }

  if (p === '/api/settings') {
    if (method === 'GET') return sendJson(res, 200, { ok: true, settings: db.settings })
    if (method === 'PUT') {
      return readBody(req).then(async body => {
        if (body.monthlyBudget !== undefined) {
          const b = Number(body.monthlyBudget)
          if (!Number.isFinite(b) || b < 0) return fail(res, 400, '月度预算必须是非负数字')
          db.settings.monthlyBudget = round2(b)
        }
        if (body.currency !== undefined) db.settings.currency = String(body.currency).slice(0, 6) || '¥'
        db.settings.updatedAt = nowIso()
        await saveDb()
        return sendJson(res, 200, { ok: true, settings: db.settings })
      }).catch(err => fail(res, 400, err.message))
    }
  }

  if (p === '/api/export' && method === 'GET') {
    const format = url.searchParams.get('format') || 'csv'
    const list = activeExpenses().sort((a, b) => a.date.localeCompare(b.date))
    if (format === 'json') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="expenses-${currentMonth()}.json"`
      })
      return res.end(JSON.stringify({ version: 1, exportedAt: nowIso(), expenses: list, categories: activeCategories(), settings: db.settings }, null, 2))
    }
    const lines = ['日期,金额,分类,备注,支付方式']
    for (const e of list) lines.push([e.date, e.amount, e.category, e.note, e.payment].map(csvEscape).join(','))
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="expenses-${currentMonth()}.csv"`
    })
    return res.end('\uFEFF' + lines.join('\r\n'))
  }

  if (p === '/api/import' && method === 'POST') {
    return readBody(req).then(async body => {
      try {
        const format = body.format || 'json'
        const mode = body.mode || 'append'
        let items = []
        if (format === 'csv') {
          items = parseCsv(String(body.content || ''))
        } else if (format === 'json') {
          const parsed = typeof body.content === 'string' ? JSON.parse(body.content) : body.content
          const arr = Array.isArray(parsed) ? parsed : parsed.expenses
          if (!Array.isArray(arr)) throw new Error('JSON 需为数组或含 expenses 数组的对象')
          items = arr
        } else throw new Error('format 仅支持 csv 或 json')
        if (!items.length) throw new Error('没有可导入的记录')
        if (mode === 'replace') {
          db.expenses = []
        }
        let added = 0
        for (const raw of items) {
          const item = normalizeExpense(raw)
          ensureCategory(item.category)
          const existing = db.expenses.find(e => e.id === item.id)
          if (existing) Object.assign(existing, item)
          else db.expenses.push(item)
          added++
        }
        await saveDb()
        return sendJson(res, 200, { ok: true, imported: added, mode, total: activeExpenses().length })
      } catch (err) { return fail(res, 400, err.message) }
    }).catch(err => fail(res, 400, err.message))
  }

  if (p === '/api/sync') {
    if (method === 'GET') {
      const since = url.searchParams.get('since') || '1970-01-01T00:00:00.000Z'
      return sendJson(res, 200, {
        ok: true,
        serverTime: nowIso(),
        expenses: db.expenses.filter(e => (e.updatedAt || '') > since),
        categories: db.categories.filter(c => (c.updatedAt || '') > since),
        settings: (db.settings.updatedAt || '') > since ? db.settings : null
      })
    }
    if (method === 'POST') {
      return readBody(req).then(async body => {
        try {
          let merged = 0
          const mergeByUpdatedAt = (collection, incoming) => {
            for (const raw of incoming || []) {
              if (!raw || typeof raw.id !== 'string') continue
              const prev = collection.find(x => x.id === raw.id)
              const incomingTime = raw.updatedAt || ''
              if (!prev) { collection.push(raw); merged++ }
              else if (incomingTime >= (prev.updatedAt || '')) {
                Object.assign(prev, raw)
                merged++
              }
            }
          }
          if (Array.isArray(body.expenses)) {
            mergeByUpdatedAt(db.expenses, body.expenses.map(e => normalizeExpense(e)))
          }
          if (Array.isArray(body.categories)) {
            mergeByUpdatedAt(db.categories, body.categories.filter(c => c && c.id && c.name).map(c => ({
              ...c, updatedAt: c.updatedAt || nowIso(), deleted: Boolean(c.deleted)
            })))
          }
          if (body.settings && body.settings.updatedAt) {
            const prevTime = db.settings.updatedAt || ''
            if (body.settings.updatedAt >= prevTime) {
              db.settings = { ...db.settings, ...body.settings }
              merged++
            }
          }
          await saveDb()
          return sendJson(res, 200, {
            ok: true,
            merged,
            serverTime: nowIso(),
            expenses: db.expenses,
            categories: activeCategories(),
            settings: db.settings
          })
        } catch (err) { return fail(res, 400, err.message) }
      }).catch(err => fail(res, 400, err.message))
    }
  }

  return fail(res, 404, '接口不存在')
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8'
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname)
  if (rel === '/' || rel === '') rel = '/index.html'
  const target = path.resolve(PUBLIC_DIR, '.' + rel)
  if (!target.startsWith(PUBLIC_DIR + path.sep) && target !== path.join(PUBLIC_DIR, 'index.html')) {
    return fail(res, 403, '禁止访问')
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, '不支持的方法')
  fs.readFile(target, (err, content) => {
    if (err) return fail(res, 404, '页面不存在')
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    })
    res.end(req.method === 'HEAD' ? undefined : content)
  })
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  if (url.pathname.startsWith('/api/')) {
    Promise.resolve(handleApi(req, res, url)).catch(err => {
      console.error('[api]', err)
      fail(res, 500, '服务器内部错误')
    })
  } else {
    serveStatic(req, res, url)
  }
})

if (require.main === module) {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  server.listen(PORT, HOST, () => {
    console.log(`日常开支管理平台已启动: http://${HOST}:${PORT}`)
    if (!PIN) console.log('提示：设置 EXPENSE_PIN 环境变量可为局域网访问加口令保护')
  })
}

module.exports = { server, loadDb, summaryFor }
