import { BANK_PRESETS } from "../../config.js";
import { $, esc, on, vibrate } from "../dom.js";
import { number, parseDigits, rupiah } from "../format.js";
import { thumb } from "../components.js";
import * as Product from "../../domain/product.js";
import * as Order from "../../domain/order.js";

export function createOrderFormSheet({ store, orderActions, sheets }) {
  const dialog = $("orderFormSheet");
  const formEl = $("orderForm");
  const recentCustomersEl = $("oRecentCustomers");
  const noProductsNotice = $("oNoProductsNotice");
  const stockPickWrap = $("oStockPickWrap");
  const stockPick = $("oProductPick");
  const photoPreview = $("oPhotoPreview");
  const lockedWrap = $("oLockedProduct");
  const lockedPhoto = $("oLockedPhoto");
  const lockedName = $("oLockedName");
  const lockedMeta = $("oLockedMeta");
  const sizeField = $("oSizeField");
  const sizeChips = $("oSizeChips");
  const stockHint = $("oStockHint");
  const customer = $("oCustomer");
  const whatsapp = $("oWhatsapp");
  const qty = $("oQty");
  const price = $("oPrice");
  const keepDate = $("oKeepDate");
  const bankWrap = $("oBankField");
  const bankPresetsEl = $("oBankPresets");
  const bank = $("oBank");
  const error = $("orderFormError");
  const submit = $("orderFormSubmit");

  let editingId = null;
  let editingOriginalQty = 0;
  let draft = Order.draftFromOrder(null);

  function clearError() {
    if (error.textContent) error.textContent = "";
  }

  function activeProduct() {
    return Order.resolveOrderProduct(draft, store.get().products);
  }

  function activeVariant(product = activeProduct()) {
    return Order.resolveOrderVariant(product, draft.size, draft.variant_id);
  }

  function availableStock(variant = activeVariant()) {
    if (!variant) return null;
    return variant.stock + (editingId ? editingOriginalQty : 0);
  }

  function renderTotal() {
    $("orderFormTotal").innerHTML = `Total <b>${rupiah(Order.orderTotal(draft))}</b>`;
  }

  function renderPhoto() {
    const products = store.get().products;
    const img = Order.resolveOrderImage(draft, products);
    const label = draft.product_name || "Barang";
    const html = thumb({ name: label, image_url: img }, "sm");
    photoPreview.innerHTML = html;
    lockedPhoto.innerHTML = html;
  }

  function renderStockHint() {
    const avail = availableStock();
    if (avail === null) {
      stockHint.textContent = "";
      stockHint.classList.remove("bad");
      return;
    }
    stockHint.textContent = avail <= 0 ? "Stok habis" : `Sisa ${avail} pcs`;
    stockHint.classList.toggle("bad", avail <= 0 || draft.quantity > avail);
  }

  function renderRecentCustomers() {
    if (editingId) {
      recentCustomersEl.hidden = true;
      recentCustomersEl.innerHTML = "";
      return;
    }
    const list = Order.recentCustomers(store.get().orders, 6);
    recentCustomersEl.hidden = !list.length;
    recentCustomersEl.innerHTML = list
      .map((c) => {
        const active = draft.customer_name.trim().toLowerCase() === c.customer_name.toLowerCase();
        return `<button type="button" class="${active ? "on" : ""}" data-rc-name="${esc(c.customer_name)}" data-rc-wa="${esc(c.whatsapp)}">${esc(c.customer_name)}</button>`;
      })
      .join("");
  }

  function renderBankPresets() {
    const current = draft.bank.trim().toLowerCase();
    bankPresetsEl.innerHTML = BANK_PRESETS.map((b) => {
      const active = current === b.toLowerCase();
      return `<button type="button" class="${active ? "on" : ""}" data-bank-preset="${esc(b)}">${esc(b)}</button>`;
    }).join("");
  }

  function renderProductSection() {
    const products = store.get().products;
    if (editingId) {
      noProductsNotice.hidden = true;
      stockPickWrap.hidden = true;
      sizeField.hidden = true;
      lockedWrap.hidden = false;
      lockedName.textContent = draft.product_name || "Barang";
      lockedMeta.textContent = `${Order.orderSizeLabel(draft)} · barang & ukuran tetap`;
      submit.disabled = false;
      renderPhoto();
      renderStockHint();
      return;
    }

    lockedWrap.hidden = true;
    const hasProducts = products.length > 0;
    noProductsNotice.hidden = hasProducts;
    stockPickWrap.hidden = !hasProducts;
    submit.disabled = !hasProducts;

    const options = products
      .map((p) => {
        const total = Product.totalOf(p);
        const suffix = total <= 0 ? " (Habis)" : ` · stok ${total}`;
        return `<option value="${p.id}">${esc(p.name)} — ${rupiah(p.price)}${suffix}</option>`;
      })
      .join("");
    stockPick.innerHTML = `<option value="">Pilih barang dari daftar stok…</option>${options}`;

    const matched = activeProduct();
    if (matched) {
      let variant = activeVariant(matched);
      if (!variant) variant = Order.firstAvailableVariant(matched);
      draft = {
        ...draft,
        product_id: matched.id,
        product_name: matched.name,
        image_url: matched.image_url || "",
        variant_id: variant ? variant.id : 0,
        size: matched.has_sizes && variant ? variant.size_label || "" : "",
      };
    }
    stockPick.value = matched ? String(matched.id) : "";
    renderPhoto();
    renderSizeChips(matched);
    renderStockHint();
  }

  function renderSizeChips(matchedProduct) {
    if (editingId || !matchedProduct || !matchedProduct.has_sizes || !matchedProduct.variants.length) {
      sizeField.hidden = true;
      sizeChips.innerHTML = "";
      return;
    }
    sizeField.hidden = false;
    sizeChips.innerHTML = matchedProduct.variants
      .map((v) => {
        const active = draft.variant_id === v.id;
        const empty = v.stock <= 0;
        return `<button type="button" class="${active ? "on" : ""}${empty ? " zero-chip" : ""}" data-ovariant="${v.id}" ${empty ? "disabled" : ""}>${esc(v.size_label)} <span>${v.stock}</span></button>`;
      })
      .join("");
  }

  function renderToggles() {
    document.querySelectorAll("#oFulfillmentSeg [data-fulfillment]").forEach((b) => {
      b.classList.toggle("on", b.dataset.fulfillment === draft.fulfillment);
    });
    document.querySelectorAll("#oPaymentSeg [data-payment]").forEach((b) => {
      b.classList.toggle("on", b.dataset.payment === draft.payment);
    });
    bankWrap.hidden = draft.payment !== "transfer";
    if (draft.payment === "transfer") renderBankPresets();
  }

  function setQty(next) {
    draft = { ...draft, quantity: Math.max(1, Math.floor(Number(next) || 1)) };
    qty.value = draft.quantity;
    clearError();
    renderStockHint();
    renderTotal();
  }

  on(recentCustomersEl, "click", "[data-rc-name]", (b) => {
    draft = {
      ...draft,
      customer_name: b.dataset.rcName,
      whatsapp: b.dataset.rcWa || draft.whatsapp,
    };
    customer.value = draft.customer_name;
    whatsapp.value = draft.whatsapp;
    clearError();
    renderRecentCustomers();
  });

  stockPick.addEventListener("change", () => {
    clearError();
    const id = Number(stockPick.value);
    const chosen = store.get().products.find((p) => p.id === id);
    if (!chosen) {
      draft = {
        ...draft,
        product_id: 0,
        variant_id: 0,
        product_name: "",
        image_url: "",
        size: "",
      };
      renderPhoto();
      renderSizeChips(null);
      renderStockHint();
      return;
    }
    const variant = Order.firstAvailableVariant(chosen);
    draft = {
      ...draft,
      product_id: chosen.id,
      variant_id: variant ? variant.id : 0,
      product_name: chosen.name,
      image_url: chosen.image_url || "",
      price: chosen.price || draft.price,
      size: chosen.has_sizes && variant ? variant.size_label || "" : "",
    };
    price.value = draft.price ? number(draft.price) : "";
    renderPhoto();
    renderSizeChips(chosen);
    renderStockHint();
    renderTotal();
  });

  on(sizeChips, "click", "[data-ovariant]", (b) => {
    if (b.disabled) return;
    clearError();
    const chosen = activeProduct();
    if (!chosen) return;
    const vid = Number(b.dataset.ovariant);
    const variant = chosen.variants.find((v) => v.id === vid);
    if (!variant) return;
    draft = {
      ...draft,
      product_id: chosen.id,
      variant_id: variant.id,
      size: variant.size_label || "",
    };
    renderSizeChips(chosen);
    renderStockHint();
  });

  on(bankPresetsEl, "click", "[data-bank-preset]", (b) => {
    draft = { ...draft, bank: b.dataset.bankPreset };
    bank.value = draft.bank;
    clearError();
    renderBankPresets();
  });

  customer.addEventListener("input", () => {
    draft = { ...draft, customer_name: customer.value };
    clearError();
    renderRecentCustomers();
  });
  whatsapp.addEventListener("input", () => {
    draft = { ...draft, whatsapp: whatsapp.value };
    clearError();
  });
  keepDate.addEventListener("change", () => {
    draft = { ...draft, keep_date: keepDate.value };
    clearError();
  });
  bank.addEventListener("input", () => {
    draft = { ...draft, bank: bank.value };
    clearError();
    renderBankPresets();
  });

  price.addEventListener("input", () => {
    const val = parseDigits(price.value);
    draft = { ...draft, price: val };
    price.value = val ? number(val) : "";
    clearError();
    renderTotal();
  });

  document.querySelectorAll("[data-oqty]").forEach((b) => {
    b.addEventListener("click", () => {
      setQty(draft.quantity + Number(b.dataset.oqty));
      vibrate();
    });
  });
  qty.addEventListener("input", () => {
    draft = { ...draft, quantity: Math.max(1, Math.floor(Number(qty.value) || 1)) };
    clearError();
    renderStockHint();
    renderTotal();
  });

  on($("oFulfillmentSeg"), "click", "[data-fulfillment]", (b) => {
    draft = { ...draft, fulfillment: b.dataset.fulfillment };
    renderToggles();
  });
  on($("oPaymentSeg"), "click", "[data-payment]", (b) => {
    draft = { ...draft, payment: b.dataset.payment };
    clearError();
    renderToggles();
  });

  formEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    const chosen = activeProduct();
    const variant = activeVariant(chosen);
    const nextDraft = {
      ...draft,
      product_id: chosen ? chosen.id : draft.product_id || 0,
      variant_id: variant ? variant.id : draft.variant_id || 0,
      product_name: chosen ? chosen.name : draft.product_name,
    };
    const maxStock = availableStock(variant);
    const invalid = Order.validateOrderDraft(nextDraft, { maxStock });
    if (invalid) {
      error.textContent = invalid;
      error.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    error.textContent = "";
    submit.disabled = true;
    submit.textContent = "Menyimpan…";
    try {
      await orderActions.saveOrder({ id: editingId, draft: nextDraft, maxStock });
      sheets.close();
    } catch (err) {
      error.textContent = err.message || "Gagal menyimpan pesanan.";
      error.scrollIntoView({ behavior: "smooth", block: "nearest" });
      submit.disabled = false;
      submit.textContent = "Simpan";
    }
  });

  return {
    open(order = null, { presetProduct = null, presetVariant = null, swap = false } = {}) {
      editingId = order ? order.id : null;
      editingOriginalQty = order ? Math.max(1, Number(order.quantity) || 1) : 0;
      draft = Order.draftFromOrder(order);

      if (!order && presetProduct) {
        const variant = presetVariant || Order.firstAvailableVariant(presetProduct);
        draft = {
          ...draft,
          product_id: presetProduct.id,
          variant_id: variant ? variant.id : 0,
          product_name: presetProduct.name,
          image_url: presetProduct.image_url || "",
          price: presetProduct.price || 0,
          size: presetProduct.has_sizes && variant ? variant.size_label || "" : "",
        };
      }

      $("orderFormTitle").textContent = order ? "Edit pesanan" : "Pesanan baru";
      $("orderFormSub").textContent = order
        ? "Ubah jumlah akan otomatis menyesuaikan stok."
        : "Stok otomatis dipotong saat pesanan disimpan.";
      customer.value = draft.customer_name;
      whatsapp.value = draft.whatsapp;
      qty.value = draft.quantity;
      price.value = draft.price ? number(draft.price) : "";
      keepDate.value = draft.keep_date;
      bank.value = draft.bank;
      error.textContent = "";
      submit.disabled = false;
      submit.textContent = "Simpan";

      renderRecentCustomers();
      renderProductSection();
      renderToggles();
      renderTotal();
      formEl.querySelector(".sheet-scroll").scrollTop = 0;
      if (swap) sheets.swap(dialog);
      else sheets.open(dialog);
    },
  };
}
