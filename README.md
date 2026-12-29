# Grid21

> 面向 **100 万 ~ 500 万行** 数据的 Windows 离线桌面表格与数据清洗工作台，采用瑞士印刷排版风格。
>
> 基于 **Tauri V2 + Rust + 内嵌 DuckDB（静态 Parquet）+ HTML5 Canvas 2D + Monaco Editor** 构建，兼顾电子表格的直观手感与列式分析引擎的毫秒级吞吐。

## 核心特性

### 1. 极速导入与企业级脏 CSV 容错引擎

* **零弹窗即拖即开与「打开方式」接力**：支持 `.csv` / `.tsv` / `.txt` / `.xlsx` / `.xls` / `.xlsm` / `.parquet`，拖入窗口、文件对话框或 Windows 命令行 /「打开方式」均可秒级入库；Excel 单次打开复用工作簿句柄自动导入所有非空表。
* **零精度丢失与严格保序**：CSV / TSV / Excel 导入时全列默认保留为 `VARCHAR`，杜绝身份证号、银行卡号、长订单号被科学计数法截断或丢失前导零；Parquet 保留原生列类型；导入阶段在独立克隆连接上局部开启插入保序，确保行序与源文件严格一致。
* **4 级渐进容错与丢行透明告警**：自动探测 UTF-8 / UTF-8 BOM / GB18030(GBK) / UTF-16 及 `chardetng` 编码与 `,` / `\t` / `;` / `|` 分隔符；针对 ERP / SAP 常见裸双引号、行内 `\0` 控制字节与错列脏行自动流式清洗并切换显式 Schema；触发 Stage 4 容错跳行时通过 DuckDB `store_rejects` 精确统计跳过行数并弹出 Warning Toast，绝不静默丢数据。
* **事务原子重新加载**：随时在顶栏重载并实时预览前 50 行，自由调整编码、分隔符、跳行、表头与容错项；先建暂存表成功后再在事务内原子替换原表，失败时原表毫发无损。

### 2. 瑞士纸感界面与高性能 Canvas 2D 虚拟网格

* **行列双维度虚拟切片 60fps 滚动**：采用「轻前端画布 + 重后端行列视口切片」架构，前端仅缓存当前可见区及预取缓冲，500 万行与数百列宽表滚动流畅、低内存占用。
* **桌面单实例与命令行文件接力**：再次启动 Grid21 时自动还原并聚焦已有主窗口，并将冷启动或二次启动传入的合法数据文件路径安全排队导入，存在业务弹窗时自动暂缓直至关闭后导入。
* **纯净瑞士纸白浅色主题与编辑部设置页**：专注精修中性纸白浅色画布（纯白数据画布 `#FFFFFF` 与浅暖灰工具栏 `#F5F5F2` 分层），独立设置页采用宽幅双栏编辑部版式管理行高密度、NULL 徽章、关联文本兼容、合并来源表名、去重策略/删除行与默认导出格式及参数，统一原子持久化至本地 `config.json`，并内置配置文件与会话缓存路径列表（点击复制与清理孤儿缓存）。
* **公式栏统计整合与右侧大纲栏**：移除底栏，将选区 `COUNT` 与 `SUM` 整合至顶部公式栏右侧；右侧大纲栏（`Ctrl+B`）顶部 `TOPS` 展示置顶及最近 3 张表，下方 `SHEETS` 列表支持按表名、字段名与类型实时过滤，亦可通过命令面板（`Ctrl+K`）快速检索切表。切表后选区回到 A1。
* **关闭表**时，若该表有修改，应用会提供取消、先去导出、放弃修改并关闭三个选项。导出后表仍保留，确认期间有新修改时会取消关闭。

### 3. 百万行级数据清洗与只读 SQL 工作台

* **标准双栏列操作弹框与多列排序状态条**：右键或点击列头打开标准双栏列操作弹框，左侧集中提供升/降序（支持 `Shift` 追加多列排序）、重命名/插列/删列、6 种字段类型转换（默认脏数据转 `NULL` 并提供预检确认）、文本快捷清洗（规范控制符与空格、统一大写）、空值/顺序填充与列公式输入；右侧支持多行筛选条件与 5 行高度去重值筛选复选框；存在排序或筛选时网格顶部自动展示活动视图状态条，右侧直接提供「提取」与「清除」按钮。
* **多表关联（VLOOKUP / SQL JOIN）、纵向合并、无代码分组汇总与拆合列**：默认 `VLOOKUP` 严格去重防膨胀模式，同时支持 `LEFT` / `INNER` / `RIGHT` / `FULL OUTER JOIN`、复合多键与持久化文本兼容比较；支持多表按公共列名交集 `UNION ALL` 纵向合并；内置无代码 **Group By 分组汇总**（7 种聚合、`SUM(BIGINT)` `HUGEINT` 溢出自动转文本精度保护、支持当前筛选视图）；顶栏新增「拆合」统一弹框，支持按字面分隔符拆分列（2~20 列）与多列合并（2~20 列）。
* **百万行批量去重与列级向量化公式引擎**：支持多列去重（保留策略与输出删除行在设置页持久化配置）与 38+ 函数列级 AST 向量化公式引擎。
* **Monaco 只读 SQL 工作台**：内置懒加载 Monaco Editor，提供 DuckDB 关键字/函数/表名/列名智能补全、悬停表结构提示、错误行波浪线定位与本地 SQL 收藏片段；后端词法级只读校验拦截写操作、多语句、外部文件表函数、表函数子查询隐式扫表、无参 `SHOW;` 及内部系统表访问；在独立克隆连接上运行，支持多查询中断与 **50,000,000 行** 物化安全护栏。
* **多格式流式导出**支持 CSV / TSV、Excel `.xlsx` 自动分片、Parquet。可搜索并勾选要导出的字段。Parquet 遇到仅 ASCII 大小写不同的同名列时，会自动追加不冲突的数字后缀。多文件分片会生成 `_part1`、`_part2` 等后缀，遇到同名分片会停止导出并保留已有文件。若发布中途失败，已发布的分片会保留，应用会提示数量并清理未发布的临时文件。单文件仍写入保存对话框中选定的路径。
* **跨表查找**可选择单表或所有表，合计最多显示 200 条匹配。选择「所有表」时禁用「全部替换」。
* **快速定位**按 `Ctrl+G` 或点击网格左上角的坐标按钮，可同时输入行号 R 和列号 C，也可只填其中一项。

### 4. 500 万行实测基准

测试环境：Windows 11 x64 Release 构建（`cargo test --offline --release --test perf_benchmark -- --ignored --nocapture`），数据集为 **5,000,000 行**：

| 操作场景 | 实测耗时 | 设计目标 |
| :--- | :---: | :---: |
| 视口切片 `get_viewport`（第 0 行，60 行） | **4.64 ms** | < 15 ms |
| 视口切片 `get_viewport`（第 2,500,000 行，60 行） | **2.15 ms** | < 15 ms |
| 视口切片 `get_viewport`（第 4,999,940 行，60 行） | **1.78 ms** | < 15 ms |
| 500 万行 DuckDB 向量化下拉填充 | **45.0 ms** | < 500 ms |
| 500 万行批量去重（降至 250 万行） | **1,007.4 ms** | 秒级响应 |

## 技术栈

| 层级 | 组件 / 工具 | 核心用途 |
| :--- | :--- | :--- |
| **桌面框架** | **Tauri V2** | 基于系统原生 WebView2 的轻量级桌面框架，负责 54 个 Tauri IPC 命令（耗时操作异步执行）、自定义协议、窗口几何记忆、窗口控制与最小权限隔离。 |
| **后端核心** | **Rust** | 高性能、内存安全的系统级后端，承担并发调度、事务状态机与原生文件 I/O。 |
| | **`duckdb` (`bundled`, `parquet`)** | 内嵌列式分析引擎，支撑百万行排序、筛选、JOIN、去重、只读 SQL 执行与磁盘溢写（Spill）。 |
| | **`calamine` / `rust_xlsxwriter`** | Excel `.xls/.xlsx` 读取与 `constant_memory` 恒定内存流式分片写出。 |
| | **`encoding_rs` / `chardetng` / `csv`** | 编码自动探测、流式转码清洗与 RFC 4180 CSV/TSV 解析。 |
| | **`tokio` / `thiserror` / `serde`** | `spawn_blocking` 异步线程池隔离、结构化脱敏错误与前后端数据序列化。 |
| **前端界面** | **React 19** | 组件化桌面 UI 框架，构建工作区布局、交互弹窗与状态视图。 |
| | **TypeScript 5** | 强类型约束前后端共享元数据与 IPC 请求/响应契约。 |
| | **Tailwind CSS v4** | 瑞士纸白浅色主题变量与响应式排版。 |
| | **Zustand 5** | 细粒度 Selector 全局状态管理，支撑列宽保持、多任务进度与轻量视图偏好。 |
| | **HTML5 Canvas 2D** | 四层裁剪高 DPI 虚拟数据网格渲染引擎，实现 60fps 百万行平滑滚动。 |
| | **Monaco Editor** | 懒加载只读 SQL 工作台编辑器，提供 DuckDB 语法高亮、上下文补全与错误诊断。 |
| | **Lucide React** | 轻量线性图标集，统一桌面工具栏与操作菜单视觉语言。 |
| **构建与测试** | **Vite 6** | 极速前端构建与开发热更新（HMR），输出优化分包产物。 |
| | **pnpm** | 严格锁定的 Node.js 包管理器，保障依赖一致性与磁盘效率。 |
| | **Vitest** | 前端状态层与虚拟滚动数学模型单元测试框架。 |
| | **`cargo test` / `cargo clippy`** | Rust 后端端到端集成测试、安全回归测试与 500 万行性能基准测试。 |

## 目录结构

```text
Grid21/
├── index.html
├── package.json
├── vite.config.ts
├── tsconfig.json
├── src/                                  # React + TypeScript 前端（对齐标准瑞士模板结构）
│   ├── app.meta.ts                       # GRID / 21 产品身份卡元数据
│   ├── App.tsx                           # 主框架、主题同步、欢迎页、拖放导入与全局快捷键
│   ├── index.css                         # 导入 shell/styles/tokens.css + Grid21 Canvas 报表色板与 Monaco 浮层
│   ├── main.tsx                          # 离线 Inter / JetBrains Mono 字体与入口挂载
│   ├── api/tauri.ts                      # 54 个强类型 Tauri IPC 通信封装（含 config.json 偏好同步、缓存清理、更新检测、列清洗与分组汇总）
│   ├── shell/                            # 标准桌面壳层（BrandLockup、WindowControls、ModalShell、PageHeader、ColophonPage、SwissSelect、SwissSwitch、SwissRadioGroup、ReleaseUpdateRow、CommandPalette、ToastViewport、TooltipLayer、overlayStack、tokens.css）
│   ├── store/
│   │   ├── useWorkspaceStore.ts          # Zustand 全局状态管理（含列宽保持、多表置顶与配置同步）
│   │   └── useWorkspaceStore.test.ts     # Vitest 状态层单元测试
│   ├── types/grid.ts                     # 前后端共享类型定义与错误格式化
│   └── features/
│       ├── grid/                         # CanvasGrid、gridRenderer、useGridViewport、滚动条、单元格编辑与 scrollMath
│       ├── workspace/                    # TopToolbar、ActiveViewBar、SettingsPage、WorkspaceSidebar、SidebarSheetList、SidebarSchemaTree、FormulaPreviewBar、FormulaAssistPopover、formulaCatalog、useCommandItems 与工作区动作
│       ├── sql/                          # SqlConsoleDrawer、MonacoSqlEditor、duckdbSqlProvider
│       └── modals/                       # 列操作、拆合列、重载、多表关联、多表合并、去重、分组汇总、导出、查找替换、快速定位与公共编辑部模板（ModalOutputSection、ModalRuleList、ModalFieldPicker）
└── src-tauri/                            # Rust + DuckDB 原生后端
    ├── Cargo.toml
    ├── tauri.conf.json                   # 应用元数据、隐藏启动与受控本地 CSP 安全策略
    ├── tauri.macos.conf.json             # macOS 原生 Overlay 标题栏覆盖配置
    ├── capabilities/default.json         # Tauri V2 主窗口最小显式权限声明
    ├── icons/                            # GRID / 21 瑞士编号 PNG / 多尺寸 ICO / 64x64 RGBA 窗口图标
    ├── src/
    │   ├── main.rs / lib.rs              # Tauri 应用入口、tracing 日志、启动兜底、窗口几何恢复与退出会话清理
    │   ├── commands.rs                   # 54 个 Tauri IPC 命令（耗时操作异步执行）与进度事件分发
    │   ├── shell/                        # error、config（原子 JSON 配置）、window_geometry（多屏 DPI 安全窗口几何）、update_check、open_files（单实例文件接力队列）
    │   └── domain/
    │       ├── core/                     # error（脱敏）、types、session、delta、operation（任务取消/并发门控）、workspace 核心引擎
    │       └── ops/                      # shared（多源快照/物化/表达式/Schema）、io_import、io_export、view、profile、transform、aggregate、structure、join_dedup、formula、autofill、sql_console
    └── tests/
        ├── integration_tests.rs          # 端到端集成与 SQL/并发安全回归测试（44 项用例）
        └── perf_benchmark.rs             # 500 万行视口、填充与去重性能基准测试
```

## 快速使用（Windows 绿色便携版）

1. 前往 [Releases](https://github.com/KrayZerld/Grid21/releases) 页面下载 `Grid21-v0.5.1-windows-x64-portable.zip`；
2. 解压至任意目录，双击运行 `Grid21.exe` 即可使用（无需安装，卸载直接删除目录即可）；
3. **系统要求**：Windows 10 / 11 (x64)，需具备系统自带的 Microsoft Edge WebView2 Runtime。

> 可通过同批次发布的 `SHA256SUMS.txt` 校验压缩包完整性：
>
> ```powershell
> Get-FileHash .\Grid21-v0.5.1-windows-x64-portable.zip -Algorithm SHA256
> ```

## 快捷键一览

| 快捷键 / 操作 | 功能说明 |
| :--- | :--- |
| `Ctrl + K` | 打开 / 关闭全局命令面板（检索操作、切表、快速跳转至指定列） |
| `Ctrl + B` | 展开 / 收起右侧全局大纲栏 |
| `Ctrl + F` | 打开单表或跨表查找与替换浮层 |
| `Ctrl + G` | 快速定位，支持只填 R 或 C |
| `Ctrl + C` / `Ctrl + V` | 复制选区为 RFC 4180 TSV / 粘贴 TSV（单次最高 10 万格安全上限） |
| `Ctrl + Z` / `Ctrl + Shift + Z` / `Ctrl + Y` | 撤销 / 重做（最多 100 步毫秒级 DeltaMap 历史） |
| `Ctrl + Enter`（SQL 工作台内） | 执行当前 SQL（或选中片段）并自动物化为新表 |
| `Esc` | 从设置页返回工作区 |
| `拖放文件至窗口` | 关闭弹窗和命令面板后，可导入 CSV / TSV / TXT / XLSX / XLS / Parquet |
| `双击顶栏空白处` | 最大化 / 还原窗口（单击拖动移动窗口） |
| `双击单元格` / `Enter` / `F2` | 进入编辑模式（输入 `=...` 按 `Enter` 一步向量化计算整列，失焦防误触；顶部公式栏支持列名与函数补全） |
| `右键 / 点击列头` | 打开列操作标准弹框（排序、`Shift` 多列排序、改名/插列/删列、类型转换、文本清洗/填充、公式、多条件与值筛选） |
| `拖拽列头 / 列边界` | 零毫秒元数据列调序 / 调整列宽 |

## 本地数据与会话目录

| 路径 | 功能说明 |
| :--- | :--- |
| `%LOCALAPPDATA%\Grid21\sessions\<pid>_<uuid>\` | 单次运行临时 DuckDB 会话库、自动磁盘溢写目录（`spill\`）与独占 `session.lock` 锁文件；退出自动销毁，启动自动清理异常遗留孤儿目录。 |
| `%APPDATA%\com.kray7erld.grid21\config.json` | 行高密度、NULL 徽章、关联/合并/去重/导出默认选项与多屏窗口几何配置（原子写入 + 损坏备份）。侧栏折叠、表置顶和 SQL 抽屉高度等会话状态不写入此文件。 |
| `%APPDATA%\Grid21\sql_snippets.json` | SQL 工作台本地收藏片段（加锁临时文件原子写入）。 |

## 本地开发与构建

### 环境前置

* [Node.js](https://nodejs.org/)（本次验证使用 26.13.1）及 [pnpm](https://pnpm.io/) 12.25.1（与 `package.json` 的 `packageManager` 一致）
* [Rust](https://www.rust-lang.org/)（stable MSVC toolchain）
* Windows 需安装 **Visual Studio 2022 Build Tools**（勾选「使用 C++ 的桌面开发」，用于静态编译内嵌 DuckDB）与 WebView2 Runtime

### 常用命令

```powershell
# 1. 安装前端依赖
pnpm install

# 2. 启动开发环境（前端热更新 + 原生 Rust 窗口）
pnpm tauri:dev

# 3. 前端类型检查与单元测试
pnpm type-check
pnpm test

# 4. Rust 格式化检查、静态分析与集成测试（全离线运行）
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test --offline

# 5. 运行 500 万行 Release 性能基准测试（可选）
cargo test --offline --release --test perf_benchmark -- --ignored --nocapture

# 6. 构建绿色便携版 Release 可执行文件（产出 src-tauri/target/release/Grid21.exe）
cd ..
pnpm tauri:build
```

### 明确的非目标边界

为保证百万行级数据清洗场景的极致性能与稳定性，Grid21 刻意不做以下特性：

* 不支持 VBA / 宏、图表与数据透视表；
* 不支持单元格级富文本字体/背景色、合并单元格与可变行高；
* 不支持 Excel 自由网格跨行跨表动态公式依赖图（如 `=A1+B54321`）；
* 不依赖联网下载任何 DuckDB 运行时扩展。

## 安全与隐私说明

* **零原地篡改与会话隔离**：所有数据清洗与编辑均在本地临时 DuckDB 会话库内执行，绝不修改原始 CSV / XLSX / Parquet 文件；退出应用自动销毁临时会话目录（存在未导出变更时二次确认）。
* **零后台遥测与最小权限**：应用绝不在后台静默联网或上报遥测（仅在设置页手动点击「检查更新」时请求 GitHub Releases API）；`tauri.conf.json` 启用受控本地 CSP（`default-src 'self'`），`capabilities/default.json` 仅向 `main` 窗口开放必要的窗口控制与本地文件对话框权限。
* **只读 SQL 沙箱与错误脱敏**：SQL 工作台通过词法级只读防线阻止写操作、外部文件表函数、嵌套子查询隐式扫表、无参 `SHOW;` 及内部系统表访问；后端错误序列化统一脱敏内部物理表名与本机临时目录路径。

## 版本演进

* **v0.5.1**
  * **界面精炼与纯浅色瑞士编辑部设计统一**：移除深色主题与冗余描述文本，精修瑞士纸白浅色配色层次；移除底栏并将选区 `COUNT` / `SUM` 整合至公式栏，移除 `fx` 模板弹窗与表格右下角拖拽填充柄；顶栏「提取 / 清除」迁至视图操作栏右侧并整合；右侧大纲栏 `SHEETS` / `FIELDS` 重命名为 `TOPS` / `SHEETS` 并支持按表名过滤。
  * **列操作标准弹框与全站弹窗样式重构**：列操作抽离为左右双栏标准弹框（纯图标排序与列管理、6 类字段预检转换、规范控制符与空格/统一大写、空值与顺序填充、公式输入、多条件与 5 行去重值筛选）；拆分列与合并多列整合为顶栏「拆合」弹窗；移除对账功能；全站业务弹窗（关联、合并、汇总、去重、拆合、导出、重载、查找替换、定位）全面统一瑞士编辑部编号分节版式、公共输出/条件行模板与「确认 / 取消」文案，全站开关统一为 `ON ● / OFF ○` 印刷态。
  * **设置页持久化与 5,000 万行安全护栏**：将关联文本兼容、合并来源表名、去重策略/删除行与导出目标格式及参数全部抽离至双栏编辑部设置页并持久化到 `config.json`；设置页新增配置文件与会话缓存路径列表（点击复制与一键清理孤儿缓存）；SQL 控制台与分组汇总结果集安全护栏提升至 **50,000,000 行**。
