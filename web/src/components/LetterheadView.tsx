import { forwardRef } from "react";
import { formatDate } from "../lib/format";

export interface LetterSnapshot {
  referenceNo: string;
  issuedAt: string;
  docType: string;
  language: "en" | "mr";
  flatNo: string;
  memberName: string;
  reason: string;
  heading: string;
  subject: string;
  paragraphs: string[];
  duesPaise: number;
  duesOverrideReason?: string | null;
  letterhead: {
    nameEn: string;
    nameMr: string;
    regNoEn: string;
    regNoMr: string;
    addressEn: string;
    addressMr: string;
    email: string;
    phone: string;
    refPrefix: string;
    logoKey?: string | null;
    watermarkKey?: string | null;
    sealKey?: string | null;
    signatures?: {
      chairman?: string | null;
      secretary?: string | null;
      treasurer?: string | null;
    };
  };
  signatories: {
    chairman?: string;
    secretary?: string;
    treasurer?: string;
  };
}

export interface LetterImageAssets {
  logoDataUrl?: string | null;
  watermarkDataUrl?: string | null;
  sealDataUrl?: string | null;
  chairmanSigDataUrl?: string | null;
  secretarySigDataUrl?: string | null;
}

interface LetterheadViewProps {
  snapshot: LetterSnapshot;
  assets: LetterImageAssets;
  cancelled?: boolean;
  cancelReason?: string | null;
}

/**
 * Pure inline-hex A4 letterhead matching Sai Pooja CHS printed letterhead.
 * Zero Tailwind oklch() classes inside so both browser print & html-to-image render identically.
 */
const LetterheadView = forwardRef<HTMLDivElement, LetterheadViewProps>(
  ({ snapshot, assets, cancelled, cancelReason }, ref) => {
    const isMr = snapshot.language === "mr";
    const lh = snapshot.letterhead;
    const socName = isMr ? lh.nameMr || lh.nameEn : lh.nameEn || lh.nameMr;
    const regNo = isMr ? lh.regNoMr || lh.regNoEn : lh.regNoEn || lh.regNoMr;
    const addr = isMr ? lh.addressMr || lh.addressEn : lh.addressEn || lh.addressMr;
    const dateLabel = formatDate(snapshot.issuedAt, isMr ? "mr" : "en");

    return (
      <div
        ref={ref}
        style={{
          position: "relative",
          width: "794px",
          minHeight: "1123px",
          backgroundColor: "#ffffff",
          color: "#111827",
          fontFamily: '"Noto Sans Devanagari", "Inter", Arial, sans-serif',
          padding: "30px 42px 34px 42px",
          boxSizing: "border-box",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Subtle centered building watermark */}
        {assets.watermarkDataUrl && (
          <img
            src={assets.watermarkDataUrl}
            alt=""
            style={{
              position: "absolute",
              top: "52%",
              left: "50%",
              transform: "translate(-50%, -50%)",
              width: "440px",
              maxWidth: "68%",
              maxHeight: "480px",
              objectFit: "contain",
              opacity: 0.13,
              pointerEvents: "none",
              zIndex: 0,
            }}
          />
        )}

        {/* Cancelled diagonal stamp */}
        {cancelled && (
          <div
            style={{
              position: "absolute",
              top: "44%",
              left: "50%",
              transform: "translate(-50%, -50%) rotate(-24deg)",
              border: "6px solid rgba(220, 38, 38, 0.5)",
              color: "rgba(220, 38, 38, 0.5)",
              padding: "10px 36px",
              fontSize: "48px",
              fontWeight: 800,
              letterSpacing: "6px",
              textTransform: "uppercase",
              borderRadius: "10px",
              pointerEvents: "none",
              zIndex: 10,
            }}
          >
            {isMr ? "रद्द (CANCELLED)" : "CANCELLED"}
          </div>
        )}

        {/* Header matching printed letterhead */}
        <div
          style={{
            position: "relative",
            zIndex: 1,
            display: "flex",
            alignItems: "center",
            gap: "16px",
            borderBottom: "1.5px solid #1f2937",
            paddingBottom: "8px",
          }}
        >
          {assets.logoDataUrl && (
            <img
              src={assets.logoDataUrl}
              alt=""
              style={{
                width: "96px",
                height: "88px",
                objectFit: "contain",
                flexShrink: 0,
              }}
            />
          )}
          <div style={{ flex: 1, textAlign: "center" }}>
            <div
              style={{
                color: "#dc2626",
                fontSize: isMr ? "28px" : "26px",
                fontWeight: 700,
                lineHeight: 1.25,
                letterSpacing: isMr ? "0px" : "-0.2px",
              }}
            >
              {socName}
            </div>
            {regNo && (
              <div
                style={{
                  color: "#111827",
                  fontSize: "13px",
                  fontWeight: 600,
                  marginTop: "3px",
                }}
              >
                {isMr ? `(रजि. ${regNo})` : `(Regd. ${regNo})`}
              </div>
            )}
            <div
              style={{
                borderTop: "1px solid #374151",
                marginTop: "6px",
                paddingTop: "4px",
                fontSize: "11.5px",
                fontWeight: 600,
                color: "#111827",
                lineHeight: 1.35,
              }}
            >
              <span>{addr}</span>
              {lh.email && (
                <span>
                  {"  "}
                  <span style={{ color: "#dc2626" }}>E-mail :</span> {lh.email}
                </span>
              )}
              {lh.phone && <span> · Tel: {lh.phone}</span>}
            </div>
          </div>
        </div>

        {/* Ref & Date line */}
        <div
          style={{
            position: "relative",
            zIndex: 1,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginTop: "18px",
            fontSize: "13.5px",
            fontWeight: 600,
            color: "#111827",
          }}
        >
          <div>
            {isMr ? "संदर्भ :" : "Ref. :"}{" "}
            <span style={{ fontWeight: 700 }}>{snapshot.referenceNo}</span>
          </div>
          <div>
            {isMr ? "दिनांक :" : "Date :"}{" "}
            <span style={{ fontWeight: 700 }}>{dateLabel}</span>
          </div>
        </div>

        {/* Letter body */}
        <div
          style={{
            position: "relative",
            zIndex: 1,
            marginTop: "38px",
            flex: 1,
          }}
        >
          <div style={{ textAlign: "center", marginBottom: "28px" }}>
            <span
              style={{
                display: "inline-block",
                fontSize: "17px",
                fontWeight: 700,
                color: "#111827",
                borderBottom: "1.5px solid #111827",
                paddingBottom: "3px",
              }}
            >
              {snapshot.heading}
            </span>
          </div>

          {snapshot.subject && (
            <div style={{ fontSize: "14px", marginBottom: "22px", lineHeight: 1.6 }}>
              <strong style={{ color: "#111827" }}>{isMr ? "विषय :" : "Subject :"}</strong>{" "}
              {snapshot.subject}
            </div>
          )}

          <div style={{ fontSize: "14.5px", lineHeight: 1.9, color: "#1f2937" }}>
            {snapshot.paragraphs.map((p, idx) => (
              <p key={idx} style={{ marginTop: 0, marginBottom: "16px", textAlign: "justify" }}>
                {p}
              </p>
            ))}
          </div>

          {cancelled && cancelReason && (
            <div
              style={{
                marginTop: "20px",
                padding: "10px 14px",
                border: "1px solid #fecaca",
                backgroundColor: "#fef2f2",
                color: "#991b1b",
                borderRadius: "6px",
                fontSize: "12.5px",
              }}
            >
              <strong>{isMr ? "रद्द करण्याचे कारण:" : "Cancellation Reason:"}</strong>{" "}
              {cancelReason}
            </div>
          )}
        </div>

        {/* Signatures & Seal footer */}
        <div
          style={{
            position: "relative",
            zIndex: 1,
            marginTop: "48px",
          }}
        >
          <div style={{ fontSize: "13px", fontWeight: 600, marginBottom: "16px", color: "#111827" }}>
            {isMr ? `करिता ${socName},` : `For ${socName},`}
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "flex-end",
              gap: "16px",
            }}
          >
            {/* Secretary */}
            <div style={{ textAlign: "center", minWidth: "180px" }}>
              <div style={{ height: "62px", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
                {assets.secretarySigDataUrl && (
                  <img
                    src={assets.secretarySigDataUrl}
                    alt=""
                    style={{ maxHeight: "58px", maxWidth: "150px", objectFit: "contain" }}
                  />
                )}
              </div>
              <div style={{ borderTop: "1px solid #374151", paddingTop: "5px", fontSize: "12.5px" }}>
                <div style={{ fontWeight: 700, color: "#111827" }}>
                  {snapshot.signatories.secretary || (isMr ? "सचिव" : "Hon. Secretary")}
                </div>
                <div style={{ color: "#4b5563", fontSize: "11.5px" }}>
                  {isMr ? "मानद सचिव (Secretary)" : "Hon. Secretary"}
                </div>
              </div>
            </div>

            {/* Society Seal */}
            <div style={{ textAlign: "center", width: "130px" }}>
              {assets.sealDataUrl && (
                <img
                  src={assets.sealDataUrl}
                  alt=""
                  style={{ width: "110px", height: "110px", objectFit: "contain", margin: "0 auto", opacity: 0.9 }}
                />
              )}
            </div>

            {/* Chairman */}
            <div style={{ textAlign: "center", minWidth: "180px" }}>
              <div style={{ height: "62px", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
                {assets.chairmanSigDataUrl && (
                  <img
                    src={assets.chairmanSigDataUrl}
                    alt=""
                    style={{ maxHeight: "58px", maxWidth: "150px", objectFit: "contain" }}
                  />
                )}
              </div>
              <div style={{ borderTop: "1px solid #374151", paddingTop: "5px", fontSize: "12.5px" }}>
                <div style={{ fontWeight: 700, color: "#111827" }}>
                  {snapshot.signatories.chairman || (isMr ? "अध्यक्ष" : "Chairman")}
                </div>
                <div style={{ color: "#4b5563", fontSize: "11.5px" }}>
                  {isMr ? "अध्यक्ष (Chairman)" : "Chairman"}
                </div>
              </div>
            </div>
          </div>

          <div
            style={{
              marginTop: "22px",
              paddingTop: "8px",
              borderTop: "1px solid #e5e7eb",
              fontSize: "10px",
              color: "#6b7280",
              textAlign: "center",
            }}
          >
            {isMr
              ? `संस्थेच्या पोर्टलवरून डिजिटलरीत्या जारी · संदर्भ क्र.: ${snapshot.referenceNo}`
              : `Electronically issued via Society Portal · Ref: ${snapshot.referenceNo} · Valid unless cancelled`}
          </div>
        </div>
      </div>
    );
  },
);

LetterheadView.displayName = "LetterheadView";
export default LetterheadView;
