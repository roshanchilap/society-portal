export interface LetterheadSettings {
  nameEn: string;
  nameMr: string;
  regNoEn: string;
  regNoMr: string;
  addressEn: string;
  addressMr: string;
  email: string;
  phone: string;
  refPrefix: string;
  logoKey: string | null;
  watermarkKey: string | null;
  watermarkOpacity: number; // 5..100 percent
  sealKey: string | null;
  signatures: {
    chairman?: string | null;
    secretary?: string | null;
    treasurer?: string | null;
  };
}

export const DOCUMENT_TYPES = [
  "no_dues",
  "noc_loan",
  "noc_sale",
  "noc_rent",
  "residence_proof",
  "share_certificate_copy",
  "parking_allotment",
  "maintenance_statement",
  "general",
  "other",
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export function isValidDocType(value: string): value is DocumentType {
  return (DOCUMENT_TYPES as readonly string[]).includes(value);
}

export function sanitizeRefPrefix(raw: string | undefined | null, fallbackName?: string): string {
  const cleaned = (raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .slice(0, 12);
  if (cleaned.length >= 2) return cleaned;
  const initials = (fallbackName || "CHS")
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Za-z0-9]/g, "")[0] || "")
    .join("")
    .toUpperCase()
    .slice(0, 6);
  return initials.length >= 2 ? initials : "CHS";
}

export function parseLetterheadSettings(
  settingsJson: string | null | undefined,
  fallback?: {
    name?: string;
    registrationNo?: string | null;
    address?: string;
    city?: string;
  },
): LetterheadSettings {
  let raw: Partial<LetterheadSettings> = {};
  try {
    const parsed = JSON.parse(settingsJson || "{}") as { letterhead?: Partial<LetterheadSettings> };
    if (parsed.letterhead && typeof parsed.letterhead === "object") {
      raw = parsed.letterhead;
    }
  } catch {
    raw = {};
  }
  const fallbackAddr = [fallback?.address, fallback?.city].filter(Boolean).join(", ");
  const sigs = raw.signatures && typeof raw.signatures === "object" ? raw.signatures : {};
  return {
    nameEn: (raw.nameEn || fallback?.name || "").trim(),
    nameMr: (raw.nameMr || "").trim(),
    regNoEn: (raw.regNoEn || fallback?.registrationNo || "").trim(),
    regNoMr: (raw.regNoMr || "").trim(),
    addressEn: (raw.addressEn || fallbackAddr || "").trim(),
    addressMr: (raw.addressMr || "").trim(),
    email: (raw.email || "").trim(),
    phone: (raw.phone || "").trim(),
    refPrefix: sanitizeRefPrefix(raw.refPrefix, raw.nameEn || fallback?.name),
    logoKey: raw.logoKey || null,
    watermarkKey: raw.watermarkKey || null,
    watermarkOpacity:
      typeof raw.watermarkOpacity === "number" && Number.isFinite(raw.watermarkOpacity)
        ? Math.min(100, Math.max(5, Math.round(raw.watermarkOpacity)))
        : 22,
    sealKey: raw.sealKey || null,
    signatures: {
      chairman: sigs.chairman || null,
      secretary: sigs.secretary || null,
      treasurer: sigs.treasurer || null,
    },
  };
}

/** Strips sensitive seal & signature keys before returning settings/snapshots to non-committee users. */
export function stripSensitiveLetterhead(lh: LetterheadSettings): Omit<LetterheadSettings, "sealKey" | "signatures"> {
  const { sealKey: _seal, signatures: _sigs, ...safe } = lh;
  return safe;
}

export function sanitizeSnapshotForRole(
  snapshotJson: string | null | undefined,
  isCommittee: boolean,
): string | null {
  if (!snapshotJson) return null;
  if (isCommittee) return snapshotJson;
  try {
    const parsed = JSON.parse(snapshotJson) as {
      letterhead?: Partial<LetterheadSettings>;
      [k: string]: unknown;
    };
    if (parsed.letterhead && typeof parsed.letterhead === "object") {
      const { sealKey: _seal, signatures: _sigs, ...safeLh } = parsed.letterhead;
      return JSON.stringify({ ...parsed, letterhead: safeLh });
    }
    return snapshotJson;
  } catch {
    return snapshotJson;
  }
}

export interface LetterBodyInput {
  docType: DocumentType;
  language: "en" | "mr";
  societyName: string;
  memberName: string;
  flatNo: string;
  reason: string;
  details: Record<string, string>;
  duesPaise: number;
  duesOverrideReason?: string | null;
}

export function buildLetterTemplate(input: LetterBodyInput): { subject: string; heading: string; paragraphs: string[] } {
  const { docType, language, societyName, memberName, flatNo, reason, details, duesPaise, duesOverrideReason } = input;
  const isMr = language === "mr";
  const rupees = `₹${(Math.max(0, duesPaise) / 100).toLocaleString(isMr ? "mr-IN" : "en-IN")}`;
  const flatLabel = flatNo || "—";
  const bankName = details.bankName?.trim() || "";
  const buyerName = details.buyerName?.trim() || "";
  const tenantName = details.tenantName?.trim() || "";
  const tenure = details.tenure?.trim() || "";
  const parkingSlot = details.parkingSlot?.trim() || "";
  const customBody = details.customBody?.trim() || "";

  if (isMr) {
    switch (docType) {
      case "no_dues":
        return {
          heading: "देय थकबाकी नसल्याचे प्रमाणपत्र (No Dues Certificate)",
          subject: `फ्लॅट क्र. ${flatLabel} करिता थकबाकी नसल्याचे प्रमाणपत्र.`,
          paragraphs: [
            `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} चे कायदेशीर सभासद / मालक आहेत.`,
            `संस्थेच्या अभिलेखांनुसार आजअखेर सदर फ्लॅटचे सर्व मासिक देखभाल शुल्क व इतर देय रकमा पूर्णपणे जमा झाल्या असून कोणतीही थकबाकी (₹0) नाही.`,
            `हे प्रमाणपत्र सदर सभासदाच्या विनंतीवरून (${reason}) देण्यात येत आहे.`,
          ],
        };
      case "noc_loan":
        return {
          heading: "ना हरकत प्रमाणपत्र (बँक कर्जासाठी)",
          subject: `फ्लॅट क्र. ${flatLabel} करिता बँक कर्जासाठी ना हरकत प्रमाणपत्र.`,
          paragraphs: [
            `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} चे मालक व सभासद आहेत.`,
            bankName
              ? `सदर सभासद ${bankName} कडून गृहकर्ज / कर्ज घेऊ इच्छित असून त्यासाठी संस्थेची कोणतीही हरकत नाही.`
              : `सदर सभासद बँक / वित्तीय संस्थेकडून कर्ज घेऊ इच्छित असून त्यासाठी संस्थेची कोणतीही हरकत नाही.`,
            duesPaise > 0
              ? `नोंद: आजअखेर संस्थेची थकबाकी ${rupees} आहे.${duesOverrideReason ? ` (अपवाद कारण: ${duesOverrideReason})` : ""}`
              : `संस्थेच्या अभिलेखांनुसार आजअखेर कोणतीही थकबाकी नाही.`,
            `सदर ना हरकत प्रमाणपत्र ${reason} करिता देण्यात येत आहे.`,
          ],
        };
      case "noc_sale":
        return {
          heading: "ना हरकत प्रमाणपत्र (फ्लॅट विक्री / हस्तांतरण)",
          subject: `फ्लॅट क्र. ${flatLabel} च्या विक्री व हस्तांतरणासाठी ना हरकत प्रमाणपत्र.`,
          paragraphs: [
            `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} चे सभासद / मालक आहेत.`,
            buyerName
              ? `सदर फ्लॅट श्री./श्रीमती ${buyerName} यांना विक्री / हस्तांतरण करण्यास संस्थेची कोणतीही हरकत नाही, परंतु हस्तांतरणापूर्वी आवश्यक कायदेशीर कागदपत्रे व शुल्क संस्थेकडे जमा करणे आवश्यक राहील.`
              : `सदर फ्लॅटची विक्री / हस्तांतरण करण्यास संस्थेची कोणतीही हरकत नाही, परंतु हस्तांतरणापूर्वी आवश्यक कायदेशीर कागदपत्रे व शुल्क संस्थेकडे जमा करणे आवश्यक राहील.`,
            duesPaise > 0
              ? `नोंद: आजअखेर संस्थेची थकबाकी ${rupees} आहे.${duesOverrideReason ? ` (अपवाद कारण: ${duesOverrideReason})` : ""}`
              : `संस्थेच्या अभिलेखांनुसार आजअखेर कोणतीही थकबाकी नाही.`,
            `हे प्रमाणपत्र ${reason} करिता देण्यात येत आहे.`,
          ],
        };
      case "noc_rent":
        return {
          heading: "ना हरकत प्रमाणपत्र (भाडेकरू / लिव्ह अँड लायसन्स)",
          subject: `फ्लॅट क्र. ${flatLabel} भाड्याने देण्यासाठी ना हरकत प्रमाणपत्र.`,
          paragraphs: [
            `याद्वारे कळविण्यात येते की, श्री./श्रीमती ${memberName} (फ्लॅट क्र. ${flatLabel}) यांनी त्यांचा फ्लॅट ${tenantName ? `श्री./श्रीमती ${tenantName} यांना ` : ""}भाड्याने / लिव्ह अँड लायसन्स करारावर${tenure ? ` (${tenure})` : ""} देण्यासाठी अर्ज केला आहे.`,
            `पोलिस पडताळणी (Police Verification) व नोंदणीकृत कराराची प्रत संस्थेच्या कार्यालयात जमा करण्याच्या अटीवर संस्थेची कोणतीही हरकत नाही.`,
            `भाडेकरूंनी संस्थेच्या सर्व नियम व अटींचे पालन करणे बंधनकारक राहील.`,
          ],
        };
      case "residence_proof":
        return {
          heading: "निवासी पुरावा प्रमाणपत्र",
          subject: `फ्लॅट क्र. ${flatLabel} चे निवासी प्रमाणपत्र.`,
          paragraphs: [
            `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} येथे वास्तव्यास आहेत.`,
            `हे प्रमाणपत्र त्यांच्या विनंतीवरून (${reason}) देण्यात येत आहे.`,
          ],
        };
      case "share_certificate_copy":
        return {
          heading: "शेअर प्रमाणपत्राबाबत पत्र",
          subject: `फ्लॅट क्र. ${flatLabel} च्या शेअर प्रमाणपत्राची प्रत / पुष्टी.`,
          paragraphs: [
            `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} चे सभासद आहेत.`,
            `सदर पत्र त्यांच्या विनंतीवरून (${reason}) शेअर प्रमाणपत्राच्या प्रतीसाठी / पुष्टीसाठी देण्यात येत आहे.`,
          ],
        };
      case "parking_allotment":
        return {
          heading: "पार्किंग वाटप पत्र",
          subject: `फ्लॅट क्र. ${flatLabel} करिता पार्किंग वाटपाबाबत.`,
          paragraphs: [
            `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} (फ्लॅट क्र. ${flatLabel}) यांना ${parkingSlot ? `पार्किंग स्लॉट क्र. ${parkingSlot}` : "नियुक्त पार्किंग जागा"} वापरण्यास संस्थेकडून परवानगी देण्यात आली आहे.`,
            `सदर पार्किंगचा वापर फक्त स्वतःच्या नोंदणीकृत वाहनासाठी व संस्थेच्या नियमांनुसारच करावा.`,
          ],
        };
      case "maintenance_statement":
        return {
          heading: "देखभाल शुल्क विवरण पत्र",
          subject: `फ्लॅट क्र. ${flatLabel} चे देखभाल शुल्क खाते विवरण.`,
          paragraphs: [
            `याद्वारे कळविण्यात येते की, श्री./श्रीमती ${memberName} (फ्लॅट क्र. ${flatLabel}) यांच्या खात्यावर आजअखेर एकूण देय थकबाकी ${rupees} आहे.`,
            `तपशीलवार पावत्या व खाते विवरण संस्थेच्या पोर्टलवरून उपलब्ध आहे. संदर्भ कारण: ${reason}.`,
          ],
        };
      default:
        return {
          heading: docType === "other" ? "प्रमाणपत्र / अधिकृत पत्र" : "अधिकृत पत्र",
          subject: reason,
          paragraphs: customBody
            ? customBody.split(/\n+/).map((p) => p.trim()).filter(Boolean)
            : [
                `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} चे सभासद / रहिवासी आहेत.`,
                `सदर पत्र ${reason} करिता देण्यात येत आहे.`,
              ],
        };
    }
  }

  // English templates
  switch (docType) {
    case "no_dues":
      return {
        heading: "NO DUES CERTIFICATE",
        subject: `No Dues Certificate for Flat No. ${flatLabel}`,
        paragraphs: [
          `This is to certify that Mr./Mrs. ${memberName} is a bonafide member/owner of Flat No. ${flatLabel} in ${societyName}.`,
          `As per the society records, all monthly maintenance charges and other applicable dues for the said flat have been fully paid up to date, and there are NO OUTSTANDING DUES (₹0) payable to the society.`,
          `This certificate is issued at the request of the member for the purpose of: ${reason}.`,
        ],
      };
    case "noc_loan":
      return {
        heading: "NO OBJECTION CERTIFICATE (HOME LOAN)",
        subject: `NOC for availing bank loan against Flat No. ${flatLabel}`,
        paragraphs: [
          `This is to certify that Mr./Mrs. ${memberName} is the bonafide owner and member of Flat No. ${flatLabel} in ${societyName}.`,
          bankName
            ? `The Managing Committee has NO OBJECTION to the member availing a loan / mortgage facility against the said flat from ${bankName}, subject to society bye-laws.`
            : `The Managing Committee has NO OBJECTION to the member availing a loan / mortgage facility against the said flat from a recognized bank or financial institution, subject to society bye-laws.`,
          duesPaise > 0
            ? `Note: Pending society dues as of issue date stand at ${rupees}.${duesOverrideReason ? ` (Override reason: ${duesOverrideReason})` : ""}`
            : `As per society records, there are no pending maintenance dues as of issue date.`,
          `This NOC is issued on request for: ${reason}.`,
        ],
      };
    case "noc_sale":
      return {
        heading: "NO OBJECTION CERTIFICATE (SALE / TRANSFER)",
        subject: `NOC for sale/transfer of Flat No. ${flatLabel}`,
        paragraphs: [
          `This is to certify that Mr./Mrs. ${memberName} is the bonafide member and owner of Flat No. ${flatLabel} in ${societyName}.`,
          buyerName
            ? `The Managing Committee has NO OBJECTION to the proposed sale/transfer of Flat No. ${flatLabel} to Mr./Mrs. ${buyerName}, subject to submission of requisite transfer forms, registered agreement copy, and applicable transfer charges as per CHS bye-laws.`
            : `The Managing Committee has NO OBJECTION to the proposed sale/transfer of Flat No. ${flatLabel}, subject to submission of requisite transfer forms, registered agreement copy, and applicable transfer charges as per CHS bye-laws.`,
          duesPaise > 0
            ? `Note: Pending society dues as of issue date stand at ${rupees}.${duesOverrideReason ? ` (Override reason: ${duesOverrideReason})` : ""}`
            : `As per society records, there are no pending maintenance dues as of issue date.`,
          `This NOC is issued on request for: ${reason}.`,
        ],
      };
    case "noc_rent":
      return {
        heading: "NO OBJECTION CERTIFICATE (RENT / LEAVE & LICENSE)",
        subject: `NOC for letting out Flat No. ${flatLabel} on Leave & License`,
        paragraphs: [
          `This is to state that Mr./Mrs. ${memberName}, owner of Flat No. ${flatLabel}, has requested permission to let out the flat${tenantName ? ` to Mr./Mrs. ${tenantName}` : ""}${tenure ? ` for the period ${tenure}` : ""}.`,
          `The Managing Committee has NO OBJECTION to the same, strictly subject to submission of the registered Leave & License agreement copy and local Police Verification clearance to the society office.`,
          `The licensee shall abide by all rules, regulations, and bye-laws of ${societyName}.`,
        ],
      };
    case "residence_proof":
      return {
        heading: "RESIDENCE PROOF CERTIFICATE",
        subject: `Residence confirmation for Flat No. ${flatLabel}`,
        paragraphs: [
          `This is to certify that Mr./Mrs. ${memberName} is currently residing at Flat No. ${flatLabel} in ${societyName}.`,
          `This letter is issued at the resident's request for the purpose of: ${reason}.`,
        ],
      };
    case "share_certificate_copy":
      return {
        heading: "SHARE CERTIFICATE CONFIRMATION",
        subject: `Share certificate copy / confirmation for Flat No. ${flatLabel}`,
        paragraphs: [
          `This is to confirm that Mr./Mrs. ${memberName} is a registered member of ${societyName} holding Flat No. ${flatLabel}.`,
          `This letter is issued upon request for the purpose of: ${reason}.`,
        ],
      };
    case "parking_allotment":
      return {
        heading: "PARKING ALLOTMENT LETTER",
        subject: `Parking allotment for Flat No. ${flatLabel}`,
        paragraphs: [
          `This is to confirm that ${parkingSlot ? `Parking Slot No. ${parkingSlot}` : "an allotted parking space"} in ${societyName} is allotted to Mr./Mrs. ${memberName} (Flat No. ${flatLabel}).`,
          `The slot shall be used solely for the member's registered vehicle in accordance with society parking rules.`,
        ],
      };
    case "maintenance_statement":
      return {
        heading: "MAINTENANCE ACCOUNT STATEMENT",
        subject: `Maintenance account summary for Flat No. ${flatLabel}`,
        paragraphs: [
          `As per society billing records, the current outstanding maintenance balance for Flat No. ${flatLabel} (Member: ${memberName}) stands at ${rupees}.`,
          `Detailed bills and official payment receipts are available in the society portal. Purpose: ${reason}.`,
        ],
      };
    default:
      return {
        heading: docType === "other" ? "OFFICIAL SOCIETY LETTER" : "TO WHOMSOEVER IT MAY CONCERN",
        subject: reason,
        paragraphs: customBody
          ? customBody.split(/\n+/).map((p) => p.trim()).filter(Boolean)
          : [
              `This is to certify that Mr./Mrs. ${memberName} is associated with Flat No. ${flatLabel} in ${societyName}.`,
              `This letter is issued at the request of the member for: ${reason}.`,
            ],
      };
  }
}
