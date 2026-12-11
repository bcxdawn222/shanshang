export interface GarmentPair { display: File; reference?: File }

export function matchReferenceFiles(items: { id: number; title: string }[], files: File[]) {
  const pairs: { id: number; title: string; file: File }[] = [];
  const issues: string[] = [];
  const key = (name: string) => name.normalize('NFC').toLowerCase();
  const grouped = new Map<string, File[]>();
  for (const file of files) {
    if (!/\.(jpe?g|png|webp)$/i.test(file.name) || !file.size || file.size > 10 * 1024 * 1024) {
      issues.push(`${file.name}：不是有效大小的 JPG / PNG / WebP 图片`);
      continue;
    }
    const name = key(file.name.replace(/\.[^.]+$/, ''));
    grouped.set(name, [...(grouped.get(name) || []), file]);
  }
  const byGarmentId = new Map<number, { title: string; files: File[] }>();
  for (const [name, group] of grouped) {
    const truncated = name.length > 40 ? name.slice(0, 40) : '';
    const exact = items.filter(item => key(item.title) === name);
    const matches = exact.length ? exact : (truncated ? items.filter(item => key(item.title) === truncated) : []);
    if (group.length !== 1 || matches.length > 1) {
      issues.push(`${name}：图片或款式名重复，未匹配`);
    } else if (!matches.length) {
      issues.push(`${name}：当前分类没有对应款式`);
    } else {
      const target = matches[0];
      const bucket = byGarmentId.get(target.id);
      if (bucket) bucket.files.push(group[0]);
      else byGarmentId.set(target.id, { title: target.title, files: [group[0]] });
    }
  }
  for (const [id, entry] of byGarmentId) {
    if (entry.files.length > 1) {
      issues.push(`${entry.title}：匹配到多张图片（${entry.files.map(file => file.name).join('、')}），未匹配`);
    } else {
      pairs.push({ id, title: entry.title, file: entry.files[0] });
    }
  }
  return { pairs, issues };
}

export function pairGarmentFiles(displays: File[], references: File[]) {
  const issues: string[] = [];
  const group = (files: File[], label: string) => {
    const result = new Map<string, File[]>();
    for (const file of files) {
      if (!/\.(jpe?g|png|webp)$/i.test(file.name) || !file.size || file.size > 10 * 1024 * 1024) {
        issues.push(`${label}：${file.name} 不是有效大小的 JPG / PNG / WebP 图片`);
        continue;
      }
      const key = file.name.replace(/\.[^.]+$/, '').normalize('NFC').toLowerCase();
      result.set(key, [...(result.get(key) || []), file]);
    }
    return result;
  };
  const left = group(displays, '展示图');
  const right = group(references, '试穿图');
  const pairs: GarmentPair[] = [];
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const display = left.get(key) || [];
    const reference = right.get(key) || [];
    if (display.length > 1 || reference.length > 1) {
      issues.push(`${key}：同名编号重复，请每类只保留一张`);
    } else {
      pairs.push({ display: display[0] ?? reference[0],
        reference: display.length && reference.length ? reference[0] : undefined });
    }
  }
  return { pairs, issues };
}
