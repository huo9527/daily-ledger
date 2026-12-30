# daily-ledger · 日常收支账本

> 仓库：`https://github.com/huo9527/daily-ledger`

零依赖的全栈记账应用：Node.js 原生 HTTP 后端 + 磁盘持久化 + 响应式中文前端。支持**支出 / 进项 / 退货抵扣**三类流水、月度收支对比、预算控制、可视化统计、CSV/JSON 导入导出与多设备增量同步。

## 快速启动

需要 Node.js 18+，无需 `npm install`。

```bash
node server.js
# 打开 http://127.0.0.1:3000
```

| 环境变量 | 说明 | 默认值 |
|---|---|---|
| `PORT` | 监听端口 | `3000` |
| `HOST` | 监听地址；局域网多设备访问设为 `0.0.0.0` | `127.0.0.1` |
| `EXPENSE_PIN` | 访问口令，启用后所有 API 需携带 `X-PIN` 请求头 | 空（不启用） |

局域网多设备同步示例：

```bash
HOST=0.0.0.0 PORT=3000 EXPENSE_PIN=your-pin node server.js
```

手机和电脑浏览器打开 `http://<电脑局域网IP>:3000`，或在「数据与同步」中填写同一服务器地址即可共享账本。口令保存在浏览器 localStorage 中（字段 `expense_pin`）。

## 核心概念

| 类型 | `type` | 统计口径 |
|---|---|---|
| 支出 | `expense` | 计入支出；支持信用卡等 6 种支付方式 |
| 进项 | `income` | 工资、转账收入、报销、理财收益、兼职等，计入收入 |
| 退款 | `refund` | 网购退货等；可通过 `refundOf` 关联原支出，自动冲减该笔支出与对应分类 |

- **净支出 = 支出合计 − 退款合计**；预算进度、分类占比、每日趋势均按净支出计算。
- **结余 = 进项 − 净支出**；**储蓄率 = 结余 ÷ 进项**。
- 原支出在明细中会显示「已抵扣 ¥X」，未抵扣完的部分可继续发起退货抵扣。
- 旧版数据（无 `type` 字段）自动迁移为 `expense`，旧版无「类型」列的 CSV 也按支出导入。

## 功能

- **总览看板**：本月净支出、进项、结余、预算剩余；本月 vs 上月三项对比；预算进度；支出分类环形图、每日净支出柱状图、近 6 个月收支双柱图（含每月结余）
- **快速记账**：支出 / 进项 / 退货抵扣三种模式；金额快捷按钮、分类芯片、日期、支付方式（微信、支付宝、**信用卡**、现金、银行卡、其他）、备注；退款可关联原支出并自动带出可退金额
- **收支明细**：按月份、类型、分类、关键词筛选；编辑、删除、一键「退货抵扣」
- **预算管理**：月度总预算 + 支出分类预算，超支红色预警
- **分类管理**：支出分类与进项分类分别维护图标、颜色、预算
- **数据与同步**：**Excel 表格明细导出（含月度汇总、分类汇总、导出说明，支持按当前筛选条件导出）**、CSV/JSON 导入导出、一键载入/清除示例数据、增量同步、自定义服务器地址

## 数据存储

数据保存于 `data/db.json`，采用临时文件 + 原子重命名写入，避免中途崩溃导致数据损坏；读取异常时自动备份为 `data/db.json.broken-*` 并回退空库。该文件已加入 `.gitignore`，不会被提交到仓库。

## REST API

| 方法与路径 | 说明 |
|---|---|
| `GET /api/health` | 健康检查 |
| `GET /api/state` | 获取全量流水、分类与设置 |
| `GET /api/expenses?month=&type=&category=&q=&from=&to=` | 查询流水（`type`: expense / income / refund） |
| `POST /api/expenses` | 新增流水（含 `type`、`refundOf`） |
| `PUT /api/expenses/:id` | 更新流水 |
| `DELETE /api/expenses/:id` | 软删除（墓碑标记，用于同步） |
| `DELETE /api/expenses/:id?hard=1` | 物理删除 |
| `DELETE /api/expenses?demo=1` | 清除全部示例数据 |
| `GET /api/summary?month=YYYY-MM` | 月度汇总、净支出/进项/结余、分类占比、每日明细、抵扣映射 |
| `GET /api/trend?months=6&end=YYYY-MM` | 近 N 个月收支双序列趋势 |
| `GET/POST /api/categories`、`PUT/DELETE /api/categories/:id` | 分类管理（`kind`: expense / income） |
| `GET/PUT /api/settings` | 月度预算等设置 |
| `GET /api/export/xlsx?month=&type=&category=&q=` | 导出 Excel 明细（4 个工作表：收支明细、月度汇总、分类汇总、导出说明） |
| `GET /api/export?format=csv\|json` | 导出数据 |
| `POST /api/import` | 导入 `{format, content, mode}` |
| `GET /api/sync?since=<ISO>` | 拉取增量变更 |
| `POST /api/sync` | 推送变更并执行 last-write-wins 合并 |

## 测试

```bash
node tests/smoke-test.js [baseUrl]
```

默认测试 `http://127.0.0.1:3000`，覆盖信用卡支出、进项、退款抵扣、净支出与结余统计、收支趋势、CSV 导入导出（含旧版兼容）与同步。

## 目录结构

```
├── server.js          # 后端服务与 REST API
├── xlsx.js            # 零依赖 .xlsx 生成器
├── package.json
├── public/
│   ├── index.html     # 页面结构
│   ├── styles.css     # 响应式样式
│   └── app.js         # 前端交互与 SVG 图表
├── tests/smoke-test.js
└── data/              # 运行时生成 db.json（不入库）
```
