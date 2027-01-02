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
  const vehicleNo = details.vehicleNo?.trim() || "";
  const vehicleType = details.vehicleType?.trim() || "";
  const shareCertNo = details.shareCertNo?.trim() || "";
  const statementPeriod = details.statementPeriod?.trim() || "";
  const customBody = details.customBody?.trim() || "";

  if (isMr) {
    switch (docType) {
      case "no_dues":
        return {
          heading: "देय थकबाकी नसल्याचे प्रमाणपत्र",
          subject: `फ्लॅट क्र. ${flatLabel} करिता थकबाकी नसल्याचे प्रमाणपत्र (No Dues Certificate).`,
          paragraphs: [
            `ज्यांना संबंध असेल त्यांच्या माहितीकरिता,`,
            `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} चे कायदेशीर व नोंदणीकृत सभासद / मालक आहेत.`,
            `संस्थेच्या लेखा अभिलेखांनुसार आजअखेर सदर फ्लॅटचे सर्व मासिक देखभाल शुल्क, राखीव निधी (Sinking Fund), दुरुस्ती निधी व इतर सर्व देय शुल्क पूर्णपणे भरण्यात आले असून संस्थेकडे कोणतीही थकबाकी (₹0) नाही.`,
            `सदर प्रमाणपत्र सभासदाच्या लेखी विनंतीवरून "${reason}" या कारणासाठी देण्यात येत आहे. या प्रमाणपत्रातील नोंदी केवळ जारी केलेल्या तारखेपर्यंत लागू राहतील.`,
          ],
        };
      case "noc_loan":
        return {
          heading: "ना-हरकत प्रमाणपत्र (बँक कर्ज / गहाण)",
          subject: `फ्लॅट क्र. ${flatLabel} करिता बँक कर्ज / तारणासाठी ना-हरकत प्रमाणपत्र.`,
          paragraphs: [
            `ज्यांना संबंध असेल त्यांच्या माहितीकरिता,`,
            `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} चे कायदेशीर मालक व नोंदणीकृत सभासद आहेत.`,
            bankName
              ? `सदर सभासद ${bankName} कडून गृहकर्ज / तारण कर्ज सुविधा घेऊ इच्छित असून, सदर फ्लॅट कर्ज तारणासाठी गहाण ठेवण्यास संस्थेच्या व्यवस्थापकीय समितीची कोणतीही हरकत नाही.`
              : `सदर सभासद मान्यताप्राप्त बँक किंवा वित्तीय संस्थेकडून गृहकर्ज / तारण कर्ज सुविधा घेऊ इच्छित असून, सदर फ्लॅट कर्ज तारणासाठी गहाण ठेवण्यास संस्थेच्या व्यवस्थापकीय समितीची कोणतीही हरकत नाही.`,
            duesPaise > 0
              ? `महत्त्वाची नोंद: आजअखेर संस्थेचे ${rupees} इतके शुल्क देय / थकीत आहे.${duesOverrideReason ? ` (अपवाद कारण: ${duesOverrideReason})` : ""} थकबाकीवर संस्थेचा कायदेशीर हक्क (First Lien) अबाधित राहील.`
              : `संस्थेच्या अभिलेखांनुसार आजअखेर सदर फ्लॅटवर कोणतीही देखभाल थकबाकी (₹0) नाही.`,
            `सदर कर्ज मंजूर झाल्यास तसेच कर्ज पूर्णपणे फेडल्यानंतर त्याची अधिकृत माहिती व कागदपत्रे संस्थेच्या कार्यालयात जमा करणे आवश्यक राहील. हे प्रमाणपत्र "${reason}" या कारणासाठी देण्यात येत आहे.`,
          ],
        };
      case "noc_sale":
        return {
          heading: "ना-हरकत प्रमाणपत्र (फ्लॅट विक्री / हस्तांतरण)",
          subject: `फ्लॅट क्र. ${flatLabel} च्या विक्री व सभासदत्व हस्तांतरणासाठी ना-हरकत प्रमाणपत्र.`,
          paragraphs: [
            `ज्यांना संबंध असेल त्यांच्या माहितीकरिता,`,
            `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} चे कायदेशीर मालक व नोंदणीकृत सभासद आहेत.`,
            buyerName
              ? `सदर फ्लॅट श्री./श्रीमती ${buyerName} यांना विक्री व हस्तांतरण करण्यास संस्थेच्या व्यवस्थापकीय समितीची कोणतीही हरकत नाही.`
              : `सदर फ्लॅटची विक्री व हस्तांतरण करण्यास संस्थेच्या व्यवस्थापकीय समितीची कोणतीही हरकत नाही.`,
            `सदर ना-हरकत प्रमाणपत्र महाराष्ट्र सहकारी संस्था उपविधीनुसार आवश्यक हस्तांतरण अर्ज, मूळ शेअर प्रमाणपत्र, नोंदणीकृत विक्री कराराची प्रत, लागू हस्तांतरण शुल्क / प्रीमियम व सर्व थकबाकी पूर्णपणे जमा करण्याच्या अटीवरच लागू राहील.`,
            duesPaise > 0
              ? `महत्त्वाची नोंद: आजअखेर संस्थेचे ${rupees} इतके शुल्क थकीत आहे.${duesOverrideReason ? ` (अपवाद कारण: ${duesOverrideReason})` : ""}`
              : `संस्थेच्या अभिलेखांनुसार आजअखेर सदर फ्लॅटवर कोणतीही देखभाल थकबाकी (₹0) नाही.`,
            `नवीन खरेदीदारास संस्थेच्या सभासदत्वाची औपचारिक मंजुरी व्यवस्थापकीय समितीने हस्तांतरण प्रक्रिया पूर्ण केल्यानंतरच प्राप्त होईल. हे प्रमाणपत्र "${reason}" या कारणासाठी देण्यात येत आहे.`,
          ],
        };
      case "noc_rent":
        return {
          heading: "ना-हरकत प्रमाणपत्र (भाडेकरू / लिव्ह अँड लायसन्स)",
          subject: `फ्लॅट क्र. ${flatLabel} भाड्याने / लिव्ह अँड लायसन्सवर देण्यासाठी ना-हरकत प्रमाणपत्र.`,
          paragraphs: [
            `ज्यांना संबंध असेल त्यांच्या माहितीकरिता,`,
            `याद्वारे कळविण्यात येते की, श्री./श्रीमती ${memberName} (फ्लॅट क्र. ${flatLabel} चे मालक) यांनी त्यांचा फ्लॅट ${tenantName ? `श्री./श्रीमती ${tenantName} यांना ` : ""}भाड्याने / लिव्ह अँड लायसन्स करारावर${tenure ? ` (${tenure} कालावधीसाठी)` : ""} देण्याची परवानगी मागितली आहे.`,
            `सदर प्रस्तावास संस्थेच्या व्यवस्थापकीय समितीची कोणतीही हरकत नाही; मात्र ताबा देण्यापूर्वी (१) नोंदणीकृत लिव्ह अँड लायसन्स कराराची प्रत, (२) स्थानिक पोलीस पडताळणी (Police Verification) प्रमाणपत्र, व (३) भाडेकरूचे ओळखपत्र / केवायसी कागदपत्रे संस्थेच्या कार्यालयात जमा करणे बंधनकारक राहील.`,
            `संस्थेच्या उपविधीनुसार लागू होणारे अ-भोगवटा शुल्क (Non-Occupancy Charges) देय राहील. भाडेकरूंनी संस्थेच्या सर्व नियमांचे, शांततेचे व पार्किंग नियमांचे पालन करावे.`,
          ],
        };
      case "residence_proof":
        return {
          heading: "निवासी पुरावा प्रमाणपत्र",
          subject: `फ्लॅट क्र. ${flatLabel} येथील वास्तव्याबाबत निवासी पुरावा प्रमाणपत्र.`,
          paragraphs: [
            `ज्यांना संबंध असेल त्यांच्या माहितीकरिता,`,
            `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} येथे संस्थेच्या अभिलेखांनुसार सध्या वास्तव्यास आहेत.`,
            `हे प्रमाणपत्र रहिवासी पुरावा म्हणून "${reason}" या कारणासाठी त्यांच्या विनंतीवरून देण्यात येत आहे.`,
            `टीप: हे प्रमाणपत्र केवळ वास्तव्याची पुष्टी करते; याद्वारे फ्लॅटच्या मालकी हक्काबाबत कोणताही दावा किंवा प्रमाणन दिले जात नाही.`,
          ],
        };
      case "share_certificate_copy":
        return {
          heading: "शेअर प्रमाणपत्र पुष्टी / प्रत पत्र",
          subject: `फ्लॅट क्र. ${flatLabel} च्या शेअर प्रमाणपत्राबाबत अधिकृत पुष्टी.`,
          paragraphs: [
            `ज्यांना संबंध असेल त्यांच्या माहितीकरिता,`,
            `याद्वारे पुष्टी करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} चे नोंदणीकृत सभासद आहेत${shareCertNo ? ` (शेअर प्रमाणपत्र क्र. ${shareCertNo})` : ""}.`,
            `संस्थेच्या अभिलेखांनुसार सदस्यत्व वैध व सक्रिय असून, सदर पत्र "${reason}" या कारणासाठी शेअर प्रमाणपत्राच्या प्रतीच्या / पुष्टीच्या उद्देशाने देण्यात येत आहे.`,
            `टीप: मूळ शेअर प्रमाणपत्र हरवले असल्यास दुय्यम प्रतीसाठी (Duplicate Share Certificate) विहित नमुन्यातील अर्ज, पोलीस तक्रार / जाहीर नोटीस व प्रतिज्ञापत्र सादर करणे आवश्यक राहील.`,
          ],
        };
      case "parking_allotment":
        return {
          heading: "पार्किंग वाटप पत्र",
          subject: `फ्लॅट क्र. ${flatLabel} करिता वाहन पार्किंग वाटप.`,
          paragraphs: [
            `याद्वारे कळविण्यात येते की, ${societyName} च्या पार्किंग धोरणानुसार श्री./श्रीमती ${memberName} (फ्लॅट क्र. ${flatLabel}) यांना ${parkingSlot ? `पार्किंग स्लॉट क्र. ${parkingSlot}` : "नियुक्त पार्किंग जागा"} तात्पुरत्या / कायमस्वरूपी वापरासाठी वाटप करण्यात आली आहे.`,
            vehicleNo || vehicleType
              ? `नोंदणीकृत वाहन तपशील: ${[vehicleType, vehicleNo ? `क्र. ${vehicleNo}` : ""].filter(Boolean).join(" · ")}.`
              : `सदर जागेचा वापर केवळ सभासदाच्या स्वतःच्या नोंदणीकृत वाहनासाठीच करावा.`,
            `अटी: (१) हे वाटप अहस्तांतरणीय असून केवळ सदर फ्लॅटच्या नोंदणीकृत सभासद / रहिवाशांपुरतेच मर्यादित राहील. (२) पार्किंग जागेत कोणतेही व्यावसायिक साहित्य किंवा धोकादायक वस्तू ठेवू नयेत. (३) संस्थेच्या नियमांचे उल्लंघन किंवा दीर्घकाळ थकबाकी असल्यास हे वाटप रद्द करण्याचा अधिकार व्यवस्थापकीय समितीस राहील.`,
          ],
        };
      case "maintenance_statement":
        return {
          heading: "देखभाल शुल्क खाते विवरण पत्र",
          subject: `फ्लॅट क्र. ${flatLabel}${statementPeriod ? ` (${statementPeriod})` : ""} चे देखभाल शुल्क खाते विवरण.`,
          paragraphs: [
            `याद्वारे कळविण्यात येते की, संस्थेच्या अधिकृत लेखा व बिलिंग अभिलेखांनुसार श्री./श्रीमती ${memberName} (फ्लॅट क्र. ${flatLabel})${statementPeriod ? ` यांचा ${statementPeriod} कालावधीअखेर` : " यांचा आजअखेर"} एकूण देय देखभाल शिल्लक (थकबाकी) ${rupees} इतकी आहे.`,
            duesPaise === 0
              ? `सदर फ्लॅटची सर्व देय बिले पूर्णपणे जमा असून कोणतीही थकबाकी नाही.`
              : `कृपया थकीत रक्कम वेळेवर भरून संस्थेच्या कामकाजात सहकार्य करावे.`,
            `तपशीलवार मासिक बिले व अधिकृत पावत्या संस्थेच्या पोर्टलवर उपलब्ध आहेत. हे विवरण "${reason}" या कारणासाठी देण्यात येत आहे.`,
          ],
        };
      default:
        return {
          heading: docType === "other" ? "अधिकृत पत्र / प्रमाणपत्र" : "अधिकृत सोसायटी पत्र",
          subject: reason,
          paragraphs: customBody
            ? customBody.split(/\n+/).map((p) => p.trim()).filter(Boolean)
            : [
                `ज्यांना संबंध असेल त्यांच्या माहितीकरिता,`,
                `याद्वारे प्रमाणित करण्यात येते की, श्री./श्रीमती ${memberName} हे ${societyName} मधील फ्लॅट क्र. ${flatLabel} चे सभासद / रहिवासी आहेत.`,
                `सदर अधिकृत पत्र "${reason}" या कारणासाठी त्यांच्या विनंतीवरून देण्यात येत आहे.`,
              ],
        };
    }
  }

  // English templates
  switch (docType) {
    case "no_dues":
      return {
        heading: "NO DUES CERTIFICATE",
        subject: `No Dues Certificate in respect of Flat No. ${flatLabel}`,
        paragraphs: [
          `TO WHOMSOEVER IT MAY CONCERN,`,
          `This is to certify that Mr./Mrs. ${memberName} is the bonafide registered member/owner of Flat No. ${flatLabel} in ${societyName}.`,
          `As per the audited/maintained books of account of the society, all monthly maintenance charges, sinking fund, repair fund, and other applicable dues in respect of the said flat have been fully paid up to the date of issue of this certificate, and there are NO OUTSTANDING DUES (₹0) payable to the society.`,
          `This certificate is issued at the written request of the member for the purpose of "${reason}", and is valid solely with respect to dues recorded up to the date of issue.`,
        ],
      };
    case "noc_loan":
      return {
        heading: "NO OBJECTION CERTIFICATE (BANK LOAN / MORTGAGE)",
        subject: `NOC for availing loan / creating mortgage on Flat No. ${flatLabel}`,
        paragraphs: [
          `TO WHOMSOEVER IT MAY CONCERN,`,
          `This is to certify that Mr./Mrs. ${memberName} is the bonafide owner and registered member of Flat No. ${flatLabel} in ${societyName}.`,
          bankName
            ? `The Managing Committee has NO OBJECTION to the member availing a home loan / mortgage facility against the said flat from ${bankName}, subject to the bye-laws of the society.`
            : `The Managing Committee has NO OBJECTION to the member availing a home loan / mortgage facility against the said flat from a recognized bank or financial institution, subject to the bye-laws of the society.`,
          duesPaise > 0
            ? `Important Note: Outstanding society dues as of issue date stand at ${rupees}.${duesOverrideReason ? ` (Override reason: ${duesOverrideReason})` : ""} The society's statutory lien for unpaid dues shall remain unaffected.`
            : `As per society records, there are no outstanding maintenance dues (₹0) payable as of the issue date.`,
          `The member/lending institution is requested to notify the society upon sanction and final closure/release of the loan. This NOC is issued on request for: "${reason}".`,
        ],
      };
    case "noc_sale":
      return {
        heading: "NO OBJECTION CERTIFICATE (SALE / TRANSFER)",
        subject: `NOC for proposed sale / transfer of Flat No. ${flatLabel}`,
        paragraphs: [
          `TO WHOMSOEVER IT MAY CONCERN,`,
          `This is to certify that Mr./Mrs. ${memberName} is the bonafide registered member and owner of Flat No. ${flatLabel} in ${societyName}.`,
          buyerName
            ? `The Managing Committee has NO OBJECTION to the proposed sale and transfer of Flat No. ${flatLabel} to Mr./Mrs. ${buyerName}.`
            : `The Managing Committee has NO OBJECTION to the proposed sale and transfer of Flat No. ${flatLabel}.`,
          `This NOC is strictly subject to submission of the prescribed CHS transfer forms, original share certificate, copy of the registered Sale Deed/Agreement, payment of applicable transfer fee/premium as per society bye-laws, and settlement of all society dues prior to membership transfer.`,
          duesPaise > 0
            ? `Important Note: Outstanding society dues as of issue date stand at ${rupees}.${duesOverrideReason ? ` (Override reason: ${duesOverrideReason})` : ""}`
            : `As per society records, there are no outstanding maintenance dues (₹0) payable as of the issue date.`,
          `Formal admission of the incoming purchaser to society membership shall take effect only upon approval by the Managing Committee after completion of transfer formalities. Issued for: "${reason}".`,
        ],
      };
    case "noc_rent":
      return {
        heading: "NO OBJECTION CERTIFICATE (LEAVE & LICENSE / RENT)",
        subject: `NOC for letting out Flat No. ${flatLabel} on Leave & License`,
        paragraphs: [
          `TO WHOMSOEVER IT MAY CONCERN,`,
          `This is to state that Mr./Mrs. ${memberName}, registered owner of Flat No. ${flatLabel}, has requested permission to let out the said flat${tenantName ? ` to Mr./Mrs. ${tenantName}` : ""}${tenure ? ` for the period ${tenure}` : ""}.`,
          `The Managing Committee has NO OBJECTION to the proposed occupancy, strictly subject to submission of: (1) copy of the registered Leave & License agreement, (2) local Police Verification clearance, and (3) tenant KYC/vehicle details to the society office prior to moving in.`,
          `Applicable non-occupancy charges shall be payable as per CHS bye-laws. The licensee/occupants shall strictly abide by all society rules, regulations, parking norms, and quiet-hour guidelines.`,
        ],
      };
    case "residence_proof":
      return {
        heading: "RESIDENCE PROOF CERTIFICATE",
        subject: `Confirmation of current residence at Flat No. ${flatLabel}`,
        paragraphs: [
          `TO WHOMSOEVER IT MAY CONCERN,`,
          `This is to certify that Mr./Mrs. ${memberName} is currently residing at Flat No. ${flatLabel} in ${societyName}, as per society records.`,
          `This certificate is issued at the resident's request solely as proof of current residence for the purpose of: "${reason}".`,
          `Note: This certificate confirms residential occupancy only and does not confer or certify any ownership title or tenancy rights.`,
        ],
      };
    case "share_certificate_copy":
      return {
        heading: "SHARE CERTIFICATE CONFIRMATION LETTER",
        subject: `Share certificate confirmation / copy for Flat No. ${flatLabel}`,
        paragraphs: [
          `TO WHOMSOEVER IT MAY CONCERN,`,
          `This is to confirm that Mr./Mrs. ${memberName} is a registered active member of ${societyName} holding Flat No. ${flatLabel}${shareCertNo ? ` (Share Certificate No. ${shareCertNo})` : ""}.`,
          `This letter is issued at the member's request for the purpose of: "${reason}".`,
          `Note: In case of a lost original share certificate, issuance of a duplicate requires a formal application, police complaint/public notice, and indemnity bond in accordance with CHS bye-laws.`,
        ],
      };
    case "parking_allotment":
      return {
        heading: "PARKING ALLOTMENT LETTER",
        subject: `Allotment of parking slot for Flat No. ${flatLabel}`,
        paragraphs: [
          `This is to confirm that ${parkingSlot ? `Parking Slot No. ${parkingSlot}` : "an allotted parking space"} in ${societyName} is allotted to Mr./Mrs. ${memberName} (Flat No. ${flatLabel}) in accordance with the society's parking policy.`,
          vehicleNo || vehicleType
            ? `Registered vehicle details: ${[vehicleType, vehicleNo ? `Reg. No. ${vehicleNo}` : ""].filter(Boolean).join(" · ")}.`
            : `The allotted slot shall be used solely for the member's registered vehicle.`,
          `Terms: (1) This allotment is non-transferable and restricted to the registered member/resident of the above flat. (2) No commercial goods or hazardous items may be stored in the parking space. (3) The Managing Committee reserves the right to revoke this allotment in case of persistent rule violations or unpaid dues.`,
        ],
      };
    case "maintenance_statement":
      return {
        heading: "MAINTENANCE ACCOUNT STATEMENT",
        subject: `Maintenance account summary for Flat No. ${flatLabel}${statementPeriod ? ` (${statementPeriod})` : ""}`,
        paragraphs: [
          `As per the official billing and accounting records of ${societyName}, the outstanding maintenance balance for Flat No. ${flatLabel} (Member: ${memberName})${statementPeriod ? ` as of ${statementPeriod}` : " as of issue date"} stands at ${rupees}.`,
          duesPaise === 0
            ? `All billed maintenance charges for the said flat have been settled in full with no pending dues.`
            : `Kindly ensure timely settlement of the pending balance to support smooth functioning of the society.`,
          `Itemized monthly bills and official payment receipts are accessible through the society portal. Purpose: "${reason}".`,
        ],
      };
    default:
      return {
        heading: docType === "other" ? "OFFICIAL SOCIETY LETTER" : "TO WHOMSOEVER IT MAY CONCERN",
        subject: reason,
        paragraphs: customBody
          ? customBody.split(/\n+/).map((p) => p.trim()).filter(Boolean)
          : [
              `TO WHOMSOEVER IT MAY CONCERN,`,
              `This is to certify that Mr./Mrs. ${memberName} is associated with Flat No. ${flatLabel} in ${societyName}.`,
              `This official letter is issued at the member's request for the purpose of: "${reason}".`,
            ],
      };
  }
}
