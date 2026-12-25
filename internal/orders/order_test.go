package orders

import (
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestCreateAndEditDeliveryRules(t *testing.T) {
	base := OrderInput{CustomerID: 1, Owner: "Mama", PaymentMethod: "cash", PaymentStatus: "unpaid", Items: []OrderSelection{{VariantID: 1, Quantity: 1}}}
	for _, tc := range []struct {
		name, channel, address, notes string
		fee                           int
		createOK, editOK              bool
	}{
		{"pickup", "btc", "lama", "", 5000, true, true},
		{"negative pickup fee", "btc", "lama", "", -1, true, false},
		{"invalid channel", "other", "tujuan", "", 0, false, false},
		{"missing address", "courier", "   ", "", 0, false, false},
		{"unicode limit", "direct", "tujuan", strings.Repeat("é", 500), 1, true, true},
		{"too long", "direct", "tujuan", strings.Repeat("é", 501), 1, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := base
			input.Channel, input.Address, input.Notes, input.ShippingFee = tc.channel, tc.address, tc.notes, tc.fee
			if err := validateOrder(&input); (err == nil) != tc.createOK {
				t.Fatalf("create: %v", err)
			}
			original := Order{Channel: "courier", Address: "lama", ShippingFee: 100, Status: "prepared", FulfillmentAt: 1}
			edited := original
			_, err := edited.editInfo(OrderAction{Channel: tc.channel, Address: &tc.address, Notes: &tc.notes, ShippingFee: &tc.fee}, time.Now())
			if (err == nil) != tc.editOK {
				t.Fatalf("edit: %v", err)
			}
			if err != nil && !reflect.DeepEqual(edited, original) {
				t.Fatal("invalid edit changed order")
			}
			if tc.editOK && (edited.Address != input.Address || edited.ShippingFee != int64(input.ShippingFee) || edited.Notes != input.Notes || edited.FulfillmentAt != original.FulfillmentAt) {
				t.Fatal("inconsistent final values")
			}
			if tc.channel == "btc" && tc.createOK && (input.Address != "" || input.ShippingFee != 0) {
				t.Fatal("pickup retained delivery costs")
			}
		})
	}
}

func TestSyncPaymentStatusOnCancelledOrder(t *testing.T) {
	unpaidCancelled := Order{Status: "cancelled", Subtotal: 105000, AmountPaid: 0, AmountRefunded: 0}
	syncPaymentStatus(&unpaidCancelled)
	if unpaidCancelled.PaymentStatus != "unpaid" {
		t.Fatalf("cancelled unpaid order payment_status = %q, want unpaid", unpaidCancelled.PaymentStatus)
	}

	refundedCancelled := Order{Status: "cancelled", Subtotal: 105000, AmountPaid: 105000, AmountRefunded: 105000}
	syncPaymentStatus(&refundedCancelled)
	if refundedCancelled.PaymentStatus != "refunded" {
		t.Fatalf("cancelled refunded order payment_status = %q, want refunded", refundedCancelled.PaymentStatus)
	}

	activePaid := Order{Status: "keep", Subtotal: 105000, AmountPaid: 105000, AmountRefunded: 0}
	syncPaymentStatus(&activePaid)
	if activePaid.PaymentStatus != "paid" {
		t.Fatalf("active paid order payment_status = %q, want paid", activePaid.PaymentStatus)
	}
}
