import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { overseasGarments, type OverseasGarment } from '../api/overseas';
import { at, overseasError } from '../i18n';
export function useOverseasGarments() {
  const items = ref<OverseasGarment[]>([]), error = ref(''), loading = ref(false), clock = ref(Date.now());
  let disposed = false, seq = 0, sampledAt = Date.now();
  let timer: ReturnType<typeof setInterval>, ticker: ReturnType<typeof setInterval>;
  async function load() {
    const generation = ++seq; loading.value = true;
    try { const result = await overseasGarments(); if (!disposed && generation === seq) { items.value = result; sampledAt = Date.now(); clock.value = sampledAt; error.value = ''; } }
    catch (e) { if (!disposed && generation === seq) error.value = overseasError(e); }
    finally { if (!disposed && generation === seq) loading.value = false; }
  }
  const reviewing = computed(() => items.value.filter(item => item.status === 'reviewing'));
  function remaining(item: OverseasGarment) {
    const seconds = Math.max(0, item.remainingSeconds - Math.floor((clock.value - sampledAt) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }
  function status(item: OverseasGarment) {
    if (item.awaitingConfirm) return at('待确认', 'Awaiting confirmation');
    return { reviewing: at('训练中', 'Training'), ready: at('已上架', 'Published'),
      rejected: at('未通过', 'Rejected'), offline: at('已下架', 'Offline') }[item.status];
  }
  onMounted(() => { void load(); timer = setInterval(load, 15_000); ticker = setInterval(() => { clock.value = Date.now(); }, 1000); });
  onBeforeUnmount(() => { disposed = true; seq++; clearInterval(timer); clearInterval(ticker); });
  return { items, reviewing, loading, error, load, remaining, status };
}
