import React, { useEffect, useMemo, useRef, useState } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import { sql, StandardSQL } from "@codemirror/lang-sql";
import { autocompletion } from "@codemirror/autocomplete";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Database,
  Play,
  Save,
  Square,
  Trash2,
} from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SqlSnippet } from "../../types/grid";
import { Tooltip } from "../common/Tooltip";

export const SqlConsoleDrawer: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const setSqlDrawerOpen = useWorkspaceStore((s) => s.setSqlDrawerOpen);
  const sqlDrawerHeight = useWorkspaceStore((s) => s.sqlDrawerHeight);
  const setSqlDrawerHeight = useWorkspaceStore((s) => s.setSqlDrawerHeight);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const resolvedTheme = useWorkspaceStore((s) => s.resolvedTheme);

  const editorMountRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const schemaCompRef = useRef(new Compartment());
  const themeCompRef = useRef(new Compartment());
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const runningRef = useRef(false);
  const [sqlText, setSqlText] = useState("SELECT * FROM ");
  const sqlTextRef = useRef(sqlText);
  sqlTextRef.current = sqlText;
  const [running, setRunning] = useState(false);
  const [statusLine, setStatusLine] = useState<string>("就绪");
  const [snippets, setSnippets] = useState<SqlSnippet[]>([]);
  const [snippetName, setSnippetName] = useState("");
  const [showSnippets, setShowSnippets] = useState(false);
  const [collapsedSheets, setCollapsedSheets] = useState<Record<string, boolean>>({});

  const toggleSheetCollapse = (sheetId: string) => {
    setCollapsedSheets((prev) => ({ ...prev, [sheetId]: !prev[sheetId] }));
  };

  // 关闭所有表时自动收起 SQL 控制台
  useEffect(() => {
    if (sheets.length === 0 && sqlDrawerOpen) {
      setSqlDrawerOpen(false);
    }
  }, [sheets.length, sqlDrawerOpen, setSqlDrawerOpen]);

  useEffect(() => {
    if (!sqlDrawerOpen) return;
    api
      .loadSqlSnippets()
      .then(setSnippets)
      .catch(() => {});
  }, [sqlDrawerOpen]);

  // 自动将第一张表名预填到初始示例 SQL
  useEffect(() => {
    if (sheets.length > 0 && sqlText.trim() === "SELECT * FROM") {
      const next = `SELECT * FROM "${sheets[0].alias}";`;
      setSqlText(next);
      if (viewRef.current) {
        viewRef.current.dispatch({
          changes: { from: 0, to: viewRef.current.state.doc.length, insert: next },
        });
      }
    }
  }, [sheets.length]);

  const isDark = resolvedTheme === "dark";

  const runSqlRef = useRef<() => void>(() => {});

  const handleRun = async () => {
    if (runningRef.current) return;
    const view = viewRef.current;
    const raw = view
      ? (() => {
          const sel = view.state.selection.main;
          if (!sel.empty) return view.state.sliceDoc(sel.from, sel.to);
          return view.state.doc.toString();
        })()
      : sqlTextRef.current;

    if (!raw.trim()) {
      pushToast("warning", "请输入 SQL 查询语句");
      return;
    }

    runningRef.current = true;
    setRunning(true);
    setStatusLine("正在独立线程中执行查询...");
    try {
      const res = await api.executeSqlQuery(raw);
      upsertSheet(res.sheet, true);
      setStatusLine(
        `成功：返回 ${res.rowCount.toLocaleString()} 行，耗时 ${res.elapsedMs.toFixed(
          1
        )} ms，已物化为「${res.sheet.alias}」`
      );
      pushToast("success", `查询完成，已生成表「${res.sheet.alias}」`);
    } catch (e) {
      const err = formatError(e);
      setStatusLine(`错误：${err.message}`);
      pushToast("error", err.message);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  };
  runSqlRef.current = () => void handleRun();

  const handleStop = async () => {
    try {
      await api.cancelSqlQuery();
      setStatusLine("已发送中断信号...");
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  // 仅基于表名和列名构建稳定的 schema 签名，避免编辑单元格/拖列宽触发无意义更新
  const schemaSignature = useMemo(
    () => sheets.map((s) => `${s.alias}:${s.columns.map((c) => c.name).join(",")}`).join("|"),
    [sheets]
  );

  const sqlSchema = useMemo(() => {
    const schema: Record<string, string[]> = {};
    for (const s of sheets) {
      schema[s.alias] = s.columns.map((c) => c.name);
    }
    return schema;
  }, [schemaSignature]);
  const sqlSchemaRef = useRef(sqlSchema);
  sqlSchemaRef.current = sqlSchema;
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;

  // 仅在抽屉开关时创建/销毁 CodeMirror 6 实例，绝不因 sheets/theme 变动毁掉光标与撤销栈
  useEffect(() => {
    if (!sqlDrawerOpen || !editorMountRef.current) return;

    const extensions = [
      keymap.of([
        {
          key: "Mod-Enter",
          run: () => {
            runSqlRef.current();
            return true;
          },
        },
        ...defaultKeymap,
      ]),
      schemaCompRef.current.of(
        sql({
          dialect: StandardSQL,
          schema: sqlSchemaRef.current,
          upperCaseKeywords: true,
        })
      ),
      themeCompRef.current.of(isDarkRef.current ? oneDark : []),
      autocompletion(),
      EditorView.lineWrapping,
      EditorView.updateListener.of((u) => {
        if (u.docChanged) {
          setSqlText(u.state.doc.toString());
        }
      }),
      EditorView.theme({
        "&": { height: "100%", fontSize: "14px" },
        ".cm-scroller": {
          overflow: "auto",
          fontFamily:
            "'Cascadia Mono', Consolas, 'Microsoft YaHei UI', 'Microsoft YaHei', ui-monospace, monospace",
        },
      }),
    ];

    const state = EditorState.create({
      doc: sqlTextRef.current,
      extensions,
    });
    const view = new EditorView({
      state,
      parent: editorMountRef.current,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [sqlDrawerOpen]);

  // 表结构变化时通过 Compartment 动态热更新补全 Schema（保留编辑状态与撤销历史）
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: schemaCompRef.current.reconfigure(
        sql({
          dialect: StandardSQL,
          schema: sqlSchema,
          upperCaseKeywords: true,
        })
      ),
    });
  }, [sqlSchema]);

  // 深浅主题切换时通过 Compartment 热更新主题
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompRef.current.reconfigure(isDark ? oneDark : []),
    });
  }, [isDark]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  const insertIdentifier = (text: string) => {
    const view = viewRef.current;
    if (!view) return;
    const pos = view.state.selection.main.head;
    const quoted = `"${text.replace(/"/g, '""')}"`;
    view.dispatch({
      changes: { from: pos, to: pos, insert: quoted },
      selection: { anchor: pos + quoted.length },
    });
    view.focus();
  };

  const handleSaveSnippet = async () => {
    const name = snippetName.trim() || `SQL片段_${snippets.length + 1}`;
    const doc = viewRef.current?.state.doc.toString() ?? sqlText;
    if (!doc.trim()) return;
    try {
      const updated = await api.saveSqlSnippet({
        id: `sn_${Date.now()}`,
        name,
        sql: doc,
        updatedAt: new Date().toISOString(),
      });
      setSnippets(updated);
      setSnippetName("");
      pushToast("success", `已收藏 SQL 片段「${name}」`);
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    resizeCleanupRef.current?.();
    const startY = e.clientY;
    const startH = sqlDrawerHeight;
    const onMove = (ev: MouseEvent) => {
      setSqlDrawerHeight(startH + (startY - ev.clientY));
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      if (resizeCleanupRef.current === cleanup) resizeCleanupRef.current = null;
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
  };

  if (!sqlDrawerOpen) return null;

  return (
    <section
      className="flex flex-col border-t shrink-0"
      style={{
        height: sqlDrawerHeight,
        backgroundColor: "var(--md-surface-container-low)",
        borderColor: "var(--md-outline-variant)",
      }}
    >
      {/* 顶部拖拽调整高度手柄 + 控制栏 */}
      <div
        onMouseDown={startResize}
        className="h-1.5 cursor-ns-resize hover:bg-[var(--md-primary)]/40 transition-colors"
      />
      <div
        className="h-10 px-3 flex items-center justify-between gap-2 border-b text-[13px] shrink-0"
        style={{ borderColor: "var(--grid-line)" }}
      >
        <span className="font-semibold tracking-tight">SQL</span>

        <div className="flex items-center gap-1.5">
          {running && (
            <Tooltip label="停止查询" side="top">
              <button
                onClick={handleStop}
                className="inline-flex items-center justify-center w-7 h-7 rounded-lg cursor-pointer"
                style={{
                  backgroundColor: "var(--md-error)",
                  color: "var(--md-on-error)",
                }}
              >
                <Square className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
          )}
          <Tooltip label={`收藏片段 (${snippets.length})`} side="top">
            <button
              onClick={() => setShowSnippets(!showSnippets)}
              className="inline-flex items-center justify-center w-7 h-7 rounded-lg cursor-pointer transition-colors hover:bg-[var(--md-surface-container-highest)]"
              style={
                showSnippets
                  ? {
                      backgroundColor: "var(--md-primary-container)",
                      color: "var(--md-on-primary-container)",
                    }
                  : undefined
              }
            >
              <BookmarkPlus className="w-4 h-4" />
            </button>
          </Tooltip>
          <Tooltip label="运行 (Ctrl+Enter)" side="top">
            <button
              onClick={handleRun}
              disabled={running}
              className="inline-flex items-center justify-center gap-1.5 px-3 h-7 rounded-full text-xs font-medium cursor-pointer disabled:opacity-50 hover:brightness-105 transition-all"
              style={{
                backgroundColor: "var(--md-primary)",
                color: "var(--md-on-primary)",
              }}
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>运行</span>
            </button>
          </Tooltip>
        </div>
      </div>

      {/* 主体：左侧表字段树 + 右侧 CodeMirror 6 */}
      <div className="flex flex-1 min-h-0">
        <aside
          className="w-60 border-r overflow-y-auto p-2.5 space-y-2 text-[13px] shrink-0"
          style={{ borderColor: "var(--md-outline-variant)" }}
        >
          {showSnippets ? (
            <div className="space-y-2">
              <div className="font-semibold text-xs opacity-75">本地 SQL 收藏</div>
              <div className="flex items-center gap-1">
                <input
                  value={snippetName}
                  onChange={(e) => setSnippetName(e.target.value)}
                  placeholder="片段名称"
                  className="flex-1 min-w-0 h-7 rounded-lg border px-2 text-xs"
                  style={{
                    backgroundColor: "var(--md-surface-container-lowest)",
                    borderColor: "var(--md-outline-variant)",
                  }}
                />
                <Tooltip label="保存当前 SQL" side="top">
                  <button
                    type="button"
                    onClick={handleSaveSnippet}
                    aria-label="保存当前 SQL"
                    className="inline-flex items-center justify-center w-7 h-7 rounded-lg cursor-pointer shrink-0 hover:brightness-95 transition-all"
                    style={{
                      backgroundColor: "var(--md-primary-container)",
                      color: "var(--md-on-primary-container)",
                    }}
                  >
                    <Save className="w-3.5 h-3.5" />
                  </button>
                </Tooltip>
              </div>
              {snippets.map((sn) => (
                <div
                  key={sn.id}
                  className="flex items-center justify-between gap-1.5 p-2 rounded-lg cursor-pointer text-xs"
                  style={{ backgroundColor: "var(--md-surface-container-high)" }}
                  onClick={() => {
                    if (viewRef.current) {
                      viewRef.current.dispatch({
                        changes: {
                          from: 0,
                          to: viewRef.current.state.doc.length,
                          insert: sn.sql,
                        },
                      });
                    }
                    setSqlText(sn.sql);
                  }}
                >
                  <span className="truncate">{sn.name}</span>
                  <button
                    onClick={async (e) => {
                      e.stopPropagation();
                      try {
                        const next = await api.deleteSqlSnippet(sn.id);
                        setSnippets(next);
                      } catch (err) {
                        pushToast("error", formatError(err).message);
                      }
                    }}
                    className="opacity-60 hover:opacity-100 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          ) : sheets.length === 0 ? (
            <div className="opacity-55 p-2 text-xs">打开表后，这里将展示所有可查询的表与列</div>
          ) : (
            sheets.map((s) => {
              const collapsed = Boolean(collapsedSheets[s.sheetId]);
              return (
                <div key={s.sheetId} className="space-y-0.5">
                  <div
                    className="flex items-center rounded-md overflow-hidden"
                    style={{ backgroundColor: "var(--md-surface-container-high)" }}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSheetCollapse(s.sheetId)}
                      className="inline-flex items-center justify-center w-6 h-7 shrink-0 hover:bg-[var(--md-surface-container-highest)] cursor-pointer transition-colors"
                      title={collapsed ? "展开字段列表" : "折叠字段列表"}
                      aria-label={collapsed ? `展开 ${s.alias} 字段列表` : `折叠 ${s.alias} 字段列表`}
                    >
                      {collapsed ? (
                        <ChevronRight className="w-3.5 h-3.5 opacity-75" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 opacity-75" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => insertIdentifier(s.alias)}
                      className="flex-1 min-w-0 flex items-center gap-1.5 pr-2 py-1 font-semibold text-left hover:opacity-80 cursor-pointer"
                      title="点击插入表名"
                    >
                      <Database className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{s.alias}</span>
                      <span className="ml-auto text-[10px] font-mono opacity-55 shrink-0">
                        {s.columns.length}
                      </span>
                    </button>
                  </div>
                  {!collapsed && (
                    <div className="pl-2.5 space-y-0.5">
                      {s.columns.map((c) => (
                        <button
                          key={c.colId}
                          onClick={() => insertIdentifier(c.name)}
                          className="w-full flex items-center justify-between gap-1.5 px-1.5 py-1 rounded hover:bg-[var(--md-primary-container)]/40 text-left cursor-pointer"
                          title="点击插入列名"
                        >
                          <span className="truncate">{c.name}</span>
                          <span className="text-[11px] font-mono opacity-60 shrink-0">
                            {c.dataType}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </aside>

        <div
          ref={editorMountRef}
          className="flex-1 min-w-0 h-full overflow-hidden"
          style={{ backgroundColor: "var(--md-surface-container-lowest)" }}
        />
      </div>

      {/* 底部执行状态栏 */}
      <div
        className="h-7 px-3 flex items-center justify-between text-xs border-t shrink-0 truncate"
        style={{
          borderColor: "var(--md-outline-variant)",
          color: statusLine.startsWith("错误") ? "var(--md-error)" : "var(--md-on-surface-variant)",
        }}
      >
        <span className="truncate select-text">{statusLine}</span>
      </div>
    </section>
  );
};
