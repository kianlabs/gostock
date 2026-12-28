package dailyreport

import (
	"fmt"
	"strings"
	"time"
)

var dayNames = [...]string{"MINGGU", "SENIN", "SELASA", "RABU", "KAMIS", "JUMAT", "SABTU"}
var monthNames = [...]string{"", "JANUARI", "FEBRUARI", "MARET", "APRIL", "MEI", "JUNI", "JULI",
	"AGUSTUS", "SEPTEMBER", "OKTOBER", "NOVEMBER", "DESEMBER"}

const separator = "━━━━━━━━━━━━━━"

// Heading: "RABU, 23 DESEMBER 2026".
func Heading(day time.Time) string {
	return fmt.Sprintf("%s, %d %s %d", dayNames[day.Weekday()], day.Day(), monthNames[day.Month()], day.Year())
}

// FormatRupiah: 1415000 -> "1.415.000" (nominal utuh, tanpa pembulatan).
func FormatRupiah(v int64) string {
	neg := v < 0
	if neg {
		v = -v
	}
	s := fmt.Sprint(v)
	var b strings.Builder
	for i, r := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			b.WriteByte('.')
		}
		b.WriteRune(r)
	}
	if neg {
		return "-" + b.String()
	}
	return b.String()
}

// FormatThousands: format ribuan pemilik. 75000 -> "75", 255000 -> "255".
// Bukan kelipatan Rp1.000 tetap eksak: 75500 -> "75,5", 75125 -> "75,125".
func FormatThousands(v int64) string {
	neg := v < 0
	if neg {
		v = -v
	}
	whole, rem := v/1000, v%1000
	s := fmt.Sprint(whole)
	if rem != 0 {
		s += "," + strings.TrimRight(fmt.Sprintf("%03d", rem), "0")
	}
	if neg {
		return "-" + s
	}
	return s
}

func formatLine(l Line, correction bool) string {
	if l.Incomplete {
		if correction {
			return fmt.Sprintf("%s %+dx (nominal belum lengkap)", l.Name, l.Qty)
		}
		if l.Qty != 1 {
			return fmt.Sprintf("%s %dx (nominal belum lengkap)", l.Name, l.Qty)
		}
		return l.Name + " (nominal belum lengkap)"
	}
	if !correction && l.Qty == 1 {
		return fmt.Sprintf("%s %s", l.Name, FormatThousands(*l.Unit))
	}
	if correction && l.Qty > 0 {
		return fmt.Sprintf("%s +%dx%s=+%s", l.Name, l.Qty, FormatThousands(*l.Unit), FormatThousands(*l.Subtotal))
	}
	return fmt.Sprintf("%s %dx%s=%s", l.Name, l.Qty, FormatThousands(*l.Unit), FormatThousands(*l.Subtotal))
}

func writeStoreTotal(b *strings.Builder, g StoreGroup) {
	b.WriteString("*TOTAL*\n")
	fmt.Fprintf(b, "%d pcs", g.Pcs)
	switch {
	case g.Incomplete > 0 && g.Total != 0:
		fmt.Fprintf(b, " %s + nominal belum lengkap\n", FormatThousands(g.Total))
	case g.Incomplete > 0:
		b.WriteString(" nominal belum lengkap\n")
	default:
		fmt.Fprintf(b, " %s\n", FormatThousands(g.Total))
	}
}

// BuildMessage membuat teks WhatsApp kanonik. Pratinjau, Salin, dan Kirim
// memakai string yang sama persis dari fungsi ini.
func BuildMessage(d Draft) string {
	var b strings.Builder
	fmt.Fprintf(&b, "*%s*\n", d.Heading)
	for _, date := range d.MergedDates {
		if day, err := parseDate(date); err == nil {
			fmt.Fprintf(&b, "Termasuk hari libur %s\n", Heading(day))
		}
	}
	b.WriteString("\n")
	b.WriteString("*STOK SENDIRI*\n")
	fmt.Fprintf(&b, "%d pcs\n", d.OwnNewPcs)
	if len(d.Stores) == 0 && d.OwnNewPcs == 0 && len(d.Corrections) == 0 && d.OwnCorrPcs == 0 {
		b.WriteString("\nTidak ada barang pada periode ini.\n")
	}
	for _, g := range d.Stores {
		fmt.Fprintf(&b, "\n*%s*\n", strings.ToUpper(g.Name))
		for _, l := range g.Lines {
			b.WriteString(formatLine(l, false) + "\n")
		}
		writeStoreTotal(&b, g)
	}
	if len(d.Corrections) > 0 || d.OwnCorrPcs != 0 {
		b.WriteString("\n*KOREKSI*\n")
		if d.OwnCorrPcs != 0 {
			fmt.Fprintf(&b, "Stok sendiri: %+d pcs\n", d.OwnCorrPcs)
		}
		for _, g := range d.Corrections {
			fmt.Fprintf(&b, "\n*%s*\n", strings.ToUpper(g.Name))
			for _, l := range g.Lines {
				b.WriteString(formatLine(l, true) + "\n")
			}
			writeStoreTotal(&b, g)
		}
	}
	b.WriteString("\n" + separator + "\n*TOTAL REKAP*\n")
	fmt.Fprintf(&b, "Stok sendiri: %d pcs\n", d.Totals.OwnPcs)
	fmt.Fprintf(&b, "Sinergi: %d pcs\n", d.Totals.SynergyPcs)
	fmt.Fprintf(&b, "Total barang: %d pcs\n", d.Totals.TotalPcs)
	fmt.Fprintf(&b, "Kewajiban setoran: %s", FormatRupiah(d.Totals.Obligation))
	if d.Totals.Incomplete > 0 {
		fmt.Fprintf(&b, " (belum lengkap: %d baris)", d.Totals.Incomplete)
	}
	b.WriteString("\n\n" + separator + "\n")
	if d.IncludeCash && d.Cash != nil {
		writeCash(&b, d.Cash)
		b.WriteString("\n" + separator + "\n")
	}
	b.WriteString("Rekap oleh gostock.")
	return b.String()
}

func writeCash(b *strings.Builder, c *Cash) {
	b.WriteString("*REKAP KAS HARIAN*\n\n*UANG MASUK*\n")
	for _, l := range c.In {
		fmt.Fprintf(b, "%s: %s\n", l.Label, FormatRupiah(l.Amount))
	}
	fmt.Fprintf(b, "*Total: %s*\n", FormatRupiah(c.TotalIn))
	b.WriteString("\n*UANG KELUAR*\n")
	for _, l := range c.Out {
		fmt.Fprintf(b, "%s: %s\n", l.Label, FormatRupiah(l.Amount))
	}
	fmt.Fprintf(b, "*Total: %s*\n", FormatRupiah(c.TotalOut))
	b.WriteString("\n*SELISIH KAS*\n")
	fmt.Fprintf(b, "%s\n", FormatRupiah(c.Difference))
}
