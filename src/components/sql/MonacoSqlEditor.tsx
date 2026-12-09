import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import * as monaco from "monaco-editor/editor";
import {
  ensureMonacoSqlReady,
  formatSqlIdentifier,
  GRID21_DARK_THEME,
  GRID21_LIGHT_THEME,
  setSqlErrorMarker,
} from "./duckdbSqlProvider";

export interface MonacoSqlEditorHandle {
  getSqlToExecute: () => { sql: string; startLineOffset: number };
  getValue: () => string;
  setValue: (nextSql: string) => void;
  insertIdentifier: (rawName: string) => void;
  setErrorMarker: (errorMessage: string | null, lineOffset?: number) => void;
  focus: () => void;
}

interface MonacoSqlEditorProps {
  initialValue: string;
  isDark: boolean;
  visible: boolean;
  onChange: (value: string) => void;
  onRunRequested: () => void;
  onReady?: () => void;
}

const MonacoSqlEditor = forwardRef<MonacoSqlEditorHandle, MonacoSqlEditorProps>(
  ({ initialValue, isDark, visible, onChange, onRunRequested, onReady }, ref) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onRunRef = useRef(onRunRequested);
    onRunRef.current = onRunRequested;
    const onReadyRef = useRef(onReady);
    onReadyRef.current = onReady;

    useEffect(() => {
      const mountEl = containerRef.current;
      if (!mountEl) return;

      ensureMonacoSqlReady();

      const instance = monaco.editor.create(mountEl, {
        value: initialValue,
        language: "sql",
        theme: isDark ? GRID21_DARK_THEME : GRID21_LIGHT_THEME,
        automaticLayout: true,
        fixedOverflowWidgets: true,
        fontSize: 13.5,
        lineHeight: 22,
        fontFamily:
          "'Cascadia Mono', Consolas, 'Microsoft YaHei UI', 'Microsoft YaHei', ui-monospace, monospace",
        fontLigatures: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        wordWrap: "on",
        tabSize: 2,
        insertSpaces: true,
        lineNumbersMinChars: 3,
        glyphMargin: false,
        folding: true,
        renderLineHighlight: "line",
        smoothScrolling: true,
        cursorBlinking: "smooth",
        cursorSmoothCaretAnimation: "on",
        bracketPairColorization: { enabled: true },
        quickSuggestions: { other: true, comments: false, strings: false },
        suggestOnTriggerCharacters: true,
        padding: { top: 8, bottom: 8 },
        scrollbar: {
          verticalScrollbarSize: 8,
          horizontalScrollbarSize: 8,
        },
        overviewRulerBorder: false,
        hideCursorInOverviewRuler: true,
      });

      editorRef.current = instance;
      onReadyRef.current?.();

      instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
        onRunRef.current();
      });

      const contentSub = instance.onDidChangeModelContent(() => {
        const model = instance.getModel();
        setSqlErrorMarker(model, null);
        onChangeRef.current(instance.getValue());
      });

      return () => {
        contentSub.dispose();
        const model = instance.getModel();
        setSqlErrorMarker(model, null);
        instance.dispose();
        model?.dispose();
        editorRef.current = null;
      };
      // 仅挂载/卸载时创建与销毁 Monaco 实例，主题与内容变更由下方受控同步处理
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      monaco.editor.setTheme(isDark ? GRID21_DARK_THEME : GRID21_LIGHT_THEME);
    }, [isDark]);

    // 从隐藏保活态恢复可见时立即重算尺寸并聚焦，避免首帧布局延迟
    useEffect(() => {
      if (!visible) return;
      const raf = window.requestAnimationFrame(() => {
        editorRef.current?.layout();
        editorRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }, [visible]);

    useImperativeHandle(
      ref,
      () => ({
        getSqlToExecute() {
          const ed = editorRef.current;
          if (!ed) return { sql: "", startLineOffset: 0 };
          const model = ed.getModel();
          if (!model) return { sql: "", startLineOffset: 0 };
          const sel = ed.getSelection();
          if (sel && !sel.isEmpty()) {
            return {
              sql: model.getValueInRange(sel),
              startLineOffset: sel.startLineNumber - 1,
            };
          }
          return { sql: model.getValue(), startLineOffset: 0 };
        },
        getValue() {
          return editorRef.current?.getValue() ?? "";
        },
        setValue(nextSql: string) {
          const ed = editorRef.current;
          if (!ed) return;
          const model = ed.getModel();
          if (!model) return;
          setSqlErrorMarker(model, null);
          const fullRange = model.getFullModelRange();
          ed.executeEdits("grid21-set-sql", [
            { range: fullRange, text: nextSql, forceMoveMarkers: true },
          ]);
          ed.focus();
        },
        insertIdentifier(rawName: string) {
          const ed = editorRef.current;
          if (!ed) return;
          const quoted = formatSqlIdentifier(rawName);
          const sel = ed.getSelection();
          if (sel) {
            ed.executeEdits("grid21-insert-ident", [
              { range: sel, text: quoted, forceMoveMarkers: true },
            ]);
          } else {
            const pos = ed.getPosition() ?? new monaco.Position(1, 1);
            ed.executeEdits("grid21-insert-ident", [
              {
                range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column),
                text: quoted,
                forceMoveMarkers: true,
              },
            ]);
          }
          ed.focus();
        },
        setErrorMarker(errorMessage: string | null, lineOffset = 0) {
          setSqlErrorMarker(editorRef.current?.getModel() ?? null, errorMessage, lineOffset);
        },
        focus() {
          editorRef.current?.focus();
        },
      }),
      []
    );

    return <div ref={containerRef} className="w-full h-full" />;
  }
);

MonacoSqlEditor.displayName = "MonacoSqlEditor";

export default MonacoSqlEditor;
