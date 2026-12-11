import { onBeforeUnmount, ref, shallowRef, type ShallowRef } from 'vue';
import { overseasError } from '../i18n';
interface PaymentState { orderNo: string; status: 'pending' | 'paid' | 'closed' }
export function usePaymentPoll<T extends PaymentState>(read: (orderNo: string) => Promise<T>, onPaid: () => void) {
  const order: ShallowRef<T | null> = shallowRef<T | null>(null);
  const error = ref(''), checking = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined, generation = 0, disposed = false;
  const rank = { pending: 0, closed: 1, paid: 2 };
  function stop() { generation++; clearTimeout(timer); timer = undefined; }
  function update(next: T) {
    if (disposed || (order.value?.orderNo === next.orderNo && rank[next.status] < rank[order.value.status])) return;
    const justPaid = next.status === 'paid' && (order.value?.orderNo !== next.orderNo || order.value.status !== 'paid');
    order.value = next;
    if (next.status !== 'pending') stop();
    if (justPaid) onPaid();
  }
  async function check() {
    if (!order.value || checking.value || disposed) return;
    const id = order.value.orderNo, token = generation;
    checking.value = true;
    try { const next = await read(id); if (token === generation && !disposed) { update(next); error.value = ''; } }
    catch (e) { if (token === generation && !disposed) error.value = overseasError(e); }
    finally { checking.value = false; }
  }
  function schedule(token: number) {
    if (disposed || token !== generation || order.value?.status !== 'pending') return;
    timer = setTimeout(async () => { await check(); schedule(token); }, 4000);
  }
  function start(next: T) { stop(); order.value = null; error.value = ''; update(next); schedule(generation); }
  onBeforeUnmount(() => { disposed = true; stop(); });
  return { order, error, checking, start, stop, update, check };
}
