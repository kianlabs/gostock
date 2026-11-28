import { $, esc, on } from "../dom.js";
import { nextStock } from "../../domain/product.js";

const QTY_LABEL = { masuk: "Jumlah masuk", keluar: "Jumlah keluar", set: "Stok sebenarnya (hasil hitung)" };
const PRESETS_BY_MODE = {
  masuk: [1, 5, 10, 25],
  keluar: [1, 5, 10, 25],
  set: [0, 5, 10, 20],
};

export function createAdjustSheet({ store, actions, sheets }) {
  const dialog = $("adjustSheet");
  const qty = $("adjQty");
  const sizes = $("adjSizes");
  const presets = $("adjPresets");
  const apply = $("adjApply");
  const local = { productId: null, variantId: null, mode: "masuk" };

  function target() {
    const p = store.get().products.find((x) => x.id === local.productId);
    const v = p && p.variants.find((x) => x.id === local.variantId);
    return { p, v };
  }

  function render() {
    const { p, v } = target();
    if (!p || !v) return;
    document.querySelectorAll("#adjMode [data-mode]").forEach((b) => {
      b.classList.toggle("on", b.dataset.mode === local.mode);
      b.classList.toggle("out", b.dataset.mode === "keluar");
    });
    sizes.hidden = !p.has_sizes;
    sizes.innerHTML = p.variants
      .map((x) => `<button type="button" class="${x.id === v.id ? "on" : ""}" data-variant="${x.id}">${esc(x.size_label)} <span>${x.stock}</span></button>`)
      .join("");
    const nums = PRESETS_BY_MODE[local.mode] || PRESETS_BY_MODE.masuk;
    presets.innerHTML = nums
      .map((n) => `<button type="button" data-qty="${n}">${local.mode === "set" && n === 0 ? "0 (Habis)" : n}</button>`)
      .join("");
    $("adjQtyLabel").textContent = QTY_LABEL[local.mode];
    $("adjCur").textContent = v.stock;
    $("adjNext").textContent = nextStock(v.stock, local.mode, qty.value);
  }

  // Mode opname dimulai dari stok saat ini supaya tinggal dikoreksi.
  function prefillForMode() {
    if (local.mode === "set") qty.value = target().v?.stock ?? 0;
    else if (qty.value === "" || Number(qty.value) === 0) qty.value = 5;
  }

  function submit() {
    const ok = actions.adjustStock(local.variantId, local.mode, qty.value);
    if (ok) sheets.close();
  }

  on($("adjMode"), "click", "[data-mode]", (b) => {
    local.mode = b.dataset.mode;
    prefillForMode();
    render();
  });
  on(sizes, "click", "[data-variant]", (b) => {
    local.variantId = Number(b.dataset.variant);
    if (local.mode === "set") qty.value = target().v?.stock ?? 0;
    render();
  });
  on(presets, "click", "[data-qty]", (b) => {
    qty.value = b.dataset.qty;
    render();
  });
  qty.addEventListener("input", render);
  qty.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    }
  });
  apply.addEventListener("click", submit);

  // Stok bisa berubah dari tempat lain (reload) selama sheet terbuka.
  store.subscribe(() => {
    if (dialog.open) render();
  });

  return {
    open(product, { variantId = null, mode = "masuk" } = {}) {
      local.productId = product.id;
      const chosen =
        (variantId && product.variants.find((v) => v.id === variantId)) ||
        product.variants[0];
      local.variantId = chosen.id;
      local.mode = ["masuk", "keluar", "set"].includes(mode) ? mode : "masuk";
      qty.value = local.mode === "set" ? chosen.stock : 5;
      $("adjName").textContent = product.name;
      render();
      sheets.open(dialog);
    },
  };
}
