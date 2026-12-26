package database

import (
	"database/sql"
	_ "embed"
	"fmt"
)

//go:embed migrations/001_initial.sql
var initialSchema string

//go:embed migrations/002_inventory.sql
var inventorySchema string

//go:embed migrations/003_customers.sql
var customersSchema string

//go:embed migrations/004_orders.sql
var ordersSchema string

//go:embed migrations/005_auth.sql
var authSchema string

//go:embed migrations/006_order_revision.sql
var orderRevisionSchema string

//go:embed migrations/007_motif_sequence.sql
var motifSequenceSchema string

//go:embed migrations/008_notifications.sql
var notificationsSchema string

//go:embed migrations/009_prepared_per_item.sql
var preparedPerItemSchema string

//go:embed migrations/010_keep_pending.sql
var keepPendingSchema string

//go:embed migrations/011_payment_foundation.sql
var paymentFoundationSchema string

//go:embed migrations/012_synergy_finance.sql
var synergyFinanceSchema string

//go:embed migrations/013_remediation_d03_d04.sql
var remediationD03D04Schema string

//go:embed migrations/014_operation_finality.sql
var operationFinalitySchema string

//go:embed migrations/015_refund_only_closure.sql
var refundOnlyClosureSchema string

//go:embed migrations/016_daily_report.sql
var dailyReportSchema string

//go:embed migrations/017_finance_manual_cash_in.sql
var financeManualCashInSchema string

var Migrations = [...]string{
	initialSchema,
	inventorySchema,
	customersSchema,
	ordersSchema,
	authSchema,
	orderRevisionSchema,
	motifSequenceSchema,
	notificationsSchema,
	preparedPerItemSchema,
	keepPendingSchema,
	paymentFoundationSchema,
	synergyFinanceSchema,
	remediationD03D04Schema,
	operationFinalitySchema,
	refundOnlyClosureSchema,
	dailyReportSchema,
	financeManualCashInSchema,
}

// Migrate jalan satu transaksi dan menolak database dari versi lebih baru.
func Migrate(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return fmt.Errorf("failed to begin migration: %w", err)
	}
	defer tx.Rollback()

	var version int
	err = tx.QueryRow("PRAGMA user_version").Scan(&version)
	if err != nil {
		return fmt.Errorf("failed to read schema version: %w", err)
	}

	if version < 0 || version > len(Migrations) {
		return fmt.Errorf("unsupported schema version: %d", version)
	}
	for i := version; i < len(Migrations); i++ {
		if _, err := tx.Exec(Migrations[i]); err != nil {
			return fmt.Errorf("failed to apply migration %d: %w", i+1, err)
		}
		if _, err := tx.Exec(fmt.Sprintf("PRAGMA user_version = %d", i+1)); err != nil {
			return fmt.Errorf("failed to update schema version: %w", err)
		}
	}

	err = tx.Commit()
	if err != nil {
		return fmt.Errorf("failed to commit migration: %w", err)
	}
	return nil
}
