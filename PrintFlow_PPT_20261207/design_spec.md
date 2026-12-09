<!-- ppt-master-schema: design-spec/v1 -->
# PrintFlow_PPT_20261207 - Design Spec

## I. Project Information

| Item | Value |
| --- | --- |
| Project Name | PrintFlow_PPT_20261207 |
| Canvas Format | ppt169 (1280 × 720, 16:9) |
| Page Count | 13 |
| Primary Language | zh-CN |
| Target Audience | 参加本次科创/AI 创意赛事的评委老师，具备理工与信息科技背景，关注作品是否来自真实需求、技术实现是否可信、以及是否具备推广价值。 |
| Communication Intent | 先讲清作品源自机器人备赛中的真实痛点，再展示系统已经能做什么以及我与 AI 各自承担什么，最后论证它为什么可以推广到机器人比赛之外的场景。顺序上先建立可信度，再谈推广。 |
| Desired Audience Outcome | 评委理解作品来源真实、实现可信，看得到它在学校创客空间与打印农场等场景的推广空间，并接受目前尚未完成的部分是有边界而非缺失。 |
| Core Message / Ask / Action | PrintFlow 从机器人备赛的多打印机协作问题出发，抽象出设备、文件、任务、对象、责任人、版本六个与场景无关的要素，因此可以落到学校创客空间与打印农场；AI 承担实现，判断与验证由我完成。 |
| Delivery Context | 主要为有主讲的 8 分钟现场答辩，配 2 分钟问答；次要为评委赛后独立翻阅同一份文件。 |
| Artifact Afterlife | 作为参赛提交材料与评审依据，并留作项目后续迭代和对外介绍时的统一版本。 |
| Reading Mode | balanced |
| Content Strategy | 来源材料与大纲中的事实和结构优先保留；允许在来源范围内重组节奏、补充过渡与标题措辞，不引入未经验证的新事实。 |
| Design Style | 证据栅格 — 白底瑞士栅格配编辑式细规则，真实界面截图作为证据主体 |
| AI Image Acquisition Path | not applicable（确认的图像来源只有 provided） |
| Generation Mode | split |
| Spec Refinement | disabled |
| Speaker Notes | enabled — 用户明确要求「生成PPT并配稿」，且最终 Stage-2 proactive_speaker_notes 为 true |
| Custom Animations | disabled — 最终 Stage-2 proactive_custom_animations 为 false，工作流默认 |
| Narration Audio | disabled — 最终 Stage-2 proactive_narration_audio 为 false，工作流默认 |
| Created Date | 2026-12-07 |

## II. Canvas Specification

| Property | Value |
| --- | --- |
| Format | ppt169 |
| Dimensions | 1280 × 720 |
| viewBox | `0 0 1280 720` |
| Margins | 左右 64 px，上下 48 px |
| Content Area | x 64–1216，y 48–672（1152 × 624） |

## III. Visual Theme

### Theme Style

- **Mode**: custom
- **Mode References**: narrative, pyramid
- **Mode Behavior**: 以 narrative 作为整篇骨架，按备赛现场、真实混乱、做出系统、转折抽象、推广场景、诚实边界推进，标题写成推进剧情的判断句；在转折页与诚实边界页各设一次 pyramid 式结论闸门，先给判断再展开证据，其余页面不套用结论先行的模板。
- **Visual style**: custom
- **Visual Style References**: swiss-minimal, editorial
- **Visual Style Behavior**: 由 swiss-minimal 负责精确栅格、大留白与零装饰的平面结构，editorial 负责细规则、眉题与边注的层级；真实截图作为证据板挂在栅格上，不加阴影与渐变，色彩只标记结构与强调。
- **Theme**: 证据栅格 — 一条贯穿全篇的左侧基线规则加上眉题编号，页面由栅格与细规则分层，真实截图是唯一的视觉证据来源。
- **Tone**: 克制、可核查、就事论事；不煽情，不夸大。

### Color Scheme

| Role | HEX | Purpose |
| --- | --- | --- |
| Background | #FFFFFF | 页面底色 |
| Secondary background | #F2F5F8 | 证据板底、分组底色 |
| Primary | #17324D | 标题、关键结构线、结论强调 |
| Accent | #E08A1E | 全篇唯一强调色，只标记「当前这一步」「核心结论」「待补」 |
| Secondary accent | #4C7FA6 | 次级标签、图注标记、状态链次级节点 |
| Body text | #1E2833 | 正文 |
| Secondary text | #5A6876 | 眉题、图注、脚注、页码 |
| Divider | #D9E0E7 | 细规则、分栏线、表格线 |
| Surface | #F7F9FB | 面板抬升底色（比 secondary background 更轻） |
| Grid | #E8EDF2 | 栅格细线，比 divider 更浅 |

## IV. Typography System

### Font Plan

| Role | Character (Reference) | Primary | English if non-English | Fallback tail |
| --- | --- | --- | --- | --- |
| Title | 无衬线、重量对比明确、字距紧凑 | Microsoft YaHei | Arial | sans-serif |
| Body | 中性无衬线、阅读舒适 | Microsoft YaHei | Arial | sans-serif |

- **Title stack**: Microsoft YaHei, Arial, sans-serif
- **Body stack**: Microsoft YaHei, Arial, sans-serif

### Font Size Hierarchy

| Purpose | Anchor Size (px) |
| --- | ---: |
| Body | 24 |
| Title | 42 |
| Subtitle | 32 |
| Annotation | 18 |
| Lead | 30 |
| Display | 72 |
| Footnote | 16 |

## V. Layout Principles

### Deck-wide Direction

- **Hierarchy direction**: 眉题（页序与章节标记）→ 结论式标题 → 一句话核心判断 → 证据（截图 / 表格 / 卡片）→ 图注。视线自左上进入，沿左侧基线规则向下，证据区永远在标题判断之下。
- **Composition tendency**: 每页只承载一个判断；证据与判断并置而不是堆叠；对称只在真正的对照页出现，其余页面保持非对称栅格。
- **Cross-page continuity**: 左侧基线规则、眉题编号、页脚页码全篇固定；六个要素在 P08 的对照表中一次给出，P09 的场景沿用同一组要素名称与同一套编号，形成可追踪的连续性。
- **Spacing posture**: 随 page_rhythm 变化；anchor 与 breathing 页留白显著大于 dense 页，但基线与页边距不变。
- **Spacing anchors**: 页边距 64 px，区块间距 32 px，分栏间距 24 px，圆角 0 px，正文行距 36 px。

## VI. Icon Usage Specification

- **Primary bundled library**: tabler-outline
- **Stroke Width**: 2

| Icon Path | Suitable Scenarios |
| --- | --- |
| `tabler-outline/printer` | 设备、打印中状态、打印农场场景 |
| `tabler-outline/device-desktop` | 设备要素、系统整体、网页形态 |
| `tabler-outline/file` | 文件要素、切片文件 |
| `tabler-outline/folder` | 文件管理、服务器仓库 |
| `tabler-outline/list-check` | 任务要素、队列、待办清单 |
| `tabler-outline/list-details` | 任务明细、功能清单 |
| `tabler-outline/layout-board` | 零件看板、状态看板 |
| `tabler-outline/git-branch` | 版本要素、提交历史 |
| `tabler-outline/git-merge` | 版本对比与合并 |
| `tabler-outline/checklist` | 交付前检查、成果核对 |
| `tabler-outline/clock` | 预计剩余时间、状态链中的等待 |
| `tabler-outline/package` | 对象要素、零件、成品 |
| `tabler-outline/box` | 对象要素的通用容器表达 |
| `tabler-outline/user` | 责任人要素、作者 |
| `tabler-outline/users` | 团队、班级、多账号与角色 |
| `tabler-outline/school` | 学校创客空间与科创中心场景 |
| `tabler-outline/building-factory` | 打印农场与小型代工场景 |
| `tabler-outline/flask` | 培训机构与实验室场景 |
| `tabler-outline/alert-triangle` | 任务遗漏、风险、待验证 |
| `tabler-outline/copy` | 重复打印 |
| `tabler-outline/versions` | 文件版本混淆 |
| `tabler-outline/settings` | 可配置项、优先级权重可调 |
| `tabler-outline/language` | 术语可配置 |
| `tabler-outline/arrow-right` | 状态链推进、路线图下一步 |
| `tabler-outline/circle-check` | 已实现、已完成 |
| `tabler-outline/brain` | AI 侧的辅助作用 |
| `tabler-outline/sparkles` | AI 生成与修改 |
| `tabler-outline/robot` | AI 角色、机器人语境 |
| `tabler-outline/target` | 核心结论、关键判断 |
| `tabler-outline/clipboard-list` | 试用记录、待验证指标 |

## VII. Visualization Reference List

| Page | Family | Template | Usage |
| --- | --- | --- | --- |
| P08 | table | record_table | 把六个通用要素逐行对照「PrintFlow 里怎么实现 / 备赛时怎么说 / 换个场景怎么叫」三列固定字段 |
| P10 | table | record_table | 按「管的东西 / 回答的问题 / 改得动吗 / 跑在哪」四个维度并列对比拓竹农场管家与 PrintFlow |

## VIII. Image Resource List

| Filename | Dimensions | Ratio | Purpose | Type | Image pattern | Crop Policy | Acquire Via | Status | Reference | text_policy | page_role |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| image_003.png | 1555×883 | 1.76 | P01 封面主视觉：打印队列界面，证明「多设备多任务」是真实存在的界面 | Screenshot | 作为封面右侧或下方的证据板，占据页面主要面积，标题与副标题压在留白一侧 | no-crop | user | Existing | 完整保留队列条目与按钮，不裁掉任何一行任务 | none | hero_page |
| image_001.png | 2274×1279 | 1.78 | P03 起点页主视觉：机器人备赛现场真实照片 | Photo | 大幅面现场照片占据页面主体，七个问题以标签形式叠在照片的安静区域 | adaptive | user | Existing | 人物在画面中部偏左，右侧台面与打印机是安静区，可承载标签；不裁掉人物 | none | hero_page |
| image_002.jpeg | 1920×1008 | 1.90 | P04 产品页证据：系统首页，展示多台设备状态集中可见 | Screenshot | 右侧证据板，上方与左侧保留页面标题与功能清单 | adaptive | user | Existing | 裁掉浏览器标签栏与地址栏（画面顶部约 130 px 的浏览器外框），只保留应用视口；应用视口左上角的品牌标识区域必须用与该区域底色一致的原生色块完整覆盖，并在色块上标注 PrintFlow | none | local |
| image_004.jpeg | 1280×720 | 1.78 | P05 证据：文件管理与上传界面，代表「文件」这一端 | Screenshot | 左侧证据板，与右侧状态链并置 | adaptive | user | Existing | 保留上传区与文件条目；屏幕左上角的应用品牌标识区域与浏览器标签栏中的项目名区域必须用原生色块完整覆盖并标注 PrintFlow；画面右下角自带的说明字幕可裁掉 | none | local |
| image_005.jpeg | 1920×1008 | 1.90 | P07 证据：AI 辅助开发记录，证明共创过程真实发生 | Screenshot | 右侧证据板，与左侧三个插曲卡片并置 | adaptive | user | Existing | 裁到中部对话区域（去掉左侧文件树与底部状态栏），该裁切同时去除底部左侧出现的项目名；保留「由 AI 生成」与工具调用痕迹作为证据 | none | local |

## IX. Content Outline

### Part 1: 问题从哪里来

#### Slide 01 - 封面

- **Audience move**: 不知道这是什么作品 → 知道它叫 PrintFlow、来自机器人备赛、今天要讲三件事（从哪来、现在能做什么、为什么能推广）
- **Relationships**: 主标题 PrintFlow 与副标题为 parent/child；副标题与右侧打印队列截图构成 link（同一系统的名称与实物）
- **Composition**: 左侧为主标题与副标题的留白区，右侧为打印队列截图证据板；一行小字交代共创与年份
- **Title**: PrintFlow
- **Core message**: 这是一套从机器人备赛走出来的多 3D 打印机管理系统。
- **Cover impact**: 绑定 hook —「我做决定，AI 写代码，真机检验对错。」；配图为打印队列真实界面，不使用任何合成或示意图。
- **Content**:
  - 主标题：PrintFlow
  - 副标题：从机器人备赛走出来的多 3D 打印机管理系统
  - 小字区：我与 AI 共创的作品 / 作者：〔姓名〕 · 2026 / 参赛：〔比赛名称〕 / 单位：〔学校或单位〕
  - 底部一行结论：哪台机器在跑、零件做到哪一步、交给谁，以前要分开查，现在一屏就能看清。
- **Images**: image_003.png

#### Slide 02 - 设备一多，管理就成了问题

- **Audience move**: 认为「打印管理不算问题」→ 认同多设备、多任务、多人协作下信息会散落，并造成三类具体后果
- **Relationships**: 单设备情形与多设备情形为 contrast；三个问题彼此为并列 membership
- **Composition**: 左右对照，左侧极简到只有一行，右侧三条问题逐条列出；中间一条分隔规则
- **Title**: 多设备打印靠人记就顾不过来
- **Core message**: 设备、任务、人三个量同时上去以后，信息就会散落在三个不同的地方。
- **Content**:
  - 3D 打印在学校科创活动、机器人比赛、创客制作中都很常见
  - 一台机器、一个文件：靠人记就够了
  - 多台机器、很多任务、很多人一起做：设备状态在打印机软件里，文件在不同文件夹里，分工在聊天记录里
  - 三个具体问题：任务会漏、零件会重复打印、文件版本会搞混
- **Motion suggestion**: 左侧「一台机器」与右侧「多台机器」是同一对象在两种规模下的状态，可作为一组连续变化的对照

#### Slide 03 - 我的起点：机器人备赛里的真实混乱

- **Audience move**: 抽象地知道「乱」→ 具体地感到七个问题同时压在一个人身上，而且没有一个地方能一次回答
- **Relationships**: 现场照片与七个问题构成 link（同一情境下的问题清单）；七个问题彼此为并列 membership
- **Composition**: 大幅现场照片占据页面主体，七个问题以标签形式排在照片的安静区域，不打断照片本身
- **Title**: 七个问题得去不同地方查
- **Core message**: 备赛时我必须同时回答七个问题，而这七个问题分散在完全不同的工具里。
- **Content**:
  - 机器人上很多零件都是 3D 打印出来的，为了赶进度会同时开好几台机器
  - 七个问题：这台机器在线吗、在打什么、还剩多久、这个零件属于机器人哪个部分、谁负责、是不是最新版本、打印完装了没有
  - 每次都得去好几个地方查
- **Images**: image_001.png

### Part 2: 做出来的东西

#### Slide 04 - PrintFlow 是什么

- **Audience move**: 只听到问题 → 看到一套已经存在、已经能用的系统，以及它覆盖的六类能力
- **Relationships**: 六类功能彼此为并列 membership；系统首页截图与六类功能构成 link（同一系统的界面与能力清单）
- **Composition**: 左侧为结论式标题与一句话判断，右侧为系统首页证据板，功能清单以图标加短句排在证据板下方或侧边
- **Title**: 一个页面管理设备文件任务和零件
- **Core message**: PrintFlow 把设备、文件、任务、零件和版本集中到一处，用来回答那七个问题。
- **Content**:
  - 这是一套网页系统，连上打印机后，所有设备的状态都在同一页
  - 已实现六类功能：设备状态与控制、打印队列、文件管理、零件看板、G3D 版本管理、交付前检查
  - 已在备赛团队内部试用
  - 已经开源，仍在持续迭代
- **Images**: image_002.jpeg

#### Slide 05 - 核心设计：把「文件」连到「真正要用的东西」

- **Audience move**: 认为「打印完成就是结束」→ 理解打印完成只是中间一步，零件从待打印到已装机的全过程需要被记录
- **Relationships**: 左侧文件与右侧零件构成 link（同一份文件对应的对象）；四个状态之间为 order（顺序推进）
- **Composition**: 左侧为文件管理证据板，右侧为四步状态链；状态链用原生几何绘制，四个节点等距排开
- **Title**: 文件完成后的交接和安装
- **Core message**: PrintFlow 比常见打印软件多管一步：它记录这个文件对应哪个零件、谁负责、现在处在哪一步。
- **Content**:
  - 很多打印软件管到「文件打完了」就结束
  - 对我们来说，打完之后还要找到对应零件、核对版本、交接、安装
  - PrintFlow 多管一步：记录文件对应哪个零件、谁负责、现在处在哪一步
  - 状态链：需要打印 → 正在打印 → 已经完成 → 已经安装
- **Images**: image_004.jpeg
- **Motion suggestion**: 四个状态节点是同一对象在生命周期中的连续状态，可作为一组顺序推进的可见状态

### Part 3: 我和 AI 怎么协作

#### Slide 06 - AI 共创：我主导什么，AI 辅助什么

- **Audience move**: 怀疑「AI 是不是替他写完了」→ 看清分工边界：问题、需求、取舍与验证都在作者一侧
- **Relationships**: 「我」与「AI」两列构成 contrast；每列四条彼此为并列 membership
- **Composition**: 左右两栏对照，中间一条竖直规则；两栏条目数相同、结构相同，便于逐条比较
- **Title**: 我负责定义问题和验收而 AI 负责写代码
- **Core message**: 分工是清楚的：AI 帮我梳理、讲解、比较方案和生成代码；发现问题、定义需求、取舍功能、检查代码、接真机验证都是我的。
- **Content**:
  - 我只学过一点编程，界面、架构、前后端、设备通信都不熟
  - AI 做的：梳理需求、讲解陌生知识、比较方案、生成与修改代码
  - 我做的：发现什么问题、做哪些功能、AI 给的代码对不对、接上真实打印机能不能用
  - AI 写出的东西，我都要检查、运行、修改，确认能用才算完

#### Slide 07 - AI 会出错，所以验证是我的工作

- **Audience move**: 认为「AI 生成的就能直接用」→ 认同验证是作者不可让渡的工作，并知道具体怎么验证
- **Relationships**: 三个插曲彼此为并列 membership；五步流程之间为 order；插曲与流程构成 link（问题导出方法）
- **Composition**: 左侧三张插曲卡片横排，右侧为 AI 辅助开发记录证据板；底部一条五步流程条贯穿全宽
- **Title**: AI 会改错所以我要自己验过才用
- **Core message**: 三个插曲让我形成了一个流程：先看方案，再跑程序，然后核对功能，接真机验证，有问题改完再测一遍。
- **Content**:
  - 插曲一：任务执行到一半中断，只能重新启动后继续
  - 插曲二：AI 修改文件时把代码里的 UTF-8 中文变成乱码，我照着原来的程序和上下文，一点点恢复
  - 插曲三：开源库没有我需要的数据，继续问 AI 也没用，我只好自己查资料、给厂商发邮件
  - 形成的流程：检查方案 → 运行程序 → 核对功能 → 真机验证 → 修改再测
- **Images**: image_005.jpeg

### Part 4: 从专用到通用

#### Slide 08 - 六个要素对照表

- **Audience move**: 抽象地听到六个要素 → 逐条核对每个要素在三种语境里分别对应什么
- **Relationships**: 六个要素彼此为并列 membership；每行的三列构成 contrast（同一要素在三种语境下的叫法与实现）
- **Composition**: 整页一张四列表格，标题在上方，表格占据页面主体；首列加粗作为行标识
- **Title**: 不同场景都需要记录的六件事
- **Core message**: 同一套要素，换掉术语就能对应到完全不同的场景。
- **Content**:
  - 表头：通用要素 / PrintFlow 里怎么实现 / 备赛时怎么说 / 换个场景怎么叫
  - 设备：连接、状态、温度、进度、错误码 / 备赛用的打印机 / 创客空间设备、农场机位
  - 文件：上传、服务器仓库、传输到设备 / 零件切片文件 / 作品文件、订单文件
  - 任务：队列、优先级、预计时间、自动推进 / 打印任务 / 课程作业、订单
  - 对象：名称、归属、负责人、状态看板 / 机器人零件 / 作品、教具、客户件
  - 责任人：任务与对象上的负责人记录 / 队员 / 学生、班级、接单员
  - 版本：G3D 提交历史、对比与合并 / 零件设计版本 / 设计稿版本、订单改版
- **Visualization**: 独立表格 `six-element-map`，四列七行（含表头），首列为行标识
- **Native-ready**: six-element-map=yes

#### Slide 09 - 同一套模型能落到哪里

- **Audience move**: 认为「通用化只是说法」→ 看到三个具体场景各自满足同一组条件，并知道模型在其中分别提供什么
- **Relationships**: 三个场景彼此为并列 membership；每个场景的现状痛点与对应能力构成 link；底部共同点为三个场景的 parent
- **Composition**: 三列等宽场景，每列自上而下为实拍图、场景名、现状痛点与对应能力；底部一条横贯全宽的共同点条
- **Title**: 不同场景里的同一套管理需求
- **Core message**: 三类场景的共同点完全一致，所以同一套模型可以落到它们身上。
- **Content**:
  - 学校创客空间与科创中心：一批设备服务多个班级和课程，谁在用、谁先用靠口头约定 → 多账号登录，任务归属到班级或课程，按角色优先级和紧急程度排队，教师可调整顺序与分配设备
  - 打印农场与小型代工：设备多、订单杂，人工派单容易排错机器、打错版本 → 队列调度结合设备状态与预计时间，版本记录保留每次改版，减少打错版本
  - 培训机构与实验室：多人轮流使用同一批设备，材料与进度容易互相覆盖 → 记录谁提交、谁负责、做到哪一步，设备与耗材状态集中可见
  - 共同点：设备共享、任务多方提交、成果需要被追踪
- **Images**: 三张场景实拍为占位（学校创客空间 / 打印农场机位 / 课堂或实验室），由用户补拍后替换

#### Slide 10 - 和农场管家的分工

- **Audience move**: 心里有「官方已经有农场软件了」的疑问 → 知道哪部分重叠、哪部分是它没有覆盖的一层
- **Relationships**: 两个产品按四个维度并列对比，构成 contrast；每行左右两侧是同一维度上的两种取值
- **Composition**: 整页一张三列五行表格，首列为维度名，后两列为两个产品；表格上方一行说明重叠部分与分工
- **Title**: 从机器管理到零件管理
- **Core message**: 机器状态、批量控制、队列与多用户是重叠的；官方软件管到机器，PrintFlow 管到零件，并且开源、浏览器可用。
- **Content**:
  - 表头：维度 / 拓竹农场管家 / PrintFlow
  - 管的东西：打印机 / 打印机，加上每台机器上在做的零件
  - 回答的问题：机器在不在跑，任务发下去了没 / 这个零件做完没，谁负责，装上了没
  - 改得动吗：闭源，新需求只能等官方 / 开源，字段和流程可以自己改
  - 跑在哪：本地服务器 + Windows 客户端 / 浏览器打开一个网址，手机也能看
- **Visualization**: 独立表格 `layer-comparison`，三列五行（含表头），首列为维度
- **Native-ready**: layer-comparison=yes

#### Slide 11 - 诚实地说：现在还差什么

- **Audience move**: 期待一个已经完成的产品 → 接受这是一个有明确边界的、正在向通用平台演进的项目
- **Relationships**: 「模型已通用」与「界面与权限待补」构成 contrast；待补三件事彼此为并列 membership
- **Composition**: 上方一条左右两段的进度条，左段已通用、右段待补；下方三张待办卡片等宽排列；页面留白明显多于相邻页
- **Title**: 模型能复用但界面和权限还得改
- **Core message**: 要真正搬到别的场景，还要补三件事；所以它现在是「正在向通用平台演进的项目」，不是已经通用的产品。
- **Content**:
  - 已经通用的是模型；界面里现在还写着「机器人」「子系统」「队员」
  - 待补一：术语可配置（零件 → 作品 / 订单 / 教具）
  - 待补二：多账号与角色，让不同班级或团队各自提交任务
  - 待补三：优先级权重从固定值改成可按场景调整的参数
  - 这三件我在设计时留了位置，但还没有做完

### Part 5: 成果与下一步

#### Slide 12 - 成果与验证

- **Audience move**: 听到「能用」→ 看到能力清单、试用现状，以及尚未量化的效果边界
- **Relationships**: 六项已实现功能彼此为并列 membership；试用观察与待验证指标构成 contrast
- **Composition**: 左侧为已实现功能清单，右上方为仪表盘截图与图注，右下方为试用现状；底部一条待验证指标条，明确区分观察与数据
- **Title**: 功能已经能用但效果还要看数据
- **Core message**: 系统已经在备赛团队内部试用并开源，但改善目前还是观察结论，接下来要用数据检验。
- **Content**:
  - 已实现：多设备状态查看与管理、打印队列、文件管理、零件看板、G3D 版本管理、交付前检查
  - 已在备赛团队内部试用：把原本分散的打印机统一纳管，版本混淆和任务遗漏明显缓解
  - 已开源，持续迭代
  - 局限：这些改善目前是我的观察，接下来要用任务完成率、版本误用次数、重复打印次数来检验
- **Images**: image_002.jpeg（仪表盘 KPI 区裁切，展示设备数、在线率、成功率与待处理队列）

#### Slide 13 - 收获与下一步

- **Audience move**: 关注作品功能 → 记住作者在这次共创中真正学到的东西，以及接下来要做的三件事
- **Relationships**: 三步路线图之间为 order；结语与三步路线图构成 link（收获指向下一步）
- **Composition**: 上方为结语判断句，下方为三步路线图；三步等距排开，最后一步指向页脚
- **Title**: 先把备赛的事做好才发现模型能复用到别处
- **Core message**: AI 扩大了我能尝试解决的问题范围，但没有替我省掉理解和学习。
- **Closing impact**: 绑定 takeaway —「AI 能写代码，但问题怎么定义、功能怎么取舍、结果对不对，还得我来判断。」；配三步路线图（术语可配置 → 多账号与角色 → 用数据检验效果），不使用空白致谢页。
- **Content**:
  - 收获：AI 让我能去做原来做不了的事，但它没有替我省掉理解和学习
  - 我学会的是：定义问题、取舍功能、验证结果
  - 下一步一：把术语做成可配置的
  - 下一步二：加上多账号和角色
  - 下一步三：用实际使用的数据来看它到底有没有带来改善

## X. Speaker Notes Requirements

- **Generation**: enabled
- **Filename**: 与 `svg_output/` 中每个 SVG 同名，写作 `notes/<SVG 文件名>.md`；合并稿为 `notes/total.md`
- **Content**: 每页讲稿以该页最终 SVG 上实际可见的内容为依据撰写，不引入页面上没有的事实；采用来源材料中的事实与术语，人称与语气保持作者本人的口语叙述；不使用「机器人专用」以外的夸大表述；涉及尚未量化的效果时明确说明是观察结论。禁止在讲稿中出现原项目名。
- **Total duration**: 目标 8 分钟正讲（480 秒）+ 2 分钟问答；单页时长按 8 分钟总量分配，第 8、9 页为核心页，弹性最大，其余页面在超时压力下优先压缩第 6、7 页。
- **Notes style**: 口语化叙述，像在和评委说话而不是读报告；每页开头用一句话给出判断，中间用具体事实支撑，结尾用一句话过渡到下一页。
- **Presentation purpose**: 先讲清作品源自机器人备赛中的真实痛点，再展示系统已经能做什么以及我与 AI 各自承担什么，最后论证它为什么可以推广到机器人比赛之外的场景。
