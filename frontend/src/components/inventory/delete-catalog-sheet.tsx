import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { dashboardKey } from "@/api/dashboard";
import { deleteCatalogEntry, generateRequestKey, InventoryRequestError, isInventoryConflict, isUncertainMutationError } from "@/api/inventory";
import { productsQueryKey } from "@/api/products";
import { catalogNumber } from "@/components/catalog/catalog-format";
import { PendingNotice } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import type { Variant } from "@/types/product";
import { InventorySheet } from "./stock-sheet";

export function DeleteCatalogSheet({ kind, name, label, variants, path, onClose, onDeleted }: {
  kind: "produk" | "motif" | "ukuran";
  name: string;
  label: string;
  variants: readonly Variant[];
  path: string;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const client = useQueryClient();
  const pending = useRef(false);
  const [confirmation] = useState(() => ({
    key: generateRequestKey(),
    data: { name, variants: variants.map(({ id, size, stock }) => ({ id, size, stock })) },
    label,
  }));
  const physical = confirmation.data.variants.reduce((total, variant) => total + variant.stock, 0);
  const mutation = useMutation({
    networkMode: "always",
    mutationFn: () => deleteCatalogEntry(path, confirmation.data, confirmation.key),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: productsQueryKey }),
        client.invalidateQueries({ queryKey: dashboardKey }),
      ]);
      onDeleted();
    },
    onError: async (error) => {
      if (isInventoryConflict(error) || (error instanceof InventoryRequestError && error.status === 404)) {
        await client.invalidateQueries({ queryKey: productsQueryKey });
      }
    },
    onSettled: () => { pending.current = false; },
  });
  const conflict = isInventoryConflict(mutation.error);
  const uncertain = isUncertainMutationError(mutation.error);

  return <InventorySheet title={`Hapus ${kind} permanen?`} onClose={onClose} dismissible={!mutation.isPending}>
    <p className="mt-3 font-semibold wrap-anywhere">{confirmation.label}</p>
    <p className="mt-2 text-sm text-muted-foreground">
      {kind === "produk" && "Semua motif dan ukuran, termasuk yang diarsipkan, ikut dihapus. "}
      {kind === "motif" && "Semua ukuran pada motif ini ikut dihapus. "}
      Stok fisik {catalogNumber.format(physical)} pcs dan riwayat stok terkait akan dihapus permanen.
      Penghapusan hanya berlaku jika barang bebas Keep dan riwayat pesanan.
    </p>
    <p className="mt-2 text-sm text-muted-foreground">Tindakan ini tidak bisa dibatalkan.</p>
    <PendingNotice pending={mutation.isPending} label={`Menghapus ${kind}…`} className="mt-3" />
    {mutation.error && <p role="alert" className="mt-3 text-sm text-destructive">
      {uncertain ? "Hasil penghapusan belum terkonfirmasi. Coba lagi untuk memeriksa permintaan yang sama." : mutation.error.message}
    </p>}
    <div className="mt-5 grid grid-cols-2 gap-2">
      <Button type="button" variant="secondary" className="min-h-11 rounded-full" disabled={mutation.isPending} onClick={onClose}>
        {conflict ? "Kembali" : "Batal"}
      </Button>
      <Button type="button" variant="destructive" className="min-h-11 rounded-full" disabled={mutation.isPending || conflict}
        onClick={() => {
          if (pending.current) return;
          pending.current = true;
          mutation.mutate();
        }}>
        {mutation.isPending ? "Menghapus…" : uncertain ? "Coba lagi" : "Hapus permanen"}
      </Button>
    </div>
  </InventorySheet>;
}
