import { deliveries, orderItemName, orderNumber, type OrderItem, type PreparationRow } from "@/api/orders";
import { catalogNumber } from "@/components/catalog/catalog-format";
import { InsetGroup, QuantityValue, StatusDot } from "@/components/layout/inset-ui";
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
  return <InsetGroup as="ul" ariaLabel="Daftar ambil per model dan motif" className="app-list-enter">
    {sorted.map(([key, { item, pendingQty, preparedQty, orders }]) => {
      const total = pendingQty + preparedQty;
      return <li key={key} className="px-4 py-4">
        <div className="flex items-center gap-3">
          <OrderThumbnail large url={item.photo_url} />
          <div className="min-w-0 flex-1">
            <p className="text-[15.5px] font-semibold text-foreground wrap-anywhere">{orderItemName(item)}</p>
            <p className="mt-0.5 text-sm font-medium text-foreground">Ukuran {item.size}</p>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs tabular-nums">
              <span className={pendingQty ? "font-medium text-keep" : "text-muted-foreground"}>{pendingQty} belum siap</span>
              <span aria-hidden="true" className="text-muted-foreground/50">·</span>
              <span className={preparedQty ? "font-medium text-ready" : "text-muted-foreground"}>{preparedQty} siap</span>
            </p>
          </div>
          <QuantityValue
            value={catalogNumber.format(total)}
            scale="prep"
            tone={pendingQty === 0 ? "ready" : "foreground"}
            className="shrink-0"
          />
        </div>
        <ul className="mt-3 divide-y divide-border/70 border-t border-border/70">
          {[...orders.values()].map(({ order, quantity: pieces }) => {
            const prepared = order.status === "prepared";
            return <li key={order.id}>
              <a className="app-control flex min-h-12 items-center justify-between gap-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" href={`#/pesanan/${order.id}`}>
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="block font-semibold text-foreground">
                    {order.customer_name} <span className="font-normal text-muted-foreground">· {orderNumber(order.id)}</span>
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {deliveries[order.channel]} · {fulfillmentLabel(order.fulfillment_at)}
                  </span>
                  {order.delivery_address && <span className="block text-xs text-muted-foreground">{order.delivery_address}</span>}
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <QuantityValue value={catalogNumber.format(pieces)} scale="order" tone={prepared ? "ready" : "foreground"} />
                  <StatusDot tone={prepared ? "ready" : "keep"}>
                    {prepared ? "Siap" : "Belum siap"}
                  </StatusDot>
                </span>
              </a>
            </li>;
          })}
        </ul>
      </li>;
    })}
  </InsetGroup>;
}
