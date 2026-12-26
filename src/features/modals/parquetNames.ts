// 与 DuckDB 导出校验一致，只折叠 ASCII 大写字母。
function asciiKey(name: string) {
  return name.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
}

export function resolveParquetNames(names: string[]): string[] {
  const reserved = new Set(names.map(asciiKey));
  const nextSuffix = new Map<string, number>();
  return names.map((name) => {
    const key = asciiKey(name);
    let suffix = nextSuffix.get(key);
    if (suffix === undefined) {
      nextSuffix.set(key, 2);
      return name;
    }
    while (reserved.has(`${key}_${suffix}`)) suffix++;
    reserved.add(`${key}_${suffix}`);
    nextSuffix.set(key, suffix + 1);
    return `${name}_${suffix}`;
  });
}
