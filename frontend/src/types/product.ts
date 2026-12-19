export interface Variant {
  id: number;
  size: string;
  price: number;
  stock: number;
  reserved: number;
  available: number;
  uses_default_price: boolean;
}

export interface Motif {
  id: number;
  name: string;
  image_url: string;
  thumbnail_url?: string;
  variants: Variant[];
}

export interface Product {
  id: number;
  name: string;
  price: number;
  image_url?: string;
  motifs: Motif[];
}
