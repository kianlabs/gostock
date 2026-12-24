import type { OrderItem } from "../../api/orders";

// Barang dianggap siap hanya bila seluruh pcs-nya sudah disiapkan.
export function isItemPrepared(item: Pick<OrderItem, "quantity" | "prepared_quantity">) {
  return item.prepared_quantity >= item.quantity;
}

// Barang tambahan yang belum disiapkan diberi label Baru agar Mama tidak
// perlu memeriksa ulang barang lama yang sudah siap.
export function isNewItem(item: Pick<OrderItem, "quantity" | "prepared_quantity" | "created_at">, orderCreatedAt: number) {
  return !isItemPrepared(item) && item.created_at > orderCreatedAt;
}

export function unpreparedPcs(items: Pick<OrderItem, "quantity" | "prepared_quantity">[]) {
  return items.reduce((sum, item) => sum + Math.max(0, item.quantity - item.prepared_quantity), 0);
}

export function preparedPcs(items: Pick<OrderItem, "prepared_quantity">[]) {
  return items.reduce((sum, item) => sum + item.prepared_quantity, 0);
}

export function splitPreparedItems<T extends Pick<OrderItem, "quantity" | "prepared_quantity">>(items: T[]) {
  return {
    pending: items.filter((item) => !isItemPrepared(item)),
    done: items.filter((item) => isItemPrepared(item)),
  };
}
