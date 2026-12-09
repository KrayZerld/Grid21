import React, { useMemo } from "react";
import {
  Columns3,
  CopyMinus,
  Download,
  FileOutput,
  FilterX,
  FolderOpen,
  GitMerge,
  Info,
  Layers,
  Moon,
  PanelLeft,
  Plus,
  Redo2,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sun,
  Table2,
  Terminal,
  Undo2,
} from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError } from "../../types/grid";
import {
  clearActiveViewAction,
  createBlankSheetAction,
  extractActiveViewAction,
  guardHeavyModalAction,
  openLocalFilesDialog,
} from "../../utils/workspaceActions";

export interface CommandItem {
  id: string;
  group: "操作" | "切换表" | "定位列" | "视图";
  label: string;
  sublabel?: string;
  shortcut?: string;
  icon: React.ReactNode;
  run: () => void | Promise<void>;
}

export function useCommandItems(): CommandItem[] {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const activeSheetId = useWorkspaceStore((s) => s.activeSheetId);
  const setActiveSheetId = useWorkspaceStore((s) => s.setActiveSheetId);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const setActiveModal = useWorkspaceStore((s) => s.setActiveModal);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const setSqlDrawerOpen = useWorkspaceStore((s) => s.setSqlDrawerOpen);
  const sidebarOpen = useWorkspaceStore((s) => s.sidebarOpen);
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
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

    if (activeSheet) {
      list.push(
        {
          id: "toggle-sql",
          group: "操作",
          label: sqlDrawerOpen ? "收起 SQL 工作台" : "打开 SQL 工作台",
          sublabel: "DuckDB 本地 SQL 查询",
          icon: <Terminal className="w-3.5 h-3.5" />,
          run: () => setSqlDrawerOpen(!sqlDrawerOpen),
        },
        {
          id: "find-replace",
          group: "操作",
          label: "查找与替换",
          shortcut: "Ctrl+F",
          icon: <Search className="w-3.5 h-3.5" />,
          run: () => setActiveModal("findReplace"),
        },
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

      if (sheets.length >= 2) {
        list.push({
          id: "merge",
          group: "操作",
          label: "多表纵向合并 (UNION ALL)",
          icon: <Layers className="w-3.5 h-3.5" />,
          run: () => setActiveModal("merge"),
        });
      }

      if (activeSheet.importSpec) {
        list.push({
          id: "reload",
          group: "操作",
          label: "调整编码与分隔符重新加载",
          icon: <RefreshCw className="w-3.5 h-3.5" />,
          run: () => setActiveModal("reload"),
        });
      }

      if (activeSheet.hasActiveView) {
        list.push(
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
        list.push({
          id: "undo",
          group: "操作",
          label: "撤销上一步编辑",
          shortcut: "Ctrl+Z",
          icon: <Undo2 className="w-3.5 h-3.5" />,
          run: async () => {
            try {
              upsertSheet(await api.undo(activeSheet.sheetId));
            } catch (e) {
              pushToast("error", formatError(e).message);
            }
          },
        });
      }

      if (activeSheet.canRedo) {
        list.push({
          id: "redo",
          group: "操作",
          label: "重做编辑",
          shortcut: "Ctrl+Y",
          icon: <Redo2 className="w-3.5 h-3.5" />,
          run: async () => {
            try {
              upsertSheet(await api.redo(activeSheet.sheetId));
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
        label: sidebarOpen ? "收起左侧大纲栏" : "展开左侧大纲栏",
        shortcut: "Ctrl+B",
        icon: <PanelLeft className="w-3.5 h-3.5" />,
        run: () => toggleSidebar(),
      });
    }

    list.push(
      {
        id: "toggle-theme",
        group: "视图",
        label: resolvedTheme === "dark" ? "切换至象牙纸白浅色模式" : "切换至暖炭深色模式",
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
        id: "about",
        group: "视图",
        label: "关于 Grid21",
        icon: <Info className="w-3.5 h-3.5" />,
        run: () => setActiveModal("about"),
      }
    );

    for (const s of sheets) {
      list.push({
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

    if (activeSheet) {
      activeSheet.columns.forEach((col, idx) => {
        list.push({
          id: `col:${col.colId}`,
          group: "定位列",
          label: col.name,
          sublabel: `第 ${idx + 1} 列 · ${col.dataType}`,
          icon: <Columns3 className="w-3.5 h-3.5" />,
          run: () => requestScrollTo(useWorkspaceStore.getState().selection.focusRow, idx),
        });
      });
    }

    return list;
  }, [
    activeSheet,
    activeSheetId,
    pushToast,
    requestScrollTo,
    resolvedTheme,
    rowHeight,
    setActiveModal,
    setActiveSheetId,
    setRowHeight,
    setShowNullBadge,
    setSqlDrawerOpen,
    setThemeMode,
    sheets,
    showNullBadge,
    sidebarOpen,
    sqlDrawerOpen,
    toggleSidebar,
    upsertSheet,
  ]);
}
