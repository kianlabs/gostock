import * as Order from "../domain/order.js";
import * as Product from "../domain/product.js";

export function createOrderActions({ store, repo, uploadPhoto, prefs, notifier, onStockChanged }) {
  function applyLocalVariantDelta(variantId, delta) {
    if (!variantId || !delta) return;
    const found = Product.findVariant(store.get().products, variantId);
    if (!found) return;
    const next = Math.max(0, found.variant.stock + delta);
    store.set((s) => ({ products: Product.withVariantStock(s.products, variantId, next) }));
  }

  async function load() {
    try {
      const { orders } = await repo.list();
      store.set({ orders, ordersLoaded: true, ordersError: null });
    } catch (e) {
      store.set({ ordersLoaded: true, ordersError: e.message });
    }
  }

  const setQuery = (orderQuery) => store.set({ orderQuery });

  function setFilter(orderFilter) {
    prefs.saveOrderFilter(orderFilter);
    store.set({ orderFilter });
  }

  async function saveOrder({ id, draft, photoFile, maxStock = null }) {
    const invalid = Order.validateOrderDraft(draft, { maxStock });
    if (invalid) throw new Error(invalid);
    const prevOrder = id ? store.get().orders.find((o) => o.id === id) : null;
    const matchedImage = Order.resolveOrderImage(draft, store.get().products);
    const imageURL = photoFile && uploadPhoto ? await uploadPhoto(photoFile) : matchedImage;
    const payload = Order.draftToPayload(draft, imageURL);
    let saved;
    try {
      if (id) {
        const res = await repo.update(id, payload);
        saved = res.data;
        notifier.show(`Pesanan ${payload.customer_name} diperbarui`);
      } else {
        const res = await repo.create(payload);
        saved = res.data;
        notifier.show(`Pesanan ${payload.customer_name} ditambahkan`);
      }
    } catch (e) {
      throw e;
    }
    if (saved) {
      store.set((s) => ({
        orders: id ? s.orders.map((o) => (o.id === id ? saved : o)) : [saved, ...s.orders],
      }));
      const stockDelta = id && prevOrder ? -(saved.quantity - prevOrder.quantity) : -saved.quantity;
      applyLocalVariantDelta(saved.variant_id || payload.variant_id, stockDelta);
    } else {
      load();
    }
    if (onStockChanged) onStockChanged();
  }

  async function updatePayment(id, { payment, bank }) {
    if (payment === "transfer" && !String(bank || "").trim()) {
      throw new Error("Nama bank / e-wallet wajib diisi untuk transfer.");
    }
    const current = store.get().orders.find((o) => o.id === id);
    if (!current) return false;
    const prev = { payment: current.payment, bank: current.bank || "" };
    const { data: updated } = await repo.updatePayment(id, { payment, bank });
    store.set((s) => ({
      orders: s.orders.map((o) => (o.id === id ? updated : o)),
    }));
    notifier.show(`${updated.customer_name}: ${Order.paymentBadgeText(updated)}`, {
      undo: async () => {
        try {
          const { data: reverted } = await repo.updatePayment(id, prev);
          store.set((s) => ({
            orders: s.orders.map((o) => (o.id === id ? reverted : o)),
          }));
          notifier.show("Status bayar dikembalikan");
        } catch (e) {
          notifier.show("Gagal membatalkan: " + e.message);
        }
      },
    });
    return true;
  }

  async function cancelOrder(id) {
    const order = store.get().orders.find((o) => o.id === id);
    if (!order) return false;
    try {
      await repo.remove(id);
    } catch (e) {
      notifier.show("Gagal batalkan pesanan: " + e.message);
      return false;
    }
    store.set((s) => ({ orders: s.orders.filter((o) => o.id !== id) }));
    applyLocalVariantDelta(order.variant_id, order.quantity);
    if (onStockChanged) onStockChanged();
    const snapshot = Order.draftToPayload(Order.draftFromOrder(order));
    notifier.show(`Pesanan ${order.customer_name} dibatalkan`, {
      undo: async () => {
        try {
          await repo.create(snapshot);
          await load();
          if (onStockChanged) await onStockChanged();
          notifier.show("Pesanan dikembalikan");
        } catch (e) {
          notifier.show("Gagal mengembalikan: " + e.message);
        }
      },
    });
    return true;
  }

  return {
    load,
    setQuery,
    setFilter,
    saveOrder,
    updatePayment,
    cancelOrder,
  };
}
