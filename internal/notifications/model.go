package notifications

import (
	"fmt"
	"sort"
	"strings"
)

// ItemDelta adalah perubahan barang yang benar-benar terjadi pada satu
// peristiwa. ModelName boleh kosong bila VariantID diisi; nama model lalu
// dibaca dari katalog di dalam transaksi yang sama.
type ItemDelta struct {
	Synergy   bool
	VariantID int
	ModelName string
	Quantity  int
}

type Event struct {
	OrderID      int64
	Type         EventType
	CustomerName string
	// Items adalah delta aktual untuk order_created/order_items_added/
	// order_items_reduced. Kosong berarti ringkasan dibaca dari stok sendiri dan Sinergi
	// saat peristiwa dicatat (pembatalan dan pembayaran).
	Items []ItemDelta
	// SourceDeviceID adalah X-Device-ID perangkat yang melakukan mutasi.
	// Nilai tidak valid dinormalisasi menjadi kosong dan tidak mengecualikan
	// perangkat mana pun.
	SourceDeviceID string
	// TotalAmount adalah total tagihan (subtotal + ongkir) untuk peristiwa
	// pembayaran/pembatalan. Nol berarti dibaca dari baris pesanan.
	TotalAmount int64
}

type EventType string

const (
	OrderCreated      EventType = "order_created"
	OrderItemsAdded   EventType = "order_items_added"
	OrderItemsReduced EventType = "order_items_reduced"
	OrderCancelled    EventType = "order_cancelled"
	PaymentReceived   EventType = "payment_received"
)

func (e EventType) IsValid() bool {
	switch e {
	case OrderCreated, OrderItemsAdded, OrderItemsReduced, OrderCancelled, PaymentReceived:
		return true
	default:
		return false
	}
}

// pushEnabled membedakan peristiwa yang masih dikirim dari jenis historis.
// Jenis lama tetap valid agar snapshot/database existing tetap kompatibel.
func (e EventType) pushEnabled() bool {
	switch e {
	case OrderCreated, OrderCancelled, PaymentReceived:
		return true
	default:
		return false
	}
}

// Payload adalah snapshot JSON yang dikirim ke service worker. Isinya dibekukan
// saat peristiwa dicatat agar perubahan pesanan berikutnya tidak mengubah
// notifikasi lama. Telepon dan alamat pelanggan tidak pernah dimasukkan.
type Payload struct {
	Title     string `json:"title"`
	Body      string `json:"body"`
	OrderID   int64  `json:"order_id"`
	EventType string `json:"event_type"`
	URL       string `json:"url"`
}

func buildPayload(event Event) Payload {
	customer := truncateRunes(strings.TrimSpace(event.CustomerName), 40)
	if customer == "" {
		customer = "Pelanggan"
	}
	summary := summarizeItems(event.Items)
	payload := Payload{
		OrderID:   event.OrderID,
		EventType: string(event.Type),
		URL:       fmt.Sprintf("/#/pesanan/%d", event.OrderID),
	}
	switch event.Type {
	case OrderCreated:
		// Keputusan pemilik: pesanan masuk hanya satu kalimat ini, tanpa
		// nama barang, total pcs, atau keterangan lunas.
		payload.Title = "Pesanan masuk atas nama " + customer
		payload.Body = ""
	case OrderItemsAdded:
		payload.Title = "Barang ditambahkan"
		payload.Body = customer + ": +" + summary
	case OrderItemsReduced:
		payload.Title = "Barang dikurangi"
		payload.Body = customer + ": -" + summary
	case OrderCancelled:
		payload.Title = "Pesanan dibatalkan"
		payload.Body = customer + ": " + summary
	case PaymentReceived:
		payload.Title = "Pembayaran diterima"
		payload.Body = customer + ": lunas"
		if event.TotalAmount > 0 {
			payload.Body += " " + formatRupiah(event.TotalAmount)
		}
		payload.Body += " · " + summary
	}
	payload.Body = truncateRunes(payload.Body, 180)
	return payload
}

// summarizeItems menggabungkan pcs per nama model. Satu model disebut dengan
// jumlahnya; banyak model disebut namanya (maksimal dua) plus total pcs.
func summarizeItems(items []ItemDelta) string {
	type model struct {
		name    string
		synergy bool
	}
	perModel := map[model]int{}
	total := 0
	for _, item := range items {
		if item.Quantity <= 0 {
			continue
		}
		name := truncateRunes(strings.TrimSpace(item.ModelName), 40)
		if name == "" {
			name = "Barang"
		}
		perModel[model{name, item.Synergy}] += item.Quantity
		total += item.Quantity
	}
	if total == 0 {
		return "barang pesanan"
	}
	names := make([]model, 0, len(perModel))
	for name := range perModel {
		names = append(names, name)
	}
	// Dahulukan Sinergi agar jumlahnya tetap terlihat saat nama dibatasi dua.
	sort.Slice(names, func(i, j int) bool {
		if names[i].synergy != names[j].synergy {
			return names[i].synergy
		}
		if perModel[names[i]] != perModel[names[j]] {
			return perModel[names[i]] > perModel[names[j]]
		}
		return names[i].name < names[j].name
	})
	if len(names) == 1 {
		return fmt.Sprintf("%s %d pcs", names[0].name, total)
	}
	shown := names
	suffix := ""
	if len(names) > 2 {
		shown = names[:2]
		suffix = fmt.Sprintf(" dan %d model lain", len(names)-2)
	}
	labels := make([]string, 0, len(shown))
	for _, item := range shown {
		label := item.name
		if item.synergy {
			label = fmt.Sprintf("%s %d pcs (Sinergi)", item.name, perModel[item])
		}
		labels = append(labels, label)
	}
	return fmt.Sprintf("%s%s · total %d pcs", strings.Join(labels, ", "), suffix, total)
}

func formatRupiah(amount int64) string {
	digits := fmt.Sprintf("%d", amount)
	var grouped []byte
	for i, digit := range []byte(digits) {
		if i > 0 && (len(digits)-i)%3 == 0 {
			grouped = append(grouped, '.')
		}
		grouped = append(grouped, digit)
	}
	return "Rp" + string(grouped)
}

func truncateRunes(value string, max int) string {
	runes := []rune(value)
	if len(runes) <= max {
		return value
	}
	return strings.TrimSpace(string(runes[:max])) + "…"
}
