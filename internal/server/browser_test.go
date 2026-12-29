package server

import (
	"fmt"
	"net/http/httptest"
	"os"
	"os/exec"
	"testing"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/dailyreport"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/reportlog"
	"time"
)

func TestOrderRetryBrowser(t *testing.T) {
	if os.Getenv("PLAYWRIGHT_MODULE") == "" {
		t.Skip("set PLAYWRIGHT_MODULE to run browser tests")
	}
	for _, engine := range []string{"chromium", "webkit"} {
		t.Run(engine, func(t *testing.T) {
			f := newInventoryFixture(t)
			admin := testAdmin(t, f.db, false)
			model := f.createModel()
			f.createMotif(model, `[{"size":"M","stock":3}]`)
			c := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
			server := httptest.NewServer(New(f.db, "../../frontend/dist", admin, notifications.NewEphemeral(f.db)))
			defer server.Close()
			cmd := exec.CommandContext(t.Context(), "node", "../../frontend/e2e/order-retry.mjs", engine, server.URL, fmt.Sprint(productIDFromPath(t, model)), fmt.Sprint(c.ID))
			cmd.Env = append(os.Environ(), "FIXTURE_PIN="+authFixturePIN)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("%v: %s", err, out)
			}
			f.count("SELECT COUNT(*) FROM orders", 1)
			f.count("SELECT COUNT(*) FROM orders WHERE revision=2 AND notes='Catatan uji'", 1)
			f.count("SELECT COUNT(*) FROM order_events WHERE kind='edit_info'", 1)
			f.count("SELECT COUNT(*) FROM stock_movements WHERE order_id IS NOT NULL", 1)
			assertMVPStock(t, f, model, 3, 1)
		})
	}
}

func TestDailyReportBrowser(t *testing.T) {
	if os.Getenv("PLAYWRIGHT_MODULE") == "" {
		t.Skip("set PLAYWRIGHT_MODULE to run browser tests")
	}
	origNow := reportlog.Now
	t.Cleanup(func() { reportlog.Now = origNow })
	for _, engine := range []string{"chromium", "webkit"} {
		t.Run(engine, func(t *testing.T) {
			e := newReportEnv(t, "Dinan", "Javaz")
			admin := testAdmin(t, e.f.db, false)
			// Fixture sintetis identik contoh kanonik: 1 stok sendiri + 11 pcs Dinan (795k) + 6 pcs Javaz (620k) = 18 pcs (1.415.000).
			clockAt(t, dayD, 10, 0, 0)
			e.ownOrder(t, 1, true)
			dinanItems := []struct {
				name string
				qty  int
				unit int64
			}{
				{"cp v jumbo", 1, 75000},
				{"cp v yukensi ruffle", 1, 65000},
				{"oneset 7/8", 1, 60000},
				{"gita set", 1, 85000},
				{"aisyah dress", 3, 85000},
				{"pendek v", 1, 55000},
				{"7/8 v", 1, 60000},
				{"erina", 1, 55000},
				{"deloria", 1, 85000},
			}
			var dinanInputs []orders.SynergyInput
			for _, it := range dinanItems {
				share, ded := it.unit+10000, int64(10000)
				dinanInputs = append(dinanInputs, orders.SynergyInput{
					StoreID: e.stores["Dinan"].ID, ItemName: it.name, Quantity: it.qty, SharePrice: &share, DeductionPerPcs: &ded,
				})
			}
			dinanOrder := createMVPOrder(t, e.f, synergyOrder(e.customer, dinanInputs...), nextKey("e2e-dinan")).ID
			for _, it := range mvpOrderDetail(t, e.f, dinanOrder).SynergyItems {
				e.pickup(t, it.ID)
			}
			e.pay(t, dinanOrder)

			javazItems := []struct {
				name string
				qty  int
				unit int64
			}{
				{"anvaya", 2, 80000},
				{"muhi", 2, 90000},
				{"jovi", 2, 140000},
			}
			var javazInputs []orders.SynergyInput
			for _, it := range javazItems {
				share, ded := it.unit+10000, int64(10000)
				javazInputs = append(javazInputs, orders.SynergyInput{
					StoreID: e.stores["Javaz"].ID, ItemName: it.name, Quantity: it.qty, SharePrice: &share, DeductionPerPcs: &ded,
				})
			}
			javazOrder := createMVPOrder(t, e.f, synergyOrder(e.customer, javazInputs...), nextKey("e2e-javaz")).ID
			for _, it := range mvpOrderDetail(t, e.f, javazOrder).SynergyItems {
				e.pickup(t, it.ID)
			}
			e.pay(t, javazOrder)

			// Seed Buku Kas sintetis tanggal 2026-12-23 (WIB): masuk 2.050.000, keluar 1.540.000, selisih 510.000.
			wib := func(hh int) int64 { return time.Date(2026, 12, 23, hh, 0, 0, 0, dailyreport.WIB).Unix() }
			if _, err := e.f.db.Exec(`DELETE FROM finance_entries;
				INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,source_key,is_historical,created_at) VALUES
				('in','customer_payment',500000,1,'Kas tunai','cash',?,'bayar tunai','order_payment',901,'e2e:901',0,?),
				('in','customer_payment',1200000,2,'BRI','transfer',?,'bayar bri','order_payment',902,'e2e:902',0,?),
				('in','customer_payment',350000,3,'Mandiri','transfer',?,'bayar mandiri','order_payment',903,'e2e:903',0,?),
				('out','settlement',795000,2,'BRI','transfer',?,'Setoran ke Dinan','settlement_payment',904,'e2e:904',0,?),
				('out','settlement',620000,2,'BRI','transfer',?,'Setoran ke Javaz','settlement_payment',905,'e2e:905',0,?),
				('out','salary',100000,1,'Kas tunai','cash',?,'gaji','manual',906,'e2e:906',0,?),
				('out','opp_plastic',25000,1,'Kas tunai','cash',?,'plastik opp','manual',907,'e2e:907',0,?)`,
				wib(10), wib(10), wib(11), wib(11), wib(12), wib(12),
				wib(13), wib(13), wib(14), wib(14), wib(15), wib(15), wib(16), wib(16)); err != nil {
				t.Fatal(err)
			}
			clockAt(t, dayD, 17, 30, 0)

			server := httptest.NewServer(New(e.f.db, "../../frontend/dist", admin, notifications.NewEphemeral(e.f.db)))
			defer server.Close()
			cmd := exec.CommandContext(t.Context(), "node", "../../frontend/e2e/daily-report.mjs", engine, server.URL, dayD)
			cmd.Env = append(os.Environ(), "FIXTURE_PIN="+authFixturePIN)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("%v: %s", err, out)
			}
			e.f.count("SELECT COUNT(*) FROM daily_reports WHERE report_date='2026-12-23'", 1)
			e.f.count("SELECT COUNT(*) FROM app_settings WHERE key='whatsapp_phone' AND value='6281234567890'", 1)
		})
	}
}
