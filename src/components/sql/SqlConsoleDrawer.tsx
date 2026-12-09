import React, { Suspense, useEffect, useRef, useState } from "react";
import { BookmarkPlus, Play, Save, Square, Trash2, X } from "lucide-react";
import { api } from "../../api/tauri";
import { useWorkspaceStore } from "../../store/useWorkspaceStore";
import { formatError, type SqlSnippet } from "../../types/grid";
import { Tooltip } from "../common/Tooltip";
import type { MonacoSqlEditorHandle } from "./MonacoSqlEditor";

const LazyMonacoSqlEditor = React.lazy(() => import("./MonacoSqlEditor"));

export const SqlConsoleDrawer: React.FC = () => {
  const sheets = useWorkspaceStore((s) => s.sheets);
  const sqlDrawerOpen = useWorkspaceStore((s) => s.sqlDrawerOpen);
  const setSqlDrawerOpen = useWorkspaceStore((s) => s.setSqlDrawerOpen);
  const sqlDrawerHeight = useWorkspaceStore((s) => s.sqlDrawerHeight);
  const setSqlDrawerHeight = useWorkspaceStore((s) => s.setSqlDrawerHeight);
  const sqlInsertRequest = useWorkspaceStore((s) => s.sqlInsertRequest);
  const upsertSheet = useWorkspaceStore((s) => s.upsertSheet);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const resolvedTheme = useWorkspaceStore((s) => s.resolvedTheme);

  const editorRef = useRef<MonacoSqlEditorHandle | null>(null);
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
      upsertSheet(res.sheet, true);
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
        backgroundColor: "var(--md-surface-container-low)",
        borderColor: "var(--grid-header-line)",
      }}
    >
      {/* 顶部拖拽调高手柄 */}
      <div
        onMouseDown={startResize}
        className="h-1 cursor-ns-resize hover:bg-[var(--md-primary)]/45 transition-colors"
      />

      {/* 顶栏控制条 */}
      <div
        className="h-9 px-3 flex items-center justify-between gap-2 border-b text-[12.5px] shrink-0"
        style={{ borderColor: "var(--md-outline-variant)" }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="g21-section-label">SQL WORKBENCH</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {running && (
            <Tooltip label="停止查询" side="top">
              <button
                onClick={handleStop}
                className="inline-flex items-center justify-center w-7 h-7 rounded-[4px] cursor-pointer"
                style={{
                  backgroundColor: "var(--md-error)",
                  color: "var(--md-on-error)",
                }}
              >
                <Square className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
          )}
          <Tooltip label={`SQL 收藏片段 (${snippets.length})`} side="top">
            <button
              onClick={() => setShowSnippets(!showSnippets)}
              className="inline-flex items-center gap-1 px-2 h-7 rounded-[4px] border text-[11.5px] font-medium cursor-pointer transition-colors hover:bg-[var(--md-surface-container-high)]"
              style={
                showSnippets
                  ? {
                      backgroundColor: "var(--md-primary-container)",
                      borderColor: "color-mix(in srgb, var(--md-primary) 35%, transparent)",
                      color: "var(--md-on-primary-container)",
                    }
                  : {
                      backgroundColor: "var(--md-surface-container-lowest)",
                      borderColor: "var(--md-outline-variant)",
                      color: "var(--md-on-surface-variant)",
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
          </Tooltip>
          <Tooltip label="运行查询 (Ctrl+Enter)" side="top">
            <button
              onClick={() => void handleRun()}
              disabled={running}
              className="g21-btn-primary inline-flex items-center justify-center gap-1.5 px-3 h-7 rounded-[4px] text-[12px] font-medium cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3 h-3 fill-current" />
              <span>运行</span>
            </button>
          </Tooltip>
          <Tooltip label="收起 SQL 工作台" side="top">
            <button
              type="button"
              onClick={() => setSqlDrawerOpen(false)}
              className="w-7 h-7 rounded-[4px] flex items-center justify-center hover:bg-[var(--md-surface-container-highest)] transition-colors cursor-pointer"
              style={{ color: "var(--md-on-surface-variant)" }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* 主体：全宽 Monaco 编辑器 + 按需展开的收藏片段轻量侧条 */}
      <div className="flex flex-1 min-h-0">
        {showSnippets && (
          <aside
            className="w-60 border-r overflow-y-auto p-2.5 space-y-2 text-[12.5px] shrink-0"
            style={{
              backgroundColor: "var(--md-surface-container-low)",
              borderColor: "var(--md-outline-variant)",
            }}
          >
            <div className="g21-section-label">SQL 收藏片段</div>
            <div className="flex items-center gap-1">
              <input
                value={snippetName}
                onChange={(e) => setSnippetName(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") void handleSaveSnippet();
                }}
                placeholder="输入片段名称..."
                className="g21-field flex-1 min-w-0 h-7 rounded-[4px] px-2 text-xs"
              />
              <Tooltip label="保存当前 SQL" side="top">
                <button
                  type="button"
                  onClick={() => void handleSaveSnippet()}
                  aria-label="保存当前 SQL"
                  className="inline-flex items-center justify-center w-7 h-7 rounded-[4px] border cursor-pointer shrink-0 hover:brightness-95 transition-all"
                  style={{
                    backgroundColor: "var(--md-primary-container)",
                    borderColor: "color-mix(in srgb, var(--md-primary) 30%, transparent)",
                    color: "var(--md-on-primary-container)",
                  }}
                >
                  <Save className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
            </div>
            {snippets.length === 0 ? (
              <div
                className="py-5 text-center text-[11.5px]"
                style={{ color: "var(--md-on-surface-variant)" }}
              >
                暂无收藏片段
              </div>
            ) : (
              <div className="space-y-1">
                {snippets.map((sn) => (
                  <div
                    key={sn.id}
                    className="group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-[4px] border cursor-pointer text-xs transition-colors hover:bg-[var(--md-surface-container-high)]"
                    style={{
                      backgroundColor: "var(--md-surface-container-lowest)",
                      borderColor: "var(--md-outline-variant)",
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
                      className="opacity-50 group-hover:opacity-100 hover:text-[var(--md-error)] cursor-pointer shrink-0"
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
          style={{ backgroundColor: "var(--md-surface-container-lowest)" }}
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
              visible={sqlDrawerOpen}
              onChange={setSqlText}
              onRunRequested={() => void handleRun()}
              onReady={() => {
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
          borderColor: "var(--md-outline-variant)",
          color: statusLine.startsWith("错误")
            ? "var(--md-error)"
            : "var(--md-on-surface-variant)",
        }}
      >
        <span className="truncate select-text">{statusLine}</span>
      </div>
    </section>
  );
};
