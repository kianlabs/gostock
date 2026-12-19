import { Dialog } from "@base-ui/react/dialog";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CatalogPhoto, type CatalogPhotoSource } from "./catalog-photo";

export function MotifPhotoViewer({ photo, title }: {
  photo: CatalogPhotoSource;
  title: string;
}) {
  const [zoomed, setZoomed] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  if (unavailable) {
    return <CatalogPhoto placeholder="Foto motif" className="mx-auto max-w-[268px] rounded-photo bg-card" />;
  }

  return (
    <Dialog.Root onOpenChange={(open) => { if (open) setZoomed(false); }}>
      <Dialog.Trigger className="app-control mx-auto block w-full max-w-[268px] rounded-photo" aria-label={`Buka foto ${title}`}>
        <CatalogPhoto photo={photo} placeholder="Foto motif" className="rounded-photo bg-card" eager onUnavailable={() => setUnavailable(true)} />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Popup className="motif-viewer fixed inset-0 z-30 overflow-y-auto overscroll-contain bg-background text-foreground outline-none">
          <div className="motif-viewer-layout mx-auto grid min-h-full w-full max-w-md grid-rows-[auto_minmax(120px,1fr)_auto]">
            <Dialog.Title className="min-h-[84px] px-5 pt-[max(30px,env(safe-area-inset-top,0px))] pb-4 text-xl leading-7 wrap-anywhere">
              {title}
            </Dialog.Title>
            <div className="motif-viewer-stage overflow-hidden" data-zoomed={zoomed}>
              <div className="motif-viewer-photo">
                <CatalogPhoto photo={photo} placeholder="Foto motif" className="bg-background" eager />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1 px-5 pt-8 pb-[max(30px,env(safe-area-inset-bottom,0px))]">
              <Dialog.Close render={<Button variant="secondary" className="h-[52px] rounded-(--radius-action) font-normal" />}>
                {zoomed ? "Kembali" : "Tutup"}
              </Dialog.Close>
              <Button variant="secondary" className="h-[52px] rounded-(--radius-search) font-normal" onClick={() => setZoomed((current) => !current)}>
                {zoomed ? "Pas layar" : "Perbesar 2×"}
              </Button>
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
