import { BANK_PRESETS } from "../../config.js";
import { $, esc, on } from "../dom.js";
import { rupiah } from "../format.js";
import { orderTotal } from "../../domain/order.js";

export function createOrderPaymentSheet({ orderActions, sheets }) {
  const dialog = $("orderPaymentSheet");
  const bankWrap = $("opBankField");
  const bankPresets = $("opBankPresets");
  const bank = $("opBank");
  const error = $("opError");
  const apply = $("opApply");

  let orderId = null;
  let payment = "unpaid";

  function renderBankPresets() {
    const current = bank.value.trim().toLowerCase();
    bankPresets.innerHTML = BANK_PRESETS.map((b) => {
      const active = current === b.toLowerCase();
      return `<button type="button" class="${active ? "on" : ""}" data-op-bank="${esc(b)}">${esc(b)}</button>`;
    }).join("");
  }

  function render() {
    document.querySelectorAll("#opSeg [data-op]").forEach((b) => {
      b.classList.toggle("on", b.dataset.op === payment);
    });
    bankWrap.hidden = payment !== "transfer";
    if (payment === "transfer") renderBankPresets();
    error.textContent = "";
  }

  on($("opSeg"), "click", "[data-op]", (b) => {
    payment = b.dataset.op;
    render();
  });

  on(bankPresets, "click", "[data-op-bank]", (b) => {
    bank.value = b.dataset.opBank;
    error.textContent = "";
    renderBankPresets();
  });

  bank.addEventListener("input", () => {
    error.textContent = "";
    renderBankPresets();
  });

  apply.addEventListener("click", async () => {
    apply.disabled = true;
    try {
      const ok = await orderActions.updatePayment(orderId, { payment, bank: bank.value });
      if (ok) sheets.close();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      apply.disabled = false;
    }
  });

  return {
    open(order) {
      orderId = order.id;
      payment = order.payment || "unpaid";
      bank.value = order.bank || "";
      $("opSummary").textContent = `${order.customer_name} · ${rupiah(orderTotal(order))}`;
      render();
      sheets.open(dialog);
    },
  };
}
