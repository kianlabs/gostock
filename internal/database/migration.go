package database

import (
	"context"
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

//go:embed migrations/018_customer_optional_phone.sql
var customerOptionalPhoneSchema string

//go:embed migrations/019_refund_compensation.sql
var refundCompensationSchema string

//go:embed migrations/020_refund_split_reference.sql
var refundSplitReferenceSchema string

//go:embed migrations/021_report_closed_days.sql
var reportClosedDaysSchema string

//go:embed migrations/022_keep_follows_schedule.sql
var keepFollowsScheduleSchema string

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
	customerOptionalPhoneSchema,
	refundCompensationSchema,
	refundSplitReferenceSchema,
	reportClosedDaysSchema,
	keepFollowsScheduleSchema,
}

// Migrate jalan satu transaksi dan menolak database dari versi lebih baru.
// Mengikuti prosedur rebuild tabel SQLite: foreign_keys dimatikan sementara di
// luar transaksi pada koneksi yang sama, diperiksa dengan PRAGMA foreign_key_check
// sebelum commit, lalu dipulihkan kembali.
func Migrate(db *sql.DB) (retErr error) {
	ctx := context.Background()
	conn, err := db.Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire migration connection: %w", err)
	}
	defer conn.Close()

	var version int
	if err := conn.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return fmt.Errorf("failed to read schema version: %w", err)
	}
	if version < 0 || version > len(Migrations) {
		return fmt.Errorf("unsupported schema version: %d", version)
	}
	if version == len(Migrations) {
		return nil
	}

	var fkEnabled int
	if err := conn.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&fkEnabled); err != nil {
		return fmt.Errorf("failed to read foreign_keys pragma: %w", err)
	}
	if fkEnabled != 0 {
		if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = OFF"); err != nil {
			return fmt.Errorf("failed to disable foreign_keys for migration: %w", err)
		}
		defer func() {
			if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = ON"); err != nil && retErr == nil {
				retErr = fmt.Errorf("failed to restore foreign_keys after migration: %w", err)
			}
		}()
	}

	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("failed to begin migration: %w", err)
	}
	defer tx.Rollback()

	if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return fmt.Errorf("failed to read schema version: %w", err)
	}
	if version < 0 || version > len(Migrations) {
		return fmt.Errorf("unsupported schema version: %d", version)
	}
	for i := version; i < len(Migrations); i++ {
		if _, err := tx.ExecContext(ctx, Migrations[i]); err != nil {
			return fmt.Errorf("failed to apply migration %d: %w", i+1, err)
		}
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", i+1)); err != nil {
			return fmt.Errorf("failed to update schema version: %w", err)
		}
	}
	fkRows, err := tx.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return fmt.Errorf("failed to verify foreign keys after migration: %w", err)
	}
	hasFKError := fkRows.Next()
	fkRowErr := fkRows.Err()
	fkRows.Close()
	if fkRowErr != nil {
		return fmt.Errorf("failed to scan foreign_key_check: %w", fkRowErr)
	}
	if hasFKError {
		return fmt.Errorf("migration violated foreign key constraints")
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("failed to commit migration: %w", err)
	}
	return nil
}
