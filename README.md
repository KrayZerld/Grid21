# Grid21

> 面向 **100 万 ~ 500 万行** 级海量数据的 Windows 11 离线桌面表格与数据清洗工作台。  
> 基于 **Tauri v2 + Rust + 内嵌 DuckDB（静态 Parquet）+ HTML5 Canvas 2D** 打造，兼顾电子表格的直观手感与列式分析引擎的毫秒级吞吐。

---

## 核心特性

### 1. 极速导入与企业级脏 CSV 容错引擎
- **零弹窗即拖即开**：支持 `.csv` / `.tsv` / `.txt` / `.xlsx` / `.xls` / `.parquet`，拖入窗口或点击打开即可毫秒~秒级入库；Excel 单次打开复用工作簿句柄自动导入所有非空表。
- **零精度丢失与严格保序策略**：CSV / TSV / Excel 导入时全列默认保留为 `VARCHAR`，彻底杜绝身份证号、银行卡号、长订单号被科学计数法截断或丢失前导零；Parquet 保留原生列类型；导入阶段在独立克隆连接上局部启用插入保序，确保大文件行序 100% 严格匹配源文件。
- **4 级渐进容错导入与丢行透明告警**：自动探测 UTF-8 / UTF-8 BOM / GB18030(GBK) / UTF-16 及 `chardetng` 真实编码与 `,` / `\t` / `;` / `|` 分隔符，严格遵循 RFC 4180 引号转义；针对 ERP / SAP 竖线导出常见的裸双引号、行内 `\0` 控制字节、错列脏行自动流式清洗并切换显式 Schema；触发 Stage 4 容错跳过脏行时，通过 DuckDB `store_rejects` 精确统计跳过行数并向前端弹出醒目 Warning Toast，绝不静默丢数据。
- **事务原子重新加载**：随时在顶栏点击重载，实时预览前 50 行并调整编码、分隔符、跳行、表头与容错选项；先建暂存表成功后再事务内原子替换原表，失败时原表毫发无损。

### 2. 高性能 Canvas 2D 虚拟渲染网格
- **行列双维度虚拟切片 60fps 滚动**：采用「轻前端画布 + 重后端行列视口切片」架构，前端仅缓存当前可见区及行列预取缓冲，500 万行与数百列宽表滚动不卡顿、不爆内存。
- **四层裁剪绘制**：严格冻结左侧行号列与顶部表头，支持表头拖拽调宽、零毫秒元数据拖拽换序（后端严格双射校验）、末尾 `+` 快捷加列、二分法省略号智能截断、高 DPI 清晰渲染。
- **Modern Emerald-Teal 双主题与 1K 清晰排版**：原生支持浅色 / 深色主题与紧凑 (`30px`) / 舒适 (`36px`) 行高切换，极简全图标顶栏配 150ms 瞬时主题 Tooltip，无边框 Win11 自定义标题栏支持拖动与双击最大化。
- **多表溢出友好底栏**：支持滚轮横向滚动标签、溢出智能左右箭头、工作表清单搜索弹出器与快速关闭。

### 3. 百万行级数据清洗与加工
- **严格显式列类型管理**：右键列头可进行排序（显式窗口排序严格保序）、Top 值聚合勾选（独立 `includeNull` 布尔筛选，零魔法字符串碰撞）与条件筛选，并同锁事务原子转换列类型（`VARCHAR` / `BIGINT` / `DOUBLE` / `DATE` / `TIMESTAMP` / `BOOLEAN`）；转换前全列扫描并展示无法解析的脏值样本，可选自动置空 (`NULL`)。
- **多表关联（VLOOKUP / SQL JOIN）**：
  - 默认 `VLOOKUP` 严格防膨胀模式（右表按键去重取首条，绝不导致主表行数膨胀），「追加当前表」严格限定仅允许 `VLOOKUP` 模式；
  - 同时支持 `LEFT` / `INNER` / `RIGHT` / `FULL OUTER JOIN`、复合多键、跨类型文本兼容比较、返回列搜索/双列网格勾选与自定义重命名；独立连接无主锁执行并在事务内原子切换。
- **百万行批量去重**：支持多列组合判定、`重复计数` 预检、保留首行/末行、生成新建表或覆盖当前表（事务原子替换），并可勾选 `输出删除行` 单独核对被剔除数据。
- **智能下拉填充 & 安全白名单列级公式**：
  - 支持等差整数/小数、带前导零前缀编码（如 `ORD-001`，跨越位宽自动扩展零截断）、按天/按月日期序列与循环复制，全程带溢出保护；
  - 内置白名单递归下降 AST 公式解析器，安全支持 `=[单价] * [数量]`、`ROUND`、`CASE WHEN` 等标量列级表达式，彻底杜绝 SQL 注入；双击填充柄即可自动向量化铺满全列；
  - 小范围（`≤ 5,000` 行）走两阶段原子校验 DeltaMap 支持撤销，大范围（`> 5,000` 行）自动切换 DuckDB 事务向量化 SQL。
- **加固只读 SQL 控制台**：
  - 内置 CodeMirror 6 编辑器，实时注入当前所有表名与列名自动补全；
  - 词法级 SQL Tokenizer（支持嵌套 `/* /* */ */` 注释与 `$tag$...$tag$` 字符串），白名单支持 `SELECT` / `WITH` / `FROM` / `VALUES` / `PIVOT` / `UNPIVOT` / `SUMMARIZE` / `DESCRIBE` / `SHOW`，严格拦截写操作、换行绕过、外部文件表函数（`read_*` / `glob` / `duckdb_*`）、`FROM 'path'` 隐式本地文件扫描及内部系统表访问，同时不误杀合法字符串字面量；
  - 运行在独立克隆连接上，内置多查询独立中断句柄表与 **5,000,000 行物化防写爆上限**，查询结果严格保序物化为新表，支持本地收藏 SQL 片段。
- **多格式原子流式导出与模板复用**：
  - 全格式独立连接无主锁流式写出，采用同目录临时文件 + 原子重命名落盘，失败绝不损毁已有目标文件；
  - **CSV / TSV**：自由定制编码（UTF-8 BOM / UTF-8 / GB18030）、分隔符、全字段双引号、空值显示，`decimalPlaces` 保留精确尾随零（如 `21.00`）；
  - **Excel (`.xlsx`)**：基于 `rust_xlsxwriter` `constant_memory` 恒定低内存写出，支持百万行自动拆分为多文件/多表、单列防科学计数法，超 $2^{53}-1$ 的 18 位以上 `BIGINT` 自动以文本格式写出防止低位精度丢失；
  - **Parquet**：原生多线程写出，支持 `Snappy` / `Zstd` 压缩；
  - 支持将字段勾选、顺序、重命名与格式参数保存为本地原子持久化模板。

### 4. 会话式安全架构与零快照撤销
- **全异步 IPC + 独立连接防卡死**：41 个 Tauri IPC 命令全部运行在异步 `spawn_blocking` 线程池，重型导入/导出/去重/关联/SQL 查询使用独立克隆连接释放主锁，后台跑百万行任务时 UI 主线程仍流畅响应；启用受控本地 CSP 并对错误消息自动脱敏内部表名与路径。
- **纯临时会话库与独占文件锁清理**：每次启动在 `%LOCALAPPDATA%\Grid21\sessions\<pid>_<uuid>\` 创建独立临时 DuckDB 与自动溢写（Spill）目录，并持有跨平台 `session.lock` 独占文件锁；退出时自动销毁（有未导出变更时二次确认），下次启动基于文件锁精准清理异常崩溃遗留的孤儿会话目录，规避 Windows PID 复用误判；**绝不原地篡改原始 CSV / XLSX 文件**。
- **轻量原子配置持久化**：仅导出模板（`export_templates.json`）与 SQL 收藏片段（`sql_snippets.json`）通过加锁临时文件原子替换保存在 `%APPDATA%\Grid21\`。
- **事务安全 DeltaMap 毫秒级 Undo / Redo**：二级索引零堆分配覆写查询，仅在 DuckDB `COMMIT` 成功后清空内存未落盘队列，失败回滚零数据丢失；只读选区统计与 TSV 复制直接内存叠加未落盘变更，不触发刷盘且完整保留编辑角标；支持最多 100 步毫秒级撤销/重做。

---

## 500 万行实测基准

测试环境：Windows 11 x64 Release 构建（`cargo test --offline --release --test perf_benchmark -- --ignored --nocapture`），数据集为 **5,000,000 行**：

| 操作场景 | 实测耗时 | 设计目标 |
| :--- | :---: | :---: |
| 视口切片 `get_viewport`（第 0 行，60 行） | **4.64 ms** | < 15 ms |
| 视口切片 `get_viewport`（第 2,500,000 行，60 行） | **2.15 ms** | < 15 ms |
| 视口切片 `get_viewport`（第 4,999,940 行，60 行） | **1.78 ms** | < 15 ms |
| 500 万行 DuckDB 向量化下拉填充 | **45.0 ms** | < 500 ms |
| 500 万行批量去重（降至 250 万行） | **1,007.4 ms** | 秒级响应 |

---

## 架构概览

```mermaid
flowchart LR
  subgraph Frontend["Frontend (Vite 6 + React 19 + TypeScript + Tailwind v4)"]
    UI["TopToolbar / FormulaBar / BottomBar / Modals"]
    Canvas["HTML5 Canvas 2D 虚拟网格 (gridRenderer + useGridViewport)"]
    CM["CodeMirror 6 SQL 控制台"]
    Store["Zustand Store"]
  end

  subgraph Backend["Native Rust Backend (Tauri v2)"]
    Cmd["全异步 Tauri Commands (41 IPC 接口)"]
    WS["WorkspaceManager + 事务安全 DeltaMap (100步 Undo/Redo)"]
    Import["io_import/ (4级容错 CSV + store_rejects / XLSX / Parquet)"]
    Export["io_export (原子流式 CSV / constant_memory XLSX / Parquet)"]
    Formula["formula (白名单递归下降 AST 解析器)"]
    SQL["sql_console (词法只读防线 + 5M行上限 + 多查询中断)"]
    Duck["Embedded DuckDB (Bundled + Static Parquet + Disk Spill)"]
  end

  Canvas <-->|"行列虚拟切片 / 非刷盘选区统计"| Cmd
  UI <--> Cmd
  CM <--> Cmd
  Cmd --> WS
  Cmd --> Formula
  WS <--> Duck
  Import <-->|"独立克隆连接"| Duck
  Duck -->|"独立克隆连接"| Export
  SQL <-->|"独立克隆连接"| Duck
```

### 明确的非目标边界
为保证百万行级数据清洗场景的极致性能与稳定性，Grid21 刻意不做以下重型办公套件特性：
- 不支持 VBA / 宏、图表、数据透视表；
- 不支持单元格级富文本字体/背景色、合并单元格与可变行高；
- 不支持 Excel 自由网格跨行跨表动态公式依赖图（如 `=A1+B54321`）；
- 不依赖联网下载任何 DuckDB 运行时扩展。

---

## 常用快捷键与交互

| 操作 / 快捷键 | 功能说明 |
| :--- | :--- |
| 拖放文件至窗口 | 直接导入 CSV / TSV / TXT / XLSX / Parquet |
| `双击顶栏空白处` | 最大化 / 还原窗口（单击拖动移动窗口） |
| `Ctrl + F` | 打开查找与替换浮层 |
| `Ctrl + C` / `Ctrl + V` | 复制选区为 RFC 4180 TSV（10 万格安全上限）/ 粘贴 TSV（保留空行与多行引号） |
| `Ctrl + Z` / `Ctrl + Y` | 撤销 / 重做（最多 100 步） |
| `双击单元格` / `Enter` | 进入单元格编辑模式（支持输入 `=[列A]*[列B]` 白名单列级表达式） |
| `拖拽 / 双击填充柄` | 向下智能填充序列或向量化铺满整列（按住 `Ctrl` 拖拽强制递增） |
| `右键点击列头` | 打开列菜单（升序/降序、Top 值筛选、条件筛选、列类型转换、重命名/插列/删列） |
| `拖拽列头 / 列边界` | 零毫秒元数据列调序 / 调整列宽 |
| `底栏滚轮滑动` | 横向平滑滚动多表标签（双击标签可重命名表并同步 SQL 视图名） |
| `Ctrl + Enter`（SQL 编辑器内） | 执行当前 SQL（或选中片段）并自动物化为新表（最高 500 万行保护） |

---

## 目录结构

```text
Grid21/
├── index.html
├── package.json
├── vite.config.ts
├── tsconfig.json
├── src/                                  # React + TypeScript 前端
│   ├── App.tsx                           # 主框架、主题同步、拖放导入、容错警告 Toast 与快捷键
│   ├── index.css                         # Emerald-Teal MD3 双主题变量、统一字体栈与表单样式
│   ├── api/tauri.ts                      # 强类型 Tauri IPC 封装
│   ├── store/useWorkspaceStore.ts        # Zustand 全局状态管理
│   ├── types/grid.ts                     # 前后端共享类型定义与错误格式化
│   ├── utils/
│   │   ├── scrollMath.ts                 # 虚拟滚动与列偏移纯数学计算
│   │   └── scrollMath.test.ts            # Vitest 单元测试
│   └── components/
│       ├── common/Tooltip.tsx            # Portal 极简主题 Tooltip
│       ├── grid/
│       │   ├── CanvasGrid.tsx            # 虚拟表格主交互容器（鼠标/键盘/拖拽填充/编辑）
│       │   ├── gridRenderer.ts           # 4 层裁剪 Canvas 2D 高 DPI 纯渲染引擎
│       │   ├── useGridViewport.ts        # 容器尺寸观测、行列双维虚拟切片与防竞态选区统计
│       │   ├── VirtualScrollbar.tsx      # 纵/横虚拟滚动条
│       │   ├── FloatingEditor.tsx        # 单元格浮动编辑器
│       │   └── ColumnHeaderMenu.tsx      # 列头排序/筛选/类型转换/管理菜单
│       ├── layout/
│       │   ├── TopToolbar.tsx            # 无边框 Win11 自定义标题栏与全图标工具栏
│       │   ├── FormulaPreviewBar.tsx     # 坐标定位与防误覆写公式编辑栏
│       │   └── BottomBar.tsx             # 多表溢出导航底栏与状态统计
│       ├── sql/SqlConsoleDrawer.tsx      # CodeMirror 6 只读 SQL 控制台
│       └── modals/                       # 重载、多表关联、去重、导出、查找替换与确认弹窗
└── src-tauri/                            # Rust + DuckDB 原生后端
    ├── Cargo.toml
    ├── tauri.conf.json                   # 应用元数据与受控本地 CSP 安全策略
    ├── capabilities/default.json         # Tauri v2 窗口与对话框权限声明
    ├── icons/                            # Emerald-Teal PNG / Win32 DIB ICO / 64x64 RGBA 图标
    ├── src/
    │   ├── main.rs / lib.rs              # Tauri 应用入口、图标注入与退出会话清理
    │   ├── commands.rs                   # 41 个全异步 Tauri IPC 命令与进度事件分发
    │   ├── core/
    │   │   ├── error.rs                  # 统一业务错误枚举与内部表名/路径脱敏序列化
    │   │   ├── types.rs                  # 核心数据结构、SQL 安全转义与严格类型校验
    │   │   ├── session.rs                # 临时会话生命周期、独占 session.lock 文件锁孤儿清理
    │   │   ├── delta.rs                  # 二级索引零分配 DeltaMap、Undo/Redo 与事务安全刷盘
    │   │   └── workspace.rs              # 工作区管理、TempTableGuard、多查询中断与原子配置持久化
    │   └── ops/
    │       ├── io_import/                # 模块化导入引擎（mod / encoding / csv / xlsx / parquet / preview）
    │       ├── io_export.rs              # 独立连接原子流式 CSV / constant_memory XLSX / Parquet 导出
    │       ├── view.rs                   # 视口切片、保序排序筛选视图、Top 值与非刷盘选区统计
    │       ├── structure/                # 模块化表结构引擎（mod / cells / columns / rows / search_replace）
    │       ├── join_dedup.rs             # 无主锁严格防膨胀 VLOOKUP / SQL JOIN 与百万行批量去重
    │       ├── formula.rs                # 白名单递归下降列级公式 AST 解析器
    │       ├── autofill.rs               # 序列识别、防截断向量化填充与两阶段原子 Delta 写入
    │       └── sql_console.rs            # 词法级只读 SQL 防线、5M 行物化上限与多查询中断
    └── tests/
        ├── integration_tests.rs          # 端到端集成与安全回归测试套件（9 组核心用例）
        └── perf_benchmark.rs             # 500 万行视口、填充与去重性能基准测试
```

---

## 本地开发与构建

### 环境要求（Windows 11）
- **Node.js** 20+ 与 **npm**
- **Rust**（stable MSVC 工具链）+ Visual Studio Build Tools（C++ 桌面开发工作负载，用于静态编译内嵌 DuckDB）
- Windows 11 内置 WebView2 Runtime

### 常用命令

```powershell
# 1. 安装前端依赖
npm install

# 2. 启动开发模式（热重载前端 + 原生 Rust 窗口）
npm run tauri:dev

# 3. 前端类型检查与单元测试
npm run type-check
npm run test

# 4. 后端静态检查与全量集成测试（全离线运行）
cd src-tauri
cargo clippy --all-targets -- -D warnings
cargo test --offline

# 5. 运行 500 万行 Release 性能基准测试（可选）
cargo test --offline --release --test perf_benchmark -- --ignored --nocapture

# 6. 构建独立 Release 可执行文件（产出 src-tauri/target/release/Grid21.exe）
cd ..
npm run tauri:build
```

---

## 版本演进

- **v1.0.6**：全面工程加固与模块化重构版本。
  - **数据安全与事务一致性**：修复 `flush_sheet_delta` 提前 `drain()` 在事务失败时丢数据隐患；`edit_cells` / `autofill` / `paste_tsv` 升级两阶段原子校验；`delete_rows` / `append_left` / `replace_current` / `reload_sheet` / 持久化 JSON 配置与全格式导出全面原子化；修复 `preserve_insertion_order=false` 下排序视图、删行及 CSV/Parquet 导入并行乱序。
  - **并发架构与性能升级**：41 个 Tauri 命令全面异步化，导入/导出/去重/关联/物化改用独立克隆连接释放主锁杜绝 UI 冻死；`get_selection_stats` 改为单条聚合 SQL + 内存叠加 DeltaMap 不再触发刷盘抹除编辑角标；`DeltaMap` 二级索引零堆分配；前端 `CanvasGrid` 启用行列双维度虚拟切片并修复事件监听泄漏与统计竞态；孤儿会话清理升级为跨平台 `session.lock` 文件锁。
  - **安全防线加固**：重写词法级只读 SQL Tokenizer（拦截写操作、换行绕过、嵌套注释绕过、外部文件表函数及 `FROM 'path'` 隐式文件读取），新增 5,000,000 行物化防写爆上限与多查询独立中断句柄表；新建白名单递归下降列级公式 AST 解析器彻底杜绝 SQL 注入；启用受控本地 CSP 并脱敏错误消息中的内部表名与路径。
  - **业务逻辑与精度修复**：修复向量化 `PrefixNumber` 跨位宽 `lpad` 截断、XLSX 导出超 $2^{53}-1$ `BIGINT` 精度丢失、CSV `decimalPlaces` 丢尾随零与 RFC 4180 双引号翻倍、`replace_all` 反斜杠反向引用损坏、`find_matches` 按列漏搜与 `"__GRID21_NULL__"` 魔法字符串碰撞；收紧 `append_left` 仅允许 `VLOOKUP`；Stage 4 容错导入通过 `store_rejects` 精确统计跳过行数并弹 Warning Toast；同步完成 `io_import` / `structure` / `CanvasGrid` 模块化拆分与全量回归测试加固。
- **v1.0.5**：精简 SQL 控制台顶栏布局与初始提示；全局术语统一为「表」；无表时 `NULL` / `SQL` / `行高` 按钮常驻禁用态并在关闭全部表时自动收起 SQL 控制台。
- **v1.0.4**：顶栏全图标化 + 自研 Portal 极简主题 Tooltip；全套弹窗升级深浅原生 `color-scheme`、柔和表单边框、双列列搜索与精简文案；修复查找替换超长列名越界。
- **v1.0.3**：升级 4 级渐进容错 ERP 脏 CSV 导入引擎；统一 Windows 中文字体栈并放大 1K 屏字号；修复公式栏切格覆写、SQL 抽屉打开屏闪与双击顶栏最大化；升级多表溢出导航底栏。
- **v1.0.2**：Modern Emerald-Teal 视觉体系、极简空状态与 Win32 DIB 图标资源刷新。
- **v1.0.0**：完成 Thin Canvas 2D + Fat Rust/DuckDB 核心架构与 500 万行全链路能力交付。
