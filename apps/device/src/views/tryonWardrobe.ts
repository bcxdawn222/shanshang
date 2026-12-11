/** 一次选衣过程的选择；随目录退出丢弃，加入不会触发生成。 */
export function createTryonWardrobe() {
  const ids = new Set<number>();
  return {
    has(id: number) { return ids.has(id); },
    add(id: number) { ids.add(id); },
    remove(id: number) { ids.delete(id); },
    clear() { ids.clear(); },
    retain(available: Set<number>) {
      for (const id of ids) if (!available.has(id)) ids.delete(id);
    },
  };
}
