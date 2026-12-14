import type { ColumnMeta, ExportFieldConfig, ExportTemplateField } from "../../types/grid";

function uniqueByName<T>(items: T[], key: (item: T) => string) {
  const index = new Map<string, T | null>();
  for (const item of items) {
    const name = key(item);
    index.set(name, index.has(name) ? null : item);
  }
  return index;
}

// colId 仅在表内有效。旧模板只有导出名，仅按唯一同名列匹配。
export function mapTemplateFields(columns: ColumnMeta[], saved: ExportTemplateField[]) {
  const source = (field: ExportTemplateField) => field.sourceName ?? field.outputName;
  const byName = uniqueByName(columns, (col) => col.name);
  const bySource = uniqueByName(saved, source);
  const used = new Set<string>();
  const fields: ExportFieldConfig[] = [];
  for (const field of saved) {
    const name = source(field);
    const col = byName.get(name);
    if (!col || !bySource.get(name) || used.has(col.colId)) continue;
    used.add(col.colId);
    const { outputName, included, forceText, dateFormat, decimalPlaces } = field;
    fields.push({ colId: col.colId, outputName, included, forceText, dateFormat, decimalPlaces });
  }
  for (const col of columns) {
    if (used.has(col.colId)) continue;
    fields.push({
      colId: col.colId, outputName: col.name, included: false,
      forceText: false, dateFormat: null, decimalPlaces: null,
    });
  }
  return {
    fields,
    unmatched: saved.length - used.size,
    excluded: columns.length - used.size,
    legacy: saved.some((f) => f.sourceName == null),
  };
}
