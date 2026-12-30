const ONES = [
  "",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];

const TENS = [
  "",
  "",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o ? `${TENS[t]}-${ONES[o]}` : TENS[t];
}

function threeDigits(n: number): string {
  const h = Math.floor(n / 100);
  const rem = n % 100;
  if (!h) return twoDigits(rem);
  if (!rem) return `${ONES[h]} hundred`;
  return `${ONES[h]} hundred ${twoDigits(rem)}`;
}

export function amountToWords(amountRupees: number): string {
  const num = Math.floor(Math.max(0, amountRupees));
  if (num === 0) return "Zero only";

  const parts: string[] = [];
  const crore = Math.floor(num / 10_000_000);
  const lakh = Math.floor((num % 10_000_000) / 100_000);
  const thousand = Math.floor((num % 100_000) / 1_000);
  const rest = num % 1_000;

  if (crore) parts.push(`${twoDigits(crore)} crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} thousand`);
  if (rest) parts.push(threeDigits(rest));

  const joined = parts.join(" ").trim();
  return `${joined.charAt(0).toUpperCase()}${joined.slice(1)} only`;
}

const MR_UNITS = [
  "",
  "एक",
  "दोन",
  "तीन",
  "चार",
  "पाच",
  "सहा",
  "सात",
  "आठ",
  "नऊ",
  "दहा",
  "अकरा",
  "बारा",
  "तेरा",
  "चौदा",
  "पंधरा",
  "सोळा",
  "सतरा",
  "अठरा",
  "एकोणीस",
  "वीस",
  "एकवीस",
  "बावीस",
  "तेवीस",
  "चोवीस",
  "पंचवीस",
  "सव्वीस",
  "सत्तावीस",
  "अठ्ठावीस",
  "एकोणतीस",
  "तीस",
  "एकतीस",
  "बत्तीस",
  "तेहतीस",
  "चौतीस",
  "पस्तीस",
  "छत्तीस",
  "सदतीस",
  "अडतीस",
  "एकोणचाळीस",
  "चाळीस",
  "एक्केचाळीस",
  "बेचाळीस",
  "त्रेचाळीस",
  "चव्वेचाळीस",
  "पंचेचाळीस",
  "सेहेचाळीस",
  "सत्तेचाळीस",
  "अठ्ठेचाळीस",
  "एकोणपन्नास",
  "पन्नास",
  "एक्कावन्न",
  "बावन्न",
  "त्रेपन्न",
  "चोपन्न",
  "पंचावन्न",
  "छप्पन्न",
  "सत्तावन्न",
  "अठ्ठावन्न",
  "एकोणसाठ",
  "साठ",
  "एकसष्ट",
  "बासष्ट",
  "त्रेसष्ट",
  "चौसष्ट",
  "पासष्ट",
  "सहासष्ट",
  "सदुसष्ट",
  "अडुसष्ट",
  "एकोणसत्तर",
  "सत्तर",
  "एक्काहत्तर",
  "बाहत्तर",
  "त्र्याहत्तर",
  "चौऱ्याहत्तर",
  "पंच्याहत्तर",
  "शहात्तर",
  "सत्याहत्तर",
  "अठ्ठ्याहत्तर",
  "एकोणऐंशी",
  "ऐंशी",
  "एक्क्याऐंशी",
  "ब्याऐंशी",
  "त्र्याऐंशी",
  "चौऱ्याऐंशी",
  "पंच्याऐंशी",
  "शहाऐंशी",
  "सत्त्याऐंशी",
  "अठ्ठ्याऐंशी",
  "एकोणनव्वद",
  "नव्वद",
  "एक्क्याण्णव",
  "ब्याण्णव",
  "त्र्याण्णव",
  "चौऱ्याण्णव",
  "पंच्याण्णव",
  "शहाण्णव",
  "सत्त्याण्णव",
  "अठ्ठ्याण्णव",
  "नव्व्याण्णव",
];

function threeDigitsMr(n: number): string {
  const h = Math.floor(n / 100);
  const rem = n % 100;
  const hundredWord = h === 1 ? "एकशे" : h > 1 ? `${MR_UNITS[h]}शे` : "";
  if (!h) return MR_UNITS[rem];
  if (!rem) return h === 1 ? "शंभर" : `${MR_UNITS[h]}शे`;
  return `${hundredWord} ${MR_UNITS[rem]}`;
}

export function amountToWordsMr(amountRupees: number): string {
  const num = Math.floor(Math.max(0, amountRupees));
  if (num === 0) return "शून्य रुपये मात्र";

  const parts: string[] = [];
  const crore = Math.floor(num / 10_000_000);
  const lakh = Math.floor((num % 10_000_000) / 100_000);
  const thousand = Math.floor((num % 100_000) / 1_000);
  const rest = num % 1_000;

  if (crore) parts.push(`${MR_UNITS[crore] ?? String(crore)} कोटी`);
  if (lakh) parts.push(`${MR_UNITS[lakh] ?? String(lakh)} लाख`);
  if (thousand) parts.push(`${MR_UNITS[thousand] ?? String(thousand)} हजार`);
  if (rest) parts.push(threeDigitsMr(rest));

  return `${parts.join(" ").trim()} रुपये मात्र`;
}
