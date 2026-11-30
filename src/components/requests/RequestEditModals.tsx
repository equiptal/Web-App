"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { Dialog } from "@/components/Dialog";
import { Dropdown } from "@/components/Dropdown";
import { DatePicker } from "@/components/DatePicker";
import { CertSelect } from "@/components/create/CertSelect";
import type { SubtypeAttachmentOption } from "@/lib/contract/app";
import { requestedMinYear } from "@/lib/contract/bids";
import { SAFETY_CERTIFICATES, normalizeSafetyCert, type SafetyCertificate } from "@/lib/contract/options";
import { taxName, type Taxonomy } from "@/lib/contract/taxonomy";
import { ApiError, fetchTaxonomy, updateRequest } from "@/lib/api/client";
import { type RequestRecord } from "@/lib/contract/requests";
import { budgetLabel } from "@/lib/contract/request-fields";
import "@/components/requests/requests-proto.css";
import { CARD_FOOTER, btn } from "@/lib/ds";
import { ExcludedNationalities } from "@/components/create/ExcludedNationalities";
import { track } from "@/lib/analytics";

/** The create flow's own picker, and it takes no store — `value`, `label`, `onChange` and nothing else. */
const MapLocationPicker = dynamic(() => import("@/components/shared/GoogleMapLocationPicker"), { ssr: false });

/**
 * The bounds `updateRequestSchema` enforces (`saudiProjectLat` / `saudiProjectLng`).
 *
 * A pin outside them is a 422, and this form's save ends in a bare `catch` — so without the test
 * here the renter would press Save, watch the button settle, and be told nothing at all.
 */
const SAUDI_BOUNDS = { latMin: 16, latMax: 32.5, lngMin: 34.5, lngMax: 56 };

/**
 * The two modals that outlived the request-detail page.
 *
 * They were defined in `RequestDetail.tsx` and exported from it; that page is switched off with the
 * rest of the old requests surfaces (docs/requests-workspace-disabled.md), but these two are not part
 * of it — they are the request's edit form and its cancel confirmation, and the workspace drawer
 * raises both. Moved here verbatim rather than rebuilt: a second edit form for one request would
 * drift from this one, and the copy is asserted by tests.
 */
/**
 * What a cancel confirmation is about. A fanned-out RFQ makes the scope genuinely ambiguous — the same
 * ✕ could mean "withdraw this one line" or "withdraw all five" — so the copy AND the confirm button both
 * name it. Never let a click that meant to trim one item read as cancelling the whole RFQ.
 *  - `single`    — one request on its own detail page (`/requests/{id}`).
 *  - `all`       — a whole RFQ, every item cancellable.
 *  - `remaining` — a whole RFQ where only some items are cancellable (the rest accepted/expired/closed).
 *  - `item`      — one item inside a multi-item RFQ.
 */
export type CancelScope =
  | { kind: "single"; idLabel: string }
  | { kind: "all"; idLabel: string; total: number }
  | { kind: "remaining"; idLabel: string; total: number; count: number }
  | { kind: "item"; idLabel: string; itemLabel: string; others: number };

/**
 * Styled cancel confirmation (replaces the browser prompt), matching the app's destructive dialog —
 * and, once the act is through, the note that it happened.
 *
 * 🔴 **Three states, one box** (owner, 2026-09-20, on a request cancelled in the database while the
 * screen said nothing at all: *"no succuess message or failed mesage shown or anything so he just
 * keep trying"*). The mobile app answers the same press with a loading overlay, then either a
 * success snackbar and a jump back to My Requests, or an error snackbar carrying the backend's own
 * sentence (`request_detail_page.dart`). This is that, kept inside the box the question was asked
 * in: a tick that arrives where the question was is the answer to it, where a new layer over the
 * old one is a second thing to close.
 *
 * ⚠️ `done` is the CALLER saying the request is gone. The dialog does not dismiss itself on it:
 * closing is the renter pressing Done, and that press is what carries the reload.
 *
 * ⚠️ `canRetry` false hides the retry. A refusal that says «already accepted» or «already
 * cancelled» cannot be moved by pressing again, and a live «Try again» over one of those is what
 * turned one refused press into five.
 */
export function ConfirmCancelModal({ ar, L, busy, scope, error, canRetry = true, done, onClose, onConfirm }: { ar: boolean; L: (en: string, arr: string) => string; busy: boolean; scope: CancelScope; error?: string | null; canRetry?: boolean; done?: boolean; onClose: () => void; onConfirm: () => void }) {
  // A one-item "all" is just a single request — "All 1 items" would be nonsense.
  const s: CancelScope = scope.kind === "all" && scope.total <= 1 ? { kind: "single", idLabel: scope.idLabel } : scope;
  const id = <span className="font-semibold text-navy">{s.idLabel}</span>;
  const UNDO = L("This can’t be undone.", "لا يمكن التراجع عن هذا الإجراء.");
  const NO_BIDS = L("and suppliers can no longer bid", "ولن يتمكن المؤجّرون من تقديم عروض");

  const title = s.kind === "item" ? L("Cancel this item?", "إلغاء هذا البند؟")
    : s.kind === "remaining" ? L("Cancel remaining items?", "إلغاء البنود المتبقية؟")
    : L("Cancel this request?", "إلغاء هذا الطلب؟");

  const body = s.kind === "single" ? <>{ar ? <>الطلب {id} سيتم سحبه {NO_BIDS}. {UNDO}</> : <>Request {id} will be withdrawn {NO_BIDS}. {UNDO}</>}</>
    : s.kind === "all" ? <>{ar ? <>سيتم سحب جميع البنود ({s.total}) في {id} {NO_BIDS}. {UNDO}</> : <>All {s.total} items in {id} will be withdrawn {NO_BIDS}. {UNDO}</>}</>
    : s.kind === "remaining" ? <>{ar ? <>سيتم سحب {s.count} من {s.total} بنود في {id}. لن تتأثر البنود الأخرى ({s.total - s.count}). {UNDO}</> : <>{s.count} of {s.total} items in {id} will be withdrawn. The other {s.total - s.count} will not be affected. {UNDO}</>}</>
    : <>{ar ? <><span className="font-semibold text-navy">{s.itemLabel}</span> ({id}) سيتم سحبه{s.others > 0 ? <>. لن تتأثر البنود الأخرى في هذا الطلب ({s.others})</> : null}. {UNDO}</> : <><span className="font-semibold text-navy">{s.itemLabel}</span> ({id}) will be withdrawn{s.others > 0 ? <>. The other {s.others} {s.others === 1 ? "item" : "items"} in this request {s.others === 1 ? "is" : "are"} not affected</> : null}. {UNDO}</>}</>;

  const confirmLabel = s.kind === "item" ? L("Cancel item", "إلغاء البند")
    : s.kind === "all" ? L(`Cancel all ${s.total} items`, `إلغاء جميع البنود (${s.total})`)
    : s.kind === "remaining" ? L(`Cancel ${s.count} ${s.count === 1 ? "item" : "items"}`, `إلغاء ${s.count} من البنود`)
    : L("Cancel request", "إلغاء الطلب");

  /* The act is through, and the box says so where it asked. */
  if (done) {
    const heading = s.kind === "item" ? L("Item cancelled", "تم إلغاء البند") : L("Request cancelled", "تم إلغاء الطلب");
    return (
      <Dialog open onClose={onClose} size="sm" padded={false}>
        <div className="p-5 text-center" dir={ar ? "rtl" : "ltr"}>
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-ok-soft">
            <span className="material-icons-outlined" style={{ color: "var(--ok)", fontSize: 26 }}>check_circle</span>
          </div>
          <h3 className="text-title font-extrabold text-navy">{heading}</h3>
          {/* What CHANGED, not a congratulation: it is shut, it says so wherever it is listed, and
              nothing can bid on it now. The renter reads the consequence rather than the verb. */}
          <p className="mt-1.5 text-body leading-relaxed text-muted">
            {ar
              ? <>الطلب {id} مغلق الآن، ولم يعد بإمكان المؤجّرين تقديم عروض عليه</>
              : <>Request {id} is closed now, and suppliers can no longer bid on it</>}
          </p>
          <div className="mt-5">
            <button className={btn("primary", "md", { className: "w-full" })} onClick={onClose}>
              {L("Done", "تم")}
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  /* A refusal nothing can move: one way out, and it is not a button that will refuse again. */
  const dead = !!error && !canRetry;

  return (
    <Dialog open onClose={onClose} size="sm" padded={false}>
      <div className="p-5 text-center" dir={ar ? "rtl" : "ltr"}>
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-danger-soft">
          <span className="material-icons-outlined" style={{ color: "var(--danger)", fontSize: 26 }}>report_problem</span>
        </div>
        <h3 className="text-title font-extrabold text-navy">{title}</h3>
        <p className="mt-1.5 text-body leading-relaxed text-muted">{body}</p>
        {error && <p className="mt-3 rounded-sm bg-danger-soft px-3 py-2 text-meta font-semibold leading-relaxed text-danger-deep">{error}</p>}
        <div className="mt-5 flex gap-2.5">
          <button className={btn(dead ? "primary" : "secondary", "md", { className: dead ? "flex-1" : "flex-1 text-navy" })} disabled={busy} onClick={onClose}>
            {error ? L("Close", "إغلاق") : s.kind === "item" ? L("Keep item", "الإبقاء على البند") : L("Keep request", "الإبقاء على الطلب")}
          </button>
          {!dead && (
            <button className={btn("danger", "md", { className: "flex-1" })} disabled={busy} onClick={onConfirm}>
              {busy ? L("Cancelling…", "جارٍ الإلغاء…") : error ? L("Try again", "إعادة المحاولة") : confirmLabel}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/* ── Edit form: every field the app's create/edit wizard exposes, grouped Project / Equipment / Preferences.
   Values use the backend's canonical enums (term_options.dart) so the PATCH validates. ── */
type Opt = { v: string; en: string; ar: string };
const RENTAL_OPTS: Opt[] = [
  { v: "DAILY", en: "Daily", ar: "يومي" }, { v: "WEEKLY", en: "Weekly", ar: "أسبوعي" },
  { v: "MONTHLY", en: "Monthly", ar: "شهري" }, { v: "PER_JOB", en: "Per job", ar: "بالمهمة" },
  { v: "LONG_TERM", en: "Long term", ar: "طويل الأمد" },
];
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- kept for the hidden overtime picker
const OVERTIME_OPTS: Opt[] = [{ v: "0", en: "None", ar: "بدون" }, { v: "1.5X", en: "1.5×", ar: "1.5×" }, { v: "2X", en: "2×", ar: "2×" }];
const PAYTERMS_OPTS: Opt[] = [
  { v: "upfront", en: "Upfront", ar: "مقدماً" }, { v: "net_0", en: "Net 0", ar: "خلال 0 يوم" },
  { v: "net_30", en: "Net 30", ar: "خلال 30 يوم" }, { v: "net_60", en: "Net 60", ar: "خلال 60 يوم" },
  { v: "net_90", en: "Net 90", ar: "خلال 90 يوم" },
];
// BR-04: retired from the picker, but a request that already holds one keeps it selected (see `payTermsOpts`).
const RETIRED_PAYTERMS_OPTS: Opt[] = [
  { v: "per_day", en: "Per day", ar: "يومياً" }, { v: "end_of_job", en: "End of job", ar: "نهاية المهمة" },
];
const MAINT_OPTS: Opt[] = [{ v: "supplier", en: "Supplier", ar: "المؤجّر" }, { v: "rentee", en: "Me (renter)", ar: "أنا (المستأجر)" }];
const SLA_OPTS: Opt[] = [
  { v: "FOUR_HR", en: "4 hours", ar: "4 ساعات" }, { v: "EIGHT_HR", en: "8 hours", ar: "8 ساعات" },
  { v: "TWENTY_FOUR_HR", en: "24 hours", ar: "24 ساعة" }, { v: "FORTY_EIGHT_HR", en: "48 hours", ar: "48 ساعة" },
  { v: "SEVENTY_TWO_HR", en: "72 hours", ar: "72 ساعة" },
];
/* ~~`FULFILL_OPTS`.~~ Gone with the Fulfillment field (owner, 2026-09-01). The create canvas never
   asks it, so it is not one of the renter's answers and this form does not put it to him. Nor does
   the details list — see `request-fields.ts`. Same for Terrain, Working days/week and Payment
   method: all four are stored columns an older form or a mobile build can fill, and none is part of
   the conversation the create flow has. */
const OFFER_OPTS: Opt[] = [{ v: "24H", en: "24 hours", ar: "24 ساعة" }, { v: "48H", en: "48 hours", ar: "48 ساعة" }, { v: "72H", en: "72 hours", ar: "72 ساعة" }, { v: "1W", en: "1 week", ar: "أسبوع" }];
const OPERATOR_OPTS: Opt[] = [{ v: "YES", en: "With operator", ar: "مع مشغّل" }, { v: "NO", en: "Without operator", ar: "بدون مشغّل" }];
const FUEL_OPTS: Opt[] = [{ v: "DIESEL", en: "Diesel", ar: "ديزل" }, { v: "PETROL", en: "Petrol", ar: "بنزين" }, { v: "ELECTRIC", en: "Electric", ar: "كهربائي" }];
/* 🔴 ~~`NATIONALITY_OPTS`, a single Restricted / Any select.~~ Replaced by the excluded multi-select
   (owner, 2026-10-09, app parity). On an app request holding `excluded` + «Sudanese,Syrian», picking
   «Restricted» there kept the list and flipped its meaning to «only Sudanese or Syrian». */
const BYWHO_OPTS: Opt[] = [{ v: "rentee", en: "Me (renter)", ar: "أنا (المستأجر)" }, { v: "supplier", en: "Supplier", ar: "المؤجّر" }];

/**
 * **Edit a request — the create flow's own fields, in the create flow's own order** (owner,
 * 2026-09-01: *"make sure all fields in the edit match exactly field of the normal create request
 * flow, no more no less, and in same order — equipment then where then when then preferences"*).
 *
 * It had grown its own field set. Some of it the create canvas never asks (Terrain, Fulfillment,
 * Working days/week, Payment method), so a renter met questions here he had never been asked and
 * could not recognise; and some of what the canvas DOES ask was missing (fuel responsibility,
 * extendable). The order was its own too — Project & timing first, equipment second.
 *
 * The list below is `app-adapters.createRequestPayload`'s, read against the canvas that fills it,
 * grouped and ordered exactly as the renter met them: the machine, then where it goes, then when,
 * then how he wants to be dealt with.
 *
 * ── The conditional fields are the canvas's conditions, not new ones ────────────────────────────
 * The operator's questions appear only WITH an operator, because that is when the canvas raises the
 * operator rail; the maintenance SLA only when the supplier carries maintenance, because an SLA
 * against yourself is not a term. Copying the conditions matters as much as copying the fields — a
 * form that asks about a night shift on a machine with no operator is a different form.
 *
 * ── ~~Three fields the read payload does not carry.~~ Wrong, and worth recording ─────────────
 * (owner, 2026-09-01: *"in request details these are shown so why in edit it cant"*)
 *
 * The claim was that `workType`, the F.A.T split and the certificate list could not be prefilled
 * because `RequestItem` does not name them. `RequestItem` is a DESCRIPTION, not a filter:
 * `mapRequestDetail` spreads the raw record and whitelists nothing, so every column the backend
 * returns reaches this component whether the interface mentions it or not. The interface was
 * incomplete; it names them now.
 *
 * The certificate list was the sharpest of it: the details modal has always PRINTED it, off the same
 * record this form reads, while this form passed it through untouched.
 *
 * ── What this form may change, and the one thing it may not (owner, 2026-09-14) ─────────────────
 * *"follow the app, all fields editable except taxonomy right"* — and the app draws that line in one
 * place only. `bug/post-bid-request-editing.md` pin 3, enforced twice over there: `equipment_step`
 * refuses the category picker and the ✕/+ in edit mode, and `_onEquipmentItemUpdated` copies the OLD
 * `categoryId` and `subtypeId` back over any incoming item as the backstop. Its own comment says the
 * rest out loud: *"every other field on the item (units, attachments, operator settings, etc.) stays
 * freely editable"*.
 *
 * So the lock here is the CATEGORY and the TYPE, and nothing else:
 *  · **SIZE is editable**, because it is in the app. `_onEquipmentItemUpdated` restores two ids and
 *    not `capacityId`, and the capacity chooser renders on `caps.length >= 2 && !isDirect` with no
 *    edit-mode condition at all. A 20-ton excavator becoming a 30-ton one is the same machine asked
 *    for in a different size; changing WHAT machine it is, is not.
 *  · **The SITE is editable**, through the create flow's own map picker.
 *    ~~«READ-ONLY: a text box here would edit the words while leaving the coordinates.»~~ That was
 *    true of a text box and was the wrong conclusion to draw from it: the app moves the pin in its
 *    own wizard (`projectLat` / `projectLng` / `projectAddressLabel` all ride its edit PATCH), and
 *    `updateRequestSchema` has always accepted the three. The picker writes all three together, so
 *    the words and the point can never part — which is the fault that ruling was protecting against.
 *  · Adding or removing an EQUIPMENT is not offered, which matches the app and is what this modal
 *    already did: it edits the one fanned-out item it was opened on.
 */
export function EditRequestModal({ r, ar, L, onClose, onSaved, siblingIds }: { r: RequestRecord; ar: boolean; L: (en: string, arr: string) => string; onClose: () => void; onSaved: () => void; siblingIds?: string[] }) {
  const s = (v: unknown) => (v == null ? "" : String(v));
  const it = r.equipmentItems?.[0];

  // ── Equipment ──
  /**
   * Off-catalogue: the line has no taxonomy, and the renter's own name is the only thing that says
   * what the machine is — so it is the one equipment field this modal can offer him to edit.
   * `isUndefined` is the backend's derived flag; the ids come back as the empty string on such a
   * line and must never be read as a value.
   */
  const offCatalogue = it?.isUndefined === true;
  const [customName, setCustomName] = useState(s(it?.customEquipmentName));
  const [units, setUnits] = useState(s(it?.numberOfUnits ?? 1));
  const [operator, setOperator] = useState(s(it?.operatorIncluded ?? "NO"));
  /* Both columns, as stored. ~~Only `operatorNationality`~~: the item is REPLACED by the save below,
     so the list it did not send was deleted by every edit. */
  const [nationality, setNationality] = useState<{ mode: string | null; custom: string | null }>({
    mode: it?.operatorNationality ?? null,
    custom: it?.operatorNationalityCustom ?? null,
  });
  const [nightShift, setNightShift] = useState(!!it?.nightShiftRequired);
  /* The SPLIT, which is what create asks: food and accommodation are two answers. `fatRequired` is
     the deprecated rollup and is DERIVED from them on save, never set beside them. Falling back to
     the rollup keeps a request created before the split opening on what it actually holds. */
  const [fatFood, setFatFood] = useState((it?.fatFood ?? it?.fatRequired) ? "supplier" : "rentee");
  const [fatStay, setFatStay] = useState((it?.fatAccommodationTransport ?? it?.fatRequired) ? "supplier" : "rentee");
  const [fuel, setFuel] = useState(s(it?.fuelTypePreference ?? "DIESEL"));
  /** `dieselIncluded` IS the fuel-responsibility answer: true ⇒ the supplier carries it. */
  const [fuelBy, setFuelBy] = useState(it?.dieselIncluded ? "supplier" : "rentee");
  const [minYear, setMinYear] = useState(s(requestedMinYear((it ?? {}) as unknown as Record<string, unknown>)));
  const [mob, setMob] = useState(it?.mobilizationByRentee ? "rentee" : "supplier");
  const [demob, setDemob] = useState(it?.demobilizationByRentee ? "rentee" : "supplier");
  const [workType, setWorkType] = useState(s(it?.workType));
  const [attachments, setAttachments] = useState<string[]>(it?.attachmentIds ?? []);
  /**
   * That subtype's attachment catalogue, so the ids on the item can be NAMED.
   *
   * The canvas's own `useItemAttachments` reads the same endpoint, with one difference that matters
   * here: it applies the admin's `preSelected` defaults when nothing is chosen. That is right for a
   * machine being described for the first time and wrong for one being corrected. A request the
   * renter deliberately left without attachments must not gain them by opening this form.
   */
  const [attachOptions, setAttachOptions] = useState<SubtypeAttachmentOption[]>([]);
  const subtypeId = it?.subtypeId ?? null;
  useEffect(() => {
    if (!subtypeId) return;
    let live = true;
    fetch(`/api/equipment/attachments/${encodeURIComponent(subtypeId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : []))
      .then((list: SubtypeAttachmentOption[]) => live && setAttachOptions(Array.isArray(list) ? list : []))
      .catch(() => live && setAttachOptions([]));
    return () => {
      live = false;
    };
  }, [subtypeId]);
  const [certs, setCerts] = useState<SafetyCertificate[]>(
    // Normalised first: the record stores TÜV (SASO) as `tuv_saso`, the chip is `tuv-saso`.
    (it?.safetyCertifications ?? [])
      .map((c) => normalizeSafetyCert(c))
      .filter((c): c is SafetyCertificate => (SAFETY_CERTIFICATES as readonly string[]).includes(c)),
  );
  const [itemNotes, setItemNotes] = useState(s(it?.additionalNotes));

  /**
   * The SIZE, and the catalogue it is chosen from.
   *
   * Only the sizes under THIS item's own subtype: the type is locked, so every other branch of the
   * taxonomy is unreachable from here and listing it would offer a pick the save would have to
   * refuse. Off-catalogue lines have no subtype at all and get no control.
   */
  const [capacityId, setCapacityId] = useState(s(it?.capacityId));
  const [taxonomy, setTaxonomy] = useState<Taxonomy | null>(null);
  useEffect(() => {
    if (offCatalogue || !it?.subtypeId) return;
    let live = true;
    fetchTaxonomy()
      .then((tree) => live && setTaxonomy(tree))
      .catch(() => live && setTaxonomy(null));
    return () => {
      live = false;
    };
  }, [offCatalogue, it?.subtypeId]);
  const sizeOpts: Opt[] = useMemo(() => {
    if (!taxonomy || !it?.subtypeId) return [];
    const sub = taxonomy.flatMap((c) => c.subcategories).find((sc) => sc.id === it.subtypeId);
    /* The same label in both columns: `Sel` picks by `ar`, and `taxName` has already chosen the
       reader's language off `nameAr`. Writing the English into `en` and the Arabic into `ar` would
       need two lookups to say one thing. */
    return (sub?.measurements ?? []).map((m) => {
      const n = taxName(m, ar ? "ar" : "en");
      return { v: m.id, en: n, ar: n };
    });
  }, [taxonomy, it?.subtypeId, ar]);

  // ── Where ──
  /**
   * The pin and the words it resolved to, moved together.
   *
   * `projectLat` / `projectLng` arrive as Prisma decimals and `mapRequestDetail` has already turned
   * them into numbers (`coord`), so nothing here re-parses them.
   */
  const [lat, setLat] = useState<number | null>(r.projectLat ?? null);
  const [lng, setLng] = useState<number | null>(r.projectLng ?? null);
  const [addressLabel, setAddressLabel] = useState(s(r.projectAddressLabel));
  const pinMoved = lat !== (r.projectLat ?? null) || lng !== (r.projectLng ?? null);
  const outsideSaudi =
    lat != null &&
    lng != null &&
    (lat < SAUDI_BOUNDS.latMin || lat > SAUDI_BOUNDS.latMax || lng < SAUDI_BOUNDS.lngMin || lng > SAUDI_BOUNDS.lngMax);

  // ── When ──
  const [startDate, setStartDate] = useState(s(r.startDate).slice(0, 10));
  const [endDate, setEndDate] = useState(s(r.endDate).slice(0, 10));
  const [rentalType, setRentalType] = useState(s(r.rentalType));
  const [extendable, setExtendable] = useState(!!(r as Record<string, unknown>).extendable);
  const [hours, setHours] = useState(s(r.workingHoursPerDay));
  // const [overtime, setOvertime] = useState(s((r as Record<string, unknown>).overtimeRate)); // retired with the field

  // ── Preferences ──
  const [payTerms, setPayTerms] = useState(s(r.paymentTerms));
  // Judged from the stored value, not the live one: the retired option stays in the list until the renter
  // saves another, so picking a different term and changing their mind still works.
  const retiredPayTerm = RETIRED_PAYTERMS_OPTS.find((o) => o.v === s(r.paymentTerms));
  const payTermsOpts = retiredPayTerm ? [retiredPayTerm, ...PAYTERMS_OPTS] : PAYTERMS_OPTS;
  const [maint, setMaint] = useState(s(r.maintenanceResponsibility));
  const [sla, setSla] = useState(s((r as Record<string, unknown>).breakdownResponseSla));
  const [budget, setBudget] = useState(s(r.budgetCeiling));
  const [offer, setOffer] = useState(s((r as Record<string, unknown>).offerDuration));
  const [verifiedOnly, setVerifiedOnly] = useState(!!(r as Record<string, unknown>).verifiedSuppliersOnly);
  const [subletting, setSubletting] = useState(!!(r as Record<string, unknown>).subletting);
  const [notes, setNotes] = useState(s(r.additionalNotes));
  const [busy, setBusy] = useState(false);

  /** The canvas raises the operator rail only with an operator, so these follow it. */
  const withOperator = operator === "YES";
  /** An SLA against yourself is not a term — the canvas hides it for the same reason. */
  const supplierMaintains = maint === "supplier";
  /* Work type is crane-only on the canvas (`equipment_step.dart` `_isCraneSelected`, mirrored in
     `hooks.ts`), and the test there is the subtype's NAME. The record carries that name, so the same
     test works here without loading the taxonomy. */
  const isCrane = (it?.subtypeName ?? "").toLowerCase().includes("crane");

  /** A window that runs backwards. The `min`/`max` above stop a picked date; this stops a typed one,
   *  and a request that already holds a reversed pair from before either guard existed. */
  const datesReversed = !!startDate && !!endDate && startDate > endDate;

  async function save() {
    if (datesReversed || outsideSaudi) return;
    setBusy(true);
    const patch: Record<string, unknown> = {};
    /* The three move together or not at all. Sending a label without the point would leave the words
       naming one place and every distance, pin and supplier match computed from another — which is
       exactly why this was read-only before there was a picker here. */
    if (lat != null && lng != null) {
      patch.projectLat = lat;
      patch.projectLng = lng;
      if (addressLabel.trim()) patch.projectAddressLabel = addressLabel.trim().slice(0, 500);
    }
    if (rentalType) patch.rentalType = rentalType;
    if (startDate) patch.startDate = new Date(`${startDate}T00:00:00Z`).toISOString();
    if (endDate) patch.endDate = new Date(`${endDate}T00:00:00Z`).toISOString();
    patch.extendable = extendable;
    if (hours) patch.workingHoursPerDay = Number(hours);
    // if (overtime) patch.overtimeRate = overtime; // retired — an edit no longer restates it
    if (payTerms) patch.paymentTerms = payTerms;
    if (maint) patch.maintenanceResponsibility = maint;
    /* Cleared rather than left behind when the renter hands maintenance back to himself: the field
       is hidden at that point, and a stale SLA would go on being sent by a form that no longer
       shows it. */
    patch.breakdownResponseSla = supplierMaintains && sla ? sla : undefined;
    if (budget) patch.budgetCeiling = Number(budget);
    if (offer) patch.offerDuration = offer;
    patch.verifiedSuppliersOnly = verifiedOnly;
    patch.subletting = subletting;
    patch.additionalNotes = notes;
    /* The single fanned-out item — PATCH replaces it, so send the full shape (ids kept).

       ⚠️ An OFF-CATALOGUE line has no ids at all (they read back as `""`), so the old guard was
       false for it and this modal silently sent NO item at all: every equipment edit on such a
       request — quantity, operator, fuel, dates' neighbours — appeared to save and went nowhere.
       It now sends the item with the renter's NAME in place of the three ids, the same shape the
       create endpoint takes. */
    if (offCatalogue || (it?.categoryId && it.subtypeId && it.capacityId)) {
      patch.equipmentItems = [{
        ...(offCatalogue
          ? { customEquipmentName: customName.trim().slice(0, 120) }
          /* Category and type are read back off the RECORD and never off a control: they are the
             one thing this form may not change (pin 3). The SIZE is the renter's, and falls back to
             the stored one while the catalogue has not loaded. */
          : { categoryId: it!.categoryId as string, subtypeId: it!.subtypeId as string, capacityId: capacityId || (it!.capacityId as string) }),
        numberOfUnits: Number(units) || 1,
        operatorIncluded: operator || "NO",
        fuelTypePreference: fuel || "DIESEL",
        mobilizationByRentee: mob === "rentee",
        demobilizationByRentee: demob === "rentee",
        // Only meaningful for a burnt fuel, exactly as `toDieselIncluded` decides it on create.
        ...(fuel === "DIESEL" || fuel === "PETROL" ? { dieselIncluded: fuelBy === "supplier" } : {}),
        // Back to the stored spelling (`tuv-saso` → `tuv_saso`, what the app and create send).
        safetyCertifications: certs.map((c) => (c === "tuv-saso" ? "tuv_saso" : c)),
        ...(isCrane && workType.trim() ? { workType: workType.trim().slice(0, 255) } : {}),
        attachmentIds: attachments,
        /* Passed through, not edited: nothing in the product asks for these, and the item is
           REPLACED by this patch, so leaving them out would delete whatever the parse found. */
        ...(it.customAttachments?.length ? { customAttachments: it.customAttachments } : {}),
        /* The operator's own answers go only with an operator, and are cleared without one — the
           same rule the canvas applies by not asking them.

           `fatRequired` is DERIVED from the two split answers, exactly as `app-adapters` derives it
           on create. Setting it independently is what produces `fat_required = true` with both split
           columns null: an impossible state that the admin surfaces read as "F.A.T included" while
           the bid form, which reads the split, shows nothing at all. */
        ...(withOperator
          ? {
              fatFood: fatFood === "supplier",
              fatAccommodationTransport: fatStay === "supplier",
              fatRequired: fatFood === "supplier" || fatStay === "supplier",
              nightShiftRequired: nightShift,
              ...(nationality.mode ? { operatorNationality: nationality.mode } : {}),
              ...(nationality.mode && nationality.custom ? { operatorNationalityCustom: nationality.custom } : {}),
            }
          : {
              fatFood: undefined,
              fatAccommodationTransport: undefined,
              fatRequired: undefined,
              nightShiftRequired: undefined,
              operatorNationality: undefined,
              operatorNationalityCustom: undefined,
            }),
        /* Posted under the deprecated alias, which is what the backend coalesces and what the create
           adapter also sends (`maxEquipmentAge: toManufactureYear(...)`). It is a manufacture YEAR
           despite the name; `requestedMinYear` is how it is read back. */
        ...(minYear ? { maxEquipmentAge: Number(minYear) } : {}),
        ...(itemNotes ? { additionalNotes: itemNotes } : {}),
      }];
    }
    try {
      await updateRequest(r.id, patch);
      // Group edit: apply the SHARED (non-equipment) fields to the other member requests too, so a
      // multi-item RFQ's project/preferences stay in sync without overwriting each item's equipment.
      if (siblingIds && siblingIds.length) {
        const shared = { ...(patch as Record<string, unknown>) };
        delete shared.equipmentItems;
        if (Object.keys(shared).length) await Promise.all(siblingIds.map((sid) => updateRequest(sid, shared).catch(() => {})));
      }
      // The app's name; only the changed field NAMES, never their values.
      track("request_edited", {
        request_id: r.id,
        changed_fields: Object.keys(patch as Record<string, unknown>),
        group_size: (siblingIds?.length ?? 0) + 1,
      });
      onSaved();
    } catch (e) {
      track("request_edit_failed", {
        request_id: r.id,
        error_code: e instanceof ApiError ? (e.backendCode ?? e.kind) : "unknown",
      });
      setBusy(false);
    }
  }

  const fld = "mt-1 h-[42px] w-full rounded-md border border-border bg-surface2 px-3 text-body outline-0";
  const lbl = "text-meta font-semibold text-navy-mid";
  const Sel = ({ label, value, onChange, opts }: { label: string; value: string; onChange: (v: string) => void; opts: Opt[] }) => (
    <label><span className={lbl}>{label}</span>
      {/* One `Sel` feeds every list in these modals, so this is the whole file's worth of
          dropdowns (owner, 2026-08-31: one dropdown across the product). */}
      <Dropdown
        label={label}
        placeholder="—"
        value={value || null}
        onChange={onChange}
        options={opts.map((o) => ({ value: o.v, label: ar ? o.ar : o.en }))}
      />
    </label>
  );
  const Num = ({ label, value, onChange, min, max }: { label: string; value: string; onChange: (v: string) => void; min?: number; max?: number }) => (
    <label><span className={lbl}>{label}</span><input type="number" min={min} max={max} className={fld} value={value} onChange={(e) => onChange(e.target.value)} /></label>
  );
  const Chk = ({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) => (
    <label className="flex items-center gap-2 py-1.5 text-body font-semibold text-navy">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-brand" />{label}
    </label>
  );
  const SecH = ({ icon, children }: { icon: string; children: ReactNode }) => (
    <div className="mb-2 mt-4 flex items-center gap-1.5 text-body font-extrabold text-navy first:mt-0">
      <span className="material-icons-outlined" style={{ fontSize: 18, color: "var(--brand)" }}>{icon}</span>{children}
    </div>
  );

  return (
    <Dialog open onClose={onClose} size="lg" title={L("Edit request", "تعديل الطلب")} padded={false}>
      <div dir={ar ? "rtl" : "ltr"}>
        <div className="px-5 py-4">
          {/* ── 1 · Equipment ── */}
          <SecH icon="construction">{L("Equipment", "المعدات")}</SecH>
          {/* Off-catalogue: the machine's name is the renter's own text, so it is editable here and
              nowhere else. An ordinary line's taxonomy stays uneditable, as it always has been. */}
          {offCatalogue && (
            <label className="mb-3 block">
              <span className={lbl}>{L("Equipment name", "اسم المعدة")}</span>
              <input
                className={fld}
                value={customName}
                maxLength={120}
                placeholder={L("Name the machine you need", "اكتب اسم المعدة التي تحتاجها")}
                onChange={(e) => setCustomName(e.target.value)}
              />
            </label>
          )}
          <div className="grid grid-cols-2 gap-3">
            {/* The app's own condition: two or more sizes under this type. One size is not a choice,
                and a dropdown holding the only answer reads as a control that does nothing. */}
            {sizeOpts.length >= 2 && (
              <Sel label={L("Size", "الحجم")} value={capacityId} onChange={setCapacityId} opts={sizeOpts} />
            )}
            <Num label={L("Quantity", "الكمية")} value={units} onChange={setUnits} min={1} />
            <Sel label={L("Operator", "المشغّل")} value={operator} onChange={setOperator} opts={OPERATOR_OPTS} />
            {withOperator && (
              <>
                <div className="col-span-2">
                  <ExcludedNationalities
                    mode={nationality.mode}
                    custom={nationality.custom}
                    original={{ mode: it?.operatorNationality, custom: it?.operatorNationalityCustom }}
                    onChange={setNationality}
                  />
                </div>
                {/* Two answers, as the operator rail asks them. One control covering both was this
                    form's own invention. */}
                <Sel label={L("Food by", "الطعام من قبل")} value={fatFood} onChange={setFatFood} opts={BYWHO_OPTS} />
                <Sel label={L("Accommodation and transport by", "السكن والمواصلات من قبل")} value={fatStay} onChange={setFatStay} opts={BYWHO_OPTS} />
              </>
            )}
            <Sel label={L("Fuel type", "نوع الوقود")} value={fuel} onChange={setFuel} opts={FUEL_OPTS} />
            {/* Only a burnt fuel has a bill to carry — the canvas asks it on the same condition. */}
            {(fuel === "DIESEL" || fuel === "PETROL") && (
              <Sel label={L("Fuel by", "الوقود من قبل")} value={fuelBy} onChange={setFuelBy} opts={BYWHO_OPTS} />
            )}
            <Num label={L("Min. equipment year", "أقدم سنة صنع")} value={minYear} onChange={setMinYear} min={1990} max={2030} />
            <Sel label={L("Delivery (mobilization) by", "التوصيل من قبل")} value={mob} onChange={setMob} opts={BYWHO_OPTS} />
            <Sel label={L("Return (demobilization) by", "الإرجاع من قبل")} value={demob} onChange={setDemob} opts={BYWHO_OPTS} />
          </div>
          {withOperator && <Chk label={L("Night shift required", "يتطلب وردية ليلية")} value={nightShift} onChange={setNightShift} />}
          {/* The same picker the canvas uses, so the two surfaces cannot offer different lists.
              `touched` is true: this request has already been submitted, so an empty list is the
              renter's answer, not a question he has yet to reach. */}
          <div className="mt-2">
            <span className={lbl}>{L("Safety certificates", "شهادات السلامة")}</span>
            <div className="mt-1"><CertSelect values={certs} touched onChange={setCerts} /></div>
          </div>
          {/* Hidden entirely when this subtype has no admin-defined attachments, which is the
              canvas's own rule (MREQ-AC-22): an empty picker is a question with no answers. */}
          {attachOptions.length > 0 && (
            <div className="mt-2">
              <span className={lbl}>{L("Attachments", "الملحقات")}</span>
              <div className="mt-1 flex flex-wrap gap-2">
                {attachOptions.map((a) => {
                  const on = attachments.includes(a.id);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() =>
                        setAttachments((prev) => (prev.includes(a.id) ? prev.filter((x) => x !== a.id) : [...prev, a.id]))
                      }
                      className={`rounded-md border px-3 py-1.5 text-body font-semibold transition ${
                        on ? "border-brand bg-brand-soft text-brand-deep" : "border-border bg-surface text-navy hover:bg-surface2"
                      }`}
                    >
                      {ar ? a.nameAr || a.name : a.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {/* Crane-only, as the canvas has it. */}
          {isCrane && (
            <label className="mt-2 block"><span className={lbl}>{L("Work type", "نوع العمل")}</span>
              <input className={fld} value={workType} maxLength={255} onChange={(e) => setWorkType(e.target.value)} />
            </label>
          )}
          <label className="mt-1 block"><span className={lbl}>{L("Equipment notes", "ملاحظات المعدة")}</span>
            <textarea rows={2} className="mt-1 w-full rounded-md border border-border bg-surface2 p-3 text-body outline-0" value={itemNotes} onChange={(e) => setItemNotes(e.target.value)} />
          </label>

          {/* ── 2 · Where — the pin, as the app edits it. See the note on this component. ── */}
          <SecH icon="place">{L("Where", "الموقع")}</SecH>
          {/* `onResolveLabel` fires when the picker geocodes the label it was given and drops the pin
              itself — a request made before coordinates were stored still has words, and this is what
              turns them into a point without asking the renter to retype his own address. */}
          <MapLocationPicker
            value={lat != null && lng != null ? { lat, lng } : null}
            label={addressLabel || undefined}
            onResolveLabel={(la, ln) => {
              setLat(la);
              setLng(ln);
            }}
            onChange={(la, ln, address) => {
              setLat(la);
              setLng(ln);
              if (address) setAddressLabel(address);
            }}
            hideAddress
          />
          <p className="mt-2 rounded-md border border-border bg-surface2 px-3 py-2.5 text-body text-navy">
            {addressLabel || L("No site on this request", "لا موقع على هذا الطلب")}
          </p>
          {outsideSaudi ? (
            <p className="mt-1 text-meta font-semibold text-danger">
              {L("That pin is outside Saudi Arabia. Move it back to save.", "هذا الموقع خارج السعودية. حرّكه داخلها لتتمكن من الحفظ.")}
            </p>
          ) : pinMoved ? (
            <p className="mt-1 text-meta text-brand-deep">
              {L(
                "Moving the site changes which suppliers match and every distance on this request.",
                "تغيير الموقع يغيّر المورّدين المطابقين وكل المسافات في هذا الطلب.",
              )}
            </p>
          ) : null}

          {/* ── 3 · When ── */}
          <SecH icon="event">{L("When", "التوقيت")}</SecH>
          <div className="grid grid-cols-2 gap-3">
            {/* Each end bounds the other, as the numeric fields on this same row already bound
                themselves (owner, 2026-08-25). Save is blocked too — see `datesReversed`.
                Since 2026-10-04 by refusing the pick with a red note in the calendar, not by greying
                days out, which a renter read as a broken field. See `DatePicker`. */}
            <label><span className={lbl}>{L("Start date", "تاريخ البدء")}</span>
              <DatePicker value={startDate || null} notAfter={endDate || null} label={L("Start date", "تاريخ البدء")} triggerClass={fld}
                conflict={L("Start can't be on or after the end date", "لا يمكن أن يكون تاريخ البداية في يوم النهاية أو بعده")}
                onChange={(v) => setStartDate(v ?? "")} />
            </label>
            <label><span className={lbl}>{L("End date", "تاريخ الانتهاء")}</span>
              <DatePicker value={endDate || null} notBefore={startDate || null} label={L("End date", "تاريخ الانتهاء")} triggerClass={fld}
                conflict={L("End can't be on or before the start date", "لا يمكن أن يكون تاريخ النهاية في يوم البداية أو قبله")}
                onChange={(v) => setEndDate(v ?? "")} />
            </label>
            <Sel label={L("Rental basis", "أساس الإيجار")} value={rentalType} onChange={setRentalType} opts={RENTAL_OPTS} />
            <Num label={L("Working hours/day", "ساعات العمل/يوم")} value={hours} onChange={setHours} min={1} max={24} />
            {/* <Sel label={L("Overtime rate", "معدل العمل الإضافي")} value={overtime} onChange={setOvertime} opts={OVERTIME_OPTS} /> */}
          </div>
          <Chk label={L("Extendable", "قابل للتمديد")} value={extendable} onChange={setExtendable} />

          {/* ── 4 · Preferences ── */}
          <SecH icon="tune">{L("Preferences", "التفضيلات")}</SecH>
          <div className="grid grid-cols-2 gap-3">
            <Sel label={L("Payment terms", "شروط الدفع")} value={payTerms} onChange={setPayTerms} opts={payTermsOpts} />
            <Sel label={L("Maintenance by", "الصيانة من قبل")} value={maint} onChange={setMaint} opts={MAINT_OPTS} />
            {supplierMaintains && (
              <Sel label={L("Breakdown response", "زمن الاستجابة للأعطال")} value={sla} onChange={setSla} opts={SLA_OPTS} />
            )}
            {/* THIS machine's budget: an edit is of one posted request, which is one machine. Its period
                follows the rental basis chosen above, live. */}
            <Num label={`${budgetLabel(rentalType, L)} · ${L("SAR", "ر.س")}`} value={budget} onChange={setBudget} min={0} />
            <Sel label={L("Offer validity", "صلاحية العرض")} value={offer} onChange={setOffer} opts={OFFER_OPTS} />
          </div>
          <Chk label={L("Verified suppliers only", "المؤجّرون الموثّقون فقط")} value={verifiedOnly} onChange={setVerifiedOnly} />
          <Chk label={L("Allow subletting", "السماح بالتأجير من الباطن")} value={subletting} onChange={setSubletting} />
          <label className="mt-1 block"><span className={lbl}>{L("Additional notes", "ملاحظات إضافية")}</span>
            <textarea rows={3} className="mt-1 w-full rounded-md border border-border bg-surface2 p-3 text-body outline-0" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>

        <div className={CARD_FOOTER}>
          <button className={btn("secondary", "md", { className: "text-navy" })} onClick={onClose}>{L("Cancel", "إلغاء")}</button>
          {datesReversed && (
            <span className="me-auto text-meta font-semibold text-danger">
              {L("End date is before the start date.", "تاريخ الانتهاء يسبق تاريخ البدء.")}
            </span>
          )}
          <button className="rounded-sm bg-brand px-5 py-2.5 text-body font-semibold text-white disabled:bg-disabled-bg disabled:text-disabled-fg" disabled={busy || datesReversed || outsideSaudi} onClick={save}>{busy ? L("Saving…", "جارٍ الحفظ…") : L("Save changes", "حفظ التغييرات")}</button>
        </div>
      </div>
    </Dialog>
  );
}