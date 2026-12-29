import type { OrderItem } from "../../api/orders";
import type { SynergyItem } from "../../api/synergy";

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

// Pisahkan pesanan gudang sendiri dari pesanan khusus Sinergi agar daftar
// Siapkan barang stok sendiri tidak tercampur dengan barang toko lain.
export function ownStockPreparationOrders<T extends { items: Pick<OrderItem, "quantity" | "prepared_quantity">[] }>(orders: readonly T[], hidePrepared: boolean): T[] {
  return orders.filter((order) => {
    if (order.items.length === 0) return false;
    return hidePrepared ? unpreparedPcs(order.items) > 0 : true;
  });
}

export interface SynergyPickupStoreGroup {
  storeId: number;
  storeName: string;
  totalPcs: number;
  items: SynergyItem[];
}

export function groupSynergyPickupByStore(
  items: readonly SynergyItem[],
  storeNames?: ReadonlyMap<number, string>,
): SynergyPickupStoreGroup[] {
  const map = new Map<number, SynergyPickupStoreGroup>();
  for (const item of items) {
    const existing = map.get(item.store_id);
    if (existing) {
      existing.items.push(item);
      existing.totalPcs += item.quantity;
    } else {
      map.set(item.store_id, {
        storeId: item.store_id,
        storeName: storeNames?.get(item.store_id) ?? item.store_name,
        totalPcs: item.quantity,
        items: [item],
      });
    }
  }
  return [...map.values()].sort((a, b) => a.storeName.localeCompare(b.storeName, "id-ID"));
}
