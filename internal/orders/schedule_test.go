package orders

import (
	"testing"
	"time"
)

func TestMVPOrderDefaultKeepDeadlineUsesNextWarehouseReview(t *testing.T) {
	for _, test := range []struct {
		name string
		hour int
		day  int
	}{
		{name: "before review", hour: 14, day: 19},
		{name: "after review", hour: 15, day: 20},
	} {
		t.Run(test.name, func(t *testing.T) {
			now := time.Date(2026, time.December, 19, test.hour, 17, 0, 0, WIB)
			keep, delivery, err := orderSchedule(OrderInput{}, now)
			expected := time.Date(2026, time.December, test.day, 15, 0, 0, 0, WIB).Unix()
			if err != nil || keep != expected || delivery != expected {
				t.Fatalf("default schedule = %d/%d, %v, want both at %d", keep, delivery, err, expected)
			}
			if _, _, err := orderSchedule(OrderInput{KeepUntil: now.Add(24*time.Hour + time.Minute).Unix()}, now); err == nil {
				t.Fatal("deadline more than 24 hours was accepted")
			}
		})
	}
}

func TestOrderScheduleWIBBoundaries(t *testing.T) {
	now := time.Date(2026, 12, 31, 8, 0, 0, 0, time.UTC)
	for _, offset := range []time.Duration{-time.Second, 0, time.Second, 9 * time.Hour} {
		at := now.Add(offset)
		keep, _, err := orderSchedule(OrderInput{}, at)
		want := now
		if offset >= 0 {
			want = now.Add(24 * time.Hour)
		}
		if err != nil || keep != want.Unix() {
			t.Fatalf("review at %v: %d, %v", at, keep, err)
		}
		for _, delta := range []time.Duration{0, 24 * time.Hour, 24*time.Hour + time.Second} {
			_, _, err = orderSchedule(OrderInput{KeepUntil: at.Add(delta).Unix()}, at)
			if (err == nil) != (delta == 24*time.Hour) {
				t.Fatalf("duration %v accepted incorrectly: %v", delta, err)
			}
		}
	}
}

func TestOrderScheduleRejectsExpiredWIBDateWithControlledClock(t *testing.T) {
	afterMidnight := time.Date(2027, 1, 1, 0, 1, 0, 0, WIB)
	yesterday := afterMidnight.Add(-2 * time.Minute).Unix()
	if _, _, err := orderSchedule(OrderInput{FulfillmentAt: yesterday}, afterMidnight); err == nil {
		t.Fatal("accepted a schedule from the previous WIB day")
	}
	beforeMidnight := time.Date(2026, 12, 31, 23, 59, 0, 0, WIB)
	keep := beforeMidnight.Add(time.Hour)
	_, fulfillment, err := orderSchedule(OrderInput{KeepUntil: keep.Unix(), FulfillmentAt: beforeMidnight.Unix()}, beforeMidnight)
	if err != nil || fulfillment != beforeMidnight.Unix() {
		t.Fatalf("valid 23:59 WIB schedule rejected: %d %v", fulfillment, err)
	}
	if !fulfillmentExpired(yesterday, afterMidnight.Unix()) || fulfillmentExpired(beforeMidnight.Unix(), beforeMidnight.Unix()) {
		t.Fatal("WIB date expiry classification is wrong")
	}
}
