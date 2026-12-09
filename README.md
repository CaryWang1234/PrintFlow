# XplorePrint

**FRC Team 11019 Xplore — 3D 打印机管理软件**

专为 FRC 队伍设计的 Bambu Lab 拓竹 3D 打印机集中管理平台，支持 **bambulabs_api** 和 **Raw MQTT** 双模式连接，提供实时监控、打印队列、耗材库存、FRC 零件管理、赛场工具、工具箱等功能。同生态还包含 **G3D（Git for 3D Prints）** 子功能，一个 GitHub 风格的 3D 打印件和 CAD 文件版本控制平台（支持 Fork / Diff / Merge）。另内置 **Agent 知识库**（向量检索，支持 PDF/TXT 文档）。界面支持中英双语（EN/ZH）切换。

---

## 技术栈

| 层级 | 技术 |
|------|------|
| 后端 | Python 3 + Flask + Flask-SocketIO |
| 打印机通信 | `bambulabs_api`（MQTT over TLS 端口 8883 / FTPS 端口 990 / RTSP 端口 6000） |
| Raw MQTT 模式 | `paho-mqtt` 直连（绕过 bambulabs_api 机型限制，支持 H2S/P2S 等新机型） |
| 前端 | 原生 HTML/CSS/JavaScript，深色主题 UI，中英双语 i18n |
| 实时推送 | WebSocket（SocketIO） |
| 数据持久化 | JSON 文件 + 文件系统存储 |
| Agent 知识库 | ChromaDB + sentence-transformers（`paraphrase-multilingual-MiniLM-L12-v2`） |

---

## 支持的机型

`X1 Carbon` / `X1` / `P1S` / `P1S Combo` / `P1P` / `P2S` / `A1` / `A1 Mini` / `H2D` / `H2S` / `H2C` / `X2D` / `A2L`

---

## 功能概览

### 仪表盘
- 打印机在线/离线/打印中/暂停/错误状态一览
- 喷嘴/热床/腔体实时温度显示
- 打印进度百分比、当前层数 / 总层数、剩余时间
- 全局统计：在线打印机数、队列任务数、历史打印数、耗材种类
- **顶栏快捷指示器**：打印机在线数、队列任务数、低库存预警铃铛（可点击跳转），毛玻璃背景 + 脉冲动画

### 打印机管理
- 添加 / 删除打印机（IP 地址 + 访问码 + 序列号）
- 一键连接 / 断开所有打印机
- 实时状态卡片（进度条、温度、文件信息、WiFi 信号）
- **Raw MQTT 模式**：对于 bambulabs_api 不支持的机型（如 H2S、P2S），可在添加打印机时勾选"强制原始 MQTT 模式"，系统将使用 `paho-mqtt` 直连通信，绕过库的机型限制

### 打印操作台
- 暂停 / 恢复 / 停止打印
- 喷嘴 / 热床温度调节
- **部件散热风扇** / **辅助风扇** / **机箱风扇** 三风扇独立控制（滑块 + 预设 + 应用按钮）
- 打印速度切换：**50%** / **100%** / **124%** / **166%**
- LED 开关
- 自定义 G-code 发送
- **操纵杆式 XYZ 轴移动**（±1mm / ±10mm 步长切换，十字键布局 + 归位按钮）
- 摄像头实时流预览
- **HMS 错误处理**：自动捕获打印机 HMS 错误码，一键跳转 Bambu Lab Wiki 查询解决方案

### AMS 预览
- 显示所有 AMS 单元插槽
- 耗材颜色、材料类型、剩余百分比
- **内存缓存 + 文件持久化**：AMS 数据缓存到 `data/ams_cache.json`，断连或重启后自动恢复
- **AMS 颜色编辑**：可手动修改 AMS 插槽显示颜色
- **AMS-耗材库同步**：将 AMS 插槽与耗材库存关联，自动扣减用量

### 文件管理
- 拖拽上传 `.gcode` / `.3mf` / `.gcode.3mf` 文件到打印机
- 通过 FTPS 协议传输，最大 200MB
- 文件列表浏览、远程打印启动、文件删除
- **服务器文件仓库**：上传文件到服务器本地存储，独立于打印机
- **文件上传进度条**：实时显示百分比、已上传/总大小、传输速度（MB/s）
- **打印机选择独立栏**：顶部全宽选择栏，含在线/离线状态指示

### 打印队列
- 添加打印任务到指定打印机
- 优先级排序、预估时间
- 关联 FRC 机器人、子系统、队员分配
- 零件状态标记（待打印 → 打印中 → 已完成 → 已装机）
- **手动拖拽排序**（拖拽手柄调整队列顺序）
- **智能排序**（按子系统分组 + 优先级 + 时间）
- **智能调度（奖惩机制）**：根据优先级(40%)、打印时长(25%)、打印机状态(20%)、子系统连续性(15%) 自动计算排分
- **G-code 自动解析**：上传队列文件时自动解析打印时间、材料用量、层数等信息

### 打印历史
- 打印记录列表（文件名、耗时、材料、层数、成败）
- 统计数据（成功率、总打印时长、材料用量）
- CSV 导出

### 耗材库存
- 耗材出入库管理
- 品牌、颜色、重量、价格记录
- 低库存预警
- 拓竹耗材预设数据库（`seed_bambu_filaments.py` 初始化）

### FRC 零件库
- 预置 FRC 常用零件模板（齿轮、轴承座、支架等）
- 推荐材料、填充率、壁厚、预估时间
- 按类别筛选
- 零件文件管理（上传/下载 `.gcode` / `.3mf` 文件，支持打印机型号和版本标记）

### 零件状态看板
- 按机器人查看所有零件状态
- 看板列：待打印 → 打印中 → 已完成 → 已装机
- 拖拽更新状态

### 机器人管理
- 多机器人追踪（比赛机器人 / 练习机器人）
- 支持按年份、类型分类

### 比赛管理
- 添加比赛信息（名称、日期、地点）
- 比赛倒计时显示
- **TBA 数据同步**：从 The Blue Alliance 自动拉取比赛数据
  - 资格赛 / 淘汰赛战绩（W-L-T）
  - 排名、CCWM（Calculated Contribution to Winning Margin）
  - 联盟信息（联盟编号 + Pick / 队长）
  - 赛事奖项
  - 一键同步，数据持久化到比赛档案
  - 支持手动覆盖/补充数据

### 温度历史图表
- 每个打印机的喷嘴 / 热床 / 腔体温度曲线
- 最近 200 条记录

### 赛场工具
- **SD 卡导出**：检测可移动磁盘，将服务器文件批量导出到 SD 卡，解决赛场无网络时拓竹云打印不可用的问题
- **赛前检查**：一键检查所有打印机状态（在线/离线/错误/HMS 码）及服务器文件数量
- **赛场清单**：出发前检查清单（10 项），勾选状态自动保存，刷新不丢失
- **导出路径自定义**：在设置中配置 SD 卡导出目标文件夹，支持多级路径和根目录导出

### 工具箱
- **文件夹树形结构**：类似本地文件管理器，支持文件夹嵌套
- **面包屑路径导航**：点击任意层级快速跳转
- **内置打印机维基**：预置 H2S / P2S / A1 / P1P/P1S / X1 的 Bambu Lab Wiki 链接，默认存放于 `/打印机` 文件夹
- **自定义链接**：添加任意工具网页链接到当前文件夹
- **路径搜索**：递归搜索所有文件夹和链接的名称/URL
- **数据持久化**：树结构和链接保存到 `localStorage`

### HMS 错误码图书馆
- 内置 HMS 错误码数据库（`hms_codes.json`），包含错误描述和适配机型
- 支持按错误码、描述、机型搜索过滤
- 在设置页可在线查阅

### Agent 知识库
- **向量检索**：基于 ChromaDB + sentence-transformers 的语义搜索
- **文档上传**：支持 `.pdf` / `.txt` 文件，自动分块、生成嵌入向量
- **后台索引**：文件上传后异步索引，可实时查看索引进度
- **语义查询**：自然语言提问，返回最相关的文档片段（含相似度评分）
- **知识库导出**：一键导出完整知识库为 JSON
- **嵌入模型**：`paraphrase-multilingual-MiniLM-L12-v2`（支持中英双语）

### G3D — Git for 3D Prints
- **版本控制**：类似 GitHub 的项目管理平台，专为 3D 打印件和 CAD 文件设计
- **项目创建/编辑/删除**：支持项目名称、描述、可见性（Public/Private）
- **文件暂存与提交**：拖拽上传 → 暂存区 → 填写 commit message → 提交
- **提交历史**：时间线展示完整提交记录，支持查看每次提交的文件
- **文件管理**：文件列表浏览、下载、单独删除
- **README 文档**：Markdown 编辑器，支持独立编辑保存
- **装配体信息**：记录多个装配体（名称、零件清单、备注说明），支持增删改
- **标签系统**：项目标签（整体替换更新），支持按标签筛选
- **搜索过滤**：实时搜索项目名称和描述
- **统计栏**：文件数、提交数、分支、更新时间
- **项目 Fork**：一键 Fork 项目，复制文件、提交历史和装配体信息
- **Diff 对比**：查看两个项目之间的文件差异（新增/修改/删除）
- **Merge 合并**：将源项目变更合并到目标项目，自动生成合并提交
- **支持格式**：`.stl` `.3mf` `.step` `.stp` `.gcode` `.f3d` `.scad` `.obj` `.amf` `.glb` `.gltf` `.sldprt` `.sldasm`
- **管理员密钥保护**：删除项目/文件/提交需输入管理员密钥，密钥以加盐 SHA-256 哈希存储，源码泄露也无法还原

### 安全机制
- **管理员密钥**：所有破坏性操作（删除项目/文件/提交）需输入密钥验证
- **加盐哈希存储**：密钥明文不存储于源码，仅保留 `SHA-256(key + salt)` 哈希值
- **密钥管理工具**：`flask set-admin-key` CLI 命令交互式修改密钥
- **用户认证系统**（WAN 模式）：用户名/密码登录，SHA-256 加盐哈希存储，首次使用需创建管理员账户

### 系统日志
- **彩色控制台输出**：DEBUG(灰) / INFO(绿) / WARNING(黄) / ERROR(红) / CRITICAL(红底白字)
- **文件日志**：自动写入 `data/logs/xploreprint.log`，轮转备份（5MB × 5 文件，Windows 安全轮转）
- **在线查看**：在设置页查看最近 200 行日志，支持增量加载
- **日志导出**：一键下载完整日志文件
- **日志清空**：一键清除所有日志文件及备份

### 设置
- SD 卡导出路径配置
- 系统日志查看与导出
- **主题外观**：深色 / 浅色 / 跟随系统，按客户端 IP 持久化存储至服务器
- **语言切换**：界面支持中文 / English 双语，在设置中一键切换
- **队伍信息**：读取 `TEAM.md` 文件并以 Markdown 格式渲染展示，支持管理员密钥编辑
- **打印品质检**：基于 CV 模型（`localhost:5001`）的实时异常检测
  - 仪表盘底部弹出窗口显示最新结果
  - 独立「打印质检」页面：选择打印机拍照 / 拖拽上传图片 → 识别
  - 自动质检：可配置间隔，仅对打印中设备生效，异常时 Toast 通知
  - 历史记录：最近 50 条识别结果，可回溯查看
- **CV 模型延迟测试**：一键测试与 CV 质检模型的网络延迟
- **诊断测试**：服务器延迟、打印机 MQTT 延迟测试

### 键盘快捷键
- **导航快捷键**：`Ctrl+1`/`Alt+D` 仪表盘、`Ctrl+2`/`Alt+Q` 队列、`Ctrl+3`/`Alt+F` 文件管理、`Ctrl+4`/`Alt+O` 操作面板、`Ctrl+5`/`Alt+H` 历史
- **打印机操作**：`Space` 暂停/恢复打印（仪表盘页）、`Ctrl+Shift+C` 连接所有打印机、`Ctrl+Shift+A` 添加打印机
- **队列管理**：`Ctrl+N` 添加队列任务
- **全局功能**：`Ctrl+K` 返回仪表盘、`Ctrl+,` 设置、`Ctrl+/` 或 `?` 显示快捷键帮助、`F5` 刷新数据、`Esc` 关闭弹窗
- 所有快捷键均支持 Windows（Ctrl）和 macOS（Cmd/Meta）修饰键
- 输入框获得焦点时自动禁用快捷键，避免冲突

### 广域网远程访问（WAN Mode）
- 支持通过端口转发 + Caddy 反向代理实现公网访问
- 内置用户认证系统（用户名/密码登录，SHA-256 加盐哈希存储）
- WebSocket 兼容（Caddy 配置自动处理 Upgrade 请求）
- 部署工具：`python WANmode/setup_wan.py` 交互式配置
- 激活方式：设置环境变量 `WAN_MODE=1` 或创建 `data/wan_mode` 标记文件

---

## 快速开始

### 环境要求

- Python 3.10+
- 网络需能访问打印机（局域网）

### 安装

```bash
git clone <repo-url>
cd XplorePrint
pip install -r requirements.txt
```

### 配置

#### 1. 打印机配置（`config.json`）

仓库只提供 `config.example.json`，复制后编辑（在界面中添加打印机时也会自动生成）：

```bash
cp config.example.json config.json
```

```json
{
  "printers": [
    {
      "id": "printer_1",
      "name": "My-X1C",
      "model": "X1 Carbon",
      "ip_address": "192.168.1.100",
      "access_code": "YOUR_ACCESS_CODE",
      "serial_number": "YOUR_SERIAL_NUMBER",
      "force_raw_mode": false,
      "mqtt_port": 8883,
      "ftp_port": 990,
      "video_port": 6000
    }
  ]
}
```

> `config.json` 内含访问码和序列号，已加入 `.gitignore`，请勿提交。

> 访问码可在打印机屏幕「设置 → 网络 → 局域网模式」中获取。
>
> `force_raw_mode`：对于 bambulabs_api 不支持的机型（如 H2S、P2S），设为 `true` 将使用 Raw MQTT 模式直连通信。
>
> `mqtt_port` / `ftp_port` / `video_port`：每台打印机可独立配置通信端口，默认分别为 8883 / 990 / 6000。

#### TBA 配置（可选）

在比赛管理设置页中配置 TBA API Key，用于从 The Blue Alliance 同步赛事数据。也可手动编辑 `config.json`：

```json
{
  "tba_api_key": "your-tba-api-key-here"
}
```

> API Key 可在 [The Blue Alliance](https://www.thebluealliance.com/account) 注册获取。

#### 2. 环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `PORT` | HTTP 服务端口 | `5000` |
| `DEBUG` | 调试模式（`1` 启用） | `0` |
| `WAN_MODE` | 广域网模式（`1` 启用用户认证） | 空 |
| `SECRET_KEY` | Flask Session 密钥（生产环境建议设置） | 随机生成 |
| `HF_ENDPOINT` | HuggingFace 镜像地址（知识库嵌入模型下载） | `https://hf-mirror.com` |

### 启动

```bash
python app.py
```

访问 `http://localhost:5000`

### 管理员密钥设置

```bash
flask set-admin-key
```

按提示输入新密钥，工具会自动更新 `app.py` 中的哈希值。

> 开源版默认未设置管理员密钥（哈希为空），不设置时 G3D 管理员操作会被拒绝，首次使用前请先运行上述命令。

---

## 项目结构

```
XplorePrint/
├── app.py                          # Flask 主应用 + API 路由
├── set_admin_key.py                # 管理员密钥设置工具（独立脚本）
├── seed_bambu_filaments.py         # 拓竹耗材数据库初始化脚本
├── TEAM.md                         # 队伍信息（Markdown 格式，在设置页渲染展示）
├── config.example.json             # 打印机配置示例（复制为 config.json 后使用）
├── requirements.txt                # Python 依赖
├── data/                           # 持久化数据目录
│   ├── logs/
│   │   └── xploreprint.log         # 应用日志（轮转备份）
│   ├── storage/                    # 服务器文件仓库
│   ├── g3d/                        # G3D 项目数据
│   │   ├── projects.json           # 项目元数据
│   │   └── <project_id>/           # 各项目数据目录
│   │       ├── latest/             # 当前文件
│   │       ├── <commit_id>/        # 各次提交的文件
│   │       ├── staging/            # 暂存区文件
│   │       ├── commits.json        # 提交历史
│   │       └── assembly.json       # 装配体信息
│   ├── queue_files/                # 打印队列文件缓存
│   ├── knowledge_base/             # Agent 知识库
│   │   ├── files/                  # 上传的文档
│   │   └── vector_db/              # ChromaDB 向量数据
│   ├── history.json                # 打印历史
│   ├── queue.json                  # 打印队列
│   ├── filaments.json              # 耗材库存
│   ├── competitions.json           # 比赛信息
│   ├── parts_library.json          # FRC 零件库
│   ├── bambu_presets.json          # 拓竹耗材预设
│   ├── theme_preferences.json      # 主题偏好
│   └── ams_cache.json              # AMS 数据缓存
├── printermanager/
│   ├── __init__.py
│   ├── models.py                   # 数据模型（Printer, QueueItem, FilamentStock, G3DProject 等）
│   ├── bambu_client.py             # bambulabs_api 封装（MQTT/FTPS/RTSP）
│   ├── raw_mqtt_client.py          # Raw MQTT 客户端（paho-mqtt 直连，绕过库机型限制）
│   ├── tba_client.py               # TBA API 客户端（赛事战绩/排名/奖项数据拉取）
│   ├── printermanager.py           # 核心管理器（连接、队列、历史、库存、FRC）
│   ├── g3d_manager.py              # G3D 版本控制管理器
│   ├── gcode_parser.py             # G-code 解析器（提取打印时间/材料/层数/尺寸）
│   ├── knowledge_base.py           # Agent 知识库管理器（ChromaDB + sentence-transformers）
│   └── hms_codes.json              # HMS 错误码数据库
├── HMS_trans/
│   ├── HMSindex.html               # HMS 错误码查询工具页面
│   ├── hms_codes.json              # HMS 错误码翻译数据
│   └── parse_hms.py                # HMS 错误码解析脚本
├── WANmode/
│   ├── Caddyfile                   # Caddy 反向代理配置模板
│   ├── deploy.txt                  # WAN 模式部署指南
│   └── setup_wan.py                # WAN 模式交互式配置工具
└── web/
    ├── templates/
    │   ├── index.html              # 主页面模板（SPA）
    │   └── login.html              # 登录页面模板
    └── static/
        ├── css/
        │   └── style.css           # 样式表（CSS 变量主题）
        └── js/
            ├── app.js              # 前端应用逻辑
            └── i18n.js             # 中英双语国际化翻译数据
```

---

## API 概览

### 认证与安全
| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/auth/login` | 用户登录（WAN 模式） |
| POST | `/api/auth/logout` | 用户登出 |
| GET | `/api/auth/status` | 获取认证状态及 WAN 模式状态 |
| POST | `/api/auth/setup` | 创建初始管理员（仅首次、无用户时可用） |
| POST | `/api/admin/verify` | 验证管理员密钥 |
| POST | `/api/admin/passwd` | 修改管理员密钥 |

### 打印机管理
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/printers` | 获取所有打印机状态 |
| POST | `/api/printers` | 添加打印机 |
| DELETE | `/api/printers/<id>` | 移除打印机 |
| POST | `/api/printers/<id>/connect` | 连接打印机 |
| POST | `/api/printers/<id>/disconnect` | 断开打印机 |
| POST | `/api/connect_all` | 连接所有打印机 |
| POST | `/api/disconnect_all` | 断开所有打印机 |
| POST | `/api/printers/<id>/command` | 发送控制指令 |
| GET | `/api/printers/<id>/temperature` | 温度历史 |
| GET | `/api/printers/<id>/ams` | AMS 状态 |
| GET | `/api/printers/<id>/files` | 文件列表 |
| POST | `/api/printers/<id>/upload` | 上传文件到打印机 |
| POST | `/api/printers/<id>/print` | 启动打印 |
| DELETE | `/api/printers/<id>/files/<name>` | 删除打印机文件 |
| GET | `/api/printer/<id>/hms` | 获取 HMS 错误码及 Wiki 链接 |
| GET | `/api/printers/<id>/camera` | 获取摄像头 RTSP URL |
| GET | `/api/printers/<id>/snapshot` | 获取摄像头实时快照（JPEG） |
| GET | `/api/printers/<id>/video` | 摄像头视频流 |
| GET | `/api/stats` | 全局统计数据 |
| GET | `/api/messages` | 系统消息 |

### AMS-耗材库同步
| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/printers/<id>/ams/sync` | 同步 AMS 数据到耗材库 |
| POST | `/api/printers/<id>/ams/<tray_id>/link` | 关联 AMS 插槽与耗材 |
| DELETE | `/api/printers/<id>/ams/<tray_id>/link` | 取消关联 |
| GET | `/api/printers/<id>/ams/links` | 获取 AMS 关联列表 |
| POST | `/api/printers/<id>/ams/deduct` | 扣减耗材用量（按克） |
| POST | `/api/printers/<id>/ams/color` | 设置 AMS 插槽显示颜色 |

### 打印质检
| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/inspect/predict` | 上传快照 → CV 模型 → 异常检测 |
| GET | `/api/inspect/health` | CV 模型健康检查 |
| GET | `/api/inspect/latency` | CV 模型延迟测试 (RTT) |

### 文件存储
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/storage/files` | 获取服务器文件列表 |
| POST | `/api/storage/upload` | 上传文件到服务器存储 |
| DELETE | `/api/storage/files/<filename>` | 删除服务器文件 |
| POST | `/api/storage/send-to-printer` | 发送服务器文件到打印机 |
| POST | `/api/storage/print` | 从服务器存储直接打印 |

### 打印队列
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/queue` | 获取打印队列（可选 `?printer_id` 过滤） |
| POST | `/api/queue` | 添加队列任务 |
| DELETE | `/api/queue/<queue_id>` | 移除队列任务 |
| PUT | `/api/queue/<queue_id>` | 更新队列任务 |
| POST | `/api/queue/clear` | 清空队列（可选 `?printer_id`） |
| POST | `/api/queue/sort` | 队列排序（`default` / `smart`） |
| POST | `/api/queue/reorder` | 手动拖拽重排队列 |
| POST | `/api/queue/upload` | 上传队列文件（自动 G-code 解析） |

### 智能调度
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/schedule/preview` | 智能调度排分预览 |
| POST | `/api/schedule/apply` | 应用智能调度排序 |
| POST | `/api/schedule/start` | 确认开打 |

### G-code 解析
| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/gcode/analyze` | 解析 G-code 文件（提取打印时间/材料/层数） |

### 打印历史
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/history` | 获取打印历史（可选 `?limit`） |
| GET | `/api/history/stats` | 历史统计数据 |
| GET | `/api/history/export` | 导出 CSV |
| POST | `/api/history/clear` | 清空历史 |

### 耗材库存
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/filaments` | 耗材列表 |
| POST | `/api/filaments` | 添加耗材 |
| DELETE | `/api/filaments/<id>` | 删除耗材 |
| PUT | `/api/filaments/<id>` | 更新耗材信息 |
| POST | `/api/filaments/<id>/use` | 扣减耗材用量 |
| GET | `/api/filament-presets` | 拓竹耗材预设列表 |

### FRC 机器人管理
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/robots` | 机器人列表 |
| POST | `/api/robots` | 添加机器人 |
| DELETE | `/api/robots/<id>` | 删除机器人 |

### FRC 零件库
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/parts/library` | 零件库列表（可选 `?category` 过滤） |
| POST | `/api/parts/library` | 添加零件模板 |
| PUT | `/api/parts/library/<id>` | 更新零件模板 |
| DELETE | `/api/parts/library/<id>` | 删除零件模板 |
| POST | `/api/parts/library/<id>/files` | 上传零件文件（`.gcode` / `.3mf`） |
| DELETE | `/api/parts/library/<id>/files/<path>` | 删除零件文件 |
| GET | `/api/parts/files/<id>/<filename>` | 下载零件文件 |
| GET | `/api/parts/categories` | 获取零件分类列表 |
| GET | `/api/parts/board` | 零件状态看板（可选 `?robot_id`） |
| PUT | `/api/parts/<queue_id>/status` | 更新零件状态 |

### 比赛管理
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/competitions` | 比赛列表 |
| POST | `/api/competitions` | 添加比赛 |
| DELETE | `/api/competitions/<id>` | 删除比赛 |
| POST | `/api/competitions/<id>/tba/sync` | 从 TBA 同步比赛数据（战绩/排名/CCWM/联盟/奖项） |

### TBA 集成
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/tba/config` | 获取 TBA API Key 配置状态 |
| POST | `/api/tba/config` | 设置 TBA API Key |
| GET | `/api/tba/events?year=2025` | 获取指定年份 TBA 赛事列表 |
| POST | `/api/tba/import` | 从 TBA 导入比赛 `event_key` |

### 赛场工具
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/competition/drives` | 检测可移动磁盘（SD 卡/USB） |
| POST | `/api/competition/export` | 导出文件到 SD 卡 |
| GET | `/api/competition/health` | 赛前健康检查（打印机状态 + 文件数量） |

### 主题与队伍信息
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/theme` | 获取当前客户端主题偏好 |
| POST | `/api/theme` | 设置主题偏好 `{"theme":"light\|dark\|auto"}` |
| GET | `/api/team-info` | 获取队伍信息（`TEAM.md` 渲染为 HTML） |
| PUT | `/api/team-info` | 更新队伍信息（需管理员密钥） |

### 系统日志
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/logs/view?lines=200` | 查看最近 N 行日志 |
| GET | `/api/logs/download` | 下载完整日志文件 |
| POST | `/api/logs/clear` | 清空所有日志文件及备份 |

### 诊断
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/diagnostics/ping` | 服务器心跳检测 |
| POST | `/api/diagnostics/printer-latency` | 打印机 MQTT 延迟测试 |

### HMS 错误码图书馆
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/hms-library` | 获取 HMS 错误码数据库（可选 `?search` 过滤） |

### Agent 知识库
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/knowledge/status` | 知识库状态（初始化状态、文件数、向量数） |
| GET | `/api/knowledge/files` | 已索引文件列表 |
| POST | `/api/knowledge/upload` | 上传文档（`.pdf` / `.txt`，后台自动索引） |
| DELETE | `/api/knowledge/file/<filename>` | 删除文档及其向量 |
| POST | `/api/knowledge/query` | 语义查询 `{"query":"...", "top_k":5}` |
| GET | `/api/knowledge/indexing` | 获取索引任务进度 |
| GET | `/api/knowledge/export` | 导出知识库为 JSON |

### G3D — Git for 3D Prints
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/g3d/projects` | 获取所有项目列表 |
| POST | `/api/g3d/projects` | 创建新项目 |
| GET | `/api/g3d/projects/<id>` | 获取项目详情（含文件、提交、装配体） |
| PUT | `/api/g3d/projects/<id>` | 更新项目信息（名称/描述） |
| DELETE | `/api/g3d/projects/<id>` | 删除项目（需管理员密钥） |
| GET | `/api/g3d/projects/<id>/commits` | 获取提交历史 |
| POST | `/api/g3d/projects/<id>/commits` | 创建提交（提交暂存区文件） |
| DELETE | `/api/g3d/projects/<id>/commits/<commit_id>` | 删除提交（需管理员密钥） |
| GET | `/api/g3d/projects/<id>/commits/<commit_id>/files` | 获取某次提交的文件列表 |
| POST | `/api/g3d/projects/<id>/upload` | 上传文件到暂存区 |
| GET | `/api/g3d/projects/<id>/staging` | 获取暂存区文件列表 |
| DELETE | `/api/g3d/projects/<id>/staging` | 清空暂存区 |
| DELETE | `/api/g3d/projects/<id>/staging/<filename>` | 移除暂存区单个文件 |
| DELETE | `/api/g3d/projects/<id>/files/<filename>` | 删除当前文件（需管理员密钥） |
| GET | `/api/g3d/projects/<id>/download/<filename>` | 下载文件（可选 `?commit_id`） |
| PUT | `/api/g3d/projects/<id>/readme` | 更新项目 README |
| PUT | `/api/g3d/projects/<id>/visibility` | 更新可见性（`public` / `private`） |
| PUT | `/api/g3d/projects/<id>/tags` | 更新标签列表 |
| GET | `/api/g3d/projects/<id>/assembly` | 获取装配体列表 |
| POST | `/api/g3d/projects/<id>/assembly` | 添加装配体 |
| PUT | `/api/g3d/projects/<id>/assembly/<assembly_id>` | 更新装配体 |
| DELETE | `/api/g3d/projects/<id>/assembly/<assembly_id>` | 删除装配体 |
| POST | `/api/g3d/projects/<id>/fork` | Fork 项目（可选 `{"name":"新名称"}`） |
| GET | `/api/g3d/projects/<source_id>/diff/<target_id>` | 查看两项目文件差异 |
| POST | `/api/g3d/projects/<target_id>/merge` | 合并源项目到目标 `{"source_id":"...", "message":"..."}` |

### 系统管理
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/admin/status` | 系统状态（主机名、OS、Python 版本、日志大小） |
| GET | `/api/admin/config` | 当前配置（打印机列表、数据目录、端口） |
| GET | `/api/admin/disk` | 磁盘使用情况 |
| GET | `/api/admin/datadir` | 数据目录内容概览 |
| GET | `/api/admin/logs/tail` | 增量日志读取（`?offset=0`） |

---

## 部署指南

### 局域网模式（默认）

直接运行 `python app.py`，通过 `http://<局域网IP>:5000` 访问。

### 广域网模式（WAN Mode）

1. **运行配置工具**：
   ```bash
   python WANmode/setup_wan.py
   ```

2. **启用 WAN 模式**：
   - 设置环境变量 `WAN_MODE=1`，或
   - 创建标记文件 `data/wan_mode`

3. **配置 Caddy 反向代理**：
   ```
   # 域名方式（自动 HTTPS，推荐）
   your-domain.com {
       reverse_proxy localhost:5000
   }

   # IP 方式（自签名证书）
   :443 {
       tls internal
       reverse_proxy localhost:5000
   }
   ```
   Caddy 自动处理 WebSocket Upgrade 请求。

4. **端口转发**：在路由器上将公网端口转发到运行 Caddy 的机器。

---

## 日志系统

- **双输出**：彩色控制台（DEBUG 级别）+ 文件日志（`data/logs/xploreprint.log`）
- **轮转策略**：5MB × 5 文件，Windows 安全轮转（`shutil.copy` + `os.remove` 替代 `os.rename`）
- **日志格式**：`时间戳 [级别] 模块: 消息`
- **噪音抑制**：`bambulabs_api` 和 `paho` 库日志自动降级为 WARNING
- **高频轮询降级**：`/api/stats`、`/api/diagnostics/ping` 等高频端点日志降级为 DEBUG

---

## 依赖

```
flask==3.1.0
flask-socketio==5.4.1
bambulabs_api>=2.6.0
paho-mqtt>=2.0.0
python-dotenv==1.0.1
requests>=2.28.0
chromadb>=0.5.0
sentence-transformers>=3.0.0
pypdf>=4.0.0
langchain-text-splitters>=0.2.0
```

---

## 队伍信息

**FRC Team 11019 — Xplore**

"Xplore never stops exploring."
