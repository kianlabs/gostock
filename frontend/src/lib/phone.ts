// Mirrors the backend normalizePhone contract exactly: Indonesian numbers
// normalize to 62… with at least 10 digits; other international numbers
// are accepted from 8 digits. The frontend must not invent a stricter
// business restriction than the server.
export function normalizePhoneInput(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!/^[+0-9][0-9 .()-]*$/.test(trimmed)) return undefined;
  let digits = trimmed.replace(/[^0-9]/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  else if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  else if (digits.startsWith("8") && !trimmed.startsWith("+")) digits = `62${digits}`;
  if (digits.length < 8 || digits.length > 15 || digits.startsWith("0")) return undefined;
  if (digits.startsWith("62") && (digits.length < 10 || digits[2] === "0")) return undefined;
  return digits;
}
