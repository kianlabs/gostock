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
		want     string
	}{
		{"pelanggan terisi", "  Bu Sari  ", "Pesanan masuk atas nama Bu Sari"},
		{"pelanggan kosong", "   ", "Pesanan masuk atas nama Pelanggan"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			payload := buildPayload(Event{
				OrderID: 42, Type: OrderCreated, CustomerName: tt.customer,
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

func TestSynergyQuantitySeparateFromSameNamedStock(t *testing.T) {
	got := summarizeItems([]ItemDelta{{ModelName: "Blus", Quantity: 2}, {ModelName: "Blus", Quantity: 3, Synergy: true}})
	if got != "Blus 3 pcs (Sinergi), Blus · total 5 pcs" {
		t.Fatal(got)
	}
}
