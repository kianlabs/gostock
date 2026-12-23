package notifications

import "testing"

func TestEventTypeIsValid(t *testing.T) {
	tests := []struct {
		event EventType
		want  bool
	}{
		{OrderCreated, true},
		{OrderItemsAdded, true},
		{OrderItemsReduced, true},
		{OrderCancelled, true},
		{PaymentReceived, true},
		{EventType("unknown"), false},
		{EventType(""), false},
	}
	for _, tt := range tests {
		got := tt.event.IsValid()

		if got != tt.want {
			t.Errorf("Event %q, hasil %t, seharusnya %t",
				tt.event, got, tt.want)
		}
	}
}

func TestBuildPayloadOrderCreatedSatuKalimat(t *testing.T) {
	tests := []struct {
		name     string
		customer string
		paid     bool
		want     string
	}{
		{"pelanggan terisi", "  Bu Sari  ", false, "Pesanan masuk atas nama Bu Sari"},
		{"pelanggan kosong", "   ", false, "Pesanan masuk atas nama Pelanggan"},
		{"sudah lunas tetap satu kalimat", "Bu Sari", true, "Pesanan masuk atas nama Bu Sari"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			payload := buildPayload(Event{
				OrderID: 42, Type: OrderCreated, CustomerName: tt.customer,
				Paid:  tt.paid,
				Items: []ItemDelta{{ModelName: "Virra", Quantity: 5}},
			})
			if payload.Title != tt.want {
				t.Errorf("judul = %q, seharusnya %q", payload.Title, tt.want)
			}
			if payload.Body != "" {
				t.Errorf("isi = %q, seharusnya kosong tanpa kalimat tambahan", payload.Body)
			}
		})
	}
}
