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
* **亮暗双主题与独立设置页**：默认跟随系统，顶栏支持三态主题循环切换，内置独立设置页管理主题、紧凑 (`30px`) / 舒适 (`36px`) 行高与空值 `NULL` 徽章，这三项偏好与窗口几何统一原子持久化至本地 `config.json`。
* **表切换与置顶**：右侧大纲栏（`Ctrl+B`）顶部默认展示最新打开的 3 张表，支持多表置顶插至顶部首行；下方字段结构树合并展示全部表并默认折叠，亦可通过底栏或命令面板（`Ctrl+K`）快速检索切表。切表后选区回到 A1。
* **关闭表**时，若该表有修改，应用会提供取消、先去导出、放弃修改并关闭三个选项。导出后表仍保留，确认期间有新修改时会取消关闭。

### 3. 百万行级数据清洗与只读 SQL 工作台

* **严格显式列类型转换、多列排序状态条与列数据剖析**：右键列头支持主/次多列排序、Top 值勾选筛选（纯只读增量合并，绝不静默刷盘）、条件筛选、列数据剖析（非空率、空值/空串计数、估算唯一值、数值 Min/Max/Avg/P50、文本长度与 Top-10 频次一键筛选）与列类型转换（`VARCHAR` / `BIGINT` / `DOUBLE` / `DATE` / `TIMESTAMP` / `BOOLEAN`，兼容 Excel 1900 日期序列号）；存在排序或筛选时网格顶部自动展示活动视图状态条，支持单项切换/移除与编辑后重新应用。
* **多表关联（VLOOKUP / SQL JOIN）、纵向合并、无代码分组汇总与双表主键对账**：默认 `VLOOKUP` 严格去重防膨胀模式，同时支持 `LEFT` / `INNER` / `RIGHT` / `FULL OUTER JOIN`、复合多键与跨类型文本兼容比较；支持多表按公共列名交集 `UNION ALL` 纵向合并；内置无代码 **Group By 分组汇总**（7 种聚合、`SUM(BIGINT)` `HUGEINT` 溢出自动转文本精度保护、支持当前筛选视图）；内置**双表主键对账（Sheet Diff）**（同快照严格校验主键唯一性与非空、支持前导零保留与可配浮点容差、输出原生类型并排双列差异表与增删改统计摘要）。
* **列级一键清洗变换与百万行批量去重/智能填充/列公式**：列头菜单内置「清洗」标签，支持文本去首尾空白（含全角空格/NBSP）、规范空白与控制符、大小写转换、向下填充（Forward Fill 保留头部空串）、空值批量填默认值、按字面分隔符拆分列（2~20 列）与多列拼接（2~20 列），零变化自动跳过保护撤销历史；支持多列去重、智能填充与 38+ 函数列级 AST 向量化公式引擎。
* **Monaco 只读 SQL 工作台**：内置懒加载 Monaco Editor，提供 DuckDB 关键字/函数/表名/列名智能补全、悬停表结构提示、错误行波浪线定位与本地 SQL 收藏片段；后端词法级只读校验拦截写操作、多语句、外部文件表函数、表函数子查询隐式扫表、无参 `SHOW;` 及内部系统表访问；在独立克隆连接上运行，支持多查询中断与 **5,000,000 行** 物化防写爆上限。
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
| | **Tailwind CSS v4** | 亮暗双主题变量与响应式排版。 |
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
│   ├── api/tauri.ts                      # 54 个强类型 Tauri IPC 通信封装（含 config.json 配置同步、更新检测、列剖析、列清洗、分组汇总与双表对账）
│   ├── shell/                            # 标准桌面壳层（BrandLockup、ThemeToggleButton、WindowControls、ModalShell、PageHeader、ColophonPage、SwissSelect、SwissSwitch、SwissRadioGroup、ReleaseUpdateRow、CommandPalette、ToastViewport、TooltipLayer、overlayStack、tokens.css）
│   ├── store/
│   │   ├── useWorkspaceStore.ts          # Zustand 全局状态管理（含列宽保持、多表置顶与配置同步）
│   │   └── useWorkspaceStore.test.ts     # Vitest 状态层单元测试
│   ├── types/grid.ts                     # 前后端共享类型定义与错误格式化
│   └── features/
│       ├── grid/                         # CanvasGrid、gridRenderer、useGridViewport、滚动条、列菜单、单元格编辑、智能填充与 scrollMath
│       ├── workspace/                    # TopToolbar、SettingsPage、WorkspaceSidebar、SidebarSheetList、SidebarSchemaTree、FormulaPreviewBar、FormulaAssistPopover、formulaCatalog、BottomBar、useCommandItems 与工作区动作
│       ├── sql/                          # SqlConsoleDrawer、MonacoSqlEditor、duckdbSqlProvider
│       └── modals/                       # 重载、多表关联、多表合并、去重、导出、查找替换、重操作确认弹窗（统一接入 ModalShell）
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
    │       └── ops/                      # shared（多源快照/物化/表达式/Schema）、io_import、io_export、view、profile、transform、aggregate、sheet_diff、structure、join_dedup、formula、autofill、sql_console
    └── tests/
        ├── integration_tests.rs          # 端到端集成与 SQL/并发安全回归测试（53 项用例）
        └── perf_benchmark.rs             # 500 万行视口、填充与去重性能基准测试
```

## 快速使用（Windows 绿色便携版）

1. 前往 [Releases](https://github.com/KrayZerld/Grid21/releases) 页面下载 `Grid21-v0.5.0-windows-x64-portable.zip`；
2. 解压至任意目录，双击运行 `Grid21.exe` 即可使用（无需安装，卸载直接删除目录即可）；
3. **系统要求**：Windows 10 / 11 (x64)，需具备系统自带的 Microsoft Edge WebView2 Runtime。

> 可通过同批次发布的 `SHA256SUMS.txt` 校验压缩包完整性：
>
> ```powershell
> Get-FileHash .\Grid21-v0.5.0-windows-x64-portable.zip -Algorithm SHA256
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
| `双击单元格` / `Enter` / `F2` | 进入编辑模式（输入 `=...` 按 `Enter` 一步向量化计算整列，失焦防误触；顶部公式栏支持智能补全与 `fx` 模板） |
| `拖拽 / 双击填充柄` | 向下智能填充序列或向量化铺满整列（按住 `Ctrl` 拖拽强制递增） |
| `右键点击列头` | 打开列菜单（排序、Top 值/条件筛选、列类型转换、重命名/插列/删列） |
| `拖拽列头 / 列边界` | 零毫秒元数据列调序 / 调整列宽 |

## 本地数据与会话目录

| 路径 | 功能说明 |
| :--- | :--- |
| `%LOCALAPPDATA%\Grid21\sessions\<pid>_<uuid>\` | 单次运行临时 DuckDB 会话库、自动磁盘溢写目录（`spill\`）与独占 `session.lock` 锁文件；退出自动销毁，启动自动清理异常遗留孤儿目录。 |
| `%APPDATA%\com.kray7erld.grid21\config.json` | 主题、行高密度、NULL 徽章与多屏窗口几何配置（原子写入 + 损坏备份）。侧栏折叠、表置顶和 SQL 抽屉高度等会话状态不写入此文件。 |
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

* **v0.5.0**
  * **列级一键清洗变换工具箱**：新增公共任务取消与并发门控框架（`OperationRegistry`）及多源共享执行底座；列头菜单新增「清洗」标签页，支持文本去首尾空白（含全角空格/NBSP）、规范空白与控制符、大小写转换、向下填充（Forward Fill 保留头部空串）、空值批量填充、按字面分隔符拆分列（`SplitColumnModal`）与多列拼接（`ConcatColumnsModal`），零变化自动跳过不清空撤销历史。
  * **无代码分组汇总（Group By）**：顶栏与命令面板新增 `GroupByModal`，支持 0~10 分组列、1~20 动态聚合指标（`COUNT(*)` / `COUNT` / `COUNT DISTINCT` / `SUM` / `AVG` / `MIN` / `MAX`）、仅统计当前筛选视图、500 万行物化保护与 `SUM(BIGINT)` `HUGEINT` 溢出自动转文本精度保护。
  * **双表主键对账 / 差异对比（Sheet Diff）**：顶栏与命令面板新增 `SheetDiffModal`，同快照严格预检主键唯一性与非空，支持跨类型文本兼容（保留前导零）、独立空白/空串/浮点容差比对、64 位掩码窄表预计算与原生类型并排双列输出，完整返回新增/删除/变更/一致统计摘要。
  * **活动视图、列数据剖析与开源协议升级**：整合活动视图状态条与多列排序、纯只读列数据剖析浮层、精确自适应列宽与 Windows 单实例命令行/「打开方式」文件接力；开源协议正式更新为 **GPL-3.0**。
* **v0.4.0**
  * **活动视图状态条与多列排序增强**：新增 `ActiveViewBar`（命中行数、多列排序序号与方向切换/删除 Chip、筛选摘要 Chip、编辑后「重新应用」提示与一键清空）；列头菜单支持主排序与 `Shift`/快捷按钮追加次排序；引入 `viewActions.ts` 串行队列、版本冲突 `CONFLICT` 统一错误码与 `sheetEpochs` 重同步防竞态。
  * **列数据剖析与纯只读统计路径**：右键列头新增瑞士印刷风列数据剖析浮层（总行数、非空率、空值/空串计数、估算唯一值、数值 Min/Max/Avg/P50、时间范围、文本长度与 Top-10 频次点击筛选），采用独立连接 + 私有临时表增量合并与独立取消通道；同步修复 `get_column_top_values` 打开菜单静默刷盘副作用，并使列头候选值排除本列自身筛选条件。
  * **精确自适应列宽与 Windows 单实例文件接力**：双击列边界升级为基于已加载可见区与 Canvas `measureText` 精确测量（区分比例/等宽字体与 CJK 宽度）；单实例升级支持冷启动、命令行与 Windows「打开方式」安全排队导入（支持 `.xlsm`、模态框/浮层期间自动暂缓并在关闭后逐文件续跑）。
* **v0.3.3**
  * **瑞士编辑排版设计语言升级**：设置页升级为无卡片盒的发丝线编辑分节排版（`PageHeader` + 底线分段选项 + `SwissSwitch` 滑块 + `.page-enter` 轻浮入场）；空态欢迎页重排为无框 7:5 瑞士扉页；关于入口由弹窗迭代为标准全页 `ColophonPage`；全量 15 处业务弹窗与列头菜单原生 `<select>` 替换为无障碍 Portal 下拉组件 `SwissSelect`，统一工作区与弹窗提示至全局 `TooltipLayer`。
  * **手动更新检测与安全依赖清零**：设置页与命令面板新增手动 GitHub Releases 更新检测（`check_app_update` / `open_release_url`，严格 SemVer 比较与官方 Release URL 白名单校验）；升级 `rust_xlsxwriter` 至 `0.107`、`serde_json` 至 `1.0.157`、`vitest` 至 `4.1.12` 并通过 `pnpm-workspace.yaml` 锁定 `dompurify >=3.5.0`，实现 `cargo audit` 与 `pnpm audit` 双零漏洞；新增 GitHub Actions CI 工作流。
* **v0.3.2**
  * **顶栏标准化与交互体验统一**：顶栏全面对齐瑞士标准模板（`h-9` 单层全员满高格栅、按功能组 1px 贯通竖线分隔、柔和满高强调色与设置页纯净态）；统一去重/关联/合并/导出弹窗字段选择器（`ModalFieldPicker` + `ColumnTypeBadge`），新增跨表查找与独立快速定位弹窗（`Ctrl+G`），切表与同表重排列升级为原子帧提交。
  * **快捷列公式智能补全与一步整列计算**：新增 `apply_column_formula` 后端命令，输入 `=...` 按 `Enter` 直接向量化计算并铺满整列（失焦自动恢复防误覆写）；顶部公式栏新增列名与 38+ 白名单函数智能补全浮层、`fx` 常用清洗模板菜单及完整键盘无障碍导航，自动规避含方括号列名。
  * **全链路数据精度与并发安全加固**：`delete_rows` 补齐跨确认框修订号校验与切表未就绪防护；修复 >1,000 行源选区循环填充截断、科学计数法自动填充误舍入与 `RIGHT`/`FULL JOIN` 匹配计数偏差；Parquet 导入与 SQL 结果物化改用精确 DuckDB 类型映射（`DECIMAL`/`UBIGINT`/`HUGEINT` 无损保留精度）；跨表尾小批量粘贴纳入原子事务与完整撤销/重做历史；大选区统计升级为短锁快照 + 独立连接聚合，退出「先去导出」精准定位未导出脏表。
