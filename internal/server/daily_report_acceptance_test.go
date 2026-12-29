package server

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/auth"
	"github.com/kianlabs/gostock/internal/dailyreport"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/reportlog"
	"github.com/kianlabs/gostock/internal/synergy"
)

// Verifikasi semua aturan penjualan: unpaid tidak masuk, paid belum diserahkan masuk,
// batal sebelum eligible tidak masuk, pesanan campuran tanpa hitung ganda, grouping
// nama+harga sama, nama sama harga berbeda terpisah, potongan custom & non-1000,
// perubahan harga katalog tidak mengubah snapshot.
func TestDailyReportSalesGroupingMixedCustomAndCatalogSnapshot(t *testing.T) {
	e := newReportEnv(t, "Dinan", "Javaz")
	clockAt(t, dayD, 10, 0, 0)

	// 1. Unpaid order -> tidak masuk.
	e.ownOrder(t, 2, false)
	// 2. Batal sebelum eligible -> tidak masuk.
	unpaidID := e.ownOrder(t, 1, false)
	detail := mvpOrderDetail(t, e.f, unpaidID)
	sendOrderAction(t, e.f, unpaidID, nextKey("cancel-unpaid"), orders.OrderAction{
		Action: "cancel", ExpectedRevision: detail.Revision, Reason: "batal awal",
	}, http.StatusOK)

	// 3. Pesanan campuran: 1 stok sendiri + Dinan (cp v jumbo 85k-10k=75k) + Javaz (anvaya 95.5k-15k=80.5k).
	// Lunas tapi belum diserahkan (masih prepared / picked_up).
	share1, ded1 := int64(85000), int64(10000)
	share2, ded2 := int64(95500), int64(15000)
	mixedID := createMVPOrder(t, e.f, orders.OrderInput{
		CustomerID: e.customer, Owner: "Mama", Channel: "btc", PaymentStatus: "unpaid", PaymentMethod: "transfer",
		Items: []orders.OrderSelection{{VariantID: e.variantID, Quantity: 1}},
		SynergyItems: []orders.SynergyInput{
			{StoreID: e.stores["Dinan"].ID, ItemName: "cp v jumbo", Quantity: 1, SharePrice: &share1, DeductionPerPcs: &ded1},
			{StoreID: e.stores["Javaz"].ID, ItemName: "anvaya", Quantity: 2, SharePrice: &share2, DeductionPerPcs: &ded2},
		},
	}, nextKey("mixed")).ID
	mixedDetail := mvpOrderDetail(t, e.f, mixedID)
	for _, it := range mixedDetail.SynergyItems {
		e.pickup(t, it.ID)
	}
	e.pay(t, mixedID)

	// 4. Grouping: nama sama & unit sama dalam toko sama digabung (cp v jumbo 75 -> jadi 3 pcs).
	// Nama sama tapi unit berbeda (cp v jumbo 90k-10k=80k) tetap terpisah!
	// Nama sama di toko berbeda (Javaz: cp v jumbo 75) tetap di Javaz!
	orderSame, itemSame := e.synergyOrderFor(t, "Dinan", "cp v jumbo", 2, 85000, i64(10000))
	orderDiffPrice, itemDiffPrice := e.synergyOrderFor(t, "Dinan", "cp v jumbo", 1, 90000, i64(10000))
	orderDiffStore, itemDiffStore := e.synergyOrderFor(t, "Javaz", "cp v jumbo", 1, 75000, i64(0))
	e.pickup(t, itemSame)
	e.pickup(t, itemDiffPrice)
	e.pickup(t, itemDiffStore)
	e.pay(t, orderSame)
	e.pay(t, orderDiffPrice)
	e.pay(t, orderDiffStore)

	// 5. Ubah harga katalog setelah pesanan: tidak mengubah rekap atau snapshot.
	response := e.f.json(http.MethodPatch, "/api/products/1", `{"name":"Model uji","price":120000}`, "")
	requireInventoryStatus(t, response, http.StatusNoContent)

	clockAt(t, dayD, 17, 0, 0)
	d := e.report(t, dayD)
	if d.Totals.OwnPcs != 1 || d.Totals.SynergyPcs != 7 || d.Totals.TotalPcs != 8 {
		t.Fatalf("totals = %+v", d.Totals)
	}
	// Dinan: 3x75=225 + 1x80=80 = 305. Javaz: 2x80.5=161 + 1x75=75 = 236. Total = 541.000.
	if d.Totals.Obligation != 541000 {
		t.Fatalf("obligation = %d, want 541000\n%s", d.Totals.Obligation, d.MessageText)
	}
	for _, want := range []string{
		"cp v jumbo 3x75=225",
		"cp v jumbo 80",
		"anvaya 2x80,5=161",
		"cp v jumbo 75",
		"Kewajiban setoran: 541.000",
	} {
		if !strings.Contains(d.MessageText, want) {
			t.Fatalf("missing %q in:\n%s", want, d.MessageText)
		}
	}
}

// Kas harian: split payment, transfer, refund tanpa ubah pcs, setoran tanggal berbeda,
// kredit toko tidak masuk kas, store refund masuk kas, rekening nonaktif & unknown,
// pengeluaran manual, selisih kas negatif, dan batas tengah malam WIB.
func TestDailyReportCashRulesSplitRefundCreditSettlementAndMidnight(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	day := time.Date(2026, 12, 23, 0, 0, 0, 0, dailyreport.WIB)
	wib := func(d, hh, mm int) int64 {
		return time.Date(2026, 12, d, hh, mm, 0, 0, dailyreport.WIB).Unix()
	}

	// Nonaktifkan rekening Mandiri (id=3) setelah dipakai agar verifikasi rekening nonaktif tampil.
	_, err := e.f.db.Exec(`INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,source_key,is_historical,created_at) VALUES
		('in','customer_payment',50000,1,'Kas tunai','cash',?,'bayar tunai','order_payment',1001,'op:1001',0,?),
		('in','customer_payment',120000,2,'BRI','transfer',?,'bayar bri','order_payment',1002,'op:1002',0,?),
		('in','customer_payment',30000,3,'Mandiri','transfer',?,'bayar mandiri','order_payment',1003,'op:1003',0,?),
		('in','customer_payment',40000,5,'Rekening tidak diketahui','unknown',?,'non-hist unknown','order_payment',1004,'op:1004',0,?),
		('in','customer_payment',999000,5,'Rekening tidak diketahui','unknown',?,'estimasi historis','order_payment',1005,'op:1005',1,?),
		('in','store_refund',25000,2,'BRI','transfer',?,'uang kembali toko','store_refund',2001,'sr:2001',0,?),
		('out','settlement',150000,2,'BRI','transfer',?,'Setoran ke Dinan','settlement_payment',3001,'sp:3001',0,?),
		('out','customer_refund',60000,1,'Kas tunai','cash',?,'refund sebagian','order_payment',1006,'op:1006',0,?),
		('out','salary',100000,1,'Kas tunai','cash',?,'gaji','manual',4001,'m:4001',0,?),
		('out','opp_plastic',25000,1,'Kas tunai','cash',?,'opp','manual',4002,'m:4002',0,?),
		('in','customer_payment',88000,1,'Kas tunai','cash',?,'hari sebelumnya 23:59','order_payment',1007,'op:1007',0,?),
		('in','customer_payment',77000,1,'Kas tunai','cash',?,'hari berikutnya 00:00','order_payment',1008,'op:1008',0,?)`,
		wib(23, 0, 0), wib(23, 0, 0),
		wib(23, 10, 0), wib(23, 10, 0),
		wib(23, 11, 0), wib(23, 11, 0),
		wib(23, 12, 0), wib(23, 12, 0),
		wib(23, 12, 5), wib(23, 12, 5),
		wib(23, 14, 0), wib(23, 14, 0),
		wib(23, 15, 0), wib(23, 15, 0),
		wib(23, 18, 0), wib(23, 18, 0),
		wib(23, 19, 0), wib(23, 19, 0),
		wib(23, 23, 59), wib(23, 23, 59),
		wib(22, 23, 59), wib(22, 23, 59),
		wib(24, 0, 0), wib(24, 0, 0),
	)
	if err != nil {
		t.Fatal(err)
	}
	// Nonaktifkan rekening Mandiri (id=3)
	if _, err := e.f.db.Exec("UPDATE payment_accounts SET active=0 WHERE id=3"); err != nil {
		t.Fatal(err)
	}

	cash, err := dailyreport.LoadCash(t.Context(), e.f.db, day)
	if err != nil {
		t.Fatal(err)
	}
	// Total in = 50k (tunai) + 120k (BRI) + 25k (BRI store_refund) + 30k (Mandiri nonaktif) + 40k (unknown non-hist) = 265k.
	// Estimasi historis 999k dan baris 22 Des 23:59 / 24 Des 00:00 TIDAK ikut!
	if cash.TotalIn != 265000 {
		t.Fatalf("totalIn = %d, want 265000 (%+v)", cash.TotalIn, cash.In)
	}
	// Total out = 150k + 60k + 100k + 25k = 335k -> selisih negatif -70.000.
	if cash.TotalOut != 335000 || cash.Difference != -70000 {
		t.Fatalf("out=%d diff=%d", cash.TotalOut, cash.Difference)
	}
	msg := dailyreport.BuildMessage(dailyreport.Draft{
		Date: dayD, Heading: dailyreport.Heading(day), IncludeCash: true, Cash: cash,
	})
	for _, want := range []string{
		"Tunai: 50.000",
		"BRI: 145.000",
		"Mandiri: 30.000",
		"Rekening tidak diketahui: 40.000",
		"Setoran Dinan: 150.000",
		"Refund pelanggan: 60.000",
		"Gaji: 100.000",
		"Plastik OPP: 25.000",
		"*SELISIH KAS*\n-70.000",
	} {
		if !strings.Contains(msg, want) {
			t.Fatalf("missing %q in:\n%s", want, msg)
		}
	}
}

// Refund tanpa perubahan barang hanya mengubah kas; kredit toko dari retur tidak masuk kas;
// kewajiban setoran tidak dihitung sebagai pengeluaran sebelum settlement aktual.
func TestDailyReportRefundOnlyStoreCreditAndUnsettledObligation(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	today := time.Now().In(dailyreport.WIB).Format("2006-01-02")
	clockAt(t, today, 9, 0, 0)

	// 1. Pesanan stok sendiri lunas -> lalu refund sebagian tanpa kurangi barang -> pcs tetap 2!
	ownID := e.ownOrder(t, 2, true)
	detail := mvpOrderDetail(t, e.f, ownID)
	sendOrderAction(t, e.f, ownID, nextKey("refund-only"), orders.OrderAction{
		Action: "refund", ExpectedRevision: detail.Revision, RefundReason: "diskon koreksi",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 10000, Reference: "RF-PART"}},
	}, http.StatusOK)

	// 2. Barang Sinergi diserahkan, disetor, lalu diretur dengan metode KREDIT TOKO.
	synOrder, synItem := e.synergyOrderFor(t, "Dinan", "kredit item", 1, 85000, i64(10000))
	deliverSynergy(t, e.f, synOrder, synItem, 85000, nextKey("deliv"))
	// Sebelum settlement: obligation ada, cash out hanya 10k refund (bukan 75k kewajiban!).
	dBefore := e.report(t, today)
	if dBefore.Totals.OwnPcs != 2 || dBefore.Totals.Obligation != 75000 || dBefore.Cash.TotalOut != 10000 {
		t.Fatalf("sebelum settlement: totals=%+v cashOut=%d", dBefore.Totals, dBefore.Cash.TotalOut)
	}
	// Setor Dinan -> kas keluar bertambah 75.000.
	createSettlement(t, e.f, nextKey("settle"), synergy.SettlementInput{
		StoreID:  e.stores["Dinan"].ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 2, Amount: 75000}},
	}, http.StatusCreated)
	clockAt(t, today, 17, 0, 0)
	locked := e.lock(t, today, http.StatusOK)
	if locked.Cash.TotalOut != 85000 {
		t.Fatalf("setelah settlement cashOut=%d, want 85000", locked.Cash.TotalOut)
	}

	// Retur dengan KREDIT TOKO pada periode berikutnya: koreksi -1 di D+1, kredit 75k TIDAK masuk kas in!
	tomorrow := time.Now().In(dailyreport.WIB).AddDate(0, 0, 1).Format("2006-01-02")
	clockAt(t, tomorrow, 10, 0, 0)
	synergyAction(t, e.f, synItem, nextKey("ret-req"), synergy.ItemAction{Action: "return_request"}, http.StatusOK)
	synergyAction(t, e.f, synItem, nextKey("ret-conf"), synergy.ItemAction{
		Action: "return_confirm", ReturnMethod: "credit", Reason: "cacat",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 85000, Reference: "RF-RET"}},
	}, http.StatusOK)

	next := e.report(t, tomorrow)
	if next.Totals.SynergyPcs != -1 || next.Totals.Obligation != -75000 {
		t.Fatalf("koreksi retur D+1: %+v", next.Totals)
	}
	// Pastikan tidak ada store_refund di kas (kredit nonkas).
	e.f.count("SELECT COUNT(*) FROM finance_entries WHERE category='store_refund'", 0)
	e.f.count("SELECT COUNT(*) FROM store_credits WHERE remaining=75000", 1)
}

// Migrasi dari schema 15: pesanan lama yang sudah lunas bertanda report_legacy=1.
// Penambahan barang + pelunasan ulang TIDAK menghitung ulang barang lama;
// hanya barang baru yang masuk. Pesanan lama yang belum lunas lalu lunas pasca go-live MASUK.
func TestDailyReportLegacyMigrationNeverRecountsOldItemsOnRepay(t *testing.T) {
	orig := reportlog.Now
	t.Cleanup(func() { reportlog.Now = orig })

	db, err := database.Open(filepath.Join(t.TempDir(), "legacy.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	// Terapkan migrasi 001..015 saja (pra-go-live).
	for i := 0; i < 15; i++ {
		if _, err := db.Exec(database.Migrations[i]); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version=15"); err != nil {
		t.Fatal(err)
	}
	// Seed data legacy: 1 produk/varian, 1 pelanggan, 1 toko, 1 pesanan SUDAH lunas (own+synergy), 1 pesanan BELUM lunas.
	_, err = db.Exec(`
		INSERT INTO products(id,name,price) VALUES(1,'Legacy Model',70000);
		INSERT INTO motifs(id,product_id,name,image_url,motif_number) VALUES(1,1,'Motif 001','',1);
		INSERT INTO variants(id,motif_id,size,stock,reserved,price,uses_default_price) VALUES(1,1,'M',20,3,70000,1);
		INSERT INTO customers(id,name,phone) VALUES(1,'Budi','081200000000');
		INSERT INTO partner_stores(id,name,created_at,updated_at) VALUES(1,'Dinan',1000,1000);
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at)
			VALUES(1,1,'Budi','081200000000','Mama','btc','keep','paid','cash',155000,9999999999,9999999999,1000,9999999999,1000);
		INSERT INTO order_items(id,order_id,variant_id,model_name,motif_name,size,quantity,prepared_quantity,created_at,unit_price)
			VALUES(1,1,1,'Legacy Model','Motif 001','M',1,0,1000,70000);
		INSERT INTO synergy_items(id,order_id,store_id,store_name,item_name,quantity,share_price,deduction_per_pcs,fulfillment_status,physical_status,picked_at,created_at,updated_at)
			VALUES(1,1,1,'Dinan','legacy dress',1,85000,10000,'picked_up','picked_up',1000,1000,1000);
		INSERT INTO order_payments(order_id,kind,amount,account_id,account_label,method,created_at) VALUES(1,'payment',155000,1,'Kas tunai','cash',1000);
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at)
			VALUES(2,1,'Budi','081200000000','Mama','btc','keep','unpaid','cash',140000,9999999999,9999999999,1000,9999999999,1000);
		INSERT INTO order_items(id,order_id,variant_id,model_name,motif_name,size,quantity,prepared_quantity,created_at,unit_price)
			VALUES(2,2,1,'Legacy Model','Motif 001','M',2,0,1000,70000);
	`)
	if err != nil {
		t.Fatal(err)
	}
	// Jalankan migrasi 016.
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	f := inventoryFixture{t: t, db: db, router: newRouter(db)}
	f.count("SELECT COUNT(*) FROM order_items WHERE id=1 AND report_legacy=1", 1)
	f.count("SELECT COUNT(*) FROM synergy_items WHERE id=1 AND report_legacy=1", 1)
	f.count("SELECT COUNT(*) FROM order_items WHERE id=2 AND report_legacy=0", 1)
	f.count("SELECT COUNT(*) FROM report_item_events", 0) // tanpa backfill!

	// Pasca go-live: tambah barang baru ke order 1 (legacy lunas) lalu bayar ulang.
	clockAt(t, dayD, 11, 0, 0)
	d1 := mvpOrderDetail(t, f, 1)
	newTotal := d1.TotalAmount + 70000
	sendOrderAction(t, f, 1, nextKey("legacy-add"), orders.OrderAction{
		Action: "add_items", ExpectedRevision: d1.Revision, ConfirmedTotal: &newTotal,
		Items: []orders.OrderSelection{{VariantID: 1, Quantity: 1}},
	}, http.StatusOK)
	d1 = mvpOrderDetail(t, f, 1)
	sendOrderAction(t, f, 1, nextKey("legacy-repay"), orders.OrderAction{
		Action: "pay", ExpectedRevision: d1.Revision, ConfirmedTotal: &d1.TotalAmount,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: d1.OutstandingAmount}},
	}, http.StatusOK)
	// Order 2 (belum lunas pra-go-live) dilunasi pasca go-live -> 2 pcs masuk!
	d2 := mvpOrderDetail(t, f, 2)
	sendOrderAction(t, f, 2, nextKey("legacy-unpaid-pay"), orders.OrderAction{
		Action: "pay", ExpectedRevision: d2.Revision, ConfirmedTotal: &d2.TotalAmount,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: d2.OutstandingAmount}},
	}, http.StatusOK)

	clockAt(t, dayD, 17, 0, 0)
	resp := f.json(http.MethodGet, "/api/daily-report?date="+dayD, "", "")
	requireInventoryStatus(t, resp, http.StatusOK)
	rep := decodeInventoryResponse[dailyreport.Draft](t, resp)
	// Hanya 1 pcs baru dari order 1 + 2 pcs dari order 2 = 3 pcs. Barang legacy order 1 (own & synergy) TIDAK masuk!
	if rep.Totals.OwnPcs != 3 || rep.Totals.SynergyPcs != 0 || len(rep.Drift) != 0 {
		t.Fatalf("legacy recount leak: totals=%+v drift=%+v", rep.Totals, rep.Drift)
	}
}

// Autentikasi: semua endpoint Rekap Harian dan pengaturan WhatsApp menolak sesi tidak valid (401).
func TestDailyReportEndpointsRequireAuth(t *testing.T) {
	dir := t.TempDir()
	db, err := database.Open(filepath.Join(dir, "auth.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	admin, err := auth.New(db, dir, false)
	if err != nil {
		t.Fatal(err)
	}
	router := buildRouter(db, admin, nil, notifications.NewEphemeral(db))

	cases := []struct{ method, path, body string }{
		{http.MethodGet, "/api/daily-report?date=" + dayD, ""},
		{http.MethodPost, "/api/daily-report/lock", `{"date":"2026-12-23","include_cash":true}`},
		{http.MethodPost, "/api/daily-report/reconcile", `{"order_id":1,"note":"x","confirm":true}`},
		{http.MethodGet, "/api/settings/whatsapp", ""},
		{http.MethodPut, "/api/settings/whatsapp", `{"phone":"081234567890"}`},
	}
	for _, tc := range cases {
		res := sendInventoryRequest(router, tc.method, tc.path, "application/json", "", strings.NewReader(tc.body))
		if res.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s = %d, want 401", tc.method, tc.path, res.Code)
		}
	}
}

// Pengaturan nomor WhatsApp: kosong, valid ternormalisasi, invalid 400, hapus.
func TestWhatsAppSettingsEndpoint(t *testing.T) {
	e := newReportEnv(t)
	type resp struct {
		Phone      string `json:"phone"`
		Configured bool   `json:"configured"`
	}
	r := e.f.json(http.MethodGet, "/api/settings/whatsapp", "", "")
	requireInventoryStatus(t, r, http.StatusOK)
	got := decodeInventoryResponse[resp](t, r)
	if got.Configured || got.Phone != "" {
		t.Fatalf("initial = %+v", got)
	}
	r = e.f.json(http.MethodPut, "/api/settings/whatsapp", `{"phone":"0812-3456-7890"}`, "")
	requireInventoryStatus(t, r, http.StatusOK)
	got = decodeInventoryResponse[resp](t, r)
	if !got.Configured || got.Phone != "6281234567890" {
		t.Fatalf("saved = %+v", got)
	}
	r = e.f.json(http.MethodPut, "/api/settings/whatsapp", `{"phone":"021-12345"}`, "")
	requireInventoryStatus(t, r, http.StatusBadRequest)
	r = e.f.json(http.MethodPut, "/api/settings/whatsapp", `{"phone":""}`, "")
	requireInventoryStatus(t, r, http.StatusOK)
	got = decodeInventoryResponse[resp](t, r)
	if got.Configured || got.Phone != "" {
		t.Fatalf("cleared = %+v", got)
	}
}

// Immutability triggers pada report_item_keys, report_item_events, daily_reports, dan synergy_items.
func TestDailyReportImmutabilityTriggers(t *testing.T) {
	e := newReportEnv(t, "Dinan")
	order, item := e.synergyOrderFor(t, "Dinan", "immut", 1, 85000, i64(10000))
	clockAt(t, dayD, 10, 0, 0)
	e.pickup(t, item)
	e.pay(t, order)
	clockAt(t, dayD, 17, 0, 0)
	e.lock(t, dayD, http.StatusOK)

	forbidden := []string{
		"UPDATE report_item_keys SET source='own'",
		"DELETE FROM report_item_keys",
		"UPDATE report_item_events SET qty=99",
		"DELETE FROM report_item_events",
		"UPDATE daily_reports SET message_text='hacked'",
		"DELETE FROM daily_reports",
		"DELETE FROM synergy_items WHERE id=1",
	}
	for _, sqlStmt := range forbidden {
		if _, err := e.f.db.Exec(sqlStmt); err == nil {
			t.Fatalf("statement must fail due to immutability trigger: %s", sqlStmt)
		}
	}
}

// Guard statis: seluruh mutasi SQL pada orders/order_items/synergy_items/order_payments
// hanya boleh berada di berkas yang sudah diaudit dan dipasangi hook reportlog.
func TestMutationPathGuardForReportLog(t *testing.T) {
	allowed := map[string]bool{
		"orders/order_write.go":   true,
		"orders/synergy_items.go": true,
		"orders/payment.go":       true,
		"synergy/synergy.go":      true,
		"synergy/settlement.go":   true, // hanya settlement_status
		"reportlog/reportlog.go":  true, // hanya report_key
	}
	re := regexp.MustCompile(`(?i)\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(orders|order_items|synergy_items|order_payments)\b`)
	root := filepath.Join("..")
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		rel, _ := filepath.Rel(root, path)
		rel = filepath.ToSlash(rel)
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if re.Match(data) && !allowed[rel] {
			t.Errorf("unhooked SQL mutation to order/item/payment table in %s; audit and wire reportlog", rel)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// Dataset besar tanpa truncation: 240 barang across 8 toko.
func TestDailyReportLargeDatasetNoTruncation(t *testing.T) {
	names := []string{"Toko 1", "Toko 2", "Toko 3", "Toko 4", "Toko 5", "Toko 6", "Toko 7", "Toko 8"}
	e := newReportEnv(t, names...)
	clockAt(t, dayD, 10, 0, 0)
	share, ded := int64(85000), int64(10000)
	for sIdx, name := range names {
		var items []orders.SynergyInput
		for i := 0; i < 30; i++ {
			items = append(items, orders.SynergyInput{
				StoreID: e.stores[name].ID, ItemName: fmt.Sprintf("barang-%d-%02d", sIdx, i),
				Quantity: 1, SharePrice: &share, DeductionPerPcs: &ded,
			})
		}
		orderID := createMVPOrder(t, e.f, synergyOrder(e.customer, items...), nextKey("big")).ID
		detail := mvpOrderDetail(t, e.f, orderID)
		for _, it := range detail.SynergyItems {
			e.pickup(t, it.ID)
		}
		e.pay(t, orderID)
	}
	clockAt(t, dayD, 17, 0, 0)
	d := e.report(t, dayD)
	if len(d.Stores) != 8 || d.Totals.SynergyPcs != 240 || d.Totals.Obligation != 240*75000 {
		t.Fatalf("large dataset truncated: stores=%d pcs=%d obl=%d", len(d.Stores), d.Totals.SynergyPcs, d.Totals.Obligation)
	}
}

// Benchmark temporal query pada dataset realistis (240 barang, 8 toko).
func BenchmarkDailyReportCompute(b *testing.B) {
	orig := reportlog.Now
	b.Cleanup(func() { reportlog.Now = orig })
	db, err := database.Open(filepath.Join(b.TempDir(), "bench.db"))
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { db.Close() })
	if err := database.Migrate(db); err != nil {
		b.Fatal(err)
	}
	day := time.Date(2026, 12, 23, 10, 0, 0, 0, dailyreport.WIB).Unix()
	_, err = db.Exec(`INSERT INTO customers(id,name,phone) VALUES(1,'Bench','081200000000');
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at)
		VALUES(1,1,'Bench','081200000000','Mama','btc','keep','paid','cash',100000,9999999999,9999999999,1,9999999999,1);
		INSERT INTO order_payments(order_id,kind,amount,account_id,account_label,method,created_at) VALUES(1,'payment',100000,1,'Kas tunai','cash',1);`)
	if err != nil {
		b.Fatal(err)
	}
	for s := 1; s <= 8; s++ {
		if _, err := db.Exec("INSERT INTO partner_stores(id,name,created_at,updated_at) VALUES(?,?,1,1)", s, fmt.Sprintf("Toko %d", s)); err != nil {
			b.Fatal(err)
		}
		for i := 0; i < 30; i++ {
			res, err := db.Exec("INSERT INTO report_item_keys(source,created_at) VALUES('synergy',?)", day)
			if err != nil {
				b.Fatal(err)
			}
			key, _ := res.LastInsertId()
			itemID := s*100 + i
			if _, err := db.Exec(`INSERT INTO synergy_items(id,order_id,store_id,store_name,item_name,quantity,share_price,deduction_per_pcs,fulfillment_status,physical_status,picked_at,report_key,created_at,updated_at)
				VALUES(?,1,?,?,?,1,85000,10000,'picked_up','picked_up',?,?,1,1)`,
				itemID, s, fmt.Sprintf("Toko %d", s), fmt.Sprintf("item-%02d", i), day, key); err != nil {
				b.Fatal(err)
			}
			if _, err := db.Exec(`INSERT INTO report_item_events(item_key,order_id,source,item_id,store_id,store_name,item_name,qty,share_price,deduction_per_pcs,cause,effective_at)
				VALUES(?,1,'synergy',?,?,?,?,1,85000,10000,'eligible',?)`,
				key, itemID, s, fmt.Sprintf("Toko %d", s), fmt.Sprintf("item-%02d", i), day); err != nil {
				b.Fatal(err)
			}
		}
	}
	now := time.Date(2026, 12, 23, 17, 0, 0, 0, dailyreport.WIB).Unix()
	reportlog.Now = func() time.Time { return time.Unix(now, 0) }
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		d, err := dailyreport.Get(b.Context(), db, dayD, true)
		if err != nil || d.Totals.SynergyPcs != 240 {
			b.Fatalf("bench err=%v pcs=%d", err, d.Totals.SynergyPcs)
		}
	}
}

var _ = json.RawMessage{}
