export function digitsOnly10(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, 10);
}

export function normalizeIndianMobile(raw: string): string | null {
  let digits = raw.replace(/[\s\-()]/g, "");
  if (digits.startsWith("+91")) digits = digits.slice(3);
  else if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);

  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

export const INVALID_MOBILE_MSG =
  "Enter a valid 10-digit Indian mobile number (starting with 6–9)";
