package orders

import (
	"testing"
	"time"
)

func TestKeepCutoffDaily1500WIB(t *testing.T) {
	// Senin 21 Desember 2026.
	cases := []struct {
		name string
		now  time.Time
		want time.Time
	}{
		{"morning", time.Date(2026, 12, 21, 10, 0, 0, 0, WIB), time.Date(2026, 12, 21, 15, 0, 0, 0, WIB)},
		{"just before", time.Date(2026, 12, 21, 14, 59, 59, 0, WIB), time.Date(2026, 12, 21, 15, 0, 0, 0, WIB)},
		{"exactly cutoff", time.Date(2026, 12, 21, 15, 0, 0, 0, WIB), time.Date(2026, 12, 22, 15, 0, 0, 0, WIB)},
		{"evening", time.Date(2026, 12, 21, 23, 59, 59, 0, WIB), time.Date(2026, 12, 22, 15, 0, 0, 0, WIB)},
		{"after midnight", time.Date(2026, 12, 22, 0, 0, 0, 0, WIB), time.Date(2026, 12, 22, 15, 0, 0, 0, WIB)},
		{"year boundary", time.Date(2026, 12, 31, 15, 0, 0, 0, WIB), time.Date(2027, 1, 1, 15, 0, 0, 0, WIB)},
		// 08.00 UTC = 15.00 WIB tepat.
		{"utc input", time.Date(2026, 12, 21, 8, 0, 0, 0, time.UTC), time.Date(2026, 12, 22, 15, 0, 0, 0, WIB)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := keepCutoff(tc.now); got != tc.want.Unix() {
				t.Fatalf("cutoff = %s, want %s", time.Unix(got, 0).In(WIB), tc.want)
			}
			keep, _, err := orderSchedule(OrderInput{}, tc.now)
			if err != nil || keep != tc.want.Unix() {
				t.Fatalf("schedule keep = %d, %v", keep, err)
			}
		})
	}
}

func TestPendingDeadlineFromInitialCutoff(t *testing.T) {
	// Contoh owner: Senin 10.00 keep Senin 15.00, Pending Selasa 15.00.
	initial := keepCutoff(time.Date(2026, 12, 21, 10, 0, 0, 0, WIB))
	if want := time.Date(2026, 12, 22, 15, 0, 0, 0, WIB).Unix(); pendingDeadline(initial) != want {
		t.Fatalf("pending = %s, want Selasa 15.00", time.Unix(pendingDeadline(initial), 0).In(WIB))
	}
	// Senin 15.00 tepat keep Selasa 15.00, Pending Rabu 15.00.
	initial = keepCutoff(time.Date(2026, 12, 21, 15, 0, 0, 0, WIB))
	if want := time.Date(2026, 12, 23, 15, 0, 0, 0, WIB).Unix(); pendingDeadline(initial) != want {
		t.Fatalf("pending = %s, want Rabu 15.00", time.Unix(pendingDeadline(initial), 0).In(WIB))
	}
}

func TestOrderScheduleRejectsCustomKeepAndExpiredFulfillment(t *testing.T) {
	now := time.Date(2026, 12, 21, 10, 0, 0, 0, WIB)
	if _, _, err := orderSchedule(OrderInput{KeepUntil: now.Add(time.Hour).Unix()}, now); err == nil {
		t.Fatal("custom keep deadline accepted")
	}
	if _, _, err := orderSchedule(OrderInput{KeepUntil: keepCutoff(now)}, now); err != nil {
		t.Fatalf("exact automatic cutoff rejected: %v", err)
	}
	afterMidnight := time.Date(2027, 1, 1, 0, 1, 0, 0, WIB)
	yesterday := afterMidnight.Add(-2 * time.Minute).Unix()
	if _, _, err := orderSchedule(OrderInput{FulfillmentAt: yesterday}, afterMidnight); err == nil {
		t.Fatal("accepted a schedule from the previous WIB day")
	}
	beforeMidnight := time.Date(2026, 12, 31, 23, 59, 0, 0, WIB)
	_, fulfillment, err := orderSchedule(OrderInput{FulfillmentAt: beforeMidnight.Unix()}, beforeMidnight)
	if err != nil || fulfillment != beforeMidnight.Unix() {
		t.Fatalf("valid 23:59 WIB schedule rejected: %d %v", fulfillment, err)
	}
	if !fulfillmentExpired(yesterday, afterMidnight.Unix()) || fulfillmentExpired(beforeMidnight.Unix(), beforeMidnight.Unix()) {
		t.Fatal("WIB date expiry classification is wrong")
	}
	// Jadwal terpisah dari cutoff: jadwal jauh tidak mengubah batas Keep.
	keep, fulfillment, err := orderSchedule(OrderInput{FulfillmentAt: now.AddDate(0, 1, 0).Unix()}, now)
	if err != nil || keep != keepCutoff(now) || fulfillment != now.AddDate(0, 1, 0).Unix() {
		t.Fatalf("schedule conflated with keep: %d %d %v", keep, fulfillment, err)
	}
}

func TestOrderScheduleAfter1500WIBToday2359PreservesKeepCutoff(t *testing.T) {
	// REV07-SCH01: setelah 15.00 WIB, jadwal hari ini pukul 23:59 WIB tetap valid
	// sementara cutoff Keep tetap otomatis pukul 15.00 WIB hari berikutnya.
	after1500 := time.Date(2026, 12, 25, 15, 5, 0, 0, WIB)
	today1500 := time.Date(2026, 12, 25, 15, 0, 0, 0, WIB).Unix()
	today2359 := time.Date(2026, 12, 25, 23, 59, 0, 0, WIB).Unix()
	tomorrow1500 := time.Date(2026, 12, 26, 15, 0, 0, 0, WIB).Unix()

	if _, _, err := orderSchedule(OrderInput{FulfillmentAt: today1500}, after1500); err == nil {
		t.Fatal("today 15:00 WIB schedule after 15:05 WIB should be rejected")
	}
	keep, fulfillment, err := orderSchedule(OrderInput{FulfillmentAt: today2359}, after1500)
	if err != nil {
		t.Fatalf("today 23:59 WIB schedule after 15:05 WIB rejected: %v", err)
	}
	if keep != tomorrow1500 {
		t.Fatalf("keep_until = %s, want %s", time.Unix(keep, 0).In(WIB), time.Unix(tomorrow1500, 0).In(WIB))
	}
	if fulfillment != today2359 {
		t.Fatalf("fulfillment_at = %s, want %s", time.Unix(fulfillment, 0).In(WIB), time.Unix(today2359, 0).In(WIB))
	}
}
