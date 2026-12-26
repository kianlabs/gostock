import { useState } from "react";
import { Shirt } from "lucide-react";
import { cn } from "@/lib/utils";

export interface CatalogPhotoSource {
  src: string;
  alt: string;
  width?: number;
  height?: number;
}

interface CatalogPhotoProps {
  photo?: CatalogPhotoSource;
  placeholder: string;
  className?: string;
  eager?: boolean;
  onUnavailable?: () => void;
}

export function CatalogPhoto({ photo, ...props }: CatalogPhotoProps) {
  return <Poster key={photo?.src} photo={photo} {...props} />;
}

function Poster({ photo, placeholder, className, eager, onUnavailable }: CatalogPhotoProps) {
  const [failed, setFailed] = useState(false);

  return (
    <div className={cn("grid aspect-2/3 w-full overflow-hidden bg-secondary", className)}>
      {photo?.src.trim() && !failed ? (
        <img
          src={photo.src}
          alt={photo.alt}
          width={photo.width ?? 1024}
          height={photo.height ?? 1536}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          onError={() => {
            setFailed(true);
            onUnavailable?.();
          }}
          className="size-full min-h-0 object-contain"
        />
      ) : (
        <div className="flex flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground">
          <Shirt aria-hidden="true" size={28} />
          <span>{placeholder}</span>
        </div>
      )}
    </div>
  );
}
