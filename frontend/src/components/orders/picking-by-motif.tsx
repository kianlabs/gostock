import { deliveries, orderNumber, type OrderItem, type PreparationRow } from "@/api/orders";
import { panelClass } from "@/components/layout/mvp-ui";
import { OrderThumbnail } from "./orders-screen";

interface PickGroup {
  item: OrderItem;
  quantity: number;
  orders: Map<number, { order: PreparationRow; quantity: number }>;
}

export function PickingByMotif({ orders }: { orders: PreparationRow[] }) {
  const groups = new Map<string, PickGroup>();
  for (const order of orders) {
    for (const item of order.items) {
      const key = JSON.stringify([item.variant_id, item.model_name, item.motif_name, item.size]);
      let group = groups.get(key);
      if (!group) {
        group = { item, quantity: 0, orders: new Map() };
        groups.set(key, group);
      }
      group.quantity += item.quantity;
      group.orders.set(order.id, { order, quantity: (group.orders.get(order.id)?.quantity ?? 0) + item.quantity });
    }
  }
  return <ul className="grid gap-3">
    {[...groups.entries()].map(([key, { item, quantity, orders }]) => <li key={key} className={panelClass}>
      <div className="flex items-center gap-3">
        <OrderThumbnail url={item.photo_url} />
        <div className="min-w-0 flex-1">
          <p className="font-semibold wrap-anywhere">{item.model_name} · {item.motif_name}</p>
          <p className="text-sm text-muted-foreground">Ukuran {item.size}</p>
        </div>
        <strong className="text-info">{quantity} pcs</strong>
      </div>
      <ul className="mt-2 divide-y divide-border">
        {[...orders.values()].map(({ order, quantity: pieces }) => <li key={order.id}>
          <a className="flex min-h-11 items-center justify-between gap-2 text-sm" href={`#/pesanan/${order.id}`}>
            <span className="min-w-0 wrap-anywhere">{order.customer_name} · {deliveries[order.channel]} · {orderNumber(order.id)}</span>
            <span className="shrink-0 text-muted-foreground">{pieces} pcs</span>
          </a>
        </li>)}
      </ul>
    </li>)}
  </ul>;
}
