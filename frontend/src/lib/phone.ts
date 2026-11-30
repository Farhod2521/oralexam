// Telefon raqam: backend +998901234567 ko'rinishida saqlaydi.

/** +998901234567 -> "+998 90 123 45 67" (boshqa raqamlar o'zgarishsiz). */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  if (phone.startsWith("+998") && phone.length === 13) {
    const d = phone.slice(4);
    return `+998 ${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 7)} ${d.slice(7)}`;
  }
  return phone;
}

/** Kiritilgan matndan O'zbekiston raqamining 9 ta milliy raqamini ajratadi (+998 bo'lsa olib tashlanadi). */
export function uzLocalDigits(input: string): string {
  let d = input.replace(/\D/g, "");
  if (d.length > 9 && d.startsWith("998")) d = d.slice(3);
  return d.slice(0, 9);
}

/** "901234567" -> "90 123 45 67" (yozish jarayonida qisman ham). */
export function maskUzLocal(digits: string): string {
  const parts = [digits.slice(0, 2), digits.slice(2, 5), digits.slice(5, 7), digits.slice(7, 9)];
  return parts.filter(Boolean).join(" ");
}
