# Grid21

> 面向 **100 万 ~ 500 万行** 级海量数据的 Windows 11 离线桌面表格与数据清洗工作台 — **温润纸感 · 瑞士印刷排版风**。
>
> 基于 **Tauri V2 + Rust + 内嵌 DuckDB（静态 Parquet）+ HTML5 Canvas 2D + Monaco Editor** 构建，兼顾电子表格的直观手感与列式分析引擎的毫秒级吞吐。

## 核心特性

### 1. 极速导入与企业级脏 CSV 容错引擎

* **零弹窗即拖即开**：支持 `.csv` / `.tsv` / `.txt` / `.xlsx` / `.xls` / `.parquet`，拖入窗口或通过文件对话框即可毫秒至秒级入库；Excel 单次打开复用工作簿句柄自动导入所有非空表。
* **零精度丢失与严格保序**：CSV / TSV / Excel 导入时全列默认保留为 `VARCHAR`，杜绝身份证号、银行卡号、长订单号被科学计数法截断或丢失前导零；Parquet 保留原生列类型；导入阶段在独立克隆连接上局部开启插入保序，确保行序与源文件严格一致。
* **4 级渐进容错与丢行透明告警**：自动探测 UTF-8 / UTF-8 BOM / GB18030(GBK) / UTF-16 及 `chardetng` 编码与 `,` / `\t` / `;` / `|` 分隔符；针对 ERP / SAP 常见裸双引号、行内 `\0` 控制字节与错列脏行自动流式清洗并切换显式 Schema；触发 Stage 4 容错跳行时通过 DuckDB `store_rejects` 精确统计跳过行数并弹出 Warning Toast，绝不静默丢数据。
* **事务原子重新加载**：随时在顶栏重载并实时预览前 50 行，自由调整编码、分隔符、跳行、表头与容错项；先建暂存表成功后再在事务内原子替换原表，失败时原表毫发无损。

### 2. 瑞士纸感界面与高性能 Canvas 2D 虚拟网格

* **行列双维度虚拟切片 60fps 滚动**：采用「轻前端画布 + 重后端行列视口切片」架构，前端仅缓存当前可见区及预取缓冲，500 万行与数百列宽表滚动流畅、低内存占用。
* **瑞士印刷报表视觉与双主题**：提供「象牙纸白 + 瑞士朱陶」浅色与「温润暖炭 + 柔和陶红」深色双主题（默认跟随系统），支持紧凑 (`30px`) / 舒适 (`36px`) 行高与空值 `NULL` 徽章切换；采用四层裁剪绘制、冻结行号与表头、墨色表头底线与等宽数值排版。
* **可折叠大纲栏与全局命令面板**：左侧可折叠/调宽大纲栏（`Ctrl+B`）统一承载工作表清单与跨表字段结构树（支持搜索列、点击定位列及悬停 `+SQL` 插入标识符）；内置随窗宽自适应的 `Ctrl+K` 全局命令面板，一键检索操作、切表与跳列；无边框 Win11 标题栏支持拖动与双击最大化。

### 3. 百万行级数据清洗与只读 SQL 工作台

* **严格显式列类型转换**：右键列头支持升序/降序、Top 值勾选筛选（独立 `includeNull` 布尔项）、条件筛选与列类型转换（`VARCHAR` / `BIGINT` / `DOUBLE` / `DATE` / `TIMESTAMP` / `BOOLEAN`，兼容 Excel 1900 日期序列号）；转换前全列扫描展示脏值样本，可选自动置空。
* **多表关联（VLOOKUP / SQL JOIN）与纵向合并**：默认 `VLOOKUP` 严格去重防膨胀模式，同时支持 `LEFT` / `INNER` / `RIGHT` / `FULL OUTER JOIN`、复合多键与跨类型文本兼容比较；支持多表按公共列名交集 `UNION ALL` 纵向合并（同名列类型冲突自动统一为 `VARCHAR`）。
* **百万行批量去重与智能填充**：支持多列去重预检、保留首行/末行、生成新表或事务原子覆盖原表，并可选导出被剔除重复行；智能填充识别等差整数/小数、带前导零前缀编码（跨位宽自动扩展防截断）、按天/按月日期序列与循环复制，并内置白名单递归下降 AST 列级公式解析器（如 `=[单价] * [数量]`、`ROUND`、`CASE WHEN`）。
* **Monaco 只读 SQL 工作台**：内置懒加载 Monaco Editor，提供 DuckDB 关键字/函数/表名/列名智能补全、悬停表结构提示、错误行波浪线定位与本地 SQL 收藏片段；后端词法级只读校验拦截写操作、多语句、外部文件表函数、表函数子查询隐式扫表、无参 `SHOW;` 及内部系统表访问；在独立克隆连接上运行，支持多查询中断与 **5,000,000 行** 物化防写爆上限。
* **多格式原子流式导出**：支持 CSV / TSV（UTF-8 BOM / UTF-8 / GB18030、自定义分隔符与精确尾随零）、Excel `.xlsx`（`rust_xlsxwriter` `constant_memory` 恒定内存自动分片、等线字体、超 $2^{53}-1$ 的 18 位以上 `BIGINT` 自动文本防丢精度）与 Parquet（Snappy / Zstd），全格式采用临时文件 + 原子替换落盘并支持模板复用。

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
| **桌面框架** | **Tauri V2** | 基于系统原生 WebView2 的轻量级桌面框架，负责 43 个全异步 IPC 通信、自定义协议、窗口控制与最小权限隔离。 |
| **后端核心** | **Rust** | 高性能、内存安全的系统级后端，承担并发调度、事务状态机与原生文件 I/O。 |
| | **`duckdb` (`bundled`, `parquet`)** | 内嵌列式分析引擎，支撑百万行排序、筛选、JOIN、去重、只读 SQL 执行与磁盘溢写（Spill）。 |
| | **`calamine` / `rust_xlsxwriter`** | Excel `.xls/.xlsx` 读取与 `constant_memory` 恒定内存流式分片写出。 |
| | **`encoding_rs` / `chardetng` / `csv`** | 编码自动探测、流式转码清洗与 RFC 4180 CSV/TSV 解析。 |
| | **`tokio` / `thiserror` / `serde`** | `spawn_blocking` 异步线程池隔离、结构化脱敏错误与前后端数据序列化。 |
| **前端界面** | **React 19** | 组件化桌面 UI 框架，构建工作区布局、交互弹窗与状态视图。 |
| | **TypeScript 5** | 强类型约束前后端共享元数据与 IPC 请求/响应契约。 |
| | **Tailwind CSS v4** | 原子化样式系统，驱动象牙纸白 / 暖炭双主题设计 Token 与响应式排版。 |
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
├── src/                                  # React + TypeScript 前端
│   ├── App.tsx                           # 主框架、主题同步、欢迎页、拖放导入与全局快捷键
│   ├── index.css                         # 瑞士纸感/暖炭双主题变量、字体栈与 Monaco 浮层样式
│   ├── api/tauri.ts                      # 43 个强类型 Tauri IPC 通信封装
│   ├── store/
│   │   ├── useWorkspaceStore.ts          # Zustand 全局状态管理（含列宽保持与多任务进度）
│   │   └── useWorkspaceStore.test.ts     # Vitest 状态层单元测试
│   ├── types/grid.ts                     # 前后端共享类型定义与错误格式化
│   ├── utils/
│   │   ├── importFiles.ts                # 统一文件导入与容错告警封装
│   │   ├── workspaceActions.ts           # 跨入口文件选择、建表与重操作视图守卫公共动作
│   │   ├── scrollMath.ts                 # 虚拟滚动与列偏移纯数学计算
│   │   └── scrollMath.test.ts            # Vitest 单元测试
│   └── components/
│       ├── common/Tooltip.tsx            # Portal 主题自适应 Tooltip
│       ├── grid/                         # CanvasGrid、gridRenderer、useGridViewport、滚动条与列菜单
│       ├── layout/
│       │   ├── TopToolbar.tsx            # 无边框 Win11 集成顶栏
│       │   ├── WindowControls.tsx        # Win11 窗口控制三键
│       │   ├── ViewOptionsPopover.tsx    # 行高密度与 NULL 徽章设置浮层
│       │   ├── WorkspaceSidebar.tsx      # 可折叠/调宽左侧全局大纲栏容器
│       │   ├── SidebarSheetList.tsx      # 工作表清单、重命名与 SQL 插表名
│       │   ├── SidebarSchemaTree.tsx     # 跨表字段结构树、列定位与 SQL 插列名
│       │   ├── CommandPalette.tsx        # Ctrl+K 自适应全局命令面板
│       │   ├── useCommandItems.tsx       # 命令面板动作、切表与定位列注册表
│       │   ├── FormulaPreviewBar.tsx     # 坐标定位与防误覆写公式编辑栏
│       │   └── BottomBar.tsx             # 工作表快切胶囊、行列状态与选区统计底栏
│       ├── sql/
│       │   ├── SqlConsoleDrawer.tsx      # 全宽聚焦只读 SQL 控制台抽屉
│       │   ├── MonacoSqlEditor.tsx       # 懒加载 Monaco Editor 实例封装
│       │   └── duckdbSqlProvider.ts      # DuckDB 补全/悬停提供器与双主题定义
│       └── modals/                       # 重载、多表关联、多表合并、去重、导出、查找替换、关于与确认弹窗
└── src-tauri/                            # Rust + DuckDB 原生后端
    ├── Cargo.toml
    ├── tauri.conf.json                   # 应用元数据与受控本地 CSP 安全策略
    ├── capabilities/default.json         # Tauri V2 主窗口最小权限声明
    ├── icons/                            # G. 家族风格 PNG / 多尺寸 ICO / 64x64 RGBA 窗口图标
    ├── src/
    │   ├── main.rs / lib.rs              # Tauri 应用入口、窗口图标注入与退出会话清理
    │   ├── commands.rs                   # 43 个全异步 Tauri IPC 命令与进度事件分发
    │   ├── core/                         # error、types、session、delta、workspace 核心引擎
    │   └── ops/                          # io_import、io_export、view、structure、join_dedup、formula、autofill、sql_console
    └── tests/
        ├── integration_tests.rs          # 端到端集成与 SQL/并发安全回归测试（13 组核心用例）
        └── perf_benchmark.rs             # 500 万行视口、填充与去重性能基准测试
```

## 快速使用（Windows 绿色便携版）

1. 前往 [Releases](https://github.com/KrayZerld/Grid21/releases) 页面下载 `Grid21-v0.2.1-windows-x64-portable.zip`；
2. 解压至任意目录，双击运行 `Grid21.exe` 即可使用（无需安装，卸载直接删除目录即可）；
3. **系统要求**：Windows 10 / 11 (x64)，需具备系统自带的 Microsoft Edge WebView2 Runtime。

> 可通过同批次发布的 `SHA256SUMS.txt` 校验压缩包完整性：
>
> ```powershell
> Get-FileHash .\Grid21-v0.2.1-windows-x64-portable.zip -Algorithm SHA256
> ```

## 快捷键一览

| 快捷键 / 操作 | 功能说明 |
| :--- | :--- |
| `Ctrl + K` | 打开 / 关闭全局命令面板（检索操作、切表、快速跳转至指定列） |
| `Ctrl + B` | 展开 / 收起左侧全局大纲栏 |
| `Ctrl + F` | 打开查找与替换浮层 |
| `Ctrl + C` / `Ctrl + V` | 复制选区为 RFC 4180 TSV / 粘贴 TSV（单次最高 10 万格安全上限） |
| `Ctrl + Z` / `Ctrl + Shift + Z` / `Ctrl + Y` | 撤销 / 重做（最多 100 步毫秒级 DeltaMap 历史） |
| `Ctrl + Enter`（SQL 工作台内） | 执行当前 SQL（或选中片段）并自动物化为新表 |
| `拖放文件至窗口` | 直接导入 CSV / TSV / TXT / XLSX / XLS / Parquet |
| `双击顶栏空白处` | 最大化 / 还原窗口（单击拖动移动窗口） |
| `双击单元格` / `Enter` / `F2` | 进入单元格编辑模式（支持 `=[列A]*[列B]` 白名单列级公式） |
| `拖拽 / 双击填充柄` | 向下智能填充序列或向量化铺满整列（按住 `Ctrl` 拖拽强制递增） |
| `右键点击列头` | 打开列菜单（排序、Top 值/条件筛选、列类型转换、重命名/插列/删列） |
| `拖拽列头 / 列边界` | 零毫秒元数据列调序 / 调整列宽 |

## 本地数据与会话目录

| 路径 | 功能说明 |
| :--- | :--- |
| `%LOCALAPPDATA%\Grid21\sessions\<pid>_<uuid>\` | 单次运行临时 DuckDB 会话库、自动磁盘溢写目录（`spill\`）与独占 `session.lock` 锁文件；退出自动销毁，启动自动清理异常遗留孤儿目录。 |
| `%APPDATA%\Grid21\export_templates.json` | 导出字段与格式复用模板（加锁临时文件原子写入）。 |
| `%APPDATA%\Grid21\sql_snippets.json` | SQL 工作台本地收藏片段（加锁临时文件原子写入）。 |

## 本地开发与构建

### 环境前置

* [Node.js](https://nodejs.org/) >= 20 & [pnpm](https://pnpm.io/) >= 9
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
* **纯离线零遥测与最小权限**：应用无任何外网请求与遥测上报；`tauri.conf.json` 启用受控本地 CSP（`default-src 'self'`），`capabilities/default.json` 仅向 `main` 窗口开放必要的窗口控制与本地文件对话框权限。
* **只读 SQL 沙箱与错误脱敏**：SQL 工作台通过词法级只读防线阻止写操作、外部文件表函数、嵌套子查询隐式扫表、无参 `SHOW;` 及内部系统表访问；后端错误序列化统一脱敏内部物理表名与本机临时目录路径。

## 版本演进

* **v0.2.1**
  * **瑞士纸感视觉与信息架构重塑**：切换至「象牙纸白 + 瑞士朱陶」浅色 /「温润暖炭 + 柔陶红」深色双主题与瑞士报表风 Canvas 网格；新增可折叠左侧全局大纲栏（`Ctrl+B`）与自适应全局命令面板（`Ctrl+K`），收整极简扉页欢迎页、纯文字顶栏与极简底栏，换装 `G.` 家族图标。
  * **Monaco SQL 工作台升级与安全加固**：SQL 控制台升级为懒加载 Monaco Editor（支持 DuckDB 上下文补全、悬停表结构、错误波浪线、`fixedOverflowWidgets` 防遮挡浮层、大纲一键插标识符及浅/深高对比度配色）；进一步封堵表函数子查询本地文件绕过与无参 `SHOW;` / `SHOW VARIABLES` 枚举绕过。
  * **前端稳定性、性能与模块化优化**：修复跨表定位列时水平滚动被切表复位覆盖、隔离命令面板关闭态与大纲栏换行的高频重渲染、补发 Monaco 首次懒加载期间的 `+SQL` 插入请求、为 `Ctrl+K` / `Ctrl+F` 增加弹窗阻断护栏；抽离公共工作区动作层并拆分大型布局组件，精简未用 `append_rows` IPC。
* **v0.2.0**
  * **并发与性能体验升级**：排序、筛选、删行、查找与类型预检全面无锁化，百万行后台计算不再卡住界面；原地去重/关联新增并发冲突保护，防止覆盖计算期间的新编辑；编辑或排序后自动保持已拖好的列宽。
  * **数据安全与导出精准修复**：全面加固 SQL 控制台只读防线，封堵隐式本地文件读取与内部表名暴露；修复 Excel 导出极端 `i64::MIN` 溢出精度问题并保留自定义小数位显示格式；修复 Parquet 文件重载预览乱码。
  * **交互与主题细节打磨**：修复填充柄跨屏滚屏拖拽偏移、SQL 控制台编辑表格后丢失光标/撤销历史、以及全局快捷键劫持导致无法 `Ctrl+C` 复制报错信息的问题；补齐深色模式按钮对比度、去重高亮与 `Ctrl+Shift+Z` 重做支持。
* **v0.1.0**
  * **500 万行离线表格引擎**：基于 Tauri v2 + Rust + 内嵌 DuckDB + HTML5 Canvas 2D 构建，支持 60fps 行列双维虚拟滚动、毫秒级 100 步撤销重做与纯临时会话隔离（绝不篡改原始文件）。
  * **全格式容错导入与流式导出**：支持 CSV/TSV/XLSX/Parquet 零弹窗即拖即开与 4 级 ERP 脏 CSV 容错告警、实时预览重载，以及 CSV/XLSX（恒定内存自动分片与等线字体）/Parquet 流式导出与模板复用。
  * **百万行数据清洗全家桶**：内置严格显式列类型转换（兼容 Excel 日期序列号）、防膨胀 VLOOKUP / 多表 SQL JOIN、多表纵向合并、批量去重、智能下拉填充/白名单列级公式与单列快速清空。
  * **只读 SQL 控制台与桌面体验**：提供智能补全与多查询独立中断、深浅双主题、无边框标题栏与「关于」弹窗。
