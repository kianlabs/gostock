package server

import (
	"fmt"
	"net/http/httptest"
	"os"
	"os/exec"
	"testing"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/notifications"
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
