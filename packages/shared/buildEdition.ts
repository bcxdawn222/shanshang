import { existsSync, readFileSync } from 'node:fs';

/** 独立交付副本通过清单固定默认版别；显式构建变量用于生成另一份产物。 */
export function resolveProductEdition(): 'collaboration' | 'buyout' {
  let edition: unknown = process.env.PRODUCT_EDITION;
  if (edition === undefined) {
    const file = new URL('../../product-edition.json', import.meta.url);
    if (existsSync(file)) {
      const manifest: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (manifest === null || typeof manifest !== 'object' || !('edition' in manifest))
        throw new Error('产品版本清单无效');
      edition = manifest.edition;
    } else edition = 'collaboration';
  }
  if (edition !== 'collaboration' && edition !== 'buyout')
    throw new Error('产品版本只允许 collaboration 或 buyout');
  return edition;
}
