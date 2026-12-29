import { SwissRadioGroup, type SwissRadioOption } from "../../shell";

export interface ModalOutputSectionProps<T extends string = "new_sheet"> {
  /** 输出模式值；当不传 onModeChange 时固定为仅输出新表 */
  mode?: T;
  modeOptions?: readonly SwissRadioOption<T>[];
  onModeChange?: (next: T) => void;
  /** 当为 true 时展示新表名输入框 */
  showNewSheetName: boolean;
  outputName: string;
  onOutputNameChange: (val: string) => void;
  outputNamePlaceholder: string;
  disabled?: boolean;
}

/**
 * 统一的输出方式与新表名模板（用于关联、合并、去重、汇总弹窗）
 */
export function ModalOutputSection<T extends string = "new_sheet">({
  mode,
  modeOptions,
  onModeChange,
  showNewSheetName,
  outputName,
  onOutputNameChange,
  outputNamePlaceholder,
  disabled = false,
}: ModalOutputSectionProps<T>) {
  const hasModeSwitch = Boolean(mode !== undefined && modeOptions && modeOptions.length > 1 && onModeChange);

  return (
    <div className="space-y-2 pt-3 border-t border-[var(--swiss-rule)]">
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium text-[12.5px] text-[var(--swiss-ink-secondary)] shrink-0">
          输出方式
        </span>
        {hasModeSwitch && mode !== undefined && modeOptions && onModeChange ? (
          <SwissRadioGroup
            value={mode}
            options={modeOptions}
            onChange={onModeChange}
            ariaLabel="输出方式"
          />
        ) : (
          <span className="px-2 py-0.5 rounded-[3px] border border-[var(--swiss-rule)] bg-[var(--swiss-surface-alt)] text-[11.5px] font-medium text-[var(--swiss-ink-secondary)]">
            输出为新表
          </span>
        )}
      </div>

      {showNewSheetName && (
        <div className="flex items-center gap-2.5">
          <span className="text-xs text-[var(--swiss-ink-muted)] shrink-0 w-14">新表名</span>
          <input
            value={outputName}
            onChange={(e) => onOutputNameChange(e.target.value)}
            placeholder={outputNamePlaceholder}
            disabled={disabled}
            className="swiss-field flex-1 h-8 rounded-[3px] px-2.5 text-xs"
          />
        </div>
      )}
    </div>
  );
}
