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
