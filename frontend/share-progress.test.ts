import assert from "node:assert/strict";
import test from "node:test";
import { captionItems, markOpened, parseShareProgress } from "./src/lib/share-progress.ts";
import { shareCaption, type ShareCandidate } from "./src/lib/whatsapp-share.ts";

const photo = (motifId: number, productName = "Model A", price = 85000): ShareCandidate => ({
  productId: 1, motifId, productName, motifName: `Motif ${motifId}`, photoUrl: `/api/photos/${motifId}`,
  ready: 2, sizes: [{ size: "M", ready: 2, price }],
});

test("progres tersimpan pulih utuh dan data rusak kembali kosong", () => {
  const progress = markOpened({ selectedIds: [3, 1, 2], opened: [], attempt: [photo(3)], caption: { key: "a", text: "b" } }, [photo(3)], false, 7);
  assert.deepEqual(parseShareProgress(JSON.stringify(progress)), {
    selectedIds: [3, 1, 2], opened: [{ item: photo(3), confirmed: false }], startedAt: 7, caption: { key: "a", text: "b" },
  });
  for (const raw of [null, "", "{", "null", "[]", '{"selectedIds":1,"opened":[]}']) {
    assert.deepEqual(parseShareProgress(raw), { selectedIds: [], opened: [] });
  }
  assert.deepEqual(parseShareProgress('{"selectedIds":[1,"x"],"opened":[null,{"item":{"motifId":1}}],"attempt":[{}]}'),
    { selectedIds: [1], opened: [] });
});

test("share sheet dibuka bukan bukti terkirim dan konfirmasi tidak turun lagi", () => {
  const opened = markOpened({ selectedIds: [1], opened: [], attempt: [photo(1)] }, [photo(1)], false);
  assert.equal(opened.opened[0].confirmed, false);
  assert.equal(opened.attempt, undefined);
  const confirmed = markOpened(opened, [photo(1)], true);
  assert.equal(confirmed.opened[0].confirmed, true);
  assert.equal(markOpened(confirmed, [photo(1)], false).opened[0].confirmed, true);
});

test("teks penutup mempertahankan foto yang sudah dibuka walau pilihan dilepas", () => {
  const opened = [{ item: photo(1, "Model A"), confirmed: false }, { item: photo(2, "Model B", 95000), confirmed: true }];
  assert.equal(shareCaption(captionItems([], opened)), "Model A harga 85\nModel B harga 95");
  assert.deepEqual(captionItems([photo(2, "Model B", 95000)], opened).map(({ motifId }) => motifId), [2, 1]);
});
