import type { Db } from './types.ts';

/** 目标全部失效时关闭待付单；部分有效的订单留待支付时逐件核对。 */
export function closeInvalidBoostOrders(db: Db) {
  db.prepare(`UPDATE training_boost_order SET status='closed',last_error_code='TARGET_INVALIDATED'
    WHERE status='pending' AND NOT EXISTS (
      SELECT 1 FROM training_boost_order_item item JOIN garment g ON g.id=item.garment_id
      WHERE item.order_no=training_boost_order.order_no AND g.status='reviewing' AND g.deleted_at IS NULL
    )`).run();
}
