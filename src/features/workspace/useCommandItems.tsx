import { useMemo } from "react";
import {
  Columns3,
  CopyMinus,
  Crosshair,
  Download,
  FileOutput,
  FilterX,
  FolderOpen,
  GitCompareArrows,
  GitMerge,
  Info,
  Layers,
  Moon,
  PanelRight,
  Plus,
  Redo2,
  RefreshCw,
  Search,
  Settings,
  Sigma,
  SlidersHorizontal,
  Sun,
  Table2,
  Terminal,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { api } from "../../api/tauri";
import type { CommandPaletteItem } from "../../shell";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";
import {
  clearActiveViewAction,
  createBlankSheetAction,
  extractActiveViewAction,
  guardHeavyModalAction,
  openLocalFilesDialog,
  requestCloseSheet,
  requestDeleteSelectedRows,
} from "./workspaceActions";

export type CommandItem = CommandPaletteItem;

export function useCommandItems(): CommandPaletteItem[] {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const setActiveSheetId = useWorkspaceStore((s) => s.setActiveSheetId);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const setSqlDrawerOpen = useWorkspaceStore((s) => s.setSqlDrawerOpen);
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const toggleSettings = useWorkspaceStore((s) => s.toggleSettings);
  const aboutOpen = useWorkspaceStore((s) => s.aboutOpen);
  const setAboutOpen = useWorkspaceStore((s) => s.setAboutOpen);
  const setSettingsOpen = useWorkspaceStore((s) => s.setSettingsOpen);
  const checkAppUpdate = useWorkspaceStore((s) => s.checkAppUpdate);
  const resolvedTheme = useWorkspaceStore((s) => s.resolvedTheme);
  const setThemeMode = useWorkspaceStore((s) => s.setThemeMode);
  const rowHeight = useWorkspaceStore((s) => s.rowHeight);
  const setRowHeight = useWorkspaceStore((s) => s.setRowHeight);
  const showNullBadge = useWorkspaceStore((s) => s.showNullBadge);
  const setShowNullBadge = useWorkspaceStore((s) => s.setShowNullBadge);
  const requestScrollTo = useWorkspaceStore((s) => s.requestScrollTo);
  const pushToast = useWorkspaceStore((s) => s.pushToast);

  const activeSheet = useMemo(
    () => sheets.find((s) => s.sheetId === activeSheetId) ?? null,
    [sheets, activeSheetId]
  );

  return useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
      {
        id: "open-files",
        group: "操作",
        label: "打开本地数据文件",
        sublabel: "CSV / TSV / XLSX / Parquet",
        icon: <FolderOpen className="w-3.5 h-3.5" />,
        run: () => openLocalFilesDialog(activeSheetId),
      },
      {
        id: "new-blank",
        group: "操作",
        label: "新建空白数据表",
        sublabel: "100 行 × 8 列",
        icon: <Plus className="w-3.5 h-3.5" />,
        run: async () => {
          await createBlankSheetAction();
        },
      },
    ];

    const gridCommands: CommandItem[] = [];
    if (activeSheet) {
      list.push(
        {
          id: "toggle-sql",
          group: "操作",
          label: sqlDrawerOpen ? "收起 SQL 工作台" : "打开 SQL 工作台",
          sublabel: "DuckDB 本地 SQL 查询",
          icon: <Terminal className="w-3.5 h-3.5" />,
          run: () => setSqlDrawerOpen(!sqlDrawerOpen),
        }
      );
      gridCommands.push(
        {
          id: "find-replace",
          group: "操作",
          label: "查找与替换",
          shortcut: "Ctrl+F",
          icon: <Search className="w-3.5 h-3.5" />,
          run: () => setActiveModal("findReplace"),
        },
        {
          id: "goto-coord",
          group: "操作",
          label: "快速定位坐标",
          sublabel: "按列号 (C) / 行号 (R) 跳转",
          shortcut: "Ctrl+G",
          icon: <Crosshair className="w-3.5 h-3.5" />,
          run: () => setActiveModal("gotoCoord"),
        },
        {
          id: "group-by",
          group: "操作",
          label: `分组汇总 · 「${activeSheet.alias}」`,
          sublabel: "无代码 GROUP BY 聚合统计",
          icon: <Sigma className="w-3.5 h-3.5" />,
          run: () => setActiveModal("groupBy", activeSheet.sheetId),
        },
        ...(sheets.length >= 2
          ? [
              {
                id: "sheet-diff",
                group: "操作",
                label: "双表主键对账 / 差异对比",
                sublabel: "新增 / 删除 / 变更字段核对",
                icon: <GitCompareArrows className="w-3.5 h-3.5" />,
                run: () => setActiveModal("sheetDiff"),
              },
            ]
          : []),
        ...(activeSheet.columns.length >= 2
          ? [
              {
                id: "concat-columns",
                group: "清洗",
                label: `拼接多列 · 「${activeSheet.alias}」`,
                sublabel: "合并 2~20 列为新文本列",
                icon: <Layers className="w-3.5 h-3.5" />,
                run: () => guardHeavyModalAction(activeSheet, "concatColumns"),
              },
            ]
          : []),
        {
          id: "export",
          group: "操作",
          label: `导出「${activeSheet.alias}」`,
          sublabel: "CSV / XLSX / Parquet",
          icon: <Download className="w-3.5 h-3.5" />,
          run: () => setActiveModal("export"),
        },
        {
          id: "vlookup",
          group: "操作",
          label: "多表关联 (VLOOKUP / JOIN)",
          icon: <GitMerge className="w-3.5 h-3.5" />,
          run: () => guardHeavyModalAction(activeSheet, "vlookup"),
        },
        {
          id: "dedup",
          group: "操作",
          label: "按列批量去重",
          icon: <CopyMinus className="w-3.5 h-3.5" />,
          run: () => guardHeavyModalAction(activeSheet, "dedup"),
        }
      );

      gridCommands.push({
        id: "close-sheet",
        group: "操作",
        label: `关闭表「${activeSheet.alias}」`,
        icon: <X className="w-3.5 h-3.5" />,
        run: () => requestCloseSheet(activeSheet.sheetId),
      });
      if (activeSheet.visibleRows > 0) {
        gridCommands.push({
          id: "delete-rows",
          group: "操作",
          label: "删除选中行",
          icon: <Trash2 className="w-3.5 h-3.5" />,
          run: () => requestDeleteSelectedRows(activeSheet),
        });
      }

      if (sheets.length >= 2) {
        gridCommands.push({
          id: "merge",
          group: "操作",
          label: "多表纵向合并 (UNION ALL)",
          icon: <Layers className="w-3.5 h-3.5" />,
          run: () => setActiveModal("merge"),
        });
      }

      if (activeSheet.importSpec) {
        gridCommands.push({
          id: "reload",
          group: "操作",
          label: "调整编码与分隔符重新加载",
          icon: <RefreshCw className="w-3.5 h-3.5" />,
          run: () => setActiveModal("reload"),
        });
      }

      if (activeSheet.hasActiveView) {
        gridCommands.push(
          {
            id: "extract-view",
            group: "操作",
            label: "提取当前筛选结果为新表",
            icon: <FileOutput className="w-3.5 h-3.5" />,
            run: () => extractActiveViewAction(activeSheet.sheetId),
          },
          {
            id: "clear-view",
            group: "操作",
            label: "清除当前排序与筛选",
            icon: <FilterX className="w-3.5 h-3.5" />,
            run: () => clearActiveViewAction(activeSheet.sheetId),
          }
        );
      }

      if (activeSheet.canUndo) {
        gridCommands.push({
          id: "undo",
          group: "操作",
          label: "撤销上一步编辑",
          shortcut: "Ctrl+Z",
          icon: <Undo2 className="w-3.5 h-3.5" />,
          run: async () => {
            try {
              const updated = await api.undo(activeSheet.sheetId);
              upsertSheet(updated);
              if (updated.hasActiveView) useWorkspaceStore.getState().markViewStale(updated.sheetId);
            } catch (e) {
              pushToast("error", formatError(e).message);
            }
          },
        });
      }

      if (activeSheet.canRedo) {
        gridCommands.push({
          id: "redo",
          group: "操作",
          label: "重做编辑",
          shortcut: "Ctrl+Y",
          icon: <Redo2 className="w-3.5 h-3.5" />,
          run: async () => {
            try {
              const updated = await api.redo(activeSheet.sheetId);
              upsertSheet(updated);
              if (updated.hasActiveView) useWorkspaceStore.getState().markViewStale(updated.sheetId);
            } catch (e) {
              pushToast("error", formatError(e).message);
            }
          },
        });
      }
    }

    if (sheets.length > 0) {
      list.push({
        id: "toggle-sidebar",
        group: "视图",
        label: sidebarOpen ? "收起右侧大纲栏" : "展开右侧大纲栏",
        shortcut: "Ctrl+B",
        icon: <PanelRight className="w-3.5 h-3.5" />,
        run: () => toggleSidebar(),
      });
    }

    const preferences: CommandItem[] = [
      {
        id: "toggle-settings",
        group: "视图",
        label: settingsOpen ? "返回工作区" : "打开设置",
        sublabel: "主题、行高密度与空值徽章",
        icon: <Settings className="w-3.5 h-3.5" />,
        run: () => toggleSettings(),
      },
      {
        id: "toggle-theme",
        group: "视图",
        label: resolvedTheme === "dark" ? "切换至中性纸白浅色模式" : "切换至工业深炭深色模式",
        icon:
          resolvedTheme === "dark" ? (
            <Sun className="w-3.5 h-3.5" />
          ) : (
            <Moon className="w-3.5 h-3.5" />
          ),
        run: () => setThemeMode(resolvedTheme === "dark" ? "light" : "dark"),
      },
      {
        id: "toggle-density",
        group: "视图",
        label: rowHeight === 30 ? "切换为舒适行高 (36px)" : "切换为紧凑行高 (30px)",
        icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
        run: () => setRowHeight(rowHeight === 30 ? 36 : 30),
      },
      {
        id: "toggle-null-badge",
        group: "视图",
        label: showNullBadge ? "隐藏空值 NULL 徽章" : "显示空值 NULL 徽章",
        icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
        run: () => setShowNullBadge(!showNullBadge),
      },
      {
        id: "check-update",
        group: "视图",
        label: "检查 Grid21 更新",
        sublabel: "手动检查 GitHub Releases 最新版本",
        icon: <RefreshCw className="w-3.5 h-3.5" />,
        run: () => {
          setSettingsOpen(true);
          void checkAppUpdate();
        },
      },
      {
        id: "about",
        group: "视图",
        label: aboutOpen ? "关闭关于页并返回工作区" : "关于 Grid21（Colophon）",
        icon: <Info className="w-3.5 h-3.5" />,
        run: () => setAboutOpen(!aboutOpen),
      }
    ];

    const navigation: CommandItem[] = [];
    for (const s of sheets) {
      navigation.push({
        id: `sheet:${s.sheetId}`,
        group: "切换表",
        label: s.alias,
        sublabel: `${s.totalRows.toLocaleString()} 行 · ${s.columns.length} 列${
          s.sheetId === activeSheetId ? " · 当前" : ""
        }`,
        icon: <Table2 className="w-3.5 h-3.5" />,
        run: () => setActiveSheetId(s.sheetId),
      });
    }

    const columnCommands: CommandItem[] = [];
    if (activeSheet) {
      activeSheet.columns.forEach((col, idx) => {
        columnCommands.push({
          id: `col:${col.colId}`,
          group: "定位列",
          label: col.name,
          sublabel: `第 ${idx + 1} 列 · ${col.dataType}`,
          icon: <Columns3 className="w-3.5 h-3.5" />,
          run: () => requestScrollTo(useWorkspaceStore.getState().selection.focusRow, idx),
        });
      });
    }

    return [
      ...list.map((item) => inWorkspace(item)),
      ...gridCommands.map((item) => inWorkspace(item, activeSheetId)),
      ...preferences,
      ...navigation.map((item) => inWorkspace(item)),
      ...columnCommands.map((item) => inWorkspace(item, activeSheetId)),
    ];
  }, [
    aboutOpen,
    activeSheet,
    activeSheetId,
    checkAppUpdate,
    pushToast,
    requestScrollTo,
    resolvedTheme,
    rowHeight,
    setAboutOpen,
    setActiveModal,
    setActiveSheetId,
    setRowHeight,
    setSettingsOpen,
    setShowNullBadge,
    setSqlDrawerOpen,
    setThemeMode,
    settingsOpen,
    sheets,
    showNullBadge,
    sidebarOpen,
    sqlDrawerOpen,
    toggleSettings,
    toggleSidebar,
    upsertSheet,
  ]);
}

function inWorkspace(item: CommandItem, sheetId?: string | null): CommandItem {
  return {
    ...item,
    run: () => {
      const state = useWorkspaceStore.getState();
      if (sheetId && (state.activeSheetId !== sheetId || state.committedViewportSheetId !== sheetId)) return;
      if (state.settingsOpen) state.setSettingsOpen(false);
      if (state.aboutOpen) state.setAboutOpen(false);
      return item.run();
    },
  };
}
