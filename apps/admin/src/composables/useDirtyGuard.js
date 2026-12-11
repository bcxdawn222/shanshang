import { ElMessageBox } from 'element-plus';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import { store } from '../store.js';

/**
 * 未保存离开提示。
 * getter 返回表单当前值；加载完成 / 保存成功后调用 markClean() 记录快照，
 * 之后当前值与快照不同即视为有改动：切路由时确认，关闭 / 刷新页面时浏览器原生提示。
 * 未调用过 markClean() 时（如加载失败）不拦截。
 */
export function useDirtyGuard(getter) {
  const snapshot = ref(null);
  const serialize = () => JSON.stringify(getter());
  const dirty = computed(() => snapshot.value !== null && serialize() !== snapshot.value);

  function markClean() {
    snapshot.value = serialize();
  }

  async function confirmLeave() {
    if (!dirty.value || !store.account) return true;
    return ElMessageBox.confirm('有未保存的修改，确定离开？', '未保存', { type: 'warning' })
      .then(() => true)
      .catch(() => false);
  }

  onBeforeRouteLeave(() => confirmLeave());

  function onBeforeUnload(e) {
    if (!store.account || !dirty.value) return;
    e.preventDefault();
    e.returnValue = '';
  }
  onMounted(() => window.addEventListener('beforeunload', onBeforeUnload));
  onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload));

  return { dirty, markClean, confirmLeave };
}
