package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/kianlabs/gostock/internal/backup"
	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/orders"
)

func sendMVP(t *testing.T, f inventoryFixture, method, path, key string, body any) *httptest.ResponseRecorder {
	t.Helper()
	return prepareMVP(t, f, method, path, key, body)()
}

// Siapkan JSON sebelum worker berjalan agar error dilaporkan oleh goroutine tes.
func prepareMVP(t *testing.T, f inventoryFixture, method, path, key string, body any) func() *httptest.ResponseRecorder {
	t.Helper()
	encoded, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	return func() *httptest.ResponseRecorder {
		return sendInventoryRequest(f.router, method, path, "application/json", key, bytes.NewReader(encoded))
	}
}

func createMVPCustomer(t *testing.T, f inventoryFixture, input customers.CustomerInput) customers.Customer {
	t.Helper()
	response := sendMVP(t, f, http.MethodPost, "/api/customers", "", input)
	requireInventoryStatus(t, response, http.StatusCreated)
	return decodeInventoryResponse[customers.Customer](t, response)
}

func TestMVPCustomerLifecycleAndPhoneDuplicates(t *testing.T) {
	f := newInventoryFixture(t)
	customer := createMVPCustomer(t, f, customers.CustomerInput{
		Name: "  Pelanggan  Uji ", Phone: "(0812) 3456-7890", Address: " Alamat uji ", Notes: " Catatan uji ",
	})
	want := customers.Customer{ID: customer.ID, CustomerInput: customers.CustomerInput{
		Name: "Pelanggan Uji", Phone: "6281234567890", Address: "Alamat uji", Notes: "Catatan uji",
	}}
	if customer.ID <= 0 || customer != want {
		t.Fatalf("created customer = %+v, want %+v", customer, want)
	}
	for _, phone := range []string{"+62 812 3456 7890", "0062-812-3456-7890", "81234567890"} {
		response := sendMVP(t, f, http.MethodPost, "/api/customers", "", customers.CustomerInput{Name: "Duplikat", Phone: phone})
		requireInventoryStatus(t, response, http.StatusConflict)
	}
	createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Lain", Phone: "+6281234567891"})
	f.count("SELECT COUNT(*) FROM customers", 2)

	path := fmt.Sprintf("/api/customers/%d", customer.ID)
	duplicateEdit := sendMVP(t, f, http.MethodPatch, path, "", customers.CustomerInput{Name: "Nama rusak", Phone: "081234567891"})
	requireInventoryStatus(t, duplicateEdit, http.StatusConflict)
	invalidEdit := sendMVP(t, f, http.MethodPatch, path, "", customers.CustomerInput{Name: "Pelanggan Uji", Phone: "+{0812}raw"})
	requireInventoryStatus(t, invalidEdit, http.StatusBadRequest)
	stored := decodeInventoryResponse[customers.Customer](t, f.json(http.MethodGet, path, "", ""))
	if stored != want {
		t.Fatalf("failed edit changed record: %+v", stored)
	}

	updated := customers.CustomerInput{Name: "Pelanggan Diperbarui", Phone: "081299887766", Notes: "Baru"}
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPatch, path, "", updated), http.StatusOK)
	for _, query := range []string{"diperbarui", "08129988", "%2B62-812-9988"} {
		response := f.json(http.MethodGet, "/api/customers?q="+query, "", "")
		requireInventoryStatus(t, response, http.StatusOK)
		page := decodeInventoryResponse[struct{ Customers []customers.Customer }](t, response)
		if len(page.Customers) != 1 || page.Customers[0].ID != customer.ID || page.Customers[0].Phone != "6281299887766" {
			t.Fatalf("search %q returned %+v", query, page.Customers)
		}
	}
	missing := f.json(http.MethodGet, "/api/customers/99999", "", "")
	requireInventoryStatus(t, missing, http.StatusNotFound)
	if !bytes.Contains(missing.Body.Bytes(), []byte("Pelanggan tidak ditemukan.")) {
		t.Fatalf("unexpected 404 message for customer: %s", missing.Body.String())
	}
	invalid := f.json(http.MethodGet, "/api/customers/abc", "", "")
	requireInventoryStatus(t, invalid, http.StatusBadRequest)
	if !bytes.Contains(invalid.Body.Bytes(), []byte("ID pelanggan tidak valid.")) {
		t.Fatalf("unexpected 400 message for customer: %s", invalid.Body.String())
	}
}

func TestCustomerStaleEditAndInternationalPhone(t *testing.T) {
	f := newInventoryFixture(t)
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Contoh", Phone: "+81 90 1234 5678"})
	path := fmt.Sprintf("/api/customers/%d", customer.ID)
	patch := func(notes string) *httptest.ResponseRecorder {
		return sendMVP(t, f, http.MethodPatch, path, "", map[string]any{
			"name": customer.Name, "notes": notes, "phone": customer.Phone, "expected": customer.CustomerInput,
		})
	}
	first := patch("Catatan baru")
	requireInventoryStatus(t, first, http.StatusOK)
	if got := decodeInventoryResponse[customers.Customer](t, first).Phone; got != customer.Phone {
		t.Fatalf("unchanged international number became %q", got)
	}
	requireInventoryStatus(t, patch("Catatan lama"), http.StatusConflict)
	stored := decodeInventoryResponse[customers.Customer](t, f.json(http.MethodGet, path, "", ""))
	if stored.Notes != "Catatan baru" {
		t.Fatalf("stale edit changed record: %+v", stored)
	}
}

func TestCustomerSearchReturnsLaterMatches(t *testing.T) {
	f := newInventoryFixture(t)
	var last customers.Customer
	for i := range 51 {
		last = createMVPCustomer(t, f, customers.CustomerInput{
			Name: "Reseller Uji", Phone: fmt.Sprintf("00628123%09d", i),
		})
	}
	type customerPage struct {
		Customers []customers.Customer
		Next      int
	}
	path := "/api/customers?q=reseller"
	firstResponse := f.json(http.MethodGet, path, "", "")
	requireInventoryStatus(t, firstResponse, http.StatusOK)
	first := decodeInventoryResponse[customerPage](t, firstResponse)
	if len(first.Customers) != 50 || first.Next != first.Customers[49].ID {
		t.Fatalf("first page has %d customers and cursor %d", len(first.Customers), first.Next)
	}
	secondResponse := f.json(http.MethodGet, fmt.Sprintf("%s&after=%d", path, first.Next), "", "")
	requireInventoryStatus(t, secondResponse, http.StatusOK)
	second := decodeInventoryResponse[customerPage](t, secondResponse)
	if len(second.Customers) != 1 || second.Customers[0] != last || second.Next != 0 {
		t.Fatalf("second page = %+v, want final customer %+v", second, last)
	}
	if last.Phone != "628123000000050" {
		t.Fatalf("international prefix normalized to %q", last.Phone)
	}
}

func TestCustomerListOrderSummary(t *testing.T) {
	f := newInventoryFixture(t)
	c := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	createMVPCustomer(t, f, customers.CustomerInput{Name: "Baru", Phone: "081234567891"})
	v := f.createMotif(f.createModel(), `[{"size":"M","stock":3}]`).Variants[0]
	for _, key := range []string{"first", "second"} {
		createMVPOrder(t, f, mvpOrderInput(c.ID, orders.OrderSelection{VariantID: v.ID, Quantity: 1}), key)
	}
	sendOrderAction(t, f, 1, "prepare", orders.OrderAction{Action: "prepare", ExpectedRevision: 1}, 200)
	sendOrderAction(t, f, 2, "cancel", orders.OrderAction{Action: "cancel", ExpectedRevision: 1}, 200)
	if _, err := f.db.Exec("UPDATE orders SET keep_until=1"); err != nil {
		t.Fatal(err)
	}
	check := func(active int) {
		t.Helper()
		page := decodeInventoryResponse[struct{ Customers []map[string]any }](t, f.json("GET", "/api/customers", "", ""))
		if len(page.Customers) != 2 {
			t.Fatal(len(page.Customers))
		}
		a, b := page.Customers[0], page.Customers[1]
		if a["order_count"] != float64(2) || a["active_count"] != float64(active) || a["last_order_id"] != float64(2) || a["overdue"] != (active > 0) || b["order_count"] != float64(0) || b["overdue"] != false {
			t.Fatal("unexpected customer summary")
		}
	}
	check(1)
	sendOrderAction(t, f, 1, "cancel2", orders.OrderAction{Action: "cancel", ExpectedRevision: 2}, 200)
	check(0)
}

func TestCustomerOptionalPhoneLifecycleOrdersSearchAndBackup(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "optional-phone.db")
	f := openInventoryFixture(t, dbPath)

	// Nama kosong tetap ditolak meski nomor kosong.
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/customers", "", customers.CustomerInput{Name: "   ", Phone: ""}), http.StatusBadRequest)
	// Nomor tidak valid saat diisi tetap ditolak.
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/customers", "", customers.CustomerInput{Name: "Salah WA", Phone: "0812"}), http.StatusBadRequest)

	// Beberapa pelanggan tanpa nomor diizinkan (tanpa nomor dummy).
	c1 := createMVPCustomer(t, f, customers.CustomerInput{Name: "Ibu Rina", Phone: "", Notes: "Beli langsung"})
	c2 := createMVPCustomer(t, f, customers.CustomerInput{Name: "Ibu Rina Cabang", Phone: "   "})
	c3 := createMVPCustomer(t, f, customers.CustomerInput{Name: "Ibu Sinta", Phone: "0812-3456-7890"})
	if c1.Phone != "" || c2.Phone != "" || c3.Phone != "6281234567890" {
		t.Fatalf("hasil create optional phone tidak sesuai: c1=%+v c2=%+v c3=%+v", c1, c2, c3)
	}
	// Duplikasi nomor terisi tetap ditolak 409.
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/customers", "", customers.CustomerInput{Name: "Duplikat", Phone: "+62 812 3456 7890"}), http.StatusConflict)

	// Edit pelanggan tanpa nomor (ubah catatan dengan expected guard) tetap sukses & nomor tetap kosong (bukan "+").
	patch1 := sendMVP(t, f, http.MethodPatch, fmt.Sprintf("/api/customers/%d", c1.ID), "", map[string]any{
		"name": c1.Name, "phone": "", "address": "Pasar Baru", "notes": "Updated", "expected": c1.CustomerInput,
	})
	requireInventoryStatus(t, patch1, http.StatusOK)
	c1After := decodeInventoryResponse[customers.Customer](t, patch1)
	if c1After.Phone != "" || c1After.Address != "Pasar Baru" {
		t.Fatalf("edit pelanggan tanpa nomor salah: %+v", c1After)
	}

	// Tambah nomor ke pelanggan tanpa nomor, lalu kosongkan lagi -> tetap valid.
	patchAdd := sendMVP(t, f, http.MethodPatch, fmt.Sprintf("/api/customers/%d", c2.ID), "", customers.CustomerInput{
		Name: c2.Name, Phone: "0813-7777-8888",
	})
	requireInventoryStatus(t, patchAdd, http.StatusOK)
	if got := decodeInventoryResponse[customers.Customer](t, patchAdd).Phone; got != "6281377778888" {
		t.Fatalf("tambah nomor gagal dinormalisasi: %q", got)
	}
	patchClear := sendMVP(t, f, http.MethodPatch, fmt.Sprintf("/api/customers/%d", c2.ID), "", customers.CustomerInput{
		Name: c2.Name, Phone: "",
	})
	requireInventoryStatus(t, patchClear, http.StatusOK)
	if got := decodeInventoryResponse[customers.Customer](t, patchClear).Phone; got != "" {
		t.Fatalf("hapus nomor gagal dikosongkan: %q", got)
	}

	// Pencarian: cari nama menemukan pelanggan tanpa nomor; cari digit nomor tidak salah mencocokkan pelanggan tanpa nomor.
	byName := decodeInventoryResponse[struct{ Customers []customers.Customer }](t, f.json(http.MethodGet, "/api/customers?q=rina", "", ""))
	if len(byName.Customers) != 2 {
		t.Fatalf("pencarian nama rina = %+v, mau 2", byName.Customers)
	}
	byPhone := decodeInventoryResponse[struct{ Customers []customers.Customer }](t, f.json(http.MethodGet, "/api/customers?q=0812", "", ""))
	if len(byPhone.Customers) != 1 || byPhone.Customers[0].ID != c3.ID {
		t.Fatalf("pencarian nomor 0812 = %+v, mau hanya c3", byPhone.Customers)
	}

	// Buat pesanan untuk pelanggan tanpa nomor -> berjalan normal dengan customer_phone == "".
	v := f.createMotif(f.createModel(), `[{"size":"M","stock":5}]`).Variants[0]
	ord := createMVPOrder(t, f, mvpOrderInput(c1.ID, orders.OrderSelection{VariantID: v.ID, Quantity: 1}), "ord-no-phone")
	detail := mvpOrderDetail(t, f, ord.ID)
	if detail.CustomerID != c1.ID || detail.CustomerName != "Ibu Rina" || detail.CustomerPhone != "" {
		t.Fatalf("detail pesanan pelanggan tanpa nomor salah: %+v", detail.Order)
	}

	// Verifikasi backup & schema 018 PASS.
	snapPath := filepath.Join(t.TempDir(), "optional-phone-backup.db")
	if err := backup.Create(t.Context(), dbPath, snapPath); err != nil {
		t.Fatalf("backup.Create gagal: %v", err)
	}
	if err := backup.Verify(t.Context(), snapPath); err != nil {
		t.Fatalf("backup.Verify gagal: %v", err)
	}
}

func TestCustomerCreateRetry(t *testing.T) {
	f := newInventoryFixture(t)
	create := func(key string) int {
		res := f.json("POST", "/api/customers", `{"name":"Uji"}`, key)
		requireInventoryStatus(t, res, 201)
		return decodeInventoryResponse[customers.Customer](t, res).ID
	}
	id := create("first")
	if create("first") != id {
		t.Fatal("retry membuat pelanggan baru")
	}
	requireInventoryStatus(t, f.json("POST", "/api/customers", `{"name":"Lain"}`, "first"), 409)
	if create("second") == id {
		t.Fatal("nama sama boleh dipakai pelanggan berbeda")
	}
	f.count("SELECT count(*) FROM customers", 2)
}
