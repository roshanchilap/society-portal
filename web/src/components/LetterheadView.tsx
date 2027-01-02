import { forwardRef, useEffect, useMemo, useState } from "react";
import { formatDate } from "../lib/format";

export interface LetterSnapshot {
  referenceNo: string;
  verifyToken?: string | null;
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
    watermarkOpacity?: number;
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
  qrDataUrl?: string | null;
}

interface LetterheadViewProps {
  snapshot: LetterSnapshot;
  assets: LetterImageAssets;
  cancelled?: boolean;
  cancelReason?: string | null;
  verifyToken?: string | null;
}

interface PageChunk {
  showHeading: boolean;
  paragraphs: string[];
  showSignatures: boolean;
}

/**
 * Splits paragraphs (including very long single EN/MR paragraphs!) cleanly at word boundaries
 * across A4 pages so text never cuts mid-line, headers/watermarks repeat on every page,
 * and the signature/seal block stays intact on the last page.
 */
export function paginateParagraphs(paragraphs: string[], isMr: boolean): PageChunk[] {
  const charsPerLine = isMr ? 74 : 92;
  const lineHeightPx = 25;
  const paraGapPx = 11;
  const headingAndSubjectPx = 104;
  const sigBlockPx = 265; // signatures + seal + 23mm QR verification strip
  const usableBodyPx = 830; // accurate budget inside 1123px A4 height (header/ref/padding/footer ≈ 270px)

  const estimateLines = (text: string) => Math.max(1, Math.ceil(text.length / charsPerLine));
  const estimateHeight = (text: string) => estimateLines(text) * lineHeightPx + paraGapPx;

  const splitTextToFit = (text: string, maxHeightPx: number): [string, string] => {
    const maxLines = Math.floor((maxHeightPx - paraGapPx) / lineHeightPx);
    if (maxLines <= 0) return ["", text];
    const maxChars = Math.max(charsPerLine, maxLines * charsPerLine);
    if (text.length <= maxChars) return [text, ""];
    const slice = text.slice(0, maxChars);
    const lastSpace = Math.max(slice.lastIndexOf(" "), slice.lastIndexOf("।"), slice.lastIndexOf("."));
    const cut = lastSpace > maxChars * 0.45 ? lastSpace : maxChars;
    return [text.slice(0, cut).trim(), text.slice(cut).trim()];
  };

  const pages: PageChunk[] = [];
  let current: string[] = [];
  let used = headingAndSubjectPx;
  let isFirst = true;

  for (const rawPara of paragraphs) {
    let remaining = rawPara.trim();
    if (!remaining) continue;
    while (remaining.length > 0) {
      const h = estimateHeight(remaining);
      const avail = usableBodyPx - used;
      if (h <= avail) {
        current.push(remaining);
        used += h;
        remaining = "";
      } else if (avail >= lineHeightPx * 2 + paraGapPx) {
        // Split even a single long paragraph at a word boundary to fit remaining space cleanly
        const [head, tail] = splitTextToFit(remaining, avail);
        if (head) {
          current.push(head);
          pages.push({ showHeading: isFirst, paragraphs: current, showSignatures: false });
          current = [];
          used = 0;
          isFirst = false;
          remaining = tail;
        } else {
          pages.push({ showHeading: isFirst, paragraphs: current, showSignatures: false });
          current = [];
          used = 0;
          isFirst = false;
        }
      } else {
        if (current.length > 0) {
          pages.push({ showHeading: isFirst, paragraphs: current, showSignatures: false });
          current = [];
          used = 0;
          isFirst = false;
        } else {
          // Safety valve: push one chunk on an empty page so loop always terminates
          const [head, tail] = splitTextToFit(remaining, usableBodyPx);
          current.push(head || remaining);
          remaining = tail;
        }
      }
    }
  }

  // Keep signature + seal block together; push to next page if it won't fit cleanly
  if (used + sigBlockPx > usableBodyPx && current.length > 0) {
    pages.push({ showHeading: isFirst, paragraphs: current, showSignatures: false });
    pages.push({ showHeading: false, paragraphs: [], showSignatures: true });
  } else {
    pages.push({ showHeading: isFirst, paragraphs: current, showSignatures: true });
  }

  return pages;
}

/**
 * Multi-page pure inline-hex A4 letterhead matching Sai Pooja CHS printed letterhead.
 * Zero Tailwind oklch() classes inside so both browser print & html-to-image render identically.
 */
const LetterheadView = forwardRef<HTMLDivElement, LetterheadViewProps>(
  ({ snapshot, assets, cancelled, cancelReason, verifyToken }, ref) => {
    const isMr = snapshot.language === "mr";
    const lh = snapshot.letterhead;
    const socName = isMr ? lh.nameMr || lh.nameEn : lh.nameEn || lh.nameMr;
    const regNo = isMr ? lh.regNoMr || lh.regNoEn : lh.regNoEn || lh.regNoMr;
    const addr = isMr ? lh.addressMr || lh.addressEn : lh.addressEn || lh.addressMr;
    const dateLabel = formatDate(snapshot.issuedAt, isMr ? "mr" : "en");
    const activeToken = verifyToken || snapshot.verifyToken || null;
    const [fallbackQrDataUrl, setFallbackQrDataUrl] = useState<string | null>(null);
    const qrDataUrl = assets.qrDataUrl || fallbackQrDataUrl;
    const shortVerifyHost =
      typeof window !== "undefined" ? window.location.host : "srtech-society.pages.dev";
    const shortVerifyUrl = activeToken ? `${shortVerifyHost}/verify/${activeToken}` : null;

    useEffect(() => {
      if (assets.qrDataUrl) {
        setFallbackQrDataUrl(null);
        return;
      }
      let alive = true;
      if (!activeToken || typeof window === "undefined") {
        setFallbackQrDataUrl(null);
        return;
      }
      const verifyUrl = `${window.location.origin}/verify/${activeToken}`;
      import("qrcode")
        .then((mod) =>
          mod.toDataURL(verifyUrl, {
            width: 280,
            margin: 2,
            color: { dark: "#111827", light: "#ffffff" },
          }),
        )
        .then((url) => {
          if (alive) setFallbackQrDataUrl(url);
        })
        .catch(() => {
          if (alive) setFallbackQrDataUrl(null);
        });
      return () => {
        alive = false;
      };
    }, [activeToken, assets.qrDataUrl]);

    const pages = useMemo(
      () => paginateParagraphs(snapshot.paragraphs, isMr),
      [snapshot.paragraphs, isMr],
    );

    return (
      <div
        ref={ref}
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "20px",
          alignItems: "center",
        }}
        className="letter-pages-stack"
      >
        {pages.map((page, pageIdx) => (
          <div
            key={pageIdx}
            className="letter-a4-page"
            style={{
              position: "relative",
              width: "794px",
              height: "1123px",
              backgroundColor: "#ffffff",
              color: "#111827",
              fontFamily: '"Noto Sans Devanagari", "Inter", Arial, sans-serif',
              padding: "30px 42px 28px 42px",
              boxSizing: "border-box",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              flexShrink: 0,
            }}
          >
            {/* Subtle centered building watermark on every page */}
            {assets.watermarkDataUrl && (
              <img
                src={assets.watermarkDataUrl}
                alt=""
                style={{
                  position: "absolute",
                  inset: 0,
                  margin: "auto",
                  width: "440px",
                  maxWidth: "68%",
                  maxHeight: "480px",
                  objectFit: "contain",
                  opacity: Math.min(1, Math.max(0.05, (lh.watermarkOpacity ?? 22) / 100)),
                  mixBlendMode: "multiply",
                  pointerEvents: "none",
                  zIndex: 0,
                }}
              />
            )}

            {/* Cancelled diagonal stamp on EVERY page */}
            {cancelled && (
              <div
                style={{
                  position: "absolute",
                  top: "46%",
                  left: "50%",
                  transform: "translate(-50%, -50%) rotate(-24deg)",
                  border: "6px solid rgba(220, 38, 38, 0.55)",
                  color: "rgba(220, 38, 38, 0.55)",
                  padding: "10px 36px",
                  fontSize: "46px",
                  fontWeight: 800,
                  letterSpacing: "5px",
                  textTransform: "uppercase",
                  borderRadius: "10px",
                  pointerEvents: "none",
                  zIndex: 10,
                  whiteSpace: "nowrap",
                }}
              >
                {isMr ? "रद्द (CANCELLED)" : "CANCELLED"}
              </div>
            )}

            {/* Repeated Letterhead Header */}
            <div
              style={{
                position: "relative",
                zIndex: 1,
                display: "flex",
                alignItems: "center",
                gap: "16px",
                borderBottom: "1.5px solid #1f2937",
                paddingBottom: "8px",
                flexShrink: 0,
              }}
            >
              {assets.logoDataUrl && (
                <img
                  src={assets.logoDataUrl}
                  alt=""
                  style={{
                    width: "92px",
                    height: "84px",
                    objectFit: "contain",
                    flexShrink: 0,
                  }}
                />
              )}
              <div style={{ flex: 1, textAlign: "center" }}>
                <div
                  style={{
                    color: "#dc2626",
                    fontSize: isMr ? "26px" : "24px",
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
                      fontSize: "12.5px",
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
                    fontSize: "11px",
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

            {/* Repeated Ref & Date line */}
            <div
              style={{
                position: "relative",
                zIndex: 1,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginTop: "16px",
                fontSize: "13px",
                fontWeight: 600,
                color: "#111827",
                flexShrink: 0,
              }}
            >
              <div style={{ whiteSpace: "nowrap" }}>
                {isMr ? "संदर्भ :" : "Ref. :"}{" "}
                <span style={{ fontWeight: 700 }}>{snapshot.referenceNo}</span>
              </div>
              <div style={{ whiteSpace: "nowrap" }}>
                {isMr ? "दिनांक :" : "Date :"}{" "}
                <span style={{ fontWeight: 700 }}>{dateLabel}</span>
              </div>
            </div>

            {/* Body content for this page */}
            <div
              style={{
                position: "relative",
                zIndex: 1,
                marginTop: page.showHeading ? "24px" : "20px",
                flex: 1,
              }}
            >
              {page.showHeading && (
                <>
                  <div style={{ textAlign: "center", marginBottom: "18px" }}>
                    <span
                      style={{
                        display: "inline-block",
                        fontSize: isMr ? "15.5px" : "14.5px",
                        fontWeight: 700,
                        color: "#111827",
                        borderBottom: "1.5px solid #111827",
                        paddingBottom: "3px",
                        whiteSpace: "nowrap",
                        maxWidth: "100%",
                      }}
                    >
                      {snapshot.heading}
                    </span>
                  </div>
                  {snapshot.subject && (
                    <div style={{ fontSize: "13.5px", marginBottom: "16px", lineHeight: 1.55 }}>
                      <strong style={{ color: "#111827" }}>
                        {isMr ? "विषय :" : "Subject :"}
                      </strong>{" "}
                      {snapshot.subject}
                    </div>
                  )}
                </>
              )}

              <div style={{ fontSize: "13.5px", lineHeight: 1.75, color: "#1f2937" }}>
                {page.paragraphs.map((p, idx) => (
                  <p key={idx} style={{ marginTop: 0, marginBottom: "11px", textAlign: "justify" }}>
                    {p}
                  </p>
                ))}
              </div>

              {page.showSignatures && cancelled && cancelReason && (
                <div
                  style={{
                    marginTop: "18px",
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

            {/* Keep Signature & Seal block together on the last page */}
            {page.showSignatures && (
              <div
                style={{
                  position: "relative",
                  zIndex: 1,
                  marginTop: "14px",
                  flexShrink: 0,
                  breakInside: "avoid",
                }}
              >
                <div style={{ fontSize: "13px", fontWeight: 600, marginBottom: "8px", color: "#111827" }}>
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
                  <div style={{ textAlign: "center", width: "185px" }}>
                    <div style={{ height: "62px", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
                      {assets.secretarySigDataUrl && (
                        <img
                          src={assets.secretarySigDataUrl}
                          alt=""
                          style={{ maxHeight: "58px", maxWidth: "155px", objectFit: "contain" }}
                        />
                      )}
                    </div>
                    <div style={{ borderTop: "1px solid #374151", paddingTop: "5px", fontSize: "12px" }}>
                      <div style={{ fontWeight: 700, color: "#111827" }}>
                        {snapshot.signatories.secretary || (isMr ? "सचिव" : "Hon. Secretary")}
                      </div>
                      <div style={{ color: "#4b5563", fontSize: "11px" }}>
                        {isMr ? "मानद सचिव (Secretary)" : "Hon. Secretary"}
                      </div>
                    </div>
                  </div>

                  <div style={{ textAlign: "center", width: "125px" }}>
                    {assets.sealDataUrl && (
                      <img
                        src={assets.sealDataUrl}
                        alt=""
                        style={{ width: "106px", height: "106px", objectFit: "contain", margin: "0 auto", opacity: 0.92 }}
                      />
                    )}
                  </div>

                  <div style={{ textAlign: "center", width: "185px" }}>
                    <div style={{ height: "62px", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
                      {assets.chairmanSigDataUrl && (
                        <img
                          src={assets.chairmanSigDataUrl}
                          alt=""
                          style={{ maxHeight: "58px", maxWidth: "155px", objectFit: "contain" }}
                        />
                      )}
                    </div>
                    <div style={{ borderTop: "1px solid #374151", paddingTop: "5px", fontSize: "12px" }}>
                      <div style={{ fontWeight: 700, color: "#111827" }}>
                        {snapshot.signatories.chairman || (isMr ? "अध्यक्ष" : "Chairman")}
                      </div>
                      <div style={{ color: "#4b5563", fontSize: "11px" }}>
                        {isMr ? "अध्यक्ष (Chairman)" : "Chairman"}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Print-ready ~23mm QR verification strip with human-readable fallback URL & Ref No */}
                {(qrDataUrl || shortVerifyUrl) && (
                  <div
                    style={{
                      marginTop: "12px",
                      padding: "6px 10px",
                      border: "1px solid #d1d5db",
                      borderRadius: "8px",
                      backgroundColor: "#f9fafb",
                      display: "flex",
                      alignItems: "center",
                      gap: "12px",
                    }}
                  >
                    {qrDataUrl && (
                      <img
                        src={qrDataUrl}
                        data-verify-qr="true"
                        alt="QR Verify"
                        style={{
                          width: "88px",
                          height: "88px",
                          padding: "4px",
                          backgroundColor: "#ffffff",
                          border: "1px solid #e5e7eb",
                          borderRadius: "4px",
                          flexShrink: 0,
                          boxSizing: "border-box",
                          imageRendering: "pixelated",
                        }}
                      />
                    )}
                    <div style={{ minWidth: 0, flex: 1, fontSize: "10.5px", lineHeight: 1.45, color: "#1f2937" }}>
                      <div style={{ fontWeight: 700, fontSize: "11px", color: "#111827" }}>
                        {isMr
                          ? "पत्र पडताळणीसाठी QR स्कॅन करा"
                          : "Scan QR to verify authenticity & cancellation status"}
                      </div>
                      <div style={{ marginTop: "2px", fontFamily: "monospace", fontSize: "10.5px", fontWeight: 700, color: "#111827" }}>
                        {isMr ? "संदर्भ क्र." : "Ref"}: {snapshot.referenceNo}
                      </div>
                      {shortVerifyUrl && (
                        <div
                          style={{
                            marginTop: "2px",
                            fontFamily: "monospace",
                            fontSize: "9.5px",
                            color: "#374151",
                            wordBreak: "break-all",
                          }}
                        >
                          Verify: {shortVerifyUrl}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Page Footer with Page X of Y */}
            <div
              style={{
                position: "relative",
                zIndex: 1,
                marginTop: "12px",
                paddingTop: "8px",
                borderTop: "1px solid #e5e7eb",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "12px",
                fontSize: "10px",
                color: "#6b7280",
                flexShrink: 0,
              }}
            >
              <span>
                {isMr
                  ? `संस्थेच्या पोर्टलवरून डिजिटलरीत्या जारी · संदर्भ क्र.: ${snapshot.referenceNo}`
                  : `Electronically issued via Society Portal · Ref: ${snapshot.referenceNo}`}
              </span>
              <span style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                {isMr ? `पृष्ठ ${pageIdx + 1} / ${pages.length}` : `Page ${pageIdx + 1} of ${pages.length}`}
              </span>
            </div>
          </div>
        ))}
      </div>
    );
  },
);

LetterheadView.displayName = "LetterheadView";
export default LetterheadView;
