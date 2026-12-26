<div align="center">

**简体中文** | [English](./README_EN.md)

# DoloPay（独行付）

**专为独立开发者打造的轻量级个人收款码与多渠道审批网关**  
*Lightweight Personal QR Code Payment & Multi-Channel Approval Gateway for Indie Developers*

[![License](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Fee](https://img.shields.io/badge/Gateway%20Fee-0%25%20Direct-10B981.svg)](#)
[![Core](https://img.shields.io/badge/Default-Email%20%7C%20Feishu%20%7C%20DingTalk%20%7C%20WeCom-2563EB.svg)](#三3-分钟开箱即用部署指南)
[![Plugins](https://img.shields.io/badge/Plugins-UnionPay%20%7C%20EPay%20%7C%20Android-0F172A.svg)](#五模块化扩展与按需裁剪指南)

**无需营业执照 · 0% 手续费直达个人支付宝/微信 · 默认邮件 / 飞书 / 钉钉 / 企业微信一键核销（零风控）**  
默认极简开箱，3 分钟上线收款；云闪付、易支付协议、Stripe Webhook、Bark/Telegram 与安卓监听均以独立插件按需启停、轻松裁剪。

<br />

<img src="./docs/screenshots/01-cashier.png" alt="DoloPay 个人收银台与 6 位口令扫码页" width="96%" />

</div>

---

## 一、 实际使用场景与架构定位

绝大多数独立开发者、开源作者和个人站长在商业化初期，每天往往只有**几笔到几十笔收款**（卖软件授权、付费内容、API 额度、咖啡赞赏等）：
- 申请企业支付资质门槛高、维护成本重；
- 第三方聚合代收抽成高，还存在 T+N 冻结或跑路风险；
- 长期挂闲置安卓机监听通知栏不仅容易断网掉线，也存在额外的账号风控顾虑。

因此，**DoloPay v3 采用「极简核心 + 模块化插件扩展」分层设计**：

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  核心开箱层（默认开启，0 噪音，3 分钟上手）                                   │
│  • 收款渠道：个人支付宝 + 微信支付（支持拖拽/点击传原图或静态目录自动识别）     │
│  • 对账方式：原价收款 + 6 位简短付款口令 + 3 步进度引导 + SSE 秒级状态推送    │
│  • 审批通道：邮件 (SMTP) / 飞书 / 钉钉 / 企业微信（单选或多渠道并发推送）      │
│  • 手机审批：点击通知里的 HMAC 签名链接 -> 独立确认页点一次按钮通过或驳回        │
│  • 持久化层：Node 22+ 原生 SQLite WAL（无限订单留存） / 原子 JSON 降级        │
│  • 开放接口：简洁 DoloPay REST API v1 + 指数退避自动重试签名回调              │
├────────────────────────────────────────────────────────────────────────────┤
│  模块化扩展层（默认折叠关闭，后台一键开启，或通过环境变量彻底屏蔽/裁剪）         │
│  • 支付渠道扩展：云闪付 (unionpay)                                          │
│  • 审批通知扩展：Bark iOS 强提醒 (bark)、Telegram Bot (telegram)             │
│  • 协议兼容扩展：易支付兼容协议 MD5 (epay，对接独角数卡/V2Board)、Stripe (stripe)│
│  • 自动对账扩展：安卓通知监听 Webhook (androidListener) + 分位浮动锁 (centFloat)│
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 二、 界面预览与核心流程

### 1. 个人收银台（3 步进度条 + 原价 6 位口令 + 电子回执）
下单后以 **3 步横向进度条**（`01 扫码转账` → `02 备注口令并申报` → `03 核销入账`）清晰引导买家完成支付：支持单号/金额/6 位口令一键复制（带轻量 Toast 反馈）、移动端一键保存收款码原图、选填信息（称呼/回执邮箱/留言）默认折叠减噪、临期倒计时高亮预警；站长核销后通过 **SSE 实时推送**（异常自动降级 3 秒轮询）秒级切换为结构化电子回执卡片。

<img src="./docs/screenshots/01-cashier.png" alt="DoloPay 个人收银台" width="100%" />

### 2. 手机端快捷审批确认页（邮件 / 飞书 / 钉钉 / 企业微信直达）
点击通知里的 HMAC 签名链接即可在手机浏览器直接核对实收金额与 6 位口令，一键放行或驳回。页面采用 **`GET` 只读验签 + `POST` 按钮确认** 两步防误触机制，避免邮件或聊天软件预加载链接导致误核销。

<div align="center">
  <img src="./docs/screenshots/03-mobile-approve.png" alt="DoloPay 手机端快捷审批确认页" width="360" />
</div>

### 3. 订单账本、交互式 KPI 筛选与安全审计日志
顶部 4 张 **可交互 KPI 卡片**（已核销净额、待审批脉冲提示、待扫码订单、转化率及存储引擎标识）点击即可联动筛选订单列表；支持状态标签计数、服务端分页、单号与 6 位口令一键复制、智能相对时间、防误触二次确认清空演示单、防公式注入 CSV 导出，以及折叠式安全审计日志面板。

<img src="./docs/screenshots/02-orders-approval.png" alt="DoloPay 订单账本与待核销队列" width="100%" />

### 4. 个人收款码配置（拖拽上传 / 点击放大测扫 / 静态目录双模式）
顶部实时显示渠道就绪度胶囊（`已就绪 X / Y 个渠道`），支持直接拖拽或点击上传支付宝/微信收款码原图（PNG/JPG/WebP，魔数校验 ≤ 2MB），支持点击二维码放大预览测扫、即时开关（异常自动回滚并提示）、二次确认清除上传图，以及 `public/qrcodes/` 静态目录自动回退识别与一键生成体验样张码。

<img src="./docs/screenshots/04-qrcode-setup.png" alt="DoloPay 个人收款码配置" width="100%" />

### 5. 多渠道审批手风琴与全局管理员菜单
四通道（邮件 SMTP / 飞书 / 钉钉 / 企业微信）采用手风琴折叠布局并显示已启用计数，内置 QQ / 163 / Gmail / Resend 邮箱一键预设与一键发送测试卡片，敏感密钥仅在创建/重置时一次性明文展示。**修改管理口令**（弹窗随处可唤起，修改后自动刷新会话）与 **退出登录** 统一收口至顶部导航栏右上角「管理员」头像下拉菜单中。

<img src="./docs/screenshots/05-approval-channels.png" alt="DoloPay 默认多渠道审批配置" width="100%" />

### 6. 自有网站 REST API 与模块化扩展中心
REST 下单示例支持按需展开；**模块化扩展中心** 默认折叠收起，提供清晰的三态按钮（蓝色主按钮「启用插件」 / 翠绿「已启用」 / 环境变量锁定时显示「已屏蔽」并点击提示原因），开启插件后自动滚动高亮至对应配置区，开启云闪付时还会提供直达「收款码配置」的快捷入口。

<img src="./docs/screenshots/06-plugins-center.png" alt="DoloPay REST API 与模块化扩展中心" width="100%" />

---

## 三、 3 分钟开箱即用部署指南

### 方式一：Docker Compose 一键部署（推荐，内置 Node 22 + SQLite WAL）

```bash
git clone https://github.com/zpjio/dolopay.git
cd dolopay
cp .env.example .env
# 编辑 .env 设置 PUBLIC_BASE_URL、DOLOPAY_ADMIN_PASSWORD、DOLOPAY_MASTER_KEY

docker compose up -d --build
```

默认监听 `127.0.0.1:3000`，持久化数据挂载在 `dolopay_data:/data`，自带 `/api/health` 健康检查。

### 方式二：Node.js 直接部署

环境要求：Node.js `>= 20.x`（推荐 `>= 22.5` 以自动启用原生 `node:sqlite` WAL 存储，低版本自动降级为原子 JSON + 独立密钥文件持久化）。

```bash
git clone https://github.com/zpjio/dolopay.git
cd dolopay
npm install
cp .env.example .env

# 开发/测试运行（默认端口 3000）
npm run dev

# 生产构建并启动
npm run build
NODE_ENV=production npm start
```

> **首次管理员登录与账户菜单说明**：  
> 您可以在 `.env` 中设置 `DOLOPAY_ADMIN_PASSWORD=您的强口令`；如果未填写，首次打开管理后台时，网页会自动引导您设置至少 10 位管理员口令，并以 `scrypt` 随机加盐哈希持久化保存。登录后台后，可随时点击顶部导航栏右上角 **「管理员」头像菜单** 进行 **「修改管理口令」**（自动吊销所有旧会话）或 **「退出登录」**。

---

### 第 2 步：配置您自己的个人收款码（两种方式任选其一）

先从手机导出您的个人收款码原图：
- **支付宝**：打开支付宝 → 顶部「收付款」→「二维码收款」→「保存图片」
- **微信**：打开微信 → 右上角 `+` →「收付款」→「二维码收款」→「保存收款码」

**方式 A：管理后台直接拖拽/上传（最推荐，无需动服务器文件）**
1. 进入管理后台 **「收款码配置」** 标签页；
2. 将刚保存的 PNG / JPG / WebP 原图（≤ 2MB）直接拖入对应卡片或点击 **「上传个人收款码原图」**；
3. 填写脱敏收款提示（如 `张*明`），可点击预览图放大测扫，收银台立即展示您的真实收款码。

**方式 B：直接替换本地静态目录（适合 Git / Docker 自动化部署）**
1. 将两张收款码图片重命名后直接放入项目的 `public/qrcodes/` 目录：
   - `public/qrcodes/alipay.png`（也支持 `.jpg` / `.webp`）
   - `public/qrcodes/wechat.png`（也支持 `.jpg` / `.webp`）
2. 刷新收银台页面即可自动识别生效（如果同时在后台上传过图片，以后台上传的 `.data/qrcodes/` 为优先）。

---

### 第 3 步：配置审批通知（邮件 / 飞书 / 钉钉 / 企业微信，任选或并发）

> 所有核心通道都支持直接在 **「审批与接入」** 网页后台展开对应手风琴卡片，填写并点击 **「保存并发送测试」** 一键验证，也可以写入 `.env` 启动自动生效。
>
> **记得填写 `PUBLIC_BASE_URL`**（例如 `https://pay.yourdomain.com`），以便生成的手机端一键审批链接能在公网直接点开。

- **邮件审批（SMTP）**：内置 QQ / 163 / Gmail / Resend 一键预设，支持长连接池复用与 DNS SSRF 防护。
- **飞书群机器人**：填入 `FEISHU_WEBHOOK_URL`（推荐同时勾选「签名校验」并填写 `FEISHU_WEBHOOK_SECRET`）。
- **钉钉群机器人**：填入 `DINGTALK_WEBHOOK_URL` 与加签密钥 `DINGTALK_WEBHOOK_SECRET`（`SEC...`）。
- **企业微信群机器人**：在企业微信群添加自定义机器人，复制 Webhook 填入 `WECOM_WEBHOOK_URL`（支持微信原生接收提醒）。

---

## 四、 自有网站接入 REST Open API

如果您想把 DoloPay 接入自己的 SaaS、博客或小工具网站，只需两步：

### 1. 创建收款单 (`POST /api/v1/orders/create`)

在后台「审批与接入」复制 `AppID` 与 `AppSecret`（点击「查看下单示例」可直接预览签名代码），按参数名 **ASCII 字典序** 拼接 `k1=v1&k2=v2...&key=<AppSecret>` 后计算 `HMAC-SHA256` 填入 `sign`：

```json
{
  "appId": "dolopay_main",
  "outTradeNo": "ORD_20261121_001",
  "channel": "alipay",
  "amount": "19.90",
  "productTitle": "Pro 永久授权",
  "attach": "userId=1024",
  "notifyUrl": "https://api.yoursite.com/webhooks/dolopay",
  "returnUrl": "https://yoursite.com/order/success",
  "sign": "<64位 HMAC-SHA256 十六进制签名>"
}
```

成功响应返回 `data.cashierUrl`，直接将买家跳转至该收银台链接即可。

### 2. 接收核销回调 (`notifyUrl`)

管理员在手机确认收款（或安卓监听自动核销）后，DoloPay 会向您的 `notifyUrl` 发送 `POST` JSON 请求，失败时自动按 **10s → 30s → 2m → 10m → 30m** 指数退避重试（每次重试均生成最新签名时间戳），并携带以下请求头供验签与幂等去重：
- `X-DoloPay-App-Id`
- `X-DoloPay-Timestamp`
- `X-DoloPay-Signature`（与下单一致的 `HMAC-SHA256` 签名）
- `Idempotency-Key`

---

## 五、 模块化扩展与按需裁剪指南

所有进阶能力均注册在 `src/core/pluginRegistry.ts`，**默认全部折叠关闭**。您既可以在管理后台「审批与接入 → 模块化扩展中心」一键开关，也可以通过 `.env`（`DOLOPAY_ENABLED_PLUGINS` / `DOLOPAY_DISABLED_PLUGINS`）预启用或彻底锁定屏蔽：

| 插件 ID | 功能说明 | 启用方式 |
| :--- | :--- | :--- |
| `unionpay` | 云闪付个人收款码渠道 | 后台开启（提供直达「收款码配置」快捷跳转），并上传图片或放入 `public/qrcodes/unionpay.png` |
| `bark` | Bark (iOS) 实时强提醒审批推送 | 后台开启，填入 `BARK_PUSH_URL` |
| `telegram` | Telegram Bot 带内联按钮审批通知 | 后台开启，填入 `TELEGRAM_BOT_TOKEN` & `TELEGRAM_CHAT_ID` |
| `epay` | **易支付兼容协议 (MD5)**，零代码对接独角数卡 / V2Board / WHMCS | 后台开启，创建易支付应用后把 `/api/v1/epay/`、PID、KEY 填入插件 |
| `stripe` | Stripe 风格时间戳签名 Webhook (`X-DoloPay-Signature: t=...,v1=...`) | 后台开启，新建 Stripe 协议应用 |
| `androidListener` | **安卓通知栏自动监听 Webhook** (`POST /api/v1/webhook/notify`) | 后台开启，配置 `DOLOPAY_ANDROID_SECRET` 与 Tasker/监听端 |
| `centFloat` | **并发分位金额浮动锁 (±0.01)**，解决同额并发自动匹配问题 | 建议在开启安卓自动监听且并发较高时开启 |

---

## 六、 给个人开发者的公网部署安全清单

1. **公网必须开启 HTTPS**：在 DoloPay（`127.0.0.1:3000`）前端套一层 Caddy 或 Nginx + HTTPS，生产模式自动附加 CSP / HSTS / `X-Content-Type-Options` / `X-Frame-Options` 安全头。
2. **设置 `PUBLIC_BASE_URL`、`DOLOPAY_ADMIN_PASSWORD` 与 `DOLOPAY_MASTER_KEY`**：
   - `PUBLIC_BASE_URL` 锁死发往手机的审批链接域名；
   - `DOLOPAY_ADMIN_PASSWORD`（≥ 12 位）避免首次启动窗口被抢先初始化，管理登录与口令修改接口内置防暴力破解限流与失败冷却保护；
   - `DOLOPAY_MASTER_KEY` 开启静态密钥 AES-256-GCM 加密，防止备份或磁盘泄露明文 SMTP/Bot/API 密钥。
3. **精准配置 `DOLOPAY_TRUST_PROXY`**：反代后方设为具体跳数（如 `1`），裸机直连保持 `false`。
4. **定期备份数据目录**：备份 `.data/`（或 Docker 卷 `/data`），切勿提交到公开仓库。

---

## 七、 常用运维与测试命令

```bash
# 运行核心引擎、安全校验与持久化单元测试
npm test

# TypeScript 类型检查与前端构建
npm run lint
npm run build
```

---

## 八、 开源许可 (License)

Copyright © 2026 **zpjio**. 本项目基于 [**MIT License**](./LICENSE) 开源。本软件按“原样（AS IS）”提供，部署者须自行确保业务符合当地法律法规及对应支付平台条款。
