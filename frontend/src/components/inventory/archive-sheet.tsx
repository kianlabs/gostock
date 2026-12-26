import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { apiRequest, InventoryRequestError, isInventoryConflict, isUncertainMutationError } from "@/api/inventory";
import { dashboardKey } from "@/api/dashboard";
import { productsQueryKey } from "@/api/products";
import { PendingNotice } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import type { Variant } from "@/types/product";
import { DeleteCatalogSheet } from "./delete-catalog-sheet";
import { InventorySheet } from "./stock-sheet";

export function InventoryManagementSheet({ kind, name, label = name, path, variants, onClose, onEdit, onArchived, onDeleted }: {
  kind: "produk" | "motif";
  name: string;
  label?: string;
  variants: readonly Variant[];
  path: string;
  onClose: () => void;
  onEdit: () => void;
  onArchived: () => void;
  onDeleted: () => void;
}) {
  const [action, setAction] = useState<"archive" | "delete">();
  const submitting = useRef(false);
  const client = useQueryClient();
  const archive = useMutation({
    // Offline: jangan antre diam-diam, gagalkan agar sheet bisa ditutup.
    networkMode: "always",
    mutationFn: () => apiRequest(path, { method: "DELETE" }, 15_000),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: productsQueryKey }),
        client.invalidateQueries({ queryKey: dashboardKey }),
      ]);
      onArchived();
    },
    onError: async (error) => {
      if (isInventoryConflict(error) || (error instanceof InventoryRequestError && error.status === 404)) {
        await client.invalidateQueries({ queryKey: productsQueryKey });
      }
    },
    onSettled: () => { submitting.current = false; },
  });

  function submit() {
    if (submitting.current) return;
    submitting.current = true;
    archive.mutate();
  }

  if (action === "delete") {
    return <DeleteCatalogSheet kind={kind} name={name} label={label} variants={variants} path={path}
      onClose={() => setAction(undefined)} onDeleted={onDeleted} />;
  }

  return <InventorySheet title={action === "archive" ? `Arsipkan ${kind}?` : `Kelola ${kind}`} onClose={onClose} dismissible={!archive.isPending}>
    <p className="mt-3 break-words text-muted-foreground">{name}</p>
    {action === "archive" ? <>
      <p className="mt-2 text-sm text-muted-foreground">
        {kind === "produk" ? "Semua motif harus sudah diarsipkan." : "Stok fisik harus nol. Riwayat stok akan tetap tersimpan."}
      </p>
      <PendingNotice pending={archive.isPending} label={`Mengarsipkan ${kind}…`} className="mt-3" />
      {archive.error && <p role="alert" className="mt-3 text-sm text-destructive">{isUncertainMutationError(archive.error) ? "Hasil pengarsipan belum terkonfirmasi. Coba lagi untuk memeriksa." : archive.error.message}</p>}
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Button variant="secondary" className="h-11 rounded-full" disabled={archive.isPending} onClick={onClose}>Batal</Button>
        <Button variant="destructive" className="h-11 rounded-full" disabled={archive.isPending} onClick={submit}>
          {archive.isPending ? "Mengarsipkan…" : isUncertainMutationError(archive.error) ? "Coba lagi" : "Arsipkan"}
        </Button>
      </div>
    </> : <div className="mt-5 grid gap-2">
      <Button className="h-11 rounded-full" onClick={onEdit}>Edit {kind}</Button>
      <Button variant="secondary" className="h-11 rounded-full" onClick={() => setAction("archive")}>Arsipkan {kind}</Button>
      <Button variant="destructive" className="h-11 rounded-full" onClick={() => setAction("delete")}>Hapus {kind} permanen</Button>
      <p className="px-1 text-xs text-muted-foreground">
        Arsip menyembunyikan {kind} dengan riwayat pesanan. Hapus permanen hanya untuk barang salah input tanpa Keep maupun riwayat pesanan.
      </p>
    </div>}
  </InventorySheet>;
}
