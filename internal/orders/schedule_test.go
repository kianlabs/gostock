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
}

func TestKeepDeadlineFollowsSchedule(t *testing.T) {
	at := func(day, hour, minute int) time.Time { return time.Date(2026, 12, day, hour, minute, 0, 0, WIB) }
	cases := []struct {
		name          string
		now, schedule time.Time
		want          time.Time
	}{
		// Kasus owner: dicatat Minggu siang untuk Senin.
		{"sunday for monday", at(27, 13, 26), at(28, 23, 59), at(28, 15, 0)},
		{"sunday evening for monday", at(27, 20, 0), at(28, 23, 59), at(28, 15, 0)},
		{"three days ahead", at(27, 10, 0), at(30, 0, 0), at(30, 15, 0)},
		{"same day before cutoff", at(28, 10, 0), at(28, 23, 59), at(28, 15, 0)},
		{"same day after cutoff", at(28, 15, 5), at(28, 23, 59), at(29, 15, 0)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			keep, fulfillment, err := orderSchedule(OrderInput{FulfillmentAt: tc.schedule.Unix()}, tc.now)
			if err != nil || keep != tc.want.Unix() || fulfillment != tc.schedule.Unix() {
				t.Fatalf("keep = %s, fulfillment = %d, %v; want %s", time.Unix(keep, 0).In(WIB), fulfillment, err, tc.want)
			}
		})
	}
}

func TestRescheduleMovesKeepDeadline(t *testing.T) {
	at := func(day, hour int) int64 { return time.Date(2026, 12, day, hour, 0, 0, 0, WIB).Unix() }
	now := time.Date(2026, 12, 27, 10, 0, 0, 0, WIB)
	for _, tc := range []struct {
		name                       string
		pending                    int
		schedule                   int64
		wantInitial, wantKeepUntil int64
	}{
		{"later", 0, at(30, 23), at(30, 15), at(30, 15)},
		{"earlier", 0, at(27, 23), at(27, 15), at(27, 15)},
		{"pending already used", 1, at(30, 23), at(30, 15), at(31, 15)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			order := Order{Channel: "btc", Status: "keep", FulfillmentAt: at(28, 23), KeepInitialUntil: at(28, 15),
				KeepUntil: at(28+tc.pending, 15), KeepExtensionCount: tc.pending}
			if _, err := order.editInfo(OrderAction{FulfillmentAt: &tc.schedule}, now); err != nil {
				t.Fatal(err)
			}
			if order.KeepInitialUntil != tc.wantInitial || order.KeepUntil != tc.wantKeepUntil || order.KeepExtensionCount != tc.pending {
				t.Fatalf("batas = %d/%d pending %d, want %d/%d", order.KeepInitialUntil, order.KeepUntil, order.KeepExtensionCount, tc.wantInitial, tc.wantKeepUntil)
			}
			// Mengubah catatan saja tidak menggeser batas.
			before, note := order.KeepUntil, "titip"
			if _, err := order.editInfo(OrderAction{Notes: &note}, now.AddDate(0, 0, 5)); err != nil || order.KeepUntil != before {
				t.Fatalf("catatan mengubah batas: %d, %v", order.KeepUntil, err)
			}
		})
	}
}

func TestOrderScheduleAfter1500WIBToday2359PreservesKeepCutoff(t *testing.T) {
	// Setelah 15.00 WIB, jadwal hari ini pukul 23:59 WIB tetap valid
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

func TestPendingShiftsScheduleIndependentlyOfCutoff(t *testing.T) {
	at := func(day, hour, minute int) time.Time {
		return time.Date(2026, 12, day, hour, minute, 0, 0, WIB)
	}
	for _, tc := range []struct {
		name                              string
		now, scheduled, shifted, deadline time.Time
	}{
		{"before cutoff", at(29, 14, 59), at(29, 23, 59), at(30, 23, 59), at(30, 15, 0)},
		{"at cutoff", at(29, 15, 0), at(29, 18, 30), at(30, 18, 30), at(31, 15, 0)},
		{"after cutoff", at(29, 16, 0), at(29, 23, 59), at(30, 23, 59), at(31, 15, 0)},
		{"week", at(26, 9, 0), at(27, 8, 15), at(28, 8, 15), at(28, 15, 0)},
		{"year", at(31, 10, 0), at(31, 21, 5), at(32, 21, 5), at(32, 15, 0)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			initial := keepDeadline(tc.scheduled.Unix(), tc.now)
			o := Order{Channel: "btc", FulfillmentAt: tc.scheduled.Unix(), KeepUntil: initial, KeepInitialUntil: initial}
			if _, err := o.extendKeep(tc.now); err != nil {
				t.Fatal(err)
			}
			if o.FulfillmentAt != tc.shifted.Unix() || o.KeepUntil != tc.deadline.Unix() || o.KeepInitialUntil != initial {
				t.Fatalf("schedule %s, deadline %s", time.Unix(o.FulfillmentAt, 0).In(WIB), time.Unix(o.KeepUntil, 0).In(WIB))
			}
		})
	}
	o := Order{KeepInitialUntil: at(29, 15, 0).Unix(), KeepUntil: at(29, 15, 0).Unix()}
	if _, err := o.extendKeep(at(29, 10, 0)); err != nil || o.FulfillmentAt != 0 || o.KeepUntil != at(30, 15, 0).Unix() {
		t.Fatalf("unscheduled: %+v, %v", o, err)
	}
}

func TestPendingScheduleCorrectionDoesNotExtendAgain(t *testing.T) {
	at := func(day, hour int) int64 { return time.Date(2026, 12, day, hour, 0, 0, 0, WIB).Unix() }
	for _, tc := range []struct {
		name                    string
		originalDay, initialDay int
	}{
		{"align old schedule", 29, 29},
		{"align old schedule after cutoff", 29, 30},
		{"correct hour", 30, 29},
	} {
		t.Run(tc.name, func(t *testing.T) {
			initial, pending := at(tc.initialDay, 15), at(tc.initialDay+1, 15)
			o := Order{Channel: "btc", FulfillmentAt: at(tc.originalDay, 23),
				KeepInitialUntil: initial, KeepUntil: pending, KeepExtensionCount: 1}
			next := at(30, 17)
			if _, err := o.editInfo(OrderAction{FulfillmentAt: &next}, time.Unix(at(30, 16), 0)); err != nil {
				t.Fatal(err)
			}
			if o.FulfillmentAt != next || o.KeepUntil != pending || o.KeepInitialUntil != initial {
				t.Fatalf("correction changed cutoff: %+v", o)
			}
		})
	}
}
