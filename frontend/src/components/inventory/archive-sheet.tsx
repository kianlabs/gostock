import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { inventoryRequest } from "@/api/inventory";
import { productsQueryKey } from "@/api/products";
import { Button } from "@/components/ui/button";
import { InventorySheet } from "./stock-sheet";

export function InventoryManagementSheet({ kind, name, path, onClose, onEdit, onArchived }: {
  kind: "model" | "motif";
  name: string;
  path: string;
  onClose: () => void;
  onEdit: () => void;
  onArchived: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const submitting = useRef(false);
  const client = useQueryClient();
  const archive = useMutation({
    mutationFn: () => inventoryRequest(path, { method: "DELETE" }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: productsQueryKey });
      onArchived();
    },
    onSettled: () => { submitting.current = false; },
  });

  function submit() {
    if (submitting.current) return;
    submitting.current = true;
    archive.mutate();
  }

  return <InventorySheet title={confirm ? `Arsipkan ${kind}?` : `Kelola ${kind}`} onClose={onClose} dismissible={!archive.isPending}>
    <p className="mt-3 break-words text-muted-foreground">{name}</p>
    {confirm ? <>
      <p className="mt-2 text-sm text-muted-foreground">
        {kind === "model" ? "Semua motif harus sudah diarsipkan." : "Stok fisik harus nol. Riwayat stok akan tetap tersimpan."}
      </p>
      {archive.error && <p role="alert" className="mt-3 text-sm text-destructive">{archive.error.message}</p>}
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Button variant="secondary" className="h-11 rounded-full" disabled={archive.isPending} onClick={onClose}>Batal</Button>
        <Button variant="destructive" className="h-11 rounded-full" disabled={archive.isPending} onClick={submit}>
          {archive.isPending ? "Mengarsipkan…" : "Arsipkan"}
        </Button>
      </div>
    </> : <div className="mt-5 grid gap-2">
      <Button className="h-11 rounded-full" onClick={onEdit}>Edit {kind}</Button>
      <Button variant="destructive" className="h-11 rounded-full" onClick={() => setConfirm(true)}>Arsipkan {kind}</Button>
    </div>}
  </InventorySheet>;
}
