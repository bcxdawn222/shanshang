// 纯前端导出 CSV：exportCsv('商家列表', [{ label: '用户名', value: 'username' }, { label: '状态', value: (r) => ... }], rows)

// 按 'a.b.c' 取嵌套字段
const pick = (row, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), row);

// 以这些字符开头的单元格会被 Excel / WPS 当成公式执行，前面加单引号按文本处理（纯负数除外）
const FORMULA_START = /^[\s\u0000-\u001F]*[=+\-@\t\r]/;
const PLAIN_NEGATIVE = /^-\d+(?:\.\d+)?$/;

function cell(v) {
  let s = v == null ? '' : Array.isArray(v) ? v.join('、') : String(v);
  if (typeof v !== 'number' && FORMULA_START.test(s) && !PLAIN_NEGATIVE.test(s.trim())) s = `'${s}`;
  // 含逗号、引号、换行时整格加双引号，内部引号写两遍
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

/**
 * columns [{ label, value }]，value 为字段路径或 (row) => 值
 * rows    要导出的行（传当前搜索 / 筛选后的结果）
 * 文件名自动追加日期：商家列表_20250101.csv
 */
export function exportCsv(filename, columns, rows) {
  const lines = [columns.map((c) => cell(c.label)).join(',')];
  for (const row of rows || []) {
    lines.push(columns.map((c) => cell(typeof c.value === 'function' ? c.value(row) : pick(row, c.value))).join(','));
  }
  // UTF-8 BOM：Excel 双击打开中文不乱码
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}_${today()}.csv`;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function useCsvExport() {
  return { exportCsv };
}
