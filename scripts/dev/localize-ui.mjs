import fs from 'node:fs';
import path from 'node:path';
import { parse } from '../../apps/admin/node_modules/@vue/compiler-sfc/dist/compiler-sfc.esm-browser.js';
import ts from '../../apps/admin/node_modules/typescript/lib/typescript.js';

const han = /\p{Script=Han}/u;
const translationCalls = new Set(['at', 'L']);

function collect(code, file) {
  const sites = [];
  const vue = file.endsWith('.vue');
  const fn = vue ? 'at' : 'L';
  const call = (zh, en) => `${fn}(${zh}, ${en})`;
  function expressions(source, offset, templateExpression = false) {
    const prefix = templateExpression ? '(' : '';
    const tree = ts.createSourceFile(file + '.ts', prefix + source + (prefix ? ')' : ''), ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isCallExpression(node) && (translationCalls.has(node.expression.getText(tree)) ||
          node.expression.getText(tree).startsWith('console.'))) return;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
        const raw = node.getText(tree);
        const dynamic = ts.isTemplateExpression(node);
        const key = dynamic ? raw : node.text;
        if (han.test(key)) {
          const start = offset + node.getStart(tree) - prefix.length;
          const end = offset + node.end - prefix.length;
          sites.push({ key, start, end, render: en => call(raw, dynamic ? en : quote(en)) });
        }
        if (!dynamic) return;
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  if (!vue) expressions(code, 0);
  else {
    const { descriptor, errors } = parse(code, { filename: file });
    if (errors.length) throw new Error(`${file}: ${errors.join(', ')}`);
    const { template, script, scriptSetup } = descriptor;
    for (const block of [script, scriptSetup]) if (block) expressions(block.content, block.loc.start.offset);
    function walk(node) {
      if (node.type === 1) {
        for (const prop of node.props) {
          if (prop.type === 6 && prop.value && han.test(prop.value.content)) {
            const { start, end } = prop.loc;
            sites.push({ key: prop.value.content, start: start.offset, end: end.offset,
              render: en => `:${prop.name}="${call(quote(prop.value.content), quote(en)).replaceAll('"', '&quot;')}"` });
          } else if (prop.type === 7 && prop.exp && prop.name !== 'for') {
            expressions(prop.exp.loc.source, prop.exp.loc.start.offset, prop.name !== 'on');
          }
        }
      } else if (node.type === 2 && han.test(node.content)) {
        const raw = node.loc.source;
        const content = raw.trim();
        sites.push({ key: content, start: node.loc.start.offset + raw.indexOf(content),
          end: node.loc.end.offset - (raw.length - raw.trimEnd().length),
          render: en => `{{ ${call(quote(content), quote(en))} }}` });
      } else if (node.type === 5) {
        expressions(node.content.loc.source, node.content.loc.start.offset, true);
      }
      if (Array.isArray(node.children)) node.children.forEach(walk);
    }
    if (template?.ast) walk(template.ast);
  }
  return sites.sort((a, b) => a.start - b.start);
}

function quote(text) {
  return `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\r', '\\r').replaceAll('\n', '\\n')}'`;
}

const args = process.argv.slice(2);
const mode = args.shift();
if (!['--list', '--preview', '--apply', '--check'].includes(mode) || !args.length) {
  throw new Error('Usage: node scripts/dev/localize-ui.mjs --list <files...> | --preview|--apply|--check <translations.json> <files...>');
}
const translations = mode === '--list' ? null : JSON.parse(fs.readFileSync(args.shift(), 'utf8'));
let remaining = 0;
for (const file of args) {
  const before = fs.readFileSync(file, 'utf8');
  const sites = collect(before, file).filter(site => !translations || Object.hasOwn(translations, site.key));
  const selected = sites.filter((site, index) => !sites.slice(0, index).some(parent => parent.end >= site.end));
  for (const site of sites) console.log(`${file}:${before.slice(0, site.start).split('\n').length}\t${JSON.stringify(site.key)}`);
  remaining += sites.length;
  if (mode !== '--apply' || !selected.length) continue;
  let after = before;
  let boundary = before.length;
  for (const site of selected.reverse()) {
    if (site.end > boundary) throw new Error(`${file}: overlapping translations`);
    after = after.slice(0, site.start) + site.render(translations[site.key]) + after.slice(site.end);
    boundary = site.start;
  }
  if (file.endsWith('.vue') && !/import\s*\{[^}]*\bat\b[^}]*\}\s*from\s*['"][^'"]*i18n/.test(after)) {
    const rel = path.relative(path.dirname(file), 'apps/admin/src/i18n').replaceAll('\\', '/');
    after = after.replace(/(<script setup[^>]*>)(\r?\n)/, `$1$2import { at } from '${rel}';$2`);
  }
  fs.writeFileSync(file, after);
}
console.log(`${remaining} matching sites`);
if (mode === '--check' && remaining) process.exitCode = 1;
