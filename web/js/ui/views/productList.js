import { $, esc, icon, on, vibrate } from "../dom.js";
import { rupiah } from "../format.js";
import { thumb } from "../components.js";
import * as Product from "../../domain/product.js";

const SKELETON = `<li class="item skeleton"><span class="thumb"></span><span class="item-body">
  <span class="line" style="width:60%"></span><span class="line" style="width:35%;margin-top:6px"></span></span></li>`;

function quickBarHTML(p, v) {
  const zero = v.stock === 0;
  const label = esc(Product.sizeName(v));
  return `<div class="quick-bar">
    <button class="quick-opname" type="button" data-quick-opname="${p.id}" data-variant="${v.id}">
      ${icon("sliders")} Opname${p.has_sizes ? ` ${label}` : ""}
    </button>
    <div class="stepper">
      <button type="button" data-quick-step="${v.id}" data-delta="-1" aria-label="Kurangi ${esc(p.name)} ${label}" ${zero ? "disabled" : ""}>${icon("minus")}</button>
      <button type="button" class="stepper-val" data-quick-opname="${p.id}" data-variant="${v.id}" aria-label="Ubah stok ${label}">${v.stock}</button>
      <button type="button" data-quick-step="${v.id}" data-delta="1" aria-label="Tambah ${esc(p.name)} ${label}">${icon("plus")}</button>
    </div>
  </div>`;
}

function itemHTML(p, activeVariantId) {
  const total = Product.totalOf(p);
  const status = Product.statusOf(p);
  const empty = Product.emptySizeCount(p);
  const meta = [rupiah(p.price)];
  if (!p.has_sizes) meta.push("All size");
  if (empty) meta.push(`<span class="bad">${empty} ukuran kosong</span>`);

  let quickArea = "";
  if (p.has_sizes && p.variants.length) {
    const activeVariant = p.variants.find((v) => v.id === activeVariantId) || null;
    const chips = p.variants
      .map((v) => {
        const isOn = activeVariant && activeVariant.id === v.id;
        return `<button type="button" class="sz-btn${v.stock === 0 ? " zero" : ""}${isOn ? " on" : ""}" data-pick-size="${p.id}" data-variant="${v.id}" aria-pressed="${isOn}">${esc(v.size_label)}<b>${v.stock}</b></button>`;
      })
      .join("");
    quickArea = `<div class="item-quick">
      <div class="quick-sizes">${chips}</div>
      ${activeVariant ? quickBarHTML(p, activeVariant) : ""}
    </div>`;
  } else if (p.variants.length) {
    quickArea = `<div class="item-quick">${quickBarHTML(p, p.variants[0])}</div>`;
  }

  return `<li class="item-card">
    <button class="item" type="button" data-open="${p.id}">
      ${thumb(p)}
      <span class="item-body">
        <span class="item-name">${esc(p.name)}</span>
        <span class="item-meta">${meta.join(" · ")}</span>
      </span>
      <span class="item-qty ${status}"><b>${total}</b><small>pcs</small></span>
    </button>
    ${quickArea}
  </li>`;
}

function emptyHTML(s) {
  if (s.error && !s.products.length) {
    return `<h3>Tidak bisa memuat data</h3><p>${esc(s.error)}</p>
      <button class="btn ghost" type="button" data-action="retry">Coba lagi</button>`;
  }
  if (!s.products.length) {
    return `<h3>Gudang masih kosong</h3><p>Tambahkan produk pertama beserta stok per ukurannya.</p>
      <button class="btn primary" type="button" data-action="add">${icon("plus")} Tambah produk</button>`;
  }
  return `<h3>Tidak ada hasil</h3><p>Coba kata kunci atau filter lain.</p>
    <button class="btn ghost" type="button" data-action="reset">Reset filter</button>`;
}

export function createProductList({ store, actions, onOpen, onAdd, onAdjust }) {
  const list = $("list");
  const empty = $("empty");
  const search = $("search");
  const sort = $("sortSelect");
  const selectedSize = new Map(); // productId -> variantId

  search.addEventListener("input", () => actions.setQuery(search.value));
  sort.addEventListener("change", () => actions.setSort(sort.value));

  on(list, "click", "[data-open]", (el) => onOpen(Number(el.dataset.open)));

  on(list, "click", "[data-pick-size]", (btn) => {
    const pid = Number(btn.dataset.pickSize);
    const vid = Number(btn.dataset.variant);
    if (selectedSize.get(pid) === vid) selectedSize.delete(pid);
    else selectedSize.set(pid, vid);
    render(store.get());
  });

  on(list, "click", "[data-quick-step]", (btn) => {
    if (btn.disabled) return;
    vibrate();
    actions.changeStock(Number(btn.dataset.quickStep), Number(btn.dataset.delta));
  });

  on(list, "click", "[data-quick-opname]", (btn) => {
    if (!onAdjust) return;
    const pid = Number(btn.dataset.quickOpname);
    const vid = Number(btn.dataset.variant);
    const product = store.get().products.find((p) => p.id === pid);
    if (product) onAdjust(product, { variantId: vid, mode: "set" });
  });

  on(empty, "click", "[data-action]", (el) => {
    const a = el.dataset.action;
    if (a === "add") onAdd();
    if (a === "retry") actions.load();
    if (a === "reset") {
      actions.setQuery("");
      actions.setFilter("semua");
    }
  });

  function render(s) {
    if (search.value !== s.query) search.value = s.query;
    if (sort.value !== s.sort) sort.value = s.sort;

    if (!s.loaded) {
      list.innerHTML = SKELETON.repeat(6);
      empty.hidden = true;
      return;
    }

    const items = Product.visibleProducts(s.products, s);
    const hasAny = s.products.length > 0;
    list.innerHTML = items.map((p) => itemHTML(p, selectedSize.get(p.id) || null)).join("");
    $("resultCount").textContent = hasAny ? items.length + " produk" : "";
    $("sortLabel").textContent = hasAny ? (Product.SORTS[s.sort] || Product.SORTS.terbaru).label : "";

    empty.hidden = items.length > 0;
    if (!items.length) empty.innerHTML = emptyHTML(s);
  }

  store.subscribe(render);
  render(store.get());
}
