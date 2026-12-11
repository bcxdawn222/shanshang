import path from 'node:path';

export async function serveBuild(route, root, site) {
  const prefix = site === 'device' ? '/mc/' : '/sl/admin/';
  const pathname = new URL(route.request().url()).pathname;
  const relative = (pathname.startsWith(prefix) ? pathname.slice(prefix.length) : pathname.slice(1)) || 'index.html';
  const dist = path.resolve(root, `apps/${site}/${process.env.UI_DIST_FOLDER || 'dist'}`);
  const asset = path.resolve(dist, relative);
  if (!asset.startsWith(dist + path.sep)) throw new Error('构建资源路径越界');
  return route.fulfill({ path: asset });
}
