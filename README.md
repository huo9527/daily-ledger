# 日常开支管理平台

一个零依赖的全栈记账应用：Node.js 原生 HTTP 后端 + 磁盘持久化 + 响应式中文前端，支持预算控制、可视化统计、CSV/JSON 导入导出与多设备增量同步。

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

## 功能

- **总览看板**：本月支出、日均、预算剩余、环比上月、预算进度条、分类占比环形图、每日支出柱状图、近 6 个月趋势、最近记录
- **快速记账**：金额快捷按钮、分类芯片、日期、支付方式、备注
- **开支明细**：按月/分类/关键词筛选、编辑与删除
- **预算管理**：月度总预算 + 分类预算执行进度，超支红色预警
- **分类管理**：自定义分类图标、颜色与预算
- **数据与同步**：CSV/JSON 导入导出、一键载入/清除示例数据、增量同步、自定义服务器地址

## 数据存储

数据保存于 `data/db.json`，采用临时文件 + 原子重命名写入，避免中途崩溃导致数据损坏；读取异常时自动备份为 `data/db.json.broken-*` 并回退空库。该文件已加入 `.gitignore`，不会被提交到仓库。

## REST API

| 方法与路径 | 说明 |
|---|---|
| `GET /api/health` | 健康检查 |
| `GET /api/state` | 获取全量开支、分类与设置 |
| `GET /api/expenses?month=&category=&q=&from=&to=` | 查询开支 |
| `POST /api/expenses` | 新增开支 |
| `PUT /api/expenses/:id` | 更新开支 |
| `DELETE /api/expenses/:id` | 软删除（墓碑标记，用于同步） |
| `DELETE /api/expenses/:id?hard=1` | 物理删除 |
| `DELETE /api/expenses?demo=1` | 清除全部示例数据 |
| `GET /api/summary?month=YYYY-MM` | 月度汇总、分类占比、每日明细 |
| `GET /api/trend?months=6&end=YYYY-MM` | 近 N 个月趋势 |
| `GET/POST /api/categories`、`PUT/DELETE /api/categories/:id` | 分类管理 |
| `GET/PUT /api/settings` | 月度预算等设置 |
| `GET /api/export?format=csv\|json` | 导出数据 |
| `POST /api/import` | 导入 `{format, content, mode}` |
| `GET /api/sync?since=<ISO>` | 拉取增量变更 |
| `POST /api/sync` | 推送变更并执行 last-write-wins 合并 |

## 目录结构

```
├── server.js          # 后端服务与 REST API
├── package.json
├── public/
│   ├── index.html     # 页面结构
│   ├── styles.css     # 响应式样式
│   └── app.js         # 前端交互与 SVG 图表
└── data/              # 运行时生成 db.json（不入库）
```
