import { orderItemName } from "@/api/orders";
import { CheckCircle2 } from "lucide-react";
import { deliveries, orderNumber, type OrderItem, type PreparationRow } from "@/api/orders";
import { fulfillmentLabel } from "./order-schedule";
import { OrderThumbnail } from "./orders-screen";

interface PickGroup {
  item: OrderItem;
  pendingQty: number;
  preparedQty: number;
  orders: Map<number, { order: PreparationRow; quantity: number }>;
}

export function PickingByMotif({ orders }: { orders: PreparationRow[] }) {
  const groups = new Map<string, PickGroup>();
  for (const order of orders) {
    for (const item of order.items) {
      const key = JSON.stringify([item.variant_id, item.model_name, item.motif_name, item.size]);
      let group = groups.get(key);
      if (!group) {
        group = { item, pendingQty: 0, preparedQty: 0, orders: new Map() };
        groups.set(key, group);
      }
      group.preparedQty += item.prepared_quantity;
      group.pendingQty += item.quantity - item.prepared_quantity;
      group.orders.set(order.id, { order, quantity: (group.orders.get(order.id)?.quantity ?? 0) + item.quantity });
    }
  }
  const sorted = [...groups.entries()].sort((a, b) => Number(b[1].pendingQty > 0) - Number(a[1].pendingQty > 0));
  return <ul className="app-list-enter grid divide-y border-t">
    {sorted.map(([key, { item, pendingQty, preparedQty, orders }]) => {
      const total = pendingQty + preparedQty;
      return <li key={key} className="px-3 py-4">
        <div className="flex items-center gap-3">
          <OrderThumbnail large url={item.photo_url} />
          <div className="min-w-0 flex-1">
            <p className="font-semibold wrap-anywhere">{orderItemName(item)}</p>
            <p className="text-sm text-muted-foreground">Ukuran {item.size}</p>
            <p className="mt-0.5 text-xs tabular-nums">
              <span className={pendingQty ? "text-keep" : "text-muted-foreground"}>{pendingQty} belum siap</span>
              {" · "}
              <span className={preparedQty ? "text-ready" : "text-muted-foreground"}>{preparedQty} siap</span>
            </p>
          </div>
          <strong className="shrink-0 tabular-nums text-info">{total} pcs</strong>
        </div>
        <ul className="mt-2 divide-y divide-border">
          {[...orders.values()].map(({ order, quantity: pieces }) => {
            const prepared = order.status === "prepared";
            return <li key={order.id}>
              <a className={`app-control flex min-h-11 items-center justify-between gap-2 rounded-search text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${prepared ? "text-muted-foreground" : ""}`} href={`#/pesanan/${order.id}`}>
                <span className="flex min-w-0 items-center gap-2 wrap-anywhere">
                  {prepared && <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-ready" />}
                  <span>{order.customer_name} · {deliveries[order.channel]} · {orderNumber(order.id)}
                    <span className="block text-xs text-muted-foreground">{fulfillmentLabel(order.fulfillment_at)}</span>
                    {order.delivery_address && <span className="block text-xs text-muted-foreground">{order.delivery_address}</span>}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2 tabular-nums">
                  <span className={`rounded-full px-2 py-0.5 text-xs ${prepared ? "bg-ready/15 text-ready" : "bg-keep/15 text-keep"}`}>
                    {prepared ? "Siap" : "Belum siap"}
                  </span>
                  <span>{pieces} pcs</span>
                </span>
              </a>
            </li>;
          })}
        </ul>
      </li>;
    })}
  </ul>;
}
