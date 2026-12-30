import { useEffect, useRef, useState } from "react";
import {
  IconX,
  IconCamera,
  IconPhoto,
  IconLoader2,
  IconCheck,
  IconCircleCheck,
  IconAlertTriangle,
  IconChevronLeft,
  IconPlus,
  IconList,
  IconSearch,
  IconHelpCircle,
  IconArrowRight,
  IconInfoCircle,
} from "@tabler/icons-react";
import slipArt from "../assets/review-slip.png";
import dbdVerified from "../assets/badges/dbd-verified.svg";
import dbdLogo from "../assets/badges/dbd-logo.svg";
import { EMPTY_SLIP, type SlipFields } from "../lib/scanTypes";
import { ensureCatalog, searchBonds, fetchBondDetail, fetchThaibmaFeature, type BondCandidate } from "../lib/secApi";
import { useBondFrequency } from "../hooks/useBondFrequency";
import FrequencyPicker from "./FrequencyPicker";
import { createBondHolding, setHoldingFrequency } from "../lib/holdings";
import { supabase } from "../lib/supabase";
import { extractSlip, saveTaxDocument, getReviewSlip, confirmReviewedSlip, type SlipIssue } from "../lib/taxDocuments";
import { lookupTaxIdName, companyNamesMatch, verifyTaxId } from "../lib/verifyTaxId";
import { useHoldings, notifyPortfolioChanged, type HoldingDetail } from "../hooks/usePortfolio";
import { frequencyFromSlip } from "../lib/slipFrequency";
import { useScanQuota } from "../lib/scanQuota";
import { issuerName, issuerTickerFromTaxId } from "../lib/issuerLogo";
import AddBondModal from "./AddBondModal";
import IssuerLogo from "./IssuerLogo";
import TaxIdErrorSheet from "./TaxIdErrorSheet";
import { motion } from "motion/react";
import Folder3D from "./home2/Folder3D";
import PaperFly from "./home2/PaperFly";
import type { SlipPaperData } from "./home2/BondScanStack";

// One bond the user holds — offered as a picker so OCR misses on the bond code
// can be fixed by choosing from the portfolio (which also fills the issuer name).
export interface BondOption {
  symbol: string;
  issuer: string;
}

type Step = "camera" | "detecting" | "review" | "done" | "blocked";

interface ScanFlowProps {
  open: boolean;
  onClose: () => void;
  onSubmit?: (fields: SlipFields) => void;
  // When set, skip the camera and open straight on the review screen with a
  // saved (pending) document's fields — used by the LINE "แก้ไข" deep link.
  reviewDocId?: string;
}

// Full-screen, mobile-first flow for scanning a 50-ทวิ slip inside the LIFF
// web-app (Figma rich-menu → /scan). State machine:
//   camera → (capture) → detecting → review (transcript + edit) → done
// Camera uses the rear lens via getUserMedia; if that's unavailable (desktop,
// denied permission) it falls back to a file picker.
export default function ScanFlow({ open, onClose, onSubmit, reviewDocId }: ScanFlowProps) {
  const [step, setStep] = useState<Step>("camera");
  const [shot, setShot] = useState<string | null>(null); // captured frame (dataURL)
  const [fields, setFields] = useState<SlipFields>(EMPTY_SLIP);
  // What the server's checks flagged in the OCR read (a pay date off the
  // bond's coupon calendar, a coupon already filed…). Shown on the review step.
  const [issues, setIssues] = useState<SlipIssue[]>([]);
  const [camError, setCamError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const { holdings } = useHoldings();
  // What is left of the OCR allowance. Reading a slip costs money and beond is
  // free, so the ceiling is real — showing it means nobody runs into it blind.
  const { quota, refresh: refreshQuota } = useScanQuota();
  const bondOptions: BondOption[] = holdings.map((h) => ({ symbol: h.symbol, issuer: h.issuer }));

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Reset when the sheet opens. Deep-link (reviewDocId) → load the saved slip and
  // jump straight to review; otherwise start at the camera.
  useEffect(() => {
    if (!open) return;
    setShot(null);
    setCamError(null);
    setSaveError(null);
    setSaving(false);
    setIssues([]);
    if (reviewDocId) {
      setFields(EMPTY_SLIP);
      setStep("detecting");
      let alive = true;
      getReviewSlip(reviewDocId).then((slip) => {
        if (!alive) return;
        if (!slip) {
          setCamError("โหลดข้อมูลสลิปไม่สำเร็จ");
          setStep("review");
          return;
        }
        setFields(slip.fields);
        setIssues(slip.issues);
        // Already collected — the deep-link card stays in the chat forever and
        // can be tapped again, so block a second review/confirm of the same slip.
        setStep(slip.status === "confirmed" ? "blocked" : "review");
      });
      return () => {
        alive = false;
      };
    }
    setFields(EMPTY_SLIP);
    setStep("camera");
  }, [open, reviewDocId]);

  // Start/stop the rear camera alongside the camera step. Never on the deep-link
  // review path (reviewDocId) — the initial step is "camera" for one render
  // before the open-effect switches to "detecting", and without this guard that
  // window fires getUserMedia and pops the camera-permission prompt.
  useEffect(() => {
    if (!open || step !== "camera" || reviewDocId) return;
    let cancelled = false;

    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          // Request a high-res rear frame — OCR accuracy needs the detail.
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 2560 },
            height: { ideal: 1440 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch {
        setCamError("ไม่สามารถเปิดกล้องได้ ลองอัปโหลดรูปแทน");
      }
    })();

    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [open, step, reviewDocId]);

  if (!open) return null;

  // Freeze the live frame into a still, then kick off detection.
  // The video is landscape (2560×1440) but shown portrait via object-cover, which
  // crops the sides — so the user aligns the slip inside the VISIBLE strip only.
  // We must send that same strip to OCR, not the full landscape sensor frame
  // (which puts the slip small + off-center → garbage OCR). Compute the exact
  // object-cover source rect at full sensor resolution.
  const capture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const vw = video.videoWidth, vh = video.videoHeight;
    const rect = video.getBoundingClientRect();
    const scale = Math.max(rect.width / vw, rect.height / vh);
    const sw = Math.min(vw, rect.width / scale);
    const sh = Math.min(vh, rect.height / scale);
    const sx = (vw - sw) / 2, sy = (vh - sh) / 2;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(sw);
    canvas.height = Math.round(sh);
    canvas.getContext("2d")?.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) return;
      setShot(URL.createObjectURL(blob));
      runDetect(blob);
    }, "image/jpeg", 0.92);
  };

  // Fallback path: use a picked file as the captured image.
  const pickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setShot(URL.createObjectURL(file));
    runDetect(file);
  };

  const runDetect = async (image: Blob) => {
    setStep("detecting");
    try {
      // Typhoon OCR (server) — reads Thai reliably. When OCR completes we jump
      // straight to the edit/review form.
      const { fields: slip, issues: found } = await extractSlip(image);
      setIssues(found);
      refreshQuota(); // a read just spent one — unless the image was already known
      // Prefer the matched bond's issuer for the payer name; else fall back to the
      // tax-id → issuer map when the name didn't come through.
      const m = bondOptions.find(
        (b) => b.symbol.toUpperCase() === (slip.bond_symbol ?? "").toUpperCase(),
      );
      if (m) slip.payer_name = issuerName(m.symbol, m.issuer);
      else if (!slip.payer_name) {
        const ticker = issuerTickerFromTaxId(slip.payer_tax_id);
        if (ticker) slip.payer_name = issuerName(ticker);
      }
      setFields(slip);
      // Reveal the captured fields one-by-one as feedback, then open the editor.
      const foundCount = CHECK_FIELDS.filter(([k]) => hasValue(slip[k])).length;
      await new Promise((r) => setTimeout(r, 600 + foundCount * 450));
      setStep("review");
    } catch (e) {
      setCamError((e as Error).message || "อ่านข้อมูลจากสลิปไม่สำเร็จ ลองใหม่อีกครั้ง");
      setStep("camera");
    }
  };

  const retake = () => {
    // Deep-link review has no camera to return to — the back chevron just closes.
    if (reviewDocId) {
      onClose();
      return;
    }
    setShot(null);
    setSaveError(null);
    setStep("camera");
  };

  const submit = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    // Deep-link edit → update+confirm the existing pending doc; scan → insert new.
    const res = reviewDocId
      ? await confirmReviewedSlip(reviewDocId, fields)
      : await saveTaxDocument(fields);
    setSaving(false);
    if (res.ok) {
      // Verify the payer tax id against DBD now (right after OCR review) so the
      // shared catalog is upgraded to verified issuer-wide — the web bond-detail
      // then shows the number as DBD-verified without re-checking. Fire-and-forget.
      const digits = (fields.payer_tax_id ?? "").replace(/\D/g, "");
      if (digits.length === 13 && fields.payer_name && fields.bond_symbol) {
        void verifyTaxId(digits, fields.payer_name, fields.bond_symbol);
      }
      onSubmit?.(fields);
      setStep("done");
    } else {
      setSaveError(res.error ?? "บันทึกไม่สำเร็จ");
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex h-dvh flex-col bg-[#0B1220] text-white">
      <div className="mx-auto flex h-full w-full max-w-md flex-col">
        {/* Header — hidden on the review step, which renders its own */}
        {step !== "review" && (
          <header className="flex items-center justify-between px-4 py-4">
            <button onClick={onClose} className="rounded-full p-1 text-white/80 hover:text-white">
              <IconX size={24} />
            </button>
            <p className="text-sm font-semibold">สแกนใบ 50 ทวิ</p>
            {quota && !quota.unlimited ? (
              <span
                className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] text-white/70"
                title={`สแกนได้ ${quota.limit} ใบ ต่อ ${quota.windowDays} วัน`}
              >
                เหลือ {quota.remaining} ใบ
              </span>
            ) : (
              <span className="w-6" />
            )}
          </header>
        )}

        {step === "camera" && (
          <CameraStep
            videoRef={videoRef}
            camError={camError}
            onCapture={capture}
            onPickFile={() => fileRef.current?.click()}
          />
        )}

        {step === "detecting" && <DetectingStep shot={shot} fields={fields} />}

        {step === "review" && (
          <ReviewStep
            fields={fields}
            saving={saving}
            saveError={saveError}
            loadError={reviewDocId ? camError : null}
            issues={issues}
            bondOptions={bondOptions}
            holdings={holdings}
            onChange={setFields}
            onRetake={retake}
            onSubmit={submit}
          />
        )}

        {step === "done" && <DoneStep fields={fields} onClose={onClose} />}

        {step === "blocked" && <BlockedStep onClose={onClose} />}

        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={pickFile}
        />
      </div>
    </div>
  );
}

// Live frame quality — samples the center of the video (where the slip's framing
// guide sits) and reports brightness + sharpness so we can coach the user before
// they shoot. Cheap: runs on a 160×120 grayscale downscale.
interface FrameQuality {
  ok: boolean;
  msg: string;
  tone: "good" | "warn";
}

function analyzeFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement): FrameQuality | null {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return null;
  const w = 160, h = 200;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  canvas.width = w;
  canvas.height = h;
  // Sample ONLY the center guide region (≈ the framing corners), so the desk
  // around the slip doesn't count — the slip must actually fill the frame.
  const sw = vw * 0.6, sh = vh * 0.72;
  ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const g = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0; i < w * h; i++) {
    const y = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    g[i] = y;
    sum += y;
  }
  const luma = sum / (w * h);
  // Contrast (stdev of luma) — a printed slip is bright paper + dark text (high
  // stdev); a bare desk / empty frame is near-uniform (low stdev) = no document.
  let varSum = 0;
  for (let i = 0; i < w * h; i++) varSum += (g[i] - luma) ** 2;
  const stdev = Math.sqrt(varSum / (w * h));
  // Mean absolute Laplacian ~ focus/sharpness; low = blurry.
  let lap = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      lap += Math.abs(4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]);
      n++;
    }
  }
  const sharp = lap / n;

  if (luma < 60) return { ok: false, msg: "แสงน้อยเกินไป — หาที่สว่างขึ้น", tone: "warn" };
  if (luma > 236) return { ok: false, msg: "แสงจ้า/สะท้อน — เอียงใบเลี่ยงแสง", tone: "warn" };
  // A 50-ทวิ that fills the guide has both strong paper/text contrast (stdev)
  // and fine printed detail (sharp). A bare desk or a distant slip fails these.
  if (stdev < 42 || sharp < 10) return { ok: false, msg: "ไม่พบใบ 50 ทวิ — วางใบให้เต็มกรอบ", tone: "warn" };
  return { ok: true, msg: "กำลังเก็บข้อมูล", tone: "good" };
}

// ── Step: live camera + capture frame ───────────────────────────────────────
function CameraStep({
  videoRef,
  camError,
  onCapture,
  onPickFile,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  camError: string | null;
  onCapture: () => void;
  onPickFile: () => void;
}) {
  const probeRef = useRef<HTMLCanvasElement | null>(null);
  const [quality, setQuality] = useState<FrameQuality | null>(null);

  // Poll the live frame ~3×/s only to coach the user (pill text + green corners).
  // Capture fires on the shutter tap — no auto-snap.
  useEffect(() => {
    if (!probeRef.current) probeRef.current = document.createElement("canvas");
    const id = setInterval(() => {
      const v = videoRef.current;
      if (!v || !probeRef.current) return;
      setQuality(analyzeFrame(v, probeRef.current));
    }, 300);
    return () => clearInterval(id);
  }, [videoRef]);

  const ready = quality?.ok ?? false;
  const cornerCls = ready ? "border-[#12BC59]" : "border-white/90";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <video ref={videoRef} playsInline muted className="h-full w-full object-cover" />
        {/* Slip framing guide — corners turn green when the frame looks good */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-8">
          <div className="relative aspect-[3/4] w-full max-w-72">
            {["-top-px -left-px border-t-4 border-l-4 rounded-tl-xl",
              "-top-px -right-px border-t-4 border-r-4 rounded-tr-xl",
              "-bottom-px -left-px border-b-4 border-l-4 rounded-bl-xl",
              "-bottom-px -right-px border-b-4 border-r-4 rounded-br-xl",
            ].map((c) => (
              <span key={c} className={`absolute h-8 w-8 transition-colors duration-200 ${cornerCls} ${c}`} />
            ))}
          </div>
        </div>
        {/* Live coaching pill — pinned to the top so the phone browser's bottom
            bar can't hide it */}
        <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center px-4">
          <div
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium backdrop-blur ${
              ready ? "bg-[#12BC59]/90 text-white" : "bg-black/55 text-white"
            }`}
          >
            {ready ? <IconCircleCheck size={15} /> : <IconAlertTriangle size={15} />}
            {ready ? "พร้อมถ่าย — กดปุ่มถ่ายได้เลย" : quality?.msg ?? "วางใบ 50 ทวิให้อยู่ในกรอบ"}
          </div>
        </div>
      </div>

      {camError && (
        <div className="flex items-center gap-2 bg-amber-500/15 px-4 py-3 text-xs text-amber-200">
          <IconAlertTriangle size={16} className="shrink-0" />
          {camError}
        </div>
      )}

      {/* Controls — shutter ring glows green when the frame looks good.
          shrink-0 + safe-area padding so the mobile browser bar can't hide it */}
      <div className="flex shrink-0 items-center justify-center gap-8 px-6 py-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <button
          onClick={onPickFile}
          className="flex flex-col items-center gap-1 text-white/70 hover:text-white"
        >
          <IconPhoto size={26} />
          <span className="text-[11px]">อัปโหลด</span>
        </button>
        {/* Manual shutter — ring turns green as a "good to shoot" cue */}
        <div className={`grid h-20 w-20 place-items-center rounded-full p-1 ring-4 ${ready ? "ring-[#12BC59]" : "ring-white/25"}`}>
          <button
            onClick={onCapture}
            className="grid h-full w-full place-items-center rounded-full bg-white text-[#0B1220] shadow-lg transition-transform active:scale-95"
            aria-label="ถ่ายรูป"
          >
            <IconCamera size={30} />
          </button>
        </div>
        <span className="w-11" />
      </div>
    </div>
  );
}

// The fields we report back to the user, in reveal order, with a formatter.
const CHECK_FIELDS: [keyof SlipFields, string, (v: SlipFields[keyof SlipFields]) => string][] = [
  ["bond_symbol", "รุ่นหุ้นกู้", (v) => String(v)],
  ["payer_name", "บริษัทผู้จ่าย", (v) => String(v)],
  ["payer_tax_id", "เลขผู้เสียภาษีผู้จ่าย", (v) => String(v)],
  ["gross_amount", "เงินได้", (v) => `฿${Number(v).toLocaleString("th-TH")}`],
  ["wht_amount", "ภาษีหัก ณ ที่จ่าย", (v) => `฿${Number(v).toLocaleString("th-TH")}`],
];
const hasValue = (v: unknown) => v !== null && v !== undefined && v !== "";

// ── Step: detecting / OCR + per-field capture feedback ──────────────────────
function DetectingStep({ shot, fields }: { shot: string | null; fields: SlipFields }) {
  const found = CHECK_FIELDS.filter(([k]) => hasValue(fields[k]));
  const scanning = found.length === 0;

  // Reveal the found fields one-by-one once OCR lands.
  const [reveal, setReveal] = useState(0);
  useEffect(() => {
    if (!found.length) return;
    setReveal(0);
    let i = 0;
    const id = setInterval(() => {
      i += 1;
      setReveal(i);
      if (i >= found.length) clearInterval(id);
    }, 450);
    return () => clearInterval(id);
  }, [found.length]);

  // Elapsed-time sub-message while scanning, so a slow OCR still feels alive.
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!scanning) return;
    const id = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [scanning]);
  const scanHint =
    elapsed < 6
      ? "ระบบกำลังตรวจจับตัวเลขและรายละเอียด"
      : elapsed < 15
        ? "ใช้เวลาสักครู่นะ กำลังอ่านให้แม่นที่สุด…"
        : "ยังอ่านอยู่ ⏳ ถ้าไม่ขึ้นผลลองถ่ายใหม่ให้ชัดขึ้น";

  return (
    <div className="relative flex flex-1 flex-col items-center justify-center px-6">
      {shot && (
        <img src={shot} alt="" className="absolute inset-0 h-full w-full object-cover opacity-20 blur-sm" />
      )}
      {scanning ? (
        <div className="relative flex flex-col items-center gap-4">
          <IconLoader2 size={44} className="animate-spin text-white" />
          <p className="text-sm font-medium">กำลังอ่านข้อมูลจากสลิป…</p>
          <p className="min-h-4 text-center text-xs text-white/60">{scanHint}</p>
        </div>
      ) : (
        <div className="relative w-full max-w-xs">
          <p className="mb-3 text-center text-sm font-medium text-white">อ่านข้อมูลได้แล้ว</p>
          <ul className="flex flex-col gap-2">
            {found.map(([k, label, fmt], i) => (
              <li
                key={k}
                className={`flex items-center gap-2.5 rounded-xl bg-white/10 px-3 py-2 transition-all duration-300 ${
                  i < reveal ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0"
                }`}
              >
                <IconCircleCheck size={18} className="shrink-0 text-[#12BC59]" />
                <span className="min-w-0 flex-1 text-xs text-white/70">{label}</span>
                <span className="truncate text-xs font-bold text-white">{fmt(fields[k])}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ── Step: already collected ─────────────────────────────────────────────────
// Shown when a deep-link (?review=<id>) points at a slip that's already been
// confirmed — the LINE card can't be recalled, so a repeat tap lands here
// instead of re-opening an editable (and re-savable) review.
function BlockedStep({ onClose }: { onClose: () => void }) {
  return (
    <div className="relative flex flex-1 flex-col items-center justify-center px-8 text-center">
      <div className="grid h-20 w-20 place-items-center rounded-full bg-[#12BC59]">
        <IconCircleCheck size={44} className="text-white" />
      </div>
      <div className="mt-5">
        <p className="text-lg font-bold">เก็บสลิปนี้แล้ว</p>
        <p className="mt-1 text-sm text-white/70">
          รายการนี้ถูกบันทึกเป็นเครดิตภาษีเรียบร้อยแล้ว<br />ดูสรุปทั้งหมดได้ในแอป beond
        </p>
      </div>
      <button
        onClick={onClose}
        className="mt-6 rounded-2xl bg-white px-8 py-3 text-sm font-bold text-[#0B1220]"
      >
        เสร็จสิ้น
      </button>
    </div>
  );
}

// ── Step: transcript + edit ─────────────────────────────────────────────────
const FREQ_TH: Record<number, string> = { 1: "ปีละครั้ง", 2: "ทุก 6 เดือน", 4: "ทุก 3 เดือน", 12: "ทุกเดือน" };

function ReviewStep({
  fields,
  saving,
  saveError,
  loadError,
  issues,
  bondOptions,
  holdings,
  onChange,
  onRetake,
  onSubmit,
}: {
  fields: SlipFields;
  saving: boolean;
  saveError: string | null;
  loadError: string | null;
  issues: SlipIssue[];
  bondOptions: BondOption[];
  holdings: HoldingDetail[];
  onChange: (f: SlipFields) => void;
  onRetake: () => void;
  onSubmit: () => void;
}) {
  const set = <K extends keyof SlipFields>(k: K, v: SlipFields[K]) =>
    onChange({ ...fields, [k]: v });

  // Live DBD check on the payer 13-digit id — runs right here on the OCR review
  // screen so a mismatch is caught before saving. `liveName` = official DBD name
  // (null = not found or unreachable), undefined until the field is a full 13
  // digits. `taxLookupFailed` separates "DBD says no such company" from "we
  // couldn't reach DBD" — the second must not be reported as the first.
  const [liveName, setLiveName] = useState<string | null | undefined>(undefined);
  const [taxLookupFailed, setTaxLookupFailed] = useState(false);
  const [checkingTax, setCheckingTax] = useState(false);
  useEffect(() => {
    const digits = (fields.payer_tax_id ?? "").replace(/\D/g, "");
    if (digits.length !== 13) {
      setLiveName(undefined);
      setTaxLookupFailed(false);
      setCheckingTax(false);
      return;
    }
    let alive = true;
    setCheckingTax(true);
    const timer = setTimeout(async () => {
      const r = await lookupTaxIdName(digits);
      if (!alive) return;
      setLiveName(r.name);
      setTaxLookupFailed(r.status === "error");
      setCheckingTax(false);
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [fields.payer_tax_id]);
  const taxMatch = liveName ? companyNamesMatch(liveName, fields.payer_name ?? "") : false;
  const taxVerified = !checkingTax && !!liveName && taxMatch;
  const taxWarn = !checkingTax && ((!!liveName && !taxMatch) || (liveName === null && !taxLookupFailed));

  // Gate saving on the payer tax id: it must match the bond's company before a
  // slip is stored (a wrong 13-digit id makes the e-Filing row unfilable/wrong).
  // On a mismatch/not-found, show the error bottom sheet instead of saving.
  const [taxIdError, setTaxIdError] = useState(false);
  const taxDigits = (fields.payer_tax_id ?? "").replace(/\D/g, "");
  const guardedSubmit = () => {
    // Any entered payer id that isn't DBD-verified against the company blocks the
    // save — includes an incomplete id (deleted a digit → not 13) and a complete
    // one that doesn't match / isn't found. Empty is allowed (slip saved without
    // a filable id, surfaced later as unfilable).
    //
    // A DBD outage is the one exception: the gate exists to catch a wrong number,
    // and an unreachable registry is no evidence of one. Blocking there would
    // punish the user for someone else's downtime, so the slip saves unverified
    // and gets checked later.
    if (taxDigits.length > 0 && !taxVerified && !taxLookupFailed) { setTaxIdError(true); return; }
    // Bond not in the portfolio yet → collect the invested amount, then auto-add.
    if (bondUnheld) { setAddError(null); setAskFace(true); return; }
    onSubmit();
  };

  // The user only enters the actual amount received (net). WHT is a flat 15%, so
  // gross = net / 0.85 and wht = gross − net — both derived, never edited.
  const setNet = (raw: string) => {
    const n = raw.trim() === "" ? null : Number(raw.replace(/[, ]/g, ""));
    const net = n === null || Number.isNaN(n) ? null : n;
    const gross = net === null ? null : Math.round((net / 0.85) * 100) / 100;
    const wht = net === null || gross === null ? null : Math.round((gross - net) * 100) / 100;
    onChange({ ...fields, net_amount: net, gross_amount: gross, wht_amount: wht, wht_rate: 15 });
  };

  // On mobile the on-screen keyboard covers the lower fields — scroll the focused
  // input to center once the keyboard has animated in.
  const scrollIntoFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    setTimeout(() => el.scrollIntoView({ block: "center", behavior: "smooth" }), 300);
  };

  const bondUnheld = !!fields.bond_symbol && !bondOptions.some((b) => b.symbol === fields.bond_symbol);
  // The slip's own amount says how long its coupon period was. When that
  // contradicts the frequency on file, offer to fix it (lib/slipFrequency).
  const held = holdings.find((h) => h.symbol === fields.bond_symbol);
  const slipFreq = held ? frequencyFromSlip(held, fields.gross_amount, fields.pay_date) : null;
  const [fixingFreq, setFixingFreq] = useState(false);
  const [fixFreqError, setFixFreqError] = useState(false);
  const fixFrequency = async () => {
    if (!held || !slipFreq || fixingFreq) return;
    setFixingFreq(true);
    setFixFreqError(false);
    try {
      await setHoldingFrequency(held.id, slipFreq);
      notifyPortfolioChanged();
    } catch (e) {
      console.error("fix coupon frequency failed:", e);
      setFixFreqError(true);
    } finally {
      setFixingFreq(false);
    }
  };
  const [addOpen, setAddOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);

  // Auto-add-to-portfolio: when the slip's bond isn't held yet, the only piece
  // add-bond needs that the slip can't supply is the invested amount — so ask
  // just that, then create the holding (enriching coupon/dates from ThaiBMA) and
  // save the slip in one go.
  const MIN_FACE = 100_000;
  const [askFace, setAskFace] = useState(false);
  const [faceInput, setFaceInput] = useState<number>(MIN_FACE);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const { freq, ask: askFreq, setFreq } = useBondFrequency(askFace ? (fields.bond_symbol ?? null) : null);
  const autoAddAndSave = async () => {
    if (adding) return;
    if (!supabase) { setAskFace(false); onSubmit(); return; }
    if (!Number.isFinite(faceInput) || faceInput < MIN_FACE) {
      setAddError(`จำนวนเงินลงทุนขั้นต่ำ ${MIN_FACE.toLocaleString("th-TH")} บาท`);
      return;
    }
    if (!freq) return;
    setAdding(true);
    setAddError(null);
    try {
      const { data: sess } = await supabase.auth.getSession();
      const userId = sess.session?.user.app_metadata?.public_user_id as string | undefined;
      if (!userId) throw new Error("ยังไม่ได้เข้าสู่ระบบ");
      const sym = (fields.bond_symbol ?? "").toUpperCase();
      // Enrich coupon / dates from the SEC, then ThaiBMA for issues the SEC omits
      // (best-effort). Issuer stays the OCR'd Thai payer name (matches the
      // catalog naming convention).
      const info = (await fetchBondDetail(sym)) ?? (await fetchThaibmaFeature(sym));
      const cand: BondCandidate = {
        symbol: sym,
        nameTh: fields.payer_name ?? sym,
        nameEn: "",
        isin: info?.isin ?? "",
        issuer: fields.payer_name ?? sym,
        couponRate: info?.couponRate ?? null,
        maturityDate: info?.maturityDate ?? null,
        issueDate: info?.issueDate ?? null,
        termYears: info?.termYears ?? null,
        frequency: freq,
        source: "manual",
      };
      const taxId = taxDigits.length === 13 ? taxDigits : null;
      await createBondHolding(cand, faceInput, freq, "", taxId, userId);
      if (taxId) void verifyTaxId(taxId, cand.issuer, sym);
      notifyPortfolioChanged();
      setAskFace(false);
      onSubmit(); // save the slip — bond_id now resolves to the new bonds row
    } catch (e) {
      setAddError((e as Error).message);
    } finally {
      setAdding(false);
    }
  };

  // First-visit walkthrough: spotlight each field in business-flow order so the
  // user knows what to review before saving. Replayable via the header "?" button.
  const bondRef = useRef<HTMLDivElement>(null);
  const taxIdRef = useRef<HTMLDivElement>(null);
  const netRef = useRef<HTMLDivElement>(null);
  const derivedRef = useRef<HTMLDivElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const [coach, setCoach] = useState(false);
  useEffect(() => {
    if (!localStorage.getItem(TUTORIAL_KEY)) setCoach(true);
  }, []);
  const closeCoach = () => {
    localStorage.setItem(TUTORIAL_KEY, "1");
    setCoach(false);
  };
  const coachSteps: CoachStep[] = [
    {
      ref: bondRef,
      title: "รหัสหุ้นกู้",
      body: "ตรวจว่าตรงกับหุ้นกู้ที่คุณถือ ถ้า OCR อ่านผิดหรือยังไม่มีในพอร์ต แตะ “เลือกจากพอร์ต” หรือเพิ่มเข้าพอร์ตได้",
    },
    {
      ref: taxIdRef,
      title: "เลขผู้เสียภาษีของผู้จ่าย",
      body: "เลข 13 หลักของบริษัทผู้จ่ายดอกเบี้ย ใช้อ้างอิงผู้จ่ายตอนยื่นภาษี ตรวจให้ครบถ้วน",
    },
    {
      ref: netRef,
      title: "คงเหลือจ่ายจริง",
      body: "กรอกยอดเงินที่ได้รับจริงหลังหักภาษี — ช่องเดียวที่ต้องกรอก ระบบคำนวณที่เหลือให้อัตโนมัติ",
    },
    {
      ref: derivedRef,
      title: "เงินได้ & ภาษีหัก 15%",
      body: "คำนวณจากยอดคงเหลือให้อัตโนมัติ (เงินได้ = คงเหลือ ÷ 0.85) แก้เองไม่ได้ — นี่คือเครดิตภาษีของคุณ",
    },
    {
      ref: saveRef,
      title: "บันทึก",
      body: "ถูกต้องแล้วกดบันทึก ข้อมูลจะเข้า “จัดการภาษี” เป็นเครดิตหัก ณ ที่จ่าย พร้อมใช้ยื่น e-Filing",
    },
  ];

  // Pick a bond from the sheet (portfolio or SEC search) → set the code and,
  // when the payer is blank, its issuer name.
  const pickBondFromSheet = (symbol: string, name?: string) => {
    const match = bondOptions.find((b) => b.symbol.toUpperCase() === symbol.toUpperCase());
    onChange({
      ...fields,
      bond_symbol: symbol,
      payer_name: fields.payer_name || (match ? issuerName(match.symbol, match.issuer) : name ?? null),
    });
    setSheetOpen(false);
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-[#779BC6] text-[#1B1C1D]">
      {/* Header — fixed */}
      <div className="relative shrink-0 px-4 pt-5 pb-3">
        <div className="relative z-10 flex items-center gap-2">
          <button
            onClick={onRetake}
            className="flex size-10 items-center justify-center rounded-full bg-white/10 text-white"
            aria-label="ย้อนกลับ"
          >
            <IconChevronLeft size={22} />
          </button>
          <h2 className="text-base font-bold text-white">ตรวจสอบข้อมูล</h2>
          <button
            onClick={() => setCoach(true)}
            className="ml-auto flex items-center gap-1 rounded-full bg-white/15 py-1.5 pr-3 pl-2 text-xs font-bold text-white ring-1 ring-white/25 backdrop-blur active:scale-95"
            aria-label="ดูวิธีตรวจสอบข้อมูลอีกครั้ง"
          >
            <IconHelpCircle size={16} /> วิธีดู
          </button>
        </div>
        {loadError && (
          <div className="relative mt-3 flex items-center gap-1.5 rounded-xl bg-amber-500/20 px-3 py-2 text-xs font-medium text-white">
            <IconAlertTriangle size={14} className="shrink-0" /> {loadError} — ลองเปิดลิงก์ใหม่อีกครั้ง
          </div>
        )}
        {/* What the checks flagged. Each notice stays while the date it is
            about is still the one on screen, and goes once the user has
            changed it — they have looked and decided. */}
        {issues
          .filter((it) => fields.pay_date === (it.suggested ?? it.read))
          .map((it) => (
            <div
              key={it.message}
              role="alert"
              className="relative mt-3 flex items-start gap-1.5 rounded-xl bg-amber-500/25 px-3 py-2 text-xs leading-relaxed font-medium text-white"
            >
              <IconAlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{it.message}</span>
            </div>
          ))}
        {held && slipFreq && (
          <div
            role="alert"
            className="relative mt-3 flex items-start gap-1.5 rounded-xl bg-amber-500/25 px-3 py-2 text-xs leading-relaxed font-medium text-white"
          >
            <IconAlertTriangle size={14} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p>
                ยอดในสลิปตรงกับการจ่าย{FREQ_TH[slipFreq]} แต่ {held.symbol} ในพอร์ตตั้งไว้{FREQ_TH[held.couponFreq!] ?? "ไม่ตรงกัน"}
              </p>
              <button
                type="button"
                onClick={fixFrequency}
                disabled={fixingFreq}
                className="mt-2 rounded-full bg-white px-3 py-1.5 text-xs font-medium text-[#1B1C1D] transition hover:bg-white/90 disabled:opacity-60"
              >
                {fixingFreq ? "กำลังแก้…" : `แก้เป็น${FREQ_TH[slipFreq]}`}
              </button>
              {fixFreqError && <p className="mt-1.5">แก้ไม่สำเร็จ ลองใหม่อีกครั้ง</p>}
            </div>
          </div>
        )}
      </div>

      {/* Only this fields region scrolls; rounded top clips the content */}
      <div className="no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain rounded-t-3xl">
        {/* Bond + payer */}
        <div className="flex flex-col gap-4 rounded-t-3xl bg-[#F6F4F1] px-4 pt-5 pb-11">
          <div ref={bondRef}>
            <SlipField
              label="รหัสหุ้นกู้"
              value={fields.bond_symbol ?? ""}
              onChange={(v) => set("bond_symbol", v.toUpperCase() || null)}
              onFocus={scrollIntoFocus}
              placeholder="พิมพ์รหัส เช่น BRI275A"
              right={
                <button
                  onClick={() => setSheetOpen(true)}
                  className="ml-2 flex shrink-0 items-center gap-1 rounded-lg bg-[#2968A5]/10 px-2.5 py-1.5 text-xs font-medium text-[#2968A5]"
                >
                  <IconList size={14} /> เลือกจากพอร์ต
                </button>
              }
            />
            {bondUnheld && (
              <button
                onClick={() => setAddOpen(true)}
                className="mt-2 flex items-center gap-1 text-xs font-medium text-[#2968A5]"
              >
                <IconPlus size={14} /> รุ่นนี้ยังไม่มีในพอร์ต — เพิ่มเข้าพอร์ต
              </button>
            )}
          </div>
          <div ref={taxIdRef}>
            <SlipField
              label="เลขประจำตัวผู้เสียภาษีของผู้จ่าย"
              value={fields.payer_tax_id ?? ""}
              onChange={(v) => set("payer_tax_id", v.replace(/[^\d]/g, "").slice(0, 13) || null)}
              onFocus={scrollIntoFocus}
              inputMode="numeric"
              placeholder="เลข 13 หลัก"
              right={
                checkingTax ? (
                  <div className="relative ml-2 shrink-0">
                    <img src={dbdLogo} alt="" className="h-6 w-auto animate-pulse grayscale" />
                    <span className="absolute -bottom-1 -right-1 flex size-4 items-center justify-center rounded-full border-2 border-[#F6F4F1] bg-black/40 text-white">
                      <IconLoader2 size={9} className="animate-spin" />
                    </span>
                  </div>
                ) : taxVerified ? (
                  <img src={dbdVerified} alt="ยืนยันโดยกรมพัฒนาธุรกิจการค้า" className="ml-2 h-7 w-auto shrink-0" />
                ) : taxWarn ? (
                  <IconAlertTriangle size={20} className="ml-2 shrink-0 text-[#B7791F]" />
                ) : (
                  <IconInfoCircle size={20} className="ml-2 shrink-0 text-black/30" />
                )
              }
            />
            {/* Match feedback — surfaces the DBD result at OCR time */}
            {checkingTax ? (
              <p className="mt-1.5 text-[11px] text-black/45">กำลังตรวจสอบกับกรมพัฒนาธุรกิจการค้า…</p>
            ) : taxVerified ? (
              <p className="mt-1.5 text-[11px] text-[#3F7D2E]">ตรงกับชื่อผู้จ่ายในทะเบียนกรมพัฒนาธุรกิจการค้า</p>
            ) : !!liveName && !taxMatch ? (
              <div className="mt-1.5 flex flex-col gap-1.5">
                <p className="text-[11px] text-[#B7791F]">
                  เลขนี้จดทะเบียนในชื่อ “{liveName}” ไม่ตรงกับผู้จ่าย “{fields.payer_name || "—"}”
                </p>
                {/* Offer the official DBD name — applying it makes the check pass */}
                <button
                  type="button"
                  onClick={() => set("payer_name", liveName)}
                  className="flex w-fit items-center gap-1.5 rounded-lg bg-[#2968A5]/10 px-2.5 py-1.5 text-[11px] font-bold text-[#2968A5] active:scale-95"
                >
                  <IconCheck size={13} /> ใช้ชื่อ “{liveName}”
                </button>
              </div>
            ) : taxLookupFailed ? (
              <p className="mt-1.5 text-[11px] text-black/45">ระบบตรวจสอบของกรมพัฒนาธุรกิจการค้าขัดข้องชั่วคราว (ไม่ใช่ปัญหาจาก beond) — บันทึกได้ตามปกติ แล้วระบบจะตรวจสอบให้ภายหลัง</p>
            ) : liveName === null ? (
              <p className="mt-1.5 text-[11px] text-[#B7791F]">ไม่พบเลขนี้ในทะเบียนกรมพัฒนาธุรกิจการค้า</p>
            ) : null}
          </div>
        </div>

        {/* Tax banner — overlaps the card above so the rounded corners cut into
            it (no page-color gap at the corners) */}
        <div className="relative -mt-6 rounded-t-3xl bg-[#2968A5] px-6 pt-5 pb-10">
          <img src={slipArt} alt="" className="pointer-events-none absolute top-3 right-4 h-14 w-24 object-contain" />
          <p className="relative text-base font-bold text-white">การหักภาษี ณ ที่จ่าย</p>
          <p className="relative mt-1 text-xs font-medium text-white/80">
            ภาษีหัก ณ ที่จ่าย 15% · ปีภาษี <span className="font-nunito">{fields.tax_year ?? "-"}</span>
          </p>
        </div>

        {/* Amounts — user enters the amount actually received (net); gross and the
            15% tax are back-calculated (gross = net / 0.85) */}
        <div className="relative -mt-6 flex-1 rounded-t-3xl bg-[#F6F4F1] px-4 pt-5 pb-5">
          <div ref={netRef}>
            <SlipField
              label="คงเหลือจ่ายจริง"
              value={fields.net_amount ?? ""}
              onChange={setNet}
              onFocus={scrollIntoFocus}
              inputMode="decimal"
              placeholder="0.00"
              suffix={baht}
            />
          </div>
          <div ref={derivedRef} className="grid grid-cols-2 gap-x-4">
            <SlipField label="จำนวนเงินที่จ่าย" value={fields.gross_amount ?? ""} disabled placeholder="0.00" suffix={baht} />
            <SlipField label="ภาษีหัก 15%" value={fields.wht_amount ?? ""} disabled placeholder="0.00" suffix={baht} />
          </div>
        </div>
      </div>

      {/* Sticky save bar */}
      <div className="shrink-0 border-t border-black/5 bg-[#F6F4F1] px-4 pt-3 pb-4">
        {saveError && (
          <p className="mb-2 flex items-center gap-1.5 text-xs text-red-600">
            <IconAlertTriangle size={14} className="shrink-0" /> {saveError}
          </p>
        )}
        <button
          ref={saveRef}
          onClick={guardedSubmit}
          disabled={saving || checkingTax}
          className="flex h-14 w-full items-center justify-center gap-2 rounded-[14px] bg-[#2968A5]/10 text-sm font-bold text-[#2968A5] disabled:opacity-60"
        >
          {saving ? (
            <>
              <IconLoader2 size={18} className="animate-spin" /> กำลังบันทึก…
            </>
          ) : checkingTax ? (
            <>
              <IconLoader2 size={18} className="animate-spin" /> กำลังตรวจสอบเลขผู้จ่าย…
            </>
          ) : (
            "บันทึกข้อมูล"
          )}
        </button>
      </div>

      {taxIdError && (
        <TaxIdErrorSheet
          readValue={fields.payer_tax_id ?? null}
          digits={taxDigits}
          liveName={liveName}
          onClose={() => setTaxIdError(false)}
        />
      )}

      {/* Auto-add invested-amount sheet — the one field the slip can't supply. */}
      {askFace && (
        <div className="fixed inset-0 z-[130] flex flex-col justify-end" onClick={() => !adding && setAskFace(false)}>
          <div className="absolute inset-0 bg-black/50" />
          <div className="relative flex flex-col rounded-t-3xl bg-white px-6 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]" onClick={(e) => e.stopPropagation()}>
            <p className="text-lg font-bold text-[#1B1C1D]">เพิ่ม {fields.bond_symbol} เข้าพอร์ต</p>
            <p className="mt-1 text-sm text-black/60">หุ้นกู้นี้ยังไม่มีในพอร์ต — กรอกมูลค่าที่ลงทุนเพื่อบันทึกสลิปนี้</p>
            <label className="mt-4 block text-sm font-medium text-black/60">มูลค่าที่ลงทุน (บาท)</label>
            <div className="mt-1.5 flex items-center gap-2 rounded-2xl border border-black/10 bg-white px-4 py-3">
              <span className="shrink-0 text-lg text-black/40">฿</span>
              <input
                autoFocus
                inputMode="numeric"
                value={Number.isFinite(faceInput) && faceInput > 0 ? faceInput.toLocaleString("th-TH") : ""}
                onChange={(e) => {
                  const d = e.target.value.replace(/[^\d]/g, "");
                  setFaceInput(d ? Number(d) : NaN);
                }}
                placeholder="0"
                className="min-w-0 flex-1 bg-transparent font-nunito text-2xl font-medium text-[#1B1C1D] outline-none"
              />
            </div>
            {askFreq && (
              <div className="mt-4">
                <FrequencyPicker value={freq} onChange={setFreq} />
              </div>
            )}
            {addError && <p className="mt-2 text-sm text-red-600">{addError}</p>}
            <button
              onClick={autoAddAndSave}
              disabled={adding || !freq}
              className="mt-5 flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-[#2968A5] text-base font-bold text-white disabled:opacity-60"
            >
              {adding ? (
                <>
                  <IconLoader2 size={18} className="animate-spin" /> กำลังเพิ่ม…
                </>
              ) : (
                "เพิ่มเข้าพอร์ต & บันทึกสลิป"
              )}
            </button>
          </div>
        </div>
      )}

      {/* Portfolio + SEC-search bond picker (bottom sheet) */}
      <BondSheet
        open={sheetOpen}
        holdings={bondOptions}
        onPick={pickBondFromSheet}
        onClose={() => setSheetOpen(false)}
      />

      {/* Add-to-portfolio for an OCR'd bond not yet held — same flow as the web app */}
      <AddBondModal
        open={addOpen}
        initialTerm={fields.bond_symbol ?? undefined}
        onClose={() => setAddOpen(false)}
        onAdded={() => {
          notifyPortfolioChanged();
          setAddOpen(false);
        }}
      />

      {coach && <Coachmark steps={coachSteps} onDone={closeCoach} />}
    </div>
  );
}

const TUTORIAL_KEY = "beond_scan_tutorial_v1";

interface CoachStep {
  ref: React.RefObject<HTMLElement | null>;
  title: string;
  body: string;
}

// Spotlight walkthrough over the review fields. Dims the screen, cuts a hole
// around the current target (box-shadow spread), and pins a tip card near it.
// Tapping the dim area or "ถัดไป" advances; the last step ends the tour.
function Coachmark({ steps, onDone }: { steps: CoachStep[]; onDone: () => void }) {
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const step = steps[i];
  const last = i === steps.length - 1;

  // Scroll the target into view, then measure it (after the smooth scroll settles).
  useEffect(() => {
    const el = step?.ref.current;
    if (!el) {
      setRect(null);
      return;
    }
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    const t = setTimeout(() => setRect(el.getBoundingClientRect()), 320);
    return () => clearTimeout(t);
  }, [step]);

  const next = () => (last ? onDone() : setI((n) => n + 1));
  const back = () => setI((n) => Math.max(0, n - 1));

  const pad = 8;
  // Place the tip card below the target when it sits in the top half, else above.
  const below = !rect || rect.top < window.innerHeight * 0.5;
  const cardStyle: React.CSSProperties = rect
    ? below
      ? { top: rect.bottom + pad + 12 }
      : { bottom: window.innerHeight - rect.top + pad + 12 }
    : { top: "50%", transform: "translateY(-50%)" };

  return (
    <div className="fixed inset-0 z-[120]">
      {/* Dim + spotlight hole (a huge box-shadow around the cutout) */}
      {rect ? (
        <div
          className="pointer-events-none absolute rounded-xl transition-all duration-300"
          style={{
            top: rect.top - pad,
            left: rect.left - pad,
            width: rect.width + pad * 2,
            height: rect.height + pad * 2,
            boxShadow: "0 0 0 9999px rgba(11,18,32,.78)",
          }}
        />
      ) : (
        <div className="absolute inset-0 bg-[#0B1220]/80" />
      )}

      {/* Tap anywhere on the dim to advance */}
      <div className="absolute inset-0" onClick={next} />

      {/* Tip card */}
      <div
        className="absolute inset-x-4 rounded-2xl bg-white p-4 shadow-xl"
        style={cardStyle}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-1.5 flex items-center gap-2">
          <span className="grid size-6 place-items-center rounded-full bg-[#2968A5] text-[11px] font-bold text-white">
            {i + 1}
          </span>
          <p className="text-sm font-bold text-[#1B1C1D]">{step.title}</p>
          <span className="ml-auto text-[11px] font-medium text-black/35">
            {i + 1}/{steps.length}
          </span>
        </div>
        <p className="text-xs leading-relaxed text-black/60">{step.body}</p>
        <div className="mt-3 flex items-center justify-between">
          <button
            onClick={onDone}
            className="text-xs font-medium text-black/40"
          >
            ข้าม
          </button>
          <div className="flex items-center gap-2">
            {i > 0 && (
              <button
                onClick={back}
                className="rounded-full px-3 py-1.5 text-xs font-bold text-[#2968A5]"
              >
                ย้อนกลับ
              </button>
            )}
            <button
              onClick={next}
              className="flex items-center gap-1 rounded-full bg-[#2968A5] px-4 py-1.5 text-xs font-bold text-white"
            >
              {last ? "เริ่มตรวจสอบ" : "ถัดไป"}
              {!last && <IconArrowRight size={14} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Bottom-sheet bond picker: type to search the SEC catalog (same searchBonds /
// ensureCatalog path as the web add-bond flow) or tap a bond from the portfolio.
function BondSheet({
  open,
  holdings,
  onPick,
  onClose,
}: {
  open: boolean;
  holdings: BondOption[];
  onPick: (symbol: string, name?: string) => void;
  onClose: () => void;
}) {
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<BondCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      ensureCatalog();
      setTerm("");
      setResults([]);
    }
  }, [open]);

  // Debounced SEC search, aborting stale requests — mirrors AddBondModal.
  useEffect(() => {
    if (!open) return;
    if (term.trim().length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    const t = setTimeout(() => {
      searchBonds(term, controller.signal)
        .then((r) => !controller.signal.aborted && setResults(r))
        .finally(() => !controller.signal.aborted && setSearching(false));
    }, 250);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [term, open]);

  if (!open) return null;
  const showSearch = term.trim().length >= 2;

  return (
    <div className="fixed inset-0 z-[110] flex flex-col justify-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40" />
      <div
        className="relative flex max-h-[82%] flex-col rounded-t-3xl bg-white pt-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-black/15" />
        <div className="px-4 pb-3">
          <p className="mb-3 text-center text-sm font-bold text-[#43507F]">เลือกหุ้นกู้</p>
          <div className="flex items-center gap-2 rounded-xl border border-black/10 bg-[#F6F4F1] px-3 py-2.5">
            <IconSearch size={16} className="shrink-0 text-black/40" />
            <input
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="ค้นหารหัส / ชื่อบริษัท"
              className="w-full bg-transparent text-sm text-[#1A2233] outline-none"
              autoFocus
            />
          </div>
        </div>

        <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6">
          {showSearch ? (
            searching ? (
              <p className="py-6 text-center text-xs text-black/40">กำลังค้นหา…</p>
            ) : results.length === 0 ? (
              <p className="py-6 text-center text-xs text-black/40">ไม่พบหุ้นกู้</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {results.slice(0, 30).map((r) => (
                  <BondRow key={r.symbol} symbol={r.symbol} name={r.nameTh} onClick={() => onPick(r.symbol, r.nameTh)} />
                ))}
              </ul>
            )
          ) : (
            <>
              <p className="mb-2 text-xs font-medium text-black/45">หุ้นกู้ในพอร์ตของคุณ</p>
              {holdings.length === 0 ? (
                <p className="py-6 text-center text-xs text-black/40">ยังไม่มีหุ้นกู้ในพอร์ต — พิมพ์ค้นหาด้านบน</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {holdings.map((h) => (
                    <BondRow key={h.symbol} symbol={h.symbol} name={issuerName(h.symbol, h.issuer)} onClick={() => onPick(h.symbol, h.issuer)} />
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function BondRow({ symbol, name, onClick }: { symbol: string; name: string; onClick: () => void }) {
  return (
    <li>
      <button
        onClick={onClick}
        className="flex w-full items-center gap-3 rounded-2xl border border-[#E7E7E7] p-3 text-left transition-colors active:bg-[#43507F]/5"
      >
        <IssuerLogo symbol={symbol} name={name} size={34} />
        <div className="min-w-0">
          <p className="truncate font-nunito text-sm font-bold text-[#1A2233]">{symbol}</p>
          <p className="truncate text-xs text-black/55">{name}</p>
        </div>
      </button>
    </li>
  );
}

const baht = <span className="ml-1.5 shrink-0 text-[11px] font-medium text-[#1B1C1D]/80">บาท</span>;

// One OCR-review field: a label over an underlined value. Reacts to state —
//   default  → grey underline
//   focus    → blue underline (while typing)
//   disabled → faint underline + muted value (read-only derived fields)
// `right` holds a trailing control (the "เลือกจากพอร์ต" button); `suffix` a unit
// tag ("บาท") that sits inside the field with the value.
function SlipField({
  label,
  value,
  onChange,
  onFocus,
  placeholder,
  inputMode,
  disabled = false,
  right,
  suffix,
}: {
  label: string;
  value: string | number;
  onChange?: (v: string) => void;
  onFocus?: (e: React.FocusEvent<HTMLInputElement>) => void;
  placeholder?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  disabled?: boolean;
  right?: React.ReactNode;
  suffix?: React.ReactNode;
}) {
  const [focused, setFocused] = useState(false);
  const border = disabled
    ? "border-black/10"
    : focused
      ? "border-[#2968A5]"
      : "border-black/20";
  return (
    <label className="block pt-2">
      <span className="mb-1.5 block text-[11px] font-medium text-[#1B1C1D]/80">{label}</span>
      <div className={`flex items-center justify-between border-b pb-2.5 transition-colors ${border}`}>
        <input
          value={value}
          readOnly={disabled || !onChange}
          onChange={onChange ? (e) => onChange(e.target.value) : undefined}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={() => setFocused(false)}
          inputMode={inputMode}
          placeholder={placeholder}
          autoComplete="off"
          className={`w-full min-w-0 bg-transparent text-[13px] font-bold outline-none placeholder:font-normal placeholder:text-black/25 ${
            disabled ? "text-black/50" : "text-[#1B1C1D]"
          }`}
        />
        {suffix}
        {right}
      </div>
    </label>
  );
}

// ── Step: success ───────────────────────────────────────────────────────────
// First plays the "slip collected into folder" pirouette (same PaperFly + Folder3D
// as the web app), then crossfades to the success confirmation.
function DoneStep({ fields, onClose }: { fields: SlipFields; onClose: () => void }) {
  const slip: SlipPaperData = {
    id: "scan",
    symbol: fields.bond_symbol ?? "50 ทวิ",
    issuer: fields.payer_name ?? "",
    installment: "",
    wht: Math.round(Number(fields.wht_amount) || 0),
    net: Math.round(
      Number(fields.net_amount) ||
        (Number(fields.gross_amount) || 0) - (Number(fields.wht_amount) || 0),
    ),
  };

  const [phase, setPhase] = useState(0); // 0 none → 1 folder → 2 slip flies in
  const [closed, setClosed] = useState(false); // cover shuts over the landed slip
  const [done, setDone] = useState(false); // crossfade to the success confirmation
  useEffect(() => {
    const t1 = setTimeout(() => setPhase(1), 60);
    const t2 = setTimeout(() => setPhase(2), 560);
    const t3 = setTimeout(() => setClosed(true), 560 + 2600);
    const t4 = setTimeout(() => setDone(true), 560 + 3100);
    return () => { [t1, t2, t3, t4].forEach(clearTimeout); };
  }, []);

  return (
    <div className="relative flex flex-1 flex-col items-center justify-center px-8 text-center">
      {/* Folder collect animation — fades out once the slip has landed. */}
      <motion.div
        className="pointer-events-none absolute inset-0 flex items-center justify-center"
        animate={{ opacity: done ? 0 : 1 }}
        transition={{ duration: 0.4 }}
      >
        <div className="relative" style={{ width: 360, height: 420 }}>
          <div
            className="absolute z-0"
            style={{ left: "50%", top: "17%", transformOrigin: "bottom center", transform: "translateX(-50%) translateY(-70px)", opacity: phase >= 1 ? 1 : 0, transition: "opacity 500ms ease 300ms" }}
          >
            <Folder3D scale={0.72} rx={8} ry={-28} part="sheet" blank />
          </div>
          <div className="absolute inset-0" style={{ zIndex: closed ? 1 : 3 }}>
            <PaperFly play={phase >= 2} slips={[slip]} left="50%" top="17%" />
          </div>
          <div
            className="absolute z-2"
            style={{ left: "50%", top: "17%", transformOrigin: "bottom center", transform: "translateX(-50%) translateY(-70px)", opacity: phase >= 1 ? 1 : 0, transition: "opacity 500ms ease 300ms" }}
          >
            <Folder3D scale={0.72} rx={8} ry={-28} part="cover" open={phase >= 2 && !closed} />
          </div>
        </div>
      </motion.div>

      {/* Success confirmation — fades in after the slip lands. */}
      <motion.div
        className="flex flex-col items-center gap-5"
        initial={{ opacity: 0, y: 12 }}
        animate={done ? { opacity: 1, y: 0 } : { opacity: 0, y: 12 }}
        style={{ pointerEvents: done ? "auto" : "none" }}
        transition={{ duration: 0.4 }}
      >
        <div className="grid h-20 w-20 place-items-center rounded-full bg-[#12BC59]">
          <IconCheck size={44} className="text-white" />
        </div>
        <div>
          <p className="text-lg font-bold">บันทึกสำเร็จ</p>
          <p className="mt-1 text-sm text-white/70">
            บันทึกเครดิตภาษีจากใบ 50 ทวิเรียบร้อยแล้ว
          </p>
        </div>
        <button
          onClick={onClose}
          className="mt-2 rounded-2xl bg-white px-8 py-3 text-sm font-bold text-[#0B1220]"
        >
          เสร็จสิ้น
        </button>
      </motion.div>
    </div>
  );
}
