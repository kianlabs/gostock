export interface QuantityChangeResult {
  accepted: boolean;
  nextQuantity: number;
  draftText?: string;
  limitMessage?: string;
}

export function evaluateOrderQuantity(
  raw: string,
  currentValid: number,
  available: number,
  itemLabel: string,
): QuantityChangeResult {
  if (raw === "") {
    return { accepted: true, nextQuantity: currentValid, draftText: "" };
  }
  if (!/^\d+$/.test(raw)) {
    return { accepted: false, nextQuantity: currentValid };
  }
  const quantity = Number(raw);
  if (!Number.isSafeInteger(quantity)) {
    return {
      accepted: false,
      nextQuantity: currentValid,
      limitMessage: `Stok ready ${itemLabel} maksimal ${available} pcs.`,
    };
  }
  if (quantity <= available || quantity < currentValid) {
    return { accepted: true, nextQuantity: quantity };
  }
  return {
    accepted: false,
    nextQuantity: currentValid,
    limitMessage: `Stok ready ${itemLabel} maksimal ${available} pcs.`,
  };
}
