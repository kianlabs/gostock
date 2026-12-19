import type { Motif, Product } from "@/types/product";
import { MotifCreate } from "./motif-create";
import { MotifEdit } from "./motif-edit";

interface MotifEditorProps {
  product: Product;
  mode: "single" | "bulk" | "edit";
  motif?: Motif;
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function MotifEditor({ product, mode, motif, onClose, onSaved }: MotifEditorProps) {
  if (mode === "edit") {
    return motif ? <MotifEdit product={product} motif={motif} onClose={onClose} onSaved={onSaved} /> : null;
  }
  return <MotifCreate product={product} bulk={mode === "bulk"} onClose={onClose} onSaved={onSaved} />;
}
