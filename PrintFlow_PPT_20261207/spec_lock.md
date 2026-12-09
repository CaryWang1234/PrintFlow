<!-- ppt-master-schema: spec-lock/v1 -->
# Execution Lock

## canvas
- viewBox: 0 0 1280 720
- format: ppt169

## communication
- primary_language: zh-CN
- audience: 参加本次科创/AI 创意赛事的评委老师，具备理工与信息科技背景，关注作品是否来自真实需求、技术实现是否可信、以及是否具备推广价值。
- objective: 先讲清作品源自机器人备赛的痛点、展示系统能力与我与 AI 的分工，再论证六个要素可推广到学校与打印农场，使评委认可来源真实、实现可信且具备推广空间。
- core_message: PrintFlow 从机器人备赛的多打印机协作问题出发，抽象出设备、文件、任务、对象、责任人、版本六个与场景无关的要素，因此可以落到学校创客空间与打印农场；AI 承担实现，判断与验证由我完成。
- consumption_mode: balanced

## mode
- mode: custom
- mode_references: narrative, pyramid
- mode_behavior: 以 narrative 作为整篇骨架，按备赛现场、真实混乱、做出系统、转折抽象、推广场景、诚实边界推进，标题写成推进剧情的判断句；在转折页与诚实边界页各设一次 pyramid 式结论闸门，先给判断再展开证据，其余页面不套用结论先行的模板。

## visual_style
- visual_style: custom
- visual_style_references: swiss-minimal, editorial
- visual_style_behavior: 由 swiss-minimal 负责精确栅格、大留白与零装饰的平面结构，editorial 负责细规则、眉题与边注的层级；真实截图作为证据板挂在栅格上，不加阴影与渐变，色彩只标记结构与强调。

## colors
- background: #FFFFFF
- secondary_bg: #F2F5F8
- primary: #17324D
- accent: #E08A1E
- secondary_accent: #4C7FA6
- body_text: #1E2833
- secondary_text: #5A6876
- divider: #D9E0E7
- surface: #F7F9FB
- grid: #E8EDF2

## typography
- font_family: Microsoft YaHei, Arial, sans-serif
- title_family: Microsoft YaHei, Arial, sans-serif
- body_family: Microsoft YaHei, Arial, sans-serif
- body: 24
- title: 42
- subtitle: 32
- annotation: 18
- lead: 30
- display: 72
- footnote: 16

## icons
- library: tabler-outline
- stroke_width: 2
- inventory: tabler-outline/printer, tabler-outline/device-desktop, tabler-outline/file, tabler-outline/folder, tabler-outline/list-check, tabler-outline/list-details, tabler-outline/layout-board, tabler-outline/git-branch, tabler-outline/git-merge, tabler-outline/checklist, tabler-outline/clock, tabler-outline/package, tabler-outline/box, tabler-outline/user, tabler-outline/users, tabler-outline/school, tabler-outline/building-factory, tabler-outline/flask, tabler-outline/alert-triangle, tabler-outline/copy, tabler-outline/versions, tabler-outline/settings, tabler-outline/language, tabler-outline/arrow-right, tabler-outline/circle-check, tabler-outline/brain, tabler-outline/sparkles, tabler-outline/robot, tabler-outline/target, tabler-outline/clipboard-list

## images
- p01: images/image_003.png | source=user | crop=no-crop
- p03: images/image_001.png | source=user | crop=adaptive
- p04: images/image_002.jpeg | source=user | crop=adaptive
- p05: images/image_004.jpeg | source=user | crop=adaptive
- p07: images/image_005.jpeg | source=user | crop=adaptive

## page_rhythm
- P01: anchor
- P02: dense
- P03: breathing
- P04: dense
- P05: dense
- P06: dense
- P07: dense
- P08: dense
- P09: dense
- P10: dense
- P11: breathing
- P12: dense
- P13: anchor

## page_visualizations
- P08: table/record_table
- P10: table/record_table

## pptx_structure
- mode: flat

## forbidden
- `mask`, `<style>`, `class`, external CSS, `<foreignObject>`, `textPath`, `@font-face`, `<animate*>`, `<set>`, `<script>` / event attributes, `<iframe>`
- HTML named entities in text; write typography as raw Unicode and escape XML reserved characters
- 最好不要用真项目名 (user)
- 不使用任何可能被误认为真实照片的图像 (user)
