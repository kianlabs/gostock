import { Dialog } from "@base-ui/react/dialog";
import { reducedMotion } from "@/lib/motion";
import { useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CatalogPhoto, type CatalogPhotoSource } from "./catalog-photo";
import { useOverlayBack } from "@/lib/use-overlay-back";

export function MotifPhotoViewer({ photo, previewPhoto, title }: {
  photo: CatalogPhotoSource;
  previewPhoto?: CatalogPhotoSource;
  title: string;
}) {
  const [zoomed, setZoomed] = useState(false);
  const [open, setOpen] = useState(false);
  const consumeOverlayEntry = useOverlayBack(async () => { setOpen(false); return true; }, open);
  const [unavailable, setUnavailable] = useState(false);
  const inlinePhoto = previewPhoto ?? photo;

  const trigger = useRef<HTMLButtonElement>(null);
  const expand = useCallback((poster: HTMLDivElement | null) => {
    if (!poster?.animate || !trigger.current || reducedMotion()) return;
    const start = trigger.current.getBoundingClientRect();
    const end = poster.getBoundingClientRect();
    if (!start.width || !end.width) return;
    // Animasikan gambar terpisah dari transformasi zoom induknya.
    const animation = poster.animate([
      { transform: `translate(${start.left - end.left}px, ${start.top - end.top}px) scale(${start.width / end.width})` },
      { transform: "none" },
    ], { id: "poster-expand", duration: 200, easing: "cubic-bezier(.2,.75,.3,1)" });
    return () => animation.cancel();
  }, []);

  if (unavailable) {
    return <CatalogPhoto placeholder="Foto motif" className="mx-auto max-w-[268px] rounded-photo bg-card" />;
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (next) setZoomed(false); else consumeOverlayEntry(); setOpen(next); }}>
      <Dialog.Trigger ref={trigger} className="app-control mx-auto block w-full max-w-[268px] rounded-photo" aria-label={`Buka foto ${title}`}>
        <CatalogPhoto photo={inlinePhoto} placeholder="Foto motif" className="rounded-photo bg-card" eager onUnavailable={() => setUnavailable(true)} />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Popup className="motif-viewer fixed inset-0 z-30 overflow-y-auto overscroll-contain bg-background text-foreground outline-none">
          <div className="motif-viewer-layout mx-auto grid min-h-full w-full max-w-md grid-rows-[auto_minmax(120px,1fr)_auto]">
            <Dialog.Title className="min-h-[84px] px-5 pt-[max(30px,env(safe-area-inset-top,0px))] pb-4 text-xl leading-7 wrap-anywhere">
              {title}
            </Dialog.Title>
            <div className="motif-viewer-stage overflow-hidden" data-zoomed={zoomed}>
              <div className="motif-viewer-photo">
                <div ref={expand} className="origin-top-left">
                  <CatalogPhoto photo={photo} placeholder="Foto motif" className="bg-background" eager />
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1 px-5 pt-8 pb-[max(30px,env(safe-area-inset-bottom,0px))]">
              <Dialog.Close render={<Button variant="secondary" className="h-[52px] rounded-(--radius-action) font-normal" />}>
                Tutup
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
