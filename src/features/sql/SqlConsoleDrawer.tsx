import React, { Suspense, useEffect, useRef, useState } from "react";
import { BookmarkPlus, Play, Save, Square, Trash2, X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SqlSnippet } from "../../types/grid";
import type { MonacoSqlEditorHandle } from "./MonacoSqlEditor";

const LazyMonacoSqlEditor = React.lazy(() => import("./MonacoSqlEditor"));

export const SqlConsoleDrawer: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const setSqlDrawerOpen = useWorkspaceStore((s) => s.setSqlDrawerOpen);
  const sqlDrawerHeight = useWorkspaceStore((s) => s.sqlDrawerHeight);
  const setSqlDrawerHeight = useWorkspaceStore((s) => s.setSqlDrawerHeight);
  const sqlInsertRequest = useWorkspaceStore((s) => s.sqlInsertRequest);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const resolvedTheme = useWorkspaceStore((s) => s.resolvedTheme);

  const editorRef = useRef<MonacoSqlEditorHandle | null>(null);
  const wasOpen = useRef(false);
  const pendingFocus = useRef(false);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const runningRef = useRef(false);
  const lastInsertSeqRef = useRef(0);
  const pendingInsertRef = useRef<string | null>(null);

  const [hasOpened, setHasOpened] = useState(sqlDrawerOpen);
  const [sqlText, setSqlText] = useState("SELECT * FROM ");
  const sqlTextRef = useRef(sqlText);
  sqlTextRef.current = sqlText;
  const [running, setRunning] = useState(false);
  const [statusLine, setStatusLine] = useState<string>("就绪");
  const [snippets, setSnippets] = useState<SqlSnippet[]>([]);
  const [snippetName, setSnippetName] = useState("");
  const [showSnippets, setShowSnippets] = useState(false);

  useEffect(() => {
    const opening = sqlDrawerOpen && !wasOpen.current;
    wasOpen.current = sqlDrawerOpen;
    if (!sqlDrawerOpen || settingsOpen) {
      pendingFocus.current = false;
    } else if (opening) {
      // 首次打开时 Monaco 可能仍在懒加载。
      if (editorRef.current) editorRef.current.focus();
      else pendingFocus.current = true;
    }
  }, [sqlDrawerOpen, settingsOpen]);

  useEffect(() => {
    if (sqlDrawerOpen && !hasOpened) {
      setHasOpened(true);
    }
  }, [sqlDrawerOpen, hasOpened]);

  // 响应左侧全局大纲栏的表名/列名插入请求（首次懒加载未就绪时暂存，挂载完成后立即补发）
  useEffect(() => {
    if (!sqlInsertRequest || sqlInsertRequest.seq === lastInsertSeqRef.current) return;
    lastInsertSeqRef.current = sqlInsertRequest.seq;
    if (editorRef.current) {
      editorRef.current.insertIdentifier(sqlInsertRequest.text);
    } else {
      pendingInsertRef.current = sqlInsertRequest.text;
    }
  }, [sqlInsertRequest]);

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
    if (sheets.length > 0 && sqlTextRef.current.trim() === "SELECT * FROM") {
      const next = `SELECT * FROM "${sheets[0].alias}";`;
      setSqlText(next);
      editorRef.current?.setValue(next);
    }
  }, [sheets]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  const isDark = resolvedTheme === "dark";

  const handleRun = async () => {
    if (runningRef.current) return;
    const execInfo = editorRef.current?.getSqlToExecute() ?? {
      sql: sqlTextRef.current,
      startLineOffset: 0,
    };
    const raw = execInfo.sql;

    if (!raw.trim()) {
      pushToast("warning", "请输入 SQL 查询语句");
      return;
    }

    runningRef.current = true;
    setRunning(true);
    editorRef.current?.setErrorMarker(null);
    setStatusLine("正在独立线程中执行查询...");
    try {
      const res = await api.executeSqlQuery(raw);
      upsertSheet(res.sheet, true, { closeSettings: false });
      setStatusLine(
        `成功：返回 ${res.rowCount.toLocaleString()} 行，耗时 ${res.elapsedMs.toFixed(
          1
        )} ms，已物化为「${res.sheet.alias}」`
      );
      pushToast("success", `查询完成，已生成表「${res.sheet.alias}」`);
    } catch (e) {
      const err = formatError(e);
      editorRef.current?.setErrorMarker(err.message, execInfo.startLineOffset);
      setStatusLine(`错误：${err.message}`);
      pushToast("error", err.message);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  };

  const handleStop = async () => {
    try {
      await api.cancelSqlQuery();
      setStatusLine("已发送中断信号...");
    } catch (e) {
      pushToast("error", formatError(e).message);
    }
  };

  const handleSaveSnippet = async () => {
    const name = snippetName.trim() || `SQL片段_${snippets.length + 1}`;
    const doc = editorRef.current?.getValue() ?? sqlTextRef.current;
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

  if (!hasOpened) return null;

  return (
    <section
      className={sqlDrawerOpen ? "flex flex-col border-t shrink-0" : "hidden"}
      style={{
        height: sqlDrawerHeight,
        backgroundColor: "var(--swiss-surface)",
        borderColor: "var(--grid-header-line)",
      }}
    >
      {/* 顶部拖拽调高手柄 */}
      <div
        onMouseDown={startResize}
        className="h-1 cursor-ns-resize hover:bg-[var(--swiss-accent)]/45 transition-colors"
      />

      {/* 顶栏控制条 */}
      <div
        className="h-9 px-3 flex items-center justify-between gap-2 border-b text-[12.5px] shrink-0"
        style={{ borderColor: "var(--swiss-rule)" }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="swiss-mono-label">SQL WORKBENCH</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {running && (
            <button
              onClick={handleStop}
              data-tooltip="停止查询"
              data-tooltip-side="top"
              className="inline-flex items-center justify-center w-7 h-7 rounded-[3px] cursor-pointer"
              style={{
                backgroundColor: "var(--swiss-danger)",
                color: "var(--grid-danger-ink-on)",
              }}
            >
              <Square className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            onClick={() => setShowSnippets(!showSnippets)}
            data-tooltip={`SQL 收藏片段 (${snippets.length})`}
            data-tooltip-side="top"
            className="inline-flex items-center gap-1 px-2 h-7 rounded-[3px] border text-[11.5px] font-medium cursor-pointer transition-colors hover:bg-[var(--swiss-hover)]"
            style={
              showSnippets
                ? {
                    backgroundColor: "var(--swiss-accent-soft)",
                    borderColor: "color-mix(in srgb, var(--swiss-accent) 35%, transparent)",
                    color: "var(--grid-accent-ink)",
                  }
                : {
                    backgroundColor: "var(--swiss-bg)",
                    borderColor: "var(--swiss-rule)",
                    color: "var(--swiss-ink-secondary)",
                  }
            }
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            <span>片段</span>
            {snippets.length > 0 && (
              <span className="font-mono text-[10px] tabular-nums opacity-75">
                {snippets.length}
              </span>
            )}
          </button>
          <button
            onClick={() => void handleRun()}
            disabled={running}
            data-tooltip="运行查询"
            data-tooltip-kbd="Ctrl+Enter"
            data-tooltip-side="top"
            className="swiss-btn-primary inline-flex items-center justify-center gap-1.5 px-3 h-7 rounded-[3px] text-[12px] font-medium cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3 h-3 fill-current" />
            <span>运行</span>
          </button>
          <button
            type="button"
            onClick={() => setSqlDrawerOpen(false)}
            data-tooltip="收起 SQL 工作台"
            data-tooltip-side="top"
            className="w-7 h-7 rounded-[3px] flex items-center justify-center hover:bg-[var(--swiss-active)] transition-colors cursor-pointer"
            style={{ color: "var(--swiss-ink-secondary)" }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 主体：全宽 Monaco 编辑器 + 按需展开的收藏片段轻量侧条 */}
      <div className="flex flex-1 min-h-0">
        {showSnippets && (
          <aside
            className="w-60 border-r overflow-y-auto p-2.5 space-y-2 text-[12.5px] shrink-0"
            style={{
              backgroundColor: "var(--swiss-surface)",
              borderColor: "var(--swiss-rule)",
            }}
          >
            <div className="swiss-mono-label">SQL 收藏片段</div>
            <div className="flex items-center gap-1">
              <input
                value={snippetName}
                onChange={(e) => setSnippetName(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") void handleSaveSnippet();
                }}
                placeholder="输入片段名称..."
                className="swiss-field flex-1 min-w-0 h-7 rounded-[4px] px-2 text-xs"
              />
              <button
                type="button"
                onClick={() => void handleSaveSnippet()}
                aria-label="保存当前 SQL"
                data-tooltip="保存当前 SQL"
                data-tooltip-side="top"
                className="inline-flex items-center justify-center w-7 h-7 rounded-[3px] border cursor-pointer shrink-0 hover:brightness-95 transition-all"
                style={{
                  backgroundColor: "var(--swiss-accent-soft)",
                  borderColor: "color-mix(in srgb, var(--swiss-accent) 30%, transparent)",
                  color: "var(--grid-accent-ink)",
                }}
              >
                <Save className="w-3.5 h-3.5" />
              </button>
            </div>
            {snippets.length === 0 ? (
              <div
                className="py-5 text-center text-[11.5px]"
                style={{ color: "var(--swiss-ink-secondary)" }}
              >
                暂无收藏片段
              </div>
            ) : (
              <div className="space-y-1">
                {snippets.map((sn) => (
                  <div
                    key={sn.id}
                    className="group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-[4px] border cursor-pointer text-xs transition-colors hover:bg-[var(--swiss-hover)]"
                    style={{
                      backgroundColor: "var(--swiss-bg)",
                      borderColor: "var(--swiss-rule)",
                    }}
                    onClick={() => {
                      editorRef.current?.setValue(sn.sql);
                      setSqlText(sn.sql);
                    }}
                  >
                    <span className="truncate font-medium">{sn.name}</span>
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        try {
                          const next = await api.deleteSqlSnippet(sn.id);
                          setSnippets(next);
                        } catch (err) {
                          pushToast("error", formatError(err).message);
                        }
                      }}
                      className="opacity-50 group-hover:opacity-100 hover:text-[var(--swiss-danger)] cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </aside>
        )}

        <div
          className="flex-1 min-w-0 h-full relative"
          style={{ backgroundColor: "var(--swiss-bg)" }}
        >
          <Suspense
            fallback={
              <div className="w-full h-full flex items-center justify-center text-xs opacity-60">
                正在加载 SQL 编辑器...
              </div>
            }
          >
            <LazyMonacoSqlEditor
              ref={editorRef}
              initialValue={sqlText}
              isDark={isDark}
              visible={sqlDrawerOpen && !settingsOpen}
              onChange={setSqlText}
              onRunRequested={() => void handleRun()}
              onReady={() => {
                if (pendingFocus.current && sqlDrawerOpen && !settingsOpen) {
                  pendingFocus.current = false;
                  editorRef.current?.focus();
                }
                if (pendingInsertRef.current) {
                  const pending = pendingInsertRef.current;
                  pendingInsertRef.current = null;
                  editorRef.current?.insertIdentifier(pending);
                }
              }}
            />
          </Suspense>
        </div>
      </div>

      {/* 底部执行状态栏 */}
      <div
        className="h-6 px-3 flex items-center justify-between text-[11.5px] font-mono border-t shrink-0 truncate"
        style={{
          borderColor: "var(--swiss-rule)",
          color: statusLine.startsWith("错误")
            ? "var(--swiss-danger)"
            : "var(--swiss-ink-secondary)",
        }}
      >
        <span className="truncate select-text">{statusLine}</span>
      </div>
    </section>
  );
};
