import { Copy, Send } from "lucide-react";
import { useState } from "react";
import type { OrderDetail } from "@/api/orders";
import { InventorySheet } from "@/components/inventory/stock-sheet";
import { Button } from "@/components/ui/button";
import { copyReportText } from "@/lib/daily-report";
import { buildOrderTotalText, orderTotalLink } from "./order-total";

export function OrderTotalSheet({ order, onClose }: { order: OrderDetail; onClose: () => void }) {
  const [notice, setNotice] = useState("");
  const text = buildOrderTotalText(order);
  const link = text ? orderTotalLink(order.customer_phone, text) : undefined;

  async function copy() {
    if (!text) return;
    setNotice(await copyReportText(text) ? "Totalan disalin." : "Totalan gagal disalin. Tekan lama teksnya untuk menyalin.");
  }

  // Safari hanya mengizinkan salin dan buka tab langsung dari ketukan, jadi keduanya dimulai sebelum menunggu.
  async function copyAndOpen() {
    if (!text || !link) return;
    const copying = copyReportText(text);
    window.open(link.chatUrl, "_blank", "noopener,noreferrer");
    setNotice(await copying
      ? "Totalan terlalu panjang untuk diisi otomatis, jadi sudah disalin. Tempel di chat WhatsApp."
      : "Totalan terlalu panjang untuk diisi otomatis. Tekan Salin teks, lalu tempel di chat WhatsApp.");
  }

  const sendClass = "h-12 rounded-full font-semibold";
  const sendLabel = <><Send aria-hidden="true" className="size-4" /> {order.customer_phone ? "Kirim ke WhatsApp" : "Pilih kontak WhatsApp"}</>;
  return <InventorySheet title="Totalan pelanggan" onClose={onClose}>
    {!text || !link
      ? <p role="alert" className="mt-3 rounded-search bg-destructive/10 p-3 text-sm text-destructive">
        Rincian barang belum cocok dengan total pesanan. Tutup, muat ulang pesanan, lalu coba lagi.
      </p>
      : <div className="mt-3 grid gap-3">
        <pre aria-label="Pratinjau totalan" className="rounded-motif bg-secondary p-4 font-sans text-sm whitespace-pre-wrap wrap-anywhere text-foreground tabular-nums select-text">{text}</pre>
        {!order.customer_phone && <p className="text-xs text-muted-foreground">
          {link.tooLong ? "Totalan terlalu panjang untuk tautan. Salin teks lalu tempel di chat WhatsApp."
            : "Nomor pelanggan belum diisi. Pilih penerimanya di WhatsApp."}
        </p>}
        {link.tooLong
          ? order.customer_phone && <Button type="button" className={sendClass} onClick={() => { void copyAndOpen(); }}>{sendLabel}</Button>
          : <Button className={sendClass} nativeButton={false} render={<a href={link.url} target="_blank" rel="noopener noreferrer" />}>{sendLabel}</Button>}
        <Button type="button" variant="secondary" className="h-11 rounded-full" onClick={() => { void copy(); }}>
          <Copy aria-hidden="true" className="size-4" /> Salin teks
        </Button>
        <p role="status" className="min-h-4 text-center text-xs text-muted-foreground">{notice}</p>
      </div>}
  </InventorySheet>;
}
