import { AlertTriangle, ClipboardPlus, FileText, HeartPulse, Pill, Printer, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { SearchableSelect, type SearchableSelectOption } from "@/components/ui/searchable-select";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { RegistryError, errorMessage, withQuery } from "@/lib/patients-api";
import { clinicalRequest } from "@/lib/clinical-api";
import { useDebouncedValue } from "@/hooks/use-registry";
import { useGetIdentity } from "@refinedev/core";
import PageLoader from "@/components/PageLoader";
import type { SetupRecord } from "@/types/domain";
import { fetchMe } from "@/providers/me";

type VisitRow = {
  visit: { id: string; visitType: string; payerType: string; currentUnitId: string | null; openedAt: string; status: string };
  billing: { status: string; balance: string; settled: boolean };
  patientName: string;
  sex: string | null;
  dateOfBirth: string | null;
  phone: string | null;
  unitName: string | null;
};
type Unit = { id: string; code: string; name: string };
type EwsPolicy = { id: string; code: string; name: string; version: number; active: boolean; effectiveFrom: string };
type TriageRow = {
  id: string;
  assessedAt: string;
  triageCategory: string;
  chiefComplaint: string;
  isolationRequired: boolean;
  pregnant: boolean | null;
  mobility: string | null;
  notes: string | null;
  vitals: {
    recordedAt: string;
    temperatureC: string | null;
    pulseBpm: number | null;
    respRate: number | null;
    systolic: number | null;
    diastolic: number | null;
    spo2: number | null;
    weightKg: string | null;
    heightCm: string | null;
    painScore: number | null;
    bloodGlucoseMmol: string | null;
    gcs: number | null;
    avpu: string | null;
    muacCm: string | null;
    ewsScore: number | null;
    ewsBand: string | null;
  } | null;
};
const formatTriageObservations = (vitals: TriageRow["vitals"]): Array<[string, string | number]> => {
  if (!vitals) return [];
  return [
    ["Temperature", vitals.temperatureC == null ? null : `${vitals.temperatureC} °C`],
    ["Pulse", vitals.pulseBpm == null ? null : `${vitals.pulseBpm} /min`],
    ["Respiratory rate", vitals.respRate == null ? null : `${vitals.respRate} /min`],
    ["Blood pressure", vitals.systolic == null || vitals.diastolic == null ? null : `${vitals.systolic}/${vitals.diastolic} mmHg`],
    ["SpO₂", vitals.spo2 == null ? null : `${vitals.spo2}%`],
    ["Weight", vitals.weightKg == null ? null : `${vitals.weightKg} kg`],
    ["Height", vitals.heightCm == null ? null : `${vitals.heightCm} cm`],
    ["Pain score", vitals.painScore],
    ["Blood glucose", vitals.bloodGlucoseMmol == null ? null : `${vitals.bloodGlucoseMmol} mmol/L`],
    ["GCS", vitals.gcs],
    ["AVPU", vitals.avpu],
    ["MUAC", vitals.muacCm == null ? null : `${vitals.muacCm} cm`],
  ].filter((entry): entry is [string, string | number] => entry[1] !== null);
};
type EncounterRecord = {
  id: string;
  visitId: string;
  status: string;
  disposition: string | null;
  followUpDate: string | null;
  chiefComplaint: string | null;
  notes: Array<{ id: string; noteType: string; body: string; version: number; status: string; amendsId: string | null }>;
  diagnoses: Array<{ id: string; icd10Code: string; codeSystem: string; description: string; diagnosisType: string; certainty: string; status: string }>;
  vitals: Array<{ id: string; recordedAt: string; ewsScore: number | null; ewsBand: string | null; pulseBpm: number | null; temperatureC: string | null; spo2: number | null }>;
  orders: Array<{ id: string; orderType: string; status: string; priority: string; clinicalIndication: string | null; paymentRequired: boolean; paymentClearedAt: string | null }>;
  prescriptions: Array<{ id: string; rxNo: string; status: string; validUntil: string | null; items: Array<{ id: string; drugId: string; dose: string; doseUnit: string; frequencyCode: string; route: string; quantityPrescribed: string }> }>;
};
type SearchOption = { id: string; label: string; description?: string; route?: string | null; searchTerm?: string; serviceItemId?: string | null };
type DiagnosisType = "PRIMARY" | "SECONDARY" | "DIFFERENTIAL";
type SafetyAlert = { code: string; message: string };
type SafetyOverride = { code: string; reason: string };
type SafetyRequest = (overrides: SafetyOverride[]) => Promise<void>;
type PendingSafetyRequest = {
  operation: SafetyRequest;
  originatingVisitId: string;
  selectionGeneration: number;
};
type TaskRow = {
  task: { id: string; description: string; status: string; priority: string; createdAt: string };
  patientName: string;
  mrn: string;
  unitName: string;
};
type CatalogItem = {
  id: string;
  gDrg: string;
  name: string;
  covered: boolean;
  nhisTariff: string | null;
  topup: string | null;
  selfTariff: string | null;
};
type MedicineItem = {
  id: string;
  code: string;
  name: string;
  strength: string | null;
  brand: string | null;
  covered: boolean;
  nhisTariff: string | null;
  topup: string | null;
  selfTariff: string | null;
};
type PreparedImport = {
  type: "drug" | "icd10";
  rows: Array<Record<string, unknown>>;
  validated: boolean;
};
type IdentityProfile = {
  roles?: string[];
  role?: string;
  fullName?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
};
type RemovalReasonRequest = {
  id: string;
  entityLabel: "order" | "prescription";
  endpoint: string;
  successMessage: string;
};
type RemovingTarget = {
  entity: "diagnosis" | "order" | "prescription";
  id: string;
};

const EMPTY_VITALS = {
  temperatureC: "", pulseBpm: "", respRate: "", systolic: "", diastolic: "",
  spo2: "", weightKg: "", heightCm: "", painScore: "", bloodGlucoseMmol: "",
  gcs: "", avpu: "", muacCm: "",
};
const encounterTypes = ["CONSULTATION", "REVIEW", "ED_CONSULT", "PROCEDURE", "ANTENATAL", "NURSING"];
const diagnosisTypeOptions: DiagnosisType[] = ["PRIMARY", "SECONDARY", "DIFFERENTIAL"];
const triageCategories = ["RED", "ORANGE", "YELLOW", "GREEN", "BLUE"];
const medicationFrequencies = ["OD", "BD", "TDS", "QID", "Q4H", "Q6H", "Q8H", "Q12H", "NOCTE", "STAT", "PRN", "WEEKLY"];
const dispositions = ["DISCHARGED_HOME", "ADMITTED", "REFERRED_OUT", "OBSERVATION", "FOLLOW_UP", "LAMA", "DIED", "LEFT_WITHOUT_BEING_SEEN"];
const nullableNumber = (value: string) => value.trim() ? Number(value) : null;
const formatDateForInput = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};
const computePrescriptionExpiry = (durationDays: string) => {
  const parsed = Number(durationDays);
  if (!Number.isInteger(parsed) || parsed < 1) return "";
  const baseDate = new Date();
  const expiryDate = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  expiryDate.setDate(expiryDate.getDate() + parsed);
  return formatDateForInput(expiryDate);
};
const computeAgeYears = (dateOfBirth: string | null) => {
  if (!dateOfBirth) return null;
  const birth = new Date(`${dateOfBirth}T00:00:00`);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const hasHadBirthday =
    now.getMonth() > birth.getMonth()
    || (now.getMonth() === birth.getMonth() && now.getDate() >= birth.getDate());
  if (!hasHadBirthday) age -= 1;
  return age >= 0 ? age : null;
};
const createDefaultPrescriptionState = () => ({
  dose: "",
  doseUnit: "mg",
  frequencyCode: "BD",
  route: "ORAL",
  durationDays: "5",
  quantity: "10",
  validUntil: computePrescriptionExpiry("5"),
  instructions: "",
});
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char] ?? char));

const printDocument = (title: string, lines: Array<[string, string | null | undefined]>) => {
  const child = window.open("", "_blank");
  if (!child) {
    toast.error("Allow pop-ups to print this clinical document.");
    return;
  }
  child.opener = null;
  const rows = lines.filter(([, value]) => value).map(([label, value]) =>
    `<p><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value ?? "")}</p>`).join("");
  child.document.write(`<!doctype html><html><head><title>${escapeHtml(title)}</title><style>body{font:16px sans-serif;max-width:760px;margin:40px auto;padding:24px}h1{border-bottom:2px solid #222;padding-bottom:12px}p{margin:14px 0}@media print{button{display:none}}</style></head><body><h1>${escapeHtml(title)}</h1>${rows}<button onclick="window.print()">Print</button></body></html>`);
  child.document.close();
};

const printMedicalCertificateDocument = (payload: {
  patientName: string | null | undefined;
  certificateType: string;
  fromDate: string;
  toDate: string | null;
  remarks: string | null;
  certificateNo: string;
  verificationCode: string;
  issuedAt?: string | null;
  facility: SetupRecord | null;
  issuer: { fullName: string; email: string | null; role: string | null; rank: string | null; phone: string | null };
}, printWindow?: Window | null) => {
  const child = printWindow ?? window.open("", "_blank");
  if (!child) {
    toast.error("Allow pop-ups to print this medical certificate.");
    return;
  }
  child.opener = null;
  const facilityName = payload.facility?.facilityName?.trim() || "Facility";
  const facilityAddress = payload.facility?.address?.trim() || null;
  const facilityContact = [payload.facility?.telephone?.trim(), payload.facility?.email?.trim()].filter(Boolean).join(" · ") || null;
  const logoUrl = payload.facility?.logoUrl?.trim() || null;
  const issuedOnText = payload.issuedAt ? new Date(payload.issuedAt).toLocaleString() : new Date().toLocaleString();
  const entries: Array<[string, string | null | undefined]> = [
    ["Patient", payload.patientName ?? null],
    ["Certificate type", payload.certificateType],
    ["From", payload.fromDate],
    ["To", payload.toDate],
    ["Remarks", payload.remarks],
    ["Certificate number", payload.certificateNo],
    ["Verification code", payload.verificationCode],
    ["Issued at", issuedOnText],
    ["Issued by", payload.issuer.fullName],
    ["Issuer rank", payload.issuer.rank],
    ["Issuer contact", payload.issuer.email],
    ["Issuer phone", payload.issuer.phone],
    ["Issuer role", payload.issuer.role],
  ];
  const rows = entries.filter(([, value]) => value).map(([label, value]) =>
    `<p><strong>${escapeHtml(label)}:</strong> ${escapeHtml(String(value))}</p>`).join("");
  const logo = logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(facilityName)} logo" style="height:72px;max-width:180px;object-fit:contain;" />` : "";
  const facilityMeta = [facilityAddress, facilityContact].filter(Boolean).map((text) => `<p>${escapeHtml(text!)}</p>`).join("");
  child.document.write(`<!doctype html><html><head><title>${escapeHtml("Medical certificate")}</title><style>body{font:16px sans-serif;max-width:820px;margin:32px auto;padding:24px}.header{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;border-bottom:2px solid #222;padding-bottom:12px;margin-bottom:16px}.header h1{margin:0 0 6px 0}.header p{margin:2px 0;color:#333}.section-title{font-size:20px;margin:0 0 12px 0}p{margin:10px 0}.print-btn{margin-top:20px}@media print{.print-btn{display:none}}</style></head><body><div class="header"><div><h1>${escapeHtml(facilityName)}</h1>${facilityMeta}</div>${logo}</div><h2 class="section-title">Medical Certificate</h2>${rows}<button class="print-btn" onclick="window.print()">Print</button></body></html>`);
  child.document.close();
};

function AsyncClinicalPicker({
  value,
  onChange,
  placeholder,
  searchPlaceholder,
  search,
  disabled,
}: {
  value: SearchOption | null;
  onChange: (choice: SearchOption | null) => void;
  placeholder: string;
  searchPlaceholder: string;
  search: (term: string) => Promise<SearchOption[]>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [options, setOptions] = useState<SearchOption[]>([]);
  const [loading, setLoading] = useState(false);
  const query = useDebouncedValue(term.trim(), 250);
  useEffect(() => {
    if (!open || query.length < 2) {
      setLoading(false);
      setOptions([]);
      return;
    }
    let active = true;
    setLoading(true);
    setOptions([]);
    search(query).then((rows) => { if (active) setOptions(rows); }).catch((error: unknown) => {
      if (active) toast.error(errorMessage(error, "Search failed."));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open, query, search]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled} className="w-full justify-start font-normal">
          <span className="truncate">{value?.label ?? placeholder}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput value={term} onValueChange={setTerm} placeholder={searchPlaceholder} />
          <CommandList>
            {query.length < 2 ? <CommandEmpty>Type at least two characters.</CommandEmpty> : null}
            {loading ? <CommandEmpty>Searching…</CommandEmpty> : null}
            {!loading && query.length >= 2 && options.length === 0 ? <CommandEmpty>No matches found.</CommandEmpty> : null}
            {options.map((option) => (
              <CommandItem key={option.id} value={option.id} onSelect={() => {
                onChange(option);
                setTerm("");
                setOpen(false);
              }}>
                <span>{option.label}{option.description ? <span className="block text-xs text-muted-foreground">{option.description}</span> : null}</span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function SafetyOverrideDialog({
  alerts,
  onCancel,
  onConfirm,
}: {
  alerts: SafetyAlert[];
  onCancel: () => void;
  onConfirm: (overrides: SafetyOverride[]) => void;
}) {
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const complete = alerts.length > 0 && alerts.every((alert) => (reasons[alert.code] ?? "").trim().length >= 3);
  return (
    <div className="fixed inset-0 z-100 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="safety-dialog-title">
      <Card className="w-full max-w-xl">
        <CardHeader>
          <CardTitle id="safety-dialog-title" className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="size-5" /> Clinical safety hard stop
          </CardTitle>
          <p className="text-sm text-muted-foreground">Review each alert. An override is recorded in the patient audit trail.</p>
        </CardHeader>
        <CardContent className="space-y-4">
          {alerts.map((alert) => (
            <div key={alert.code} className="space-y-2 rounded-md border border-destructive/40 p-3">
              <p className="text-sm font-medium">{alert.message}</p>
              <Label htmlFor={`override-${alert.code}`}>Reason to override</Label>
              <Textarea id={`override-${alert.code}`} value={reasons[alert.code] ?? ""} onChange={(event) =>
                setReasons((current) => ({ ...current, [alert.code]: event.target.value }))} rows={2} />
            </div>
          ))}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={!complete} onClick={() =>
              onConfirm(alerts.map((alert) => ({ code: alert.code, reason: reasons[alert.code]!.trim() })))}>
              Record override and continue
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.length === 0) quoted = true;
    else if (char === ",") { row.push(cell.trim()); cell = ""; }
    else if (char === "\n") { row.push(cell.trim()); rows.push(row); row = []; cell = ""; }
    else if (char !== "\r") cell += char;
  }
  if (cell || row.length) { row.push(cell.trim()); rows.push(row); }
  const headers = rows.shift()?.map((header) => header.trim().toLowerCase().replace(/[\s-]+/g, "_")) ?? [];
  return rows.filter((values) => values.some(Boolean)).map((values) =>
    Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
}

export function ClinicalPage() {
  const { data: identity } = useGetIdentity<IdentityProfile>();
  const identityRoles = new Set([...(identity?.roles ?? []), ...(identity?.role ? [identity.role] : [])]);
  const isAdmin = identityRoles.has("super_admin") || identityRoles.has("hospital_admin");
  const canDoctorActions = identityRoles.has("super_admin") || identityRoles.has("hospital_admin")
    || identityRoles.has("doctor") || identityRoles.has("midwife");
  const canPharmacyWrite = canDoctorActions || identityRoles.has("pharmacist");
  const canReadVisits = ["super_admin", "hospital_admin", "unit_manager", "roster_officer", "registrar", "records_officer", "cashier", "billing_officer", "doctor", "nurse", "midwife"]
    .some((role) => identityRoles.has(role));
  const canReadTasks = ["super_admin", "hospital_admin", "doctor", "nurse", "midwife"]
    .some((role) => identityRoles.has(role));
  const [tab, setTab] = useState<"triage" | "workbench" | "formulary" | "policies">("triage");
  const [visits, setVisits] = useState<VisitRow[]>([]);
  const [units, setUnits] = useState<Unit[]>([]);
  const [policies, setPolicies] = useState<EwsPolicy[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [triageHistory, setTriageHistory] = useState<TriageRow[]>([]);
  const [triageLoading, setTriageLoading] = useState(false);
  const [visitId, setVisitId] = useState("");
  const [encounterId, setEncounterId] = useState("");
  const [encounterData, setEncounterData] = useState<EncounterRecord | null>(null);
  const [triage, setTriage] = useState({
    category: "GREEN",
    complaint: "",
    isolationRequired: false,
    pregnant: "unknown",
    mobility: "INDEPENDENT",
    notes: "",
  });
  const [vitals, setVitals] = useState(EMPTY_VITALS);
  const [soap, setSoap] = useState({ subjective: "", objective: "", assessment: "", plan: "" });
  const [encounterType, setEncounterType] = useState("CONSULTATION");
  const [diagnosisChoice, setDiagnosisChoice] = useState<SearchOption | null>(null);
  const [diagnosisType, setDiagnosisType] = useState<DiagnosisType>("PRIMARY");
  const [orderType, setOrderType] = useState("LAB");
  const [orderPriority, setOrderPriority] = useState("ROUTINE");
  const [investigationChoice, setInvestigationChoice] = useState<SearchOption | null>(null);
  const [orderNotes, setOrderNotes] = useState("");
  const [drugChoice, setDrugChoice] = useState<SearchOption | null>(null);
  const [rx, setRx] = useState(createDefaultPrescriptionState);
  const [disposition, setDisposition] = useState("DISCHARGED_HOME");
  const [followUpDate, setFollowUpDate] = useState("");
  const [requestedUnitId, setRequestedUnitId] = useState("");
  const [clinicalSummary, setClinicalSummary] = useState("");
  const [referral, setReferral] = useState({ facilityName: "", specialty: "", urgency: "ROUTINE", reason: "" });
  const [certificate, setCertificate] = useState({ certType: "ATTENDANCE", fromDate: new Date().toISOString().slice(0, 10), toDate: "", remarks: "" });
  const [safetyAlerts, setSafetyAlerts] = useState<SafetyAlert[]>([]);
  const [safetyRequest, setSafetyRequest] = useState<PendingSafetyRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [savingTriage, setSavingTriage] = useState(false);
  const [savingSoapNote, setSavingSoapNote] = useState(false);
  const [savingDiagnosis, setSavingDiagnosis] = useState(false);
  const [updatingDiagnosisTypeId, setUpdatingDiagnosisTypeId] = useState<string | null>(null);
  const [savingEncounterVitals, setSavingEncounterVitals] = useState(false);
  const [savingOrder, setSavingOrder] = useState(false);
  const [savingPrescriptionDraft, setSavingPrescriptionDraft] = useState(false);
  const [savingDisposition, setSavingDisposition] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyForm, setPolicyForm] = useState({ code: "", name: "", version: "1", effectiveFrom: new Date().toISOString().slice(0, 10), rules: "" });
  const [drugSource] = useState("EML");
  const [preparedImport, setPreparedImport] = useState<PreparedImport | null>(null);
  const [interactions, setInteractions] = useState({ genericA: "", genericB: "", severity: "MODERATE", effect: "", management: "", source: "" });
  const [removalRequest, setRemovalRequest] = useState<RemovalReasonRequest | null>(null);
  const [removalReason, setRemovalReason] = useState("");
  const [removingTarget, setRemovingTarget] = useState<RemovingTarget | null>(null);
  const [investigations, setInvestigations] = useState<CatalogItem[]>([]);
  const [procedures, setProcedures] = useState<CatalogItem[]>([]);
  const [medicines, setMedicines] = useState<MedicineItem[]>([]);
  const [investigationForm, setInvestigationForm] = useState({ gDrg: "", name: "", covered: false, nhisTariff: "", topup: "", selfTariff: "" });
  const [procedureForm, setProcedureForm] = useState({ gDrg: "", name: "", covered: false, nhisTariff: "", topup: "", selfTariff: "" });
  const [medicineForm, setMedicineForm] = useState({ code: "", name: "", strength: "", brand: "", covered: false, nhisTariff: "", topup: "", selfTariff: "" });
  const encounterRequestRef = useRef(0);
  const triageRequestRef = useRef(0);
  const selectionGenerationRef = useRef(0);
  const activeVisitIdRef = useRef(visitId);
  activeVisitIdRef.current = visitId;

  const selectedVisit = useMemo(() => visits.find((row) => row.visit.id === visitId) ?? null, [visits, visitId]);
  const selectedVisitBiodata = useMemo(() => {
    if (!selectedVisit) return "";
    const ageYears = computeAgeYears(selectedVisit.dateOfBirth);
    return [
      selectedVisit.sex ? selectedVisit.sex.replaceAll("_", " ") : null,
      ageYears === null ? null : `${ageYears}y`,
      selectedVisit.dateOfBirth ? `DOB ${selectedVisit.dateOfBirth}` : null,
      selectedVisit.phone,
    ].filter((value): value is string => Boolean(value)).join(" · ");
  }, [selectedVisit]);
  const activeDiagnoses = useMemo(
    () => encounterData?.diagnoses.filter((row) => row.status === "ACTIVE") ?? [],
    [encounterData],
  );
  const hasActivePrimaryDiagnosis = useMemo(
    () => activeDiagnoses.some((row) => row.diagnosisType === "PRIMARY"),
    [activeDiagnoses],
  );
  const visitOptions = useMemo<SearchableSelectOption[]>(() => visits.map((row) => ({
    value: row.visit.id,
    label: `${row.patientName} · ${row.unitName ?? "Clinic"} · ${row.visit.visitType} · ${row.billing.settled ? "Settled" : `Outstanding ${Number(row.billing.balance).toFixed(2)}`}`,
    keywords: row.unitName ?? "",
  })), [visits]);
  const unitOptions = useMemo<SearchableSelectOption[]>(() => units.map((unit) => ({
    value: unit.id, label: `${unit.name} · ${unit.code}`,
  })), [units]);

  const selectVisit = useCallback((id: string) => {
    if (id !== activeVisitIdRef.current) {
      selectionGenerationRef.current += 1;
      activeVisitIdRef.current = id;
      setVisitId(id);
    }
  }, []);
  useEffect(() => {
    if (hasActivePrimaryDiagnosis && diagnosisType === "PRIMARY") {
      setDiagnosisType("SECONDARY");
    }
  }, [hasActivePrimaryDiagnosis, diagnosisType]);

  const loadBase = useCallback(async () => {
    const [visitResult, refsResult, taskResult, investigationResult, procedureResult, medicineResult] = await Promise.allSettled([
      canReadVisits ? clinicalRequest<VisitRow[]>("visits?status=OPEN") : Promise.resolve({ data: [] as VisitRow[] }),
      clinicalRequest<{ units: Unit[]; ewsPolicies: EwsPolicy[] }>("clinical/references"),
      canReadTasks ? clinicalRequest<TaskRow[]>("outpatient-tasks?status=OPEN%2CACKNOWLEDGED") : Promise.resolve({ data: [] as TaskRow[] }),
      clinicalRequest<CatalogItem[]>("investigations?limit=50"),
      clinicalRequest<CatalogItem[]>("procedures?limit=50"),
      clinicalRequest<MedicineItem[]>("medicines?limit=50"),
    ]);

    if (visitResult.status === "fulfilled") {
      const rows = visitResult.value.data;
      setVisits(rows);
      const nextVisitId = rows.some((row) => row.visit.id === activeVisitIdRef.current)
        ? activeVisitIdRef.current
        : rows[0]?.visit.id ?? "";
      selectVisit(nextVisitId);
    } else {
      toast.error(errorMessage(visitResult.reason, "Visit worklist could not be loaded."));
    }

    if (refsResult.status === "fulfilled") {
      setUnits(refsResult.value.data.units);
      setPolicies(refsResult.value.data.ewsPolicies);
    } else {
      toast.error(errorMessage(refsResult.reason, "Clinical references could not be loaded."));
    }

    if (taskResult.status === "fulfilled") {
      setTasks(taskResult.value.data);
    } else if (canReadTasks) {
      toast.error(errorMessage(taskResult.reason, "Nursing tasks could not be loaded."));
    }

    if (investigationResult.status === "fulfilled") {
      setInvestigations(investigationResult.value.data);
    } else {
      toast.error(errorMessage(investigationResult.reason, "Investigations list could not be loaded."));
    }

    if (procedureResult.status === "fulfilled") {
      setProcedures(procedureResult.value.data);
    } else {
      toast.error(errorMessage(procedureResult.reason, "Procedures list could not be loaded."));
    }

    if (medicineResult.status === "fulfilled") {
      setMedicines(medicineResult.value.data);
    } else {
      toast.error(errorMessage(medicineResult.reason, "Medicines list could not be loaded."));
    }
  }, [canReadTasks, canReadVisits, selectVisit]);

  const loadEncounter = useCallback(async (id: string, originatingVisitId: string, selectionGeneration: number) => {
    if (originatingVisitId !== activeVisitIdRef.current ||
      selectionGeneration !== selectionGenerationRef.current) return;
    const requestId = ++encounterRequestRef.current;
    if (!id) {
      setEncounterId("");
      setEncounterData(null);
      return;
    }
    try {
      const result = await clinicalRequest<EncounterRecord>(`encounters/${id}`);
      if (requestId !== encounterRequestRef.current ||
        originatingVisitId !== activeVisitIdRef.current ||
        selectionGeneration !== selectionGenerationRef.current ||
        result.data.visitId !== originatingVisitId) return;
      setEncounterId(id);
      setEncounterData(result.data);
    } catch (error) {
      if (requestId === encounterRequestRef.current &&
        originatingVisitId === activeVisitIdRef.current &&
        selectionGeneration === selectionGenerationRef.current) {
        toast.error(errorMessage(error, "Encounter could not be loaded."));
      }
    }
  }, []);

  const loadTriage = useCallback(async (id: string) => {
    if (id && id !== activeVisitIdRef.current) return;
    const requestId = ++triageRequestRef.current;
    if (!id) {
      setTriageHistory([]);
      setTriageLoading(false);
      return;
    }
    setTriageLoading(true);
    try {
      const result = await clinicalRequest<TriageRow[]>(`visits/${id}/triage`);
      if (requestId === triageRequestRef.current && id === activeVisitIdRef.current) {
        setTriageHistory(result.data);
      }
    } catch (error) {
      if (requestId === triageRequestRef.current && id === activeVisitIdRef.current) {
        toast.error(errorMessage(error, "Triage history could not be loaded."));
      }
    } finally {
      if (requestId === triageRequestRef.current && id === activeVisitIdRef.current) {
        setTriageLoading(false);
      }
    }
  }, []);

  useEffect(() => { void loadBase(); }, [loadBase]);
  useEffect(() => {
    encounterRequestRef.current += 1;
    triageRequestRef.current += 1;
    setEncounterId("");
    setEncounterData(null);
    setTriageHistory([]);
    setTriageLoading(false);
    setTriage({ category: "GREEN", complaint: "", isolationRequired: false, pregnant: "unknown", mobility: "INDEPENDENT", notes: "" });
    setVitals(EMPTY_VITALS);
    setSoap({ subjective: "", objective: "", assessment: "", plan: "" });
    setEncounterType("CONSULTATION");
    setDiagnosisChoice(null);
    setDiagnosisType("PRIMARY");
    setOrderType("LAB");
    setOrderPriority("ROUTINE");
    setInvestigationChoice(null);
    setOrderNotes("");
    setDrugChoice(null);
    setRx(createDefaultPrescriptionState());
    setDisposition("DISCHARGED_HOME");
    setFollowUpDate("");
    setRequestedUnitId("");
    setClinicalSummary("");
    setReferral({ facilityName: "", specialty: "", urgency: "ROUTINE", reason: "" });
    setCertificate({ certType: "ATTENDANCE", fromDate: new Date().toISOString().slice(0, 10), toDate: "", remarks: "" });
    setSafetyAlerts([]);
    setSafetyRequest(null);
  }, [visitId]);
  useEffect(() => { void loadTriage(visitId); }, [loadTriage, visitId]);
  useEffect(() => {
    if (!visitId) {
      setEncounterId("");
      setEncounterData(null);
      return;
    }
    let active = true;
    const selectionGeneration = selectionGenerationRef.current;
    clinicalRequest<Array<{ id: string; status: string }>>(`visits/${visitId}/encounters`)
      .then(({ data }) => {
        if (!active || selectionGeneration !== selectionGenerationRef.current) return;
        const current = data.find((row) => row.status === "OPEN") ?? data[0];
        if (current) void loadEncounter(current.id, visitId, selectionGeneration);
        else { setEncounterId(""); setEncounterData(null); }
      })
      .catch((error: unknown) => {
        if (active && selectionGeneration === selectionGenerationRef.current) {
          toast.error(errorMessage(error, "Visit encounters could not be loaded."));
        }
      });
    return () => { active = false; };
  }, [visitId, loadEncounter]);

  const findIcdCodes = useCallback(async (term: string): Promise<SearchOption[]> => {
    const result = await clinicalRequest<Array<{ icdCode: string; description: string }>>(
      withQuery("icd-codes", { q: term, limit: 20 }),
    );
    return result.data.map((row) => ({
      id: row.icdCode,
      label: `${row.icdCode} · ${row.description}`,
      description: "ICD-11",
      searchTerm: term,
    }));
  }, []);
  const findDrugs = useCallback(async (term: string): Promise<SearchOption[]> => {
    const result = await clinicalRequest<Array<{
      id: string;
      code: string;
      name: string;
      strength: string | null;
      brand: string | null;
      covered: boolean;
      nhisTariff: string | null;
    }>>(
      withQuery("medicines", { q: term, limit: 20 }),
    );
    return result.data.map((row) => ({
      id: row.id,
      label: `${row.code} · ${row.name}`,
      description: [row.strength, row.brand, row.covered ? "Covered" : "Not covered", row.nhisTariff ? `NHIS ${row.nhisTariff}` : null].filter(Boolean).join(" · "),
    }));
  }, []);
  const findInvestigations = useCallback(async (term: string): Promise<SearchOption[]> => {
    const endpoint = orderType === "PROCEDURE" ? "procedures" : "investigations";
    const result = await clinicalRequest<Array<{ id: string; gDrg: string; name: string; covered: boolean; serviceItemId?: string | null }>>(
      withQuery(endpoint, { q: term, limit: 30 }),
    );
    return result.data.map((row) => ({
      id: row.id,
      label: `${row.gDrg} · ${row.name}`,
      description: row.covered ? "Covered" : "Not covered",
      serviceItemId: row.serviceItemId ?? null,
    }));
  }, [orderType]);

  const runWithSafety = async (operation: SafetyRequest) => {
    const originatingVisitId = activeVisitIdRef.current;
    const selectionGeneration = selectionGenerationRef.current;
    try {
      await operation([]);
    } catch (error) {
      if (error instanceof RegistryError && error.code === "ORDER_SAFETY_HARD_STOP") {
        if (originatingVisitId !== activeVisitIdRef.current ||
          selectionGeneration !== selectionGenerationRef.current) return;
        const details = error.details as { requiredOverrides?: SafetyAlert[] } | null;
        const alerts = details?.requiredOverrides ?? [];
        if (alerts.length) {
          setSafetyAlerts(alerts);
          setSafetyRequest({ operation, originatingVisitId, selectionGeneration });
          return;
        }
      }
      throw error;
    }
  };
  const withBusy = async (operation: () => Promise<void>, success?: string, rethrow = false) => {
    const originatingVisitId = activeVisitIdRef.current;
    const selectionGeneration = selectionGenerationRef.current;
    setBusy(true);
    try {
      await operation();
      if (success) toast.success(success);
      await loadBase();
      if (encounterId && selectionGeneration === selectionGenerationRef.current) {
        await loadEncounter(encounterId, originatingVisitId, selectionGeneration);
      }
    } catch (error) {
      if (rethrow) throw error;
      const fieldErrors = error instanceof RegistryError
        ? Object.entries(error.fieldErrors).flatMap(([field, messages]) =>
          messages.map((message) => `${field}: ${message}`))
        : [];
      const message = errorMessage(error, "The clinical action could not be completed.");
      toast.error(fieldErrors.length ? `${message} ${fieldErrors.join("; ")}` : message);
    }
    finally { setBusy(false); }
  };
  const buildVitals = () => Object.fromEntries(Object.entries(vitals).map(([key, value]) =>
    [key, key === "avpu" ? value || null : nullableNumber(value)]));

  const startEncounter = () => withBusy(async () => {
    if (!visitId) return;
    const originatingVisitId = visitId;
    const selectionGeneration = selectionGenerationRef.current;
    const result = await clinicalRequest<{ id: string }>(`visits/${originatingVisitId}/encounters`, {
      method: "POST",
      body: { encounterType, chiefComplaint: triage.complaint || null },
    });
    await loadEncounter(result.data.id, originatingVisitId, selectionGeneration);
    if (originatingVisitId === activeVisitIdRef.current &&
      selectionGeneration === selectionGenerationRef.current) setTab("workbench");
  }, "Encounter opened.");

  const saveTriage = async () => {
    setSavingTriage(true);
    try {
      await withBusy(async () => {
        if (!visitId) return;
        const result = await clinicalRequest<{ ews: { score: number; band: string }; taskId: string | null }>(`visits/${visitId}/triage`, {
          method: "POST",
          body: {
            triageCategory: triage.category,
            chiefComplaint: triage.complaint,
            isolationRequired: triage.isolationRequired,
            pregnant: triage.pregnant === "unknown" ? null : triage.pregnant === "yes",
            mobility: triage.mobility,
            notes: triage.notes || null,
            vitals: buildVitals(),
          },
        });
        toast[result.data.ews.band === "HIGH" ? "error" : "success"](
          `Vitals recorded · EWS ${result.data.ews.score} (${result.data.ews.band})${result.data.taskId ? " · nurse task raised" : ""}`,
        );
        setVitals(EMPTY_VITALS);
        await loadTriage(visitId);
      });
    } finally {
      setSavingTriage(false);
    }
  };

  const createSoapNote = async () => {
    setSavingSoapNote(true);
    try {
      await withBusy(async () => {
        if (!encounterId) return;
        const body = ([
          ["Subjective", soap.subjective],
          ["Objective", soap.objective],
          ["Assessment", soap.assessment],
          ["Plan", soap.plan],
        ] as const)
          .filter(([, value]) => value.trim())
          .map(([heading, value]) => `${heading}\n${value.trim()}`)
          .join("\n\n");
        await clinicalRequest(`encounters/${encounterId}/notes`, { method: "POST", body: { noteType: "SOAP", body } });
        setSoap({ subjective: "", objective: "", assessment: "", plan: "" });
      }, "SOAP note saved as a draft.");
    } finally {
      setSavingSoapNote(false);
    }
  };
  const addDiagnosis = async () => {
    setSavingDiagnosis(true);
    try {
      await withBusy(async () => {
        if (!encounterId || !diagnosisChoice) return;
        await clinicalRequest(`encounters/${encounterId}/diagnoses`, {
          method: "POST",
          body: {
            icd10Code: diagnosisChoice.id,
            icd11SearchTerm: diagnosisChoice.searchTerm,
            codeSystem: "ICD-11",
            diagnosisType: hasActivePrimaryDiagnosis && diagnosisType === "PRIMARY" ? "SECONDARY" : diagnosisType,
            certainty: "PROVISIONAL",
            isNewCase: true,
          },
        });
        setDiagnosisChoice(null);
      }, "Diagnosis added.");
    } finally {
      setSavingDiagnosis(false);
    }
  };
  const updateDiagnosisType = (diagnosisId: string, nextType: DiagnosisType) => withBusy(async () => {
    if (!encounterId) return;
    const currentType = encounterData?.diagnoses.find((row) => row.id === diagnosisId)?.diagnosisType;
    if (currentType === nextType) return;
    setUpdatingDiagnosisTypeId(diagnosisId);
    try {
      await clinicalRequest(`encounters/${encounterId}/diagnoses/${diagnosisId}`, {
        method: "PATCH",
        body: { diagnosisType: nextType },
      });
    } finally {
      setUpdatingDiagnosisTypeId((current) => (current === diagnosisId ? null : current));
    }
  }, "Diagnosis type updated.");
  const saveEncounterVitals = async () => {
    setSavingEncounterVitals(true);
    try {
      await withBusy(async () => {
        if (!encounterId) return;
        const result = await clinicalRequest<{ ews: { score: number; band: string }; taskId: string | null }>(`encounters/${encounterId}/vitals`, {
          method: "POST", body: buildVitals(),
        });
        toast[result.data.ews.band === "HIGH" ? "error" : "success"](
          `Vitals recorded · EWS ${result.data.ews.score} (${result.data.ews.band})${result.data.taskId ? " · nurse task raised" : ""}`,
        );
        setVitals(EMPTY_VITALS);
      });
    } finally {
      setSavingEncounterVitals(false);
    }
  };
  const createOrder = (overrides: SafetyOverride[]) => withBusy(async () => {
    setSavingOrder(true);
    try {
      if (!encounterId) return;
      if ((orderType === "LAB" || orderType === "PROCEDURE") && !investigationChoice) {
        throw new Error(`Select a ${orderType === "LAB" ? "lab investigation" : "procedure"} from the configured list.`);
      }
      await clinicalRequest(`encounters/${encounterId}/orders`, {
        method: "POST",
        body: {
          orderType,
          priority: orderPriority,
          serviceItemId: investigationChoice?.serviceItemId ?? null,
          clinicalIndication: investigationChoice?.label ?? null,
          notes: orderNotes || null,
          overrides,
        },
      });
      setOrderNotes("");
      setInvestigationChoice(null);
    } finally {
      setSavingOrder(false);
    }
  }, "Clinical order placed.", true);
  const createPrescription = (overrides: SafetyOverride[]) => withBusy(async () => {
    setSavingPrescriptionDraft(true);
    try {
      if (!encounterId || !drugChoice) return;
      const validUntil = computePrescriptionExpiry(rx.durationDays);
      if (!validUntil) throw new Error("Provide a valid prescription duration in days.");
      if (validUntil !== rx.validUntil) {
        setRx((current) => ({ ...current, validUntil }));
      }
      if (rx.frequencyCode === "PRN" && !rx.instructions.trim()) {
        throw new Error("Provide a PRN reason in the instructions field.");
      }
      await clinicalRequest(`encounters/${encounterId}/prescriptions`, {
        method: "POST",
        body: {
          items: [{
            drugId: drugChoice.id,
            dose: Number(rx.dose),
            doseUnit: rx.doseUnit,
            frequencyCode: rx.frequencyCode,
            route: rx.route,
            durationDays: Number(rx.durationDays),
            quantityPrescribed: Number(rx.quantity),
            instructions: rx.instructions || null,
            isPrn: rx.frequencyCode === "PRN",
            prnReason: rx.frequencyCode === "PRN" ? rx.instructions : null,
          }],
          validUntil,
          overrides,
        },
      });
      setDrugChoice(null);
    } finally {
      setSavingPrescriptionDraft(false);
    }
  }, "Prescription saved as a draft.", true);
  const issuePrescription = (id: string) => withBusy(async () => {
    await clinicalRequest(`prescriptions/${id}/issue`, { method: "POST", body: {} });
  }, "Prescription issued.");
  const removeDiagnosis = (diagnosisId: string) => withBusy(async () => {
    if (!encounterId) return;
    setRemovingTarget({ entity: "diagnosis", id: diagnosisId });
    try {
      await clinicalRequest(`encounters/${encounterId}/diagnoses/${diagnosisId}`, { method: "DELETE" });
    } finally {
      setRemovingTarget((current) =>
        current?.entity === "diagnosis" && current.id === diagnosisId ? null : current,
      );
    }
  }, "Diagnosis removed.");
  const openOrderRemovalDialog = (orderId: string) => {
    setRemovalReason("");
    setRemovalRequest({
      id: orderId,
      entityLabel: "order",
      endpoint: `orders/${orderId}/cancel`,
      successMessage: "Order removed.",
    });
  };
  const openPrescriptionRemovalDialog = (prescriptionId: string) => {
    setRemovalReason("");
    setRemovalRequest({
      id: prescriptionId,
      entityLabel: "prescription",
      endpoint: `prescriptions/${prescriptionId}/cancel`,
      successMessage: "Prescription removed.",
    });
  };
  const closeRemovalDialog = () => {
    setRemovalRequest(null);
    setRemovalReason("");
  };
  const confirmRemovalWithReason = () => {
    const request = removalRequest;
    if (!request) return;
    const reason = removalReason.trim();
    if (reason.length < 3) {
      toast.error("Provide at least 3 characters for the removal reason.");
      return;
    }
    void withBusy(async () => {
      setRemovingTarget({ entity: request.entityLabel, id: request.id });
      try {
        await clinicalRequest(request.endpoint, { method: "POST", body: { reason } });
        closeRemovalDialog();
      } finally {
        setRemovingTarget((current) =>
          current?.entity === request.entityLabel && current.id === request.id ? null : current,
        );
      }
    }, request.successMessage);
  };
  const signEncounter = () => withBusy(async () => {
    if (!encounterId) return;
    await clinicalRequest(`encounters/${encounterId}/sign`, { method: "POST", body: {} });
  }, "Encounter signed.");

  const createReferral = async () => {
    if (!encounterId) return null;
    const result = await clinicalRequest<{ id: string; facilityName: string | null; specialty: string | null; reason: string; urgency: string }>(
      `encounters/${encounterId}/referrals`, { method: "POST", body: referral },
    );
    printDocument("Referral", [
      ["Patient", selectedVisit?.patientName],
      ["Receiving facility", result.data.facilityName],
      ["Specialty", result.data.specialty],
      ["Urgency", result.data.urgency],
      ["Reason", result.data.reason],
    ]);
    return result.data.id;
  };
  const saveDisposition = async () => {
    setSavingDisposition(true);
    try {
      await withBusy(async () => {
        if (!encounterId) return;
        let referralId: string | null = null;
        if (disposition === "REFERRED_OUT") referralId = await createReferral();
        await clinicalRequest(`encounters/${encounterId}/disposition`, {
          method: "POST",
          body: {
            disposition,
            followUpDate: disposition === "FOLLOW_UP" ? followUpDate : null,
            requestedUnitId: disposition === "ADMITTED" ? requestedUnitId || null : null,
            clinicalSummary: clinicalSummary || null,
            referralId,
          },
        });
      }, "Disposition saved.");
    } finally {
      setSavingDisposition(false);
    }
  };
  const issueCertificate = () => withBusy(async () => {
    if (!encounterId) return;
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      throw new Error("Allow pop-ups to print this medical certificate.");
    }
    printWindow.opener = null;
    try {
      const [result, facility, me] = await Promise.all([
        clinicalRequest<{ certificateNo: string; verificationCode: string; certType: string; fromDate: string; toDate: string | null; remarks: string | null; issuedAt?: string | null }>(
        `encounters/${encounterId}/medical-certificates`, { method: "POST", body: certificate },
        ),
        clinicalRequest<SetupRecord>("facility").then((response) => response.data).catch(() => null),
        fetchMe().catch(() => null),
      ]);
      const linkedStaff = me?.staff ?? null;
      const issuerFullName = linkedStaff
        ? `${linkedStaff.firstName} ${linkedStaff.lastName}`.trim()
        : identity?.fullName?.trim()
        || [identity?.firstName, identity?.lastName].filter(Boolean).join(" ").trim()
        || "Clinical staff";
      const issuerRole = linkedStaff?.jobRoleName ?? linkedStaff?.position ?? null;
      printMedicalCertificateDocument({
        patientName: selectedVisit?.patientName,
        certificateType: result.data.certType.replaceAll("_", " "),
        fromDate: result.data.fromDate,
        toDate: result.data.toDate,
        remarks: result.data.remarks,
        certificateNo: result.data.certificateNo,
        verificationCode: result.data.verificationCode,
        issuedAt: result.data.issuedAt ?? null,
        facility,
        issuer: {
          fullName: issuerFullName,
          email: linkedStaff?.email ?? identity?.email ?? null,
          role: issuerRole,
          rank: linkedStaff?.position ?? null,
          phone: linkedStaff?.phone ?? null,
        },
      }, printWindow);
    } catch (error) {
      printWindow.close();
      throw error;
    }
  }, "Medical certificate issued.");

  const updateTask = (id: string, action: "acknowledge" | "resolve") => withBusy(async () => {
    await clinicalRequest(`outpatient-tasks/${id}/${action}`, { method: "POST", body: {} });
  }, action === "acknowledge" ? "Nursing task acknowledged." : "Nursing task resolved.");

  const savePolicy = async () => {
    setSavingPolicy(true);
    try {
      await withBusy(async () => {
        let rules: unknown;
        try {
          rules = JSON.parse(policyForm.rules) as unknown;
        } catch {
          throw new Error("Policy rules must be valid JSON.");
        }
        await clinicalRequest("ews-policies", {
          method: "POST",
          body: { ...policyForm, version: Number(policyForm.version), effectiveTo: null, active: true, rules },
        });
        setPolicyForm({ ...policyForm, code: "", name: "", rules: "" });
      }, "EWS policy version added.");
    } finally {
      setSavingPolicy(false);
    }
  };
  const setPolicyActive = (policy: EwsPolicy) => withBusy(async () => {
    await clinicalRequest(`ews-policies/${policy.id}`, { method: "PATCH", body: { active: !policy.active } });
  }, policy.active ? "EWS policy deactivated." : "EWS policy activated.");
  const prepareImport = async (type: "drug" | "icd10", file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = parseCsv(await file.text());
    if (type === "drug") {
      const rows = parsed.map((row) => ({
        genericName: row.generic_name ?? row.generic ?? "",
        brandName: row.brand_name || null,
        form: (row.form || "OTHER").toUpperCase(),
        strengthText: row.strength_text || row.strength || null,
        strengthUnit: row.strength_unit || null,
        defaultRoute: row.route || row.default_route || null,
      }));
        setPreparedImport({ type, rows, validated: false });
    } else {
      const rows = parsed.map((row) => ({
        code: row.code ?? "",
        title: row.title ?? row.description ?? "",
        chapter: row.chapter || null,
        block: row.block || null,
        isNotifiable: ["true", "1", "yes"].includes((row.is_notifiable ?? "").toLowerCase()),
        sexRestriction: row.sex_restriction ? row.sex_restriction.toUpperCase() : null,
      }));
        setPreparedImport({ type, rows, validated: false });
    }
    } catch (error) {
      toast.error(errorMessage(error, "The selected file could not be read."));
    }
  };
  const runImport = async (dryRun: boolean) => {
    if (!preparedImport) return;
    setBusy(true);
    try {
      if (preparedImport.type === "drug") {
        const result = await clinicalRequest<{ validRows: number; imported: number; duplicatesSkipped: number }>("drugs/import", {
          method: "POST",
          body: { source: drugSource, dryRun, rows: preparedImport.rows },
        });
        if (dryRun) {
          setPreparedImport({ ...preparedImport, validated: true });
          toast.success(`${result.data.validRows} medicine rows validated; ${result.data.duplicatesSkipped} duplicates skipped.`);
        } else {
          toast.success(`${result.data.imported} medicines imported; ${result.data.duplicatesSkipped} duplicates skipped.`);
          setPreparedImport(null);
        }
      } else {
        const result = await clinicalRequest<{ validRows: number; imported: number; existingRows: number; duplicatesSkipped: number }>("icd10/import", {
          method: "POST", body: { dryRun, rows: preparedImport.rows },
        });
        if (dryRun) {
          setPreparedImport({ ...preparedImport, validated: true });
          toast.success(`${result.data.validRows} ICD-10 rows validated; ${result.data.existingRows} existing codes will be updated; ${result.data.duplicatesSkipped} duplicates skipped.`);
        } else {
          toast.success(`${result.data.imported} ICD-10 rows imported; ${result.data.duplicatesSkipped} duplicates skipped.`);
          setPreparedImport(null);
        }
      }
    } catch (error) {
      toast.error(errorMessage(error, "The reference import failed."));
    } finally { setBusy(false); }
  };
  const saveInvestigation = () => withBusy(async () => {
    await clinicalRequest("investigations", {
      method: "POST",
      body: {
        ...investigationForm,
        nhisTariff: investigationForm.nhisTariff ? Number(investigationForm.nhisTariff) : null,
        topup: investigationForm.topup ? Number(investigationForm.topup) : null,
        selfTariff: investigationForm.selfTariff ? Number(investigationForm.selfTariff) : null,
      },
    });
    setInvestigationForm({ gDrg: "", name: "", covered: false, nhisTariff: "", topup: "", selfTariff: "" });
    const { data } = await clinicalRequest<CatalogItem[]>("investigations?limit=50");
    setInvestigations(data);
  }, "Investigation added.");
  const saveProcedure = () => withBusy(async () => {
    await clinicalRequest("procedures", {
      method: "POST",
      body: {
        ...procedureForm,
        nhisTariff: procedureForm.nhisTariff ? Number(procedureForm.nhisTariff) : null,
        topup: procedureForm.topup ? Number(procedureForm.topup) : null,
        selfTariff: procedureForm.selfTariff ? Number(procedureForm.selfTariff) : null,
      },
    });
    setProcedureForm({ gDrg: "", name: "", covered: false, nhisTariff: "", topup: "", selfTariff: "" });
    const { data } = await clinicalRequest<CatalogItem[]>("procedures?limit=50");
    setProcedures(data);
  }, "Procedure added.");
  const saveMedicine = () => withBusy(async () => {
    await clinicalRequest("medicines", {
      method: "POST",
      body: {
        ...medicineForm,
        strength: medicineForm.strength || null,
        brand: medicineForm.brand || null,
        nhisTariff: medicineForm.nhisTariff ? Number(medicineForm.nhisTariff) : null,
        topup: medicineForm.topup ? Number(medicineForm.topup) : null,
        selfTariff: medicineForm.selfTariff ? Number(medicineForm.selfTariff) : null,
      },
    });
    setMedicineForm({ code: "", name: "", strength: "", brand: "", covered: false, nhisTariff: "", topup: "", selfTariff: "" });
    const { data } = await clinicalRequest<MedicineItem[]>("medicines?limit=50");
    setMedicines(data);
  }, "Medicine added.");
  const saveInteraction = () => withBusy(async () => {
    await clinicalRequest("drug-interactions", { method: "POST", body: interactions });
    setInteractions({ genericA: "", genericB: "", severity: "MODERATE", effect: "", management: "", source: "" });
  }, "Drug interaction saved.");

  const activeTab = (name: typeof tab, label: string, Icon: typeof HeartPulse) => (
    <Button type="button" variant={tab === name ? "default" : "outline"} onClick={() => setTab(name)}>
      <Icon className="mr-2 size-4" />{label}
    </Button>
  );

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">OPD encounters & prescribing</h1>
          <p className="text-sm text-muted-foreground">Triage, document, order, prescribe and disposition an outpatient visit.</p>
        </div>
        <Button type="button" variant="outline" onClick={() => void loadBase()}><RefreshCw className="mr-2 size-4" />Refresh worklists</Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {activeTab("triage", "Triage", HeartPulse)}
        {activeTab("workbench", "Doctor workbench", ClipboardPlus)}
        {activeTab("formulary", "Clinical references", Pill)}
        {isAdmin ? activeTab("policies", "EWS policies", ShieldCheck) : null}
      </div>

      <Card>
        <CardContent className="grid gap-3 p-4 md:grid-cols-[minmax(240px,1fr)_auto] md:items-end">
          <div className="space-y-2">
            <Label>Open visit</Label>
            <SearchableSelect options={visitOptions} value={visitId} onValueChange={selectVisit}
              placeholder="Select a patient visit" searchPlaceholder="Search patient or clinic" />
          </div>
          <div className="text-sm text-muted-foreground">
            {selectedVisit ? (
              <span className="inline-flex items-center gap-2">
                <strong className="text-foreground">{selectedVisit.patientName}</strong> · {selectedVisit.unitName ?? "Clinic"} · {selectedVisit.visit.visitType}
                <Badge variant={selectedVisit.billing.settled ? "default" : "destructive"}>
                  {selectedVisit.billing.settled ? "Bill settled" : `Outstanding ${Number(selectedVisit.billing.balance).toFixed(2)}`}
                </Badge>
              </span>
            ) : "No open visits in this worklist."}
          </div>
        </CardContent>
      </Card>

      {tab === "triage" ? (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.3fr)_minmax(300px,.7fr)]">
          <Card>
            <CardHeader><CardTitle>Triage assessment & vitals</CardTitle></CardHeader>
            <CardContent className="space-y-5">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2"><Label>Triage category</Label>
                  <Select value={triage.category} onValueChange={(category) => setTriage({ ...triage, category })}>
                    <SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{triageCategories.map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-2"><Label>Mobility</Label>
                  <Select value={triage.mobility} onValueChange={(mobility) => setTriage({ ...triage, mobility })}>
                    <SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["INDEPENDENT", "ASSISTED", "WHEELCHAIR", "STRETCHER"].map((item) => <SelectItem key={item} value={item}>{item.replaceAll("_", " ")}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-2 md:col-span-2"><Label>Chief complaint</Label>
                  <Textarea value={triage.complaint} onChange={(event) => setTriage({ ...triage, complaint: event.target.value })} maxLength={300} rows={2} />
                </div>
                <div className="space-y-2"><Label>Pregnancy</Label>
                  <Select value={triage.pregnant} onValueChange={(pregnant) => setTriage({ ...triage, pregnant })}>
                    <SelectTrigger><SelectValue /></SelectTrigger><SelectContent>
                      <SelectItem value="unknown">Not recorded</SelectItem><SelectItem value="yes">Yes</SelectItem><SelectItem value="no">No</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <label className="flex items-center gap-2 pt-8 text-sm"><input type="checkbox" checked={triage.isolationRequired} onChange={(event) => setTriage({ ...triage, isolationRequired: event.target.checked })} />Isolation required</label>
              </div>
              <div>
                <h3 className="mb-3 font-medium">Observations</h3>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {([
                    ["temperatureC", "Temperature °C"], ["pulseBpm", "Pulse / min"], ["respRate", "Respiratory rate"],
                    ["systolic", "Systolic BP"], ["diastolic", "Diastolic BP"], ["spo2", "SpO₂ %"],
                    ["weightKg", "Weight kg"], ["heightCm", "Height cm"], ["painScore", "Pain score"],
                    ["bloodGlucoseMmol", "Blood glucose mmol/L"], ["gcs", "GCS"], ["muacCm", "MUAC cm"],
                  ] as const).map(([key, label]) => (
                    <div className="space-y-1" key={key}><Label htmlFor={`triage-${key}`}>{label}</Label>
                      <Input id={`triage-${key}`} type="number" step="any" value={vitals[key]} onChange={(event) => setVitals({ ...vitals, [key]: event.target.value })} />
                    </div>
                  ))}
                  <div className="space-y-1"><Label>AVPU</Label>
                    <Select value={vitals.avpu || "none"} onValueChange={(value) => setVitals({ ...vitals, avpu: value === "none" ? "" : value })}>
                      <SelectTrigger><SelectValue placeholder="Not recorded" /></SelectTrigger><SelectContent>
                        <SelectItem value="none">Not recorded</SelectItem>{["A", "V", "P", "U"].map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>
              <div className="space-y-2"><Label>Triage notes</Label><Textarea value={triage.notes} onChange={(event) => setTriage({ ...triage, notes: event.target.value })} rows={2} /></div>
              <Button disabled={busy || !visitId || !triage.complaint.trim()} onClick={() => void saveTriage()}>
                {savingTriage ? <span className="inline-flex items-center gap-2"><PageLoader inline />Saving triage...</span> : "Save triage & calculate EWS"}
              </Button>
              {policies.length === 0 ? <p className="text-sm text-destructive">No EWS policy is configured. An administrator must load a clinically approved policy before saving vitals.</p> : null}
            </CardContent>
          </Card>
          <div className="space-y-6">
            <Card>
              <CardHeader><CardTitle className="flex items-center gap-2"><AlertTriangle className="size-5" />High early-warning tasks</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                {tasks.length === 0 ? <p className="text-sm text-muted-foreground">No active tasks.</p> : tasks.map((row) => (
                  <div key={row.task.id} className="space-y-2 rounded-md border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>{row.patientName}</strong><Badge variant="destructive">{row.task.priority}</Badge>
                    </div>
                    <p className="text-sm">{row.task.description}</p><p className="text-xs text-muted-foreground">{row.unitName} · {new Date(row.task.createdAt).toLocaleString()}</p>
                    <div className="flex gap-2">
                      {row.task.status === "OPEN" ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void updateTask(row.task.id, "acknowledge")}>Acknowledge</Button> : null}
                      <Button size="sm" disabled={busy} onClick={() => void updateTask(row.task.id, "resolve")}>Resolve</Button>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Recent triage assessments & vitals</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                {triageLoading ? <p className="text-sm text-muted-foreground">Loading triage history…</p> : null}
                {!triageLoading && triageHistory.length === 0 ? <p className="text-sm text-muted-foreground">No triage assessments recorded for this visit.</p> : null}
                {triageHistory.map((row) => {
                  const observations = formatTriageObservations(row.vitals);
                  return (
                    <div key={row.id} className="space-y-2 rounded-md border p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong>{new Date(row.assessedAt).toLocaleString()}</strong>
                        <div className="flex gap-2">
                          <Badge variant="secondary">{row.triageCategory}</Badge>
                          {row.vitals?.ewsBand ? <Badge variant={row.vitals.ewsBand === "HIGH" ? "destructive" : "outline"}>EWS {row.vitals.ewsScore} · {row.vitals.ewsBand}</Badge> : null}
                        </div>
                      </div>
                      <p className="text-sm">{row.chiefComplaint}</p>
                      <div className="grid gap-1 text-sm sm:grid-cols-2">
                        {observations.map(([label, value]) => (
                          <p key={label}><span className="text-muted-foreground">{label}:</span> {value}</p>
                        ))}
                      </div>
                      {row.notes ? <p className="text-sm text-muted-foreground">{row.notes}</p> : null}
                      <p className="text-xs text-muted-foreground">
                        {row.mobility ? `Mobility: ${row.mobility.replaceAll("_", " ")}` : ""}
                        {row.pregnant === null ? "" : `${row.mobility ? " · " : ""}Pregnancy: ${row.pregnant ? "Yes" : "No"}`}
                        {row.isolationRequired ? " · Isolation required" : ""}
                      </p>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "workbench" ? (
        !encounterData ? (
          <Card><CardHeader><CardTitle>Start a consultation</CardTitle></CardHeader><CardContent className="space-y-4">
            <div className="max-w-sm space-y-2"><Label>Encounter type</Label>
              <Select value={encounterType} onValueChange={setEncounterType}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{encounterTypes.map((item) => <SelectItem key={item} value={item}>{item.replaceAll("_", " ")}</SelectItem>)}</SelectContent></Select>
            </div>
            <Button disabled={busy || !visitId} className="cursor-pointer" onClick={() => void startEncounter()}>Open encounter</Button>
          </CardContent></Card>
        ) : (
          <div className="space-y-6">
            <Card><CardHeader><CardTitle className="flex flex-wrap items-center justify-between gap-2">
              <span>{selectedVisit?.patientName} · {encounterData.status}</span>
              <div className="flex gap-2"><Badge variant={encounterData.status === "SIGNED" ? "default" : "secondary"}>{encounterData.status}</Badge>
                {encounterData.status === "OPEN" ? <Button size="sm" disabled={busy} className="cursor-pointer" onClick={() => void signEncounter()}>Sign encounter</Button> : null}
              </div>
            </CardTitle></CardHeader><CardContent className="text-sm text-muted-foreground">
              {encounterData.chiefComplaint || selectedVisit?.unitName || "Outpatient encounter"} · {selectedVisit?.visit.visitType} · {selectedVisit?.visit.payerType}
              {selectedVisitBiodata ? <p className="mt-1">{selectedVisitBiodata}</p> : null}
            </CardContent></Card>

            {encounterData.status === "OPEN" ? <div className="grid gap-6 xl:grid-cols-2">
              <Card><CardHeader><CardTitle>SOAP note</CardTitle></CardHeader><CardContent className="space-y-4">
                <div className="space-y-2"><Label htmlFor="soap-subjective">Subjective</Label>
                  <Textarea id="soap-subjective" value={soap.subjective} onChange={(event) => setSoap({ ...soap, subjective: event.target.value })} rows={3} />
                </div>
                <div className="space-y-2"><Label htmlFor="soap-objective">Objective</Label>
                  <Textarea id="soap-objective" value={soap.objective} onChange={(event) => setSoap({ ...soap, objective: event.target.value })} rows={3} />
                </div>
                <div className="space-y-2"><Label htmlFor="soap-assessment">Assessment</Label>
                  <Textarea id="soap-assessment" value={soap.assessment} onChange={(event) => setSoap({ ...soap, assessment: event.target.value })} rows={3} />
                </div>
                <div className="space-y-2"><Label htmlFor="soap-plan">Plan</Label>
                  <Textarea id="soap-plan" value={soap.plan} onChange={(event) => setSoap({ ...soap, plan: event.target.value })} rows={3} />
                </div>
                <Button disabled={busy || !Object.values(soap).some((value) => value.trim())}  className="cursor-pointer" onClick={() => void createSoapNote()}>
                  {savingSoapNote ? <span className="inline-flex items-center gap-2"><PageLoader inline />Saving note...</span> : "Save draft note"}
                </Button>
              </CardContent></Card>

              <Card><CardHeader><CardTitle>Diagnosis · ICD-11</CardTitle></CardHeader><CardContent className="space-y-4">
                <AsyncClinicalPicker value={diagnosisChoice} onChange={setDiagnosisChoice} placeholder="Search diagnosis" searchPlaceholder="Search code or diagnosis" search={findIcdCodes} />
                <div className="flex gap-3"><Select value={diagnosisType} onValueChange={(value) => setDiagnosisType(value as DiagnosisType)} disabled={!canDoctorActions}><SelectTrigger className="max-w-48"><SelectValue /></SelectTrigger><SelectContent>{diagnosisTypeOptions.map((item) => <SelectItem key={item} value={item} disabled={item === "PRIMARY" && hasActivePrimaryDiagnosis}>{item}</SelectItem>)}</SelectContent></Select>
                  <Button disabled={busy || !canDoctorActions || !diagnosisChoice} className="cursor-pointer" onClick={() => void addDiagnosis()}>
                    {savingDiagnosis ? <span className="inline-flex items-center gap-2"><PageLoader inline />Saving diagnosis...</span> : "Add diagnosis"}
                  </Button>
                </div>
                <ul className="space-y-2 text-sm">{activeDiagnoses.map((row) =>
                  <li key={row.id} className="flex items-start justify-between gap-2 rounded border p-2">
                    <span><Badge variant="outline">{row.diagnosisType}</Badge> <Badge variant="secondary">{row.codeSystem}</Badge> {row.icd10Code} · {row.description}</span>
                    {canDoctorActions ? <div className="flex items-center gap-2">
                      <Select
                        value={row.diagnosisType}
                        onValueChange={(value) => void updateDiagnosisType(row.id, value as DiagnosisType)}
                        disabled={busy || updatingDiagnosisTypeId === row.id || (removingTarget?.entity === "diagnosis" && removingTarget.id === row.id)}
                      >
                        <SelectTrigger className="h-8 w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {diagnosisTypeOptions.map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || updatingDiagnosisTypeId === row.id || (removingTarget?.entity === "diagnosis" && removingTarget.id === row.id)}
                        className="cursor-pointer"
                        onClick={() => void removeDiagnosis(row.id)}
                      >
                        <Trash2 className="mr-1 size-4" />
                        {removingTarget?.entity === "diagnosis" && removingTarget.id === row.id
                          ? <span className="inline-flex items-center gap-2"><PageLoader inline />Removing...</span>
                          : "Remove"}
                      </Button>
                    </div> : null}
                  </li>)}</ul>
              </CardContent></Card>

              <Card><CardHeader><CardTitle>Vitals</CardTitle></CardHeader><CardContent className="space-y-4">
                <div className="space-y-2 border-b pb-4">
                  <h3 className="font-medium">Vitals recorded during triage</h3>
                  {triageLoading ? <p className="text-sm text-muted-foreground">Loading triage vitals…</p> : null}
                  {!triageLoading && triageHistory.length === 0 ? <p className="text-sm text-muted-foreground">No triage vitals recorded for this visit.</p> : null}
                  {triageHistory.slice(0, 3).map((row) => (
                    <div key={row.id} className="space-y-2 rounded-md border p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span>{new Date(row.assessedAt).toLocaleString()}</span>
                        <div className="flex gap-2">
                          <Badge variant="secondary">{row.triageCategory}</Badge>
                          {row.vitals?.ewsBand ? <Badge variant={row.vitals.ewsBand === "HIGH" ? "destructive" : "outline"}>EWS {row.vitals.ewsScore} · {row.vitals.ewsBand}</Badge> : null}
                        </div>
                      </div>
                      <div className="grid gap-1 text-sm sm:grid-cols-2">
                        {formatTriageObservations(row.vitals).map(([label, value]) => (
                          <p key={label}><span className="text-muted-foreground">{label}:</span> {value}</p>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {([
                    ["temperatureC", "Temperature °C"], ["pulseBpm", "Pulse / min"], ["respRate", "Respiratory rate"],
                    ["systolic", "Systolic BP"], ["diastolic", "Diastolic BP"], ["spo2", "SpO₂ %"],
                    ["weightKg", "Weight kg"], ["heightCm", "Height cm"], ["painScore", "Pain score"],
                    ["bloodGlucoseMmol", "Blood glucose mmol/L"], ["gcs", "GCS"], ["muacCm", "MUAC cm"],
                  ] as const).map(([key, label]) => <div className="space-y-1" key={key}><Label>{label}</Label>
                    <Input type="number" step="any" value={vitals[key]} onChange={(event) => setVitals({ ...vitals, [key]: event.target.value })} /></div>)}
                </div>
                <Button variant="outline" disabled={busy} className="cursor-pointer" onClick={() => void saveEncounterVitals()}>
                  {savingEncounterVitals ? <span className="inline-flex items-center gap-2"><PageLoader inline />Saving vitals...</span> : "Record vitals & calculate EWS"}
                </Button>
                <div className="space-y-2">{encounterData.vitals.map((row) => <p key={row.id} className="text-sm">
                  {new Date(row.recordedAt).toLocaleString()} · EWS {row.ewsScore ?? "—"} <Badge variant={row.ewsBand === "HIGH" ? "destructive" : "secondary"}>{row.ewsBand ?? "—"}</Badge>
                  {row.pulseBpm ? ` · Pulse ${row.pulseBpm}` : ""}{row.temperatureC ? ` · Temp ${row.temperatureC}°C` : ""}{row.spo2 ? ` · SpO₂ ${row.spo2}%` : ""}
                </p>)}</div>
              </CardContent></Card>

              <Card><CardHeader><CardTitle>Orders</CardTitle></CardHeader><CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2"><Label>Order type</Label><Select value={orderType} onValueChange={(value) => {
                    setOrderType(value);
                    setInvestigationChoice(null);
                  }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["LAB", "IMAGING", "PROCEDURE", "NURSING", "CONSULT_REQUEST", "DIET"].map((item) => <SelectItem key={item} value={item}>{item.replaceAll("_", " ")}</SelectItem>)}</SelectContent></Select></div>
                  <div className="space-y-2"><Label>Priority</Label><Select value={orderPriority} onValueChange={setOrderPriority}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["ROUTINE", "URGENT", "STAT"].map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select></div>
                </div>
                <AsyncClinicalPicker value={investigationChoice} onChange={setInvestigationChoice} placeholder={orderType === "PROCEDURE" ? "Search procedures" : "Search investigations"} searchPlaceholder={orderType === "PROCEDURE" ? "Search procedures by G-DRG or name" : "Search investigations by G-DRG or name"} search={findInvestigations} />
                <Textarea value={orderNotes} onChange={(event) => setOrderNotes(event.target.value)} rows={2} placeholder="Clinical indication / notes" />
                <Button disabled={busy} className="cursor-pointer" onClick={() => void runWithSafety(createOrder).catch((error: unknown) => toast.error(errorMessage(error, "Order could not be placed.")))}>
                  {savingOrder ? <span className="inline-flex items-center gap-2"><PageLoader inline />Saving order...</span> : "Place order"}
                </Button>
                <ul className="space-y-2 text-sm">{encounterData.orders.map((order) => <li key={order.id} className="flex items-start justify-between gap-2 rounded border p-2">
                  <span>
                    {order.orderType}{order.clinicalIndication ? ` · ${order.clinicalIndication}` : ""} · {order.priority} · {order.status}
                    {order.paymentRequired && !order.paymentClearedAt ? <Badge variant="destructive" className="ml-2">Awaiting payment</Badge> : null}
                  </span>
                  {canDoctorActions && order.status === "ORDERED" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || (removingTarget?.entity === "order" && removingTarget.id === order.id)}
                      className="cursor-pointer"
                      onClick={() => openOrderRemovalDialog(order.id)}
                    >
                      <Trash2 className="mr-1 size-4" />
                      {removingTarget?.entity === "order" && removingTarget.id === order.id
                        ? <span className="inline-flex items-center gap-2"><PageLoader inline />Removing...</span>
                        : "Remove"}
                    </Button>
                  ) : null}
                </li>)}</ul>
              </CardContent></Card>

              <Card><CardHeader><CardTitle>Prescription</CardTitle></CardHeader><CardContent className="space-y-4">
                <AsyncClinicalPicker value={drugChoice} onChange={(choice) => {
                  setDrugChoice(choice);
                  setRx((current) => ({ ...current, route: choice?.route ?? current.route }));
                }} placeholder="Search medicines" searchPlaceholder="Search medicine code, name or brand" search={findDrugs} />
                <p className="text-sm text-muted-foreground">Prescription selections are loaded from the configured medicines list.</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1"><Label>Dose</Label><Input type="number" step="any" value={rx.dose} onChange={(event) => setRx({ ...rx, dose: event.target.value })} /></div>
                  <div className="space-y-1"><Label>Dose unit</Label><Input value={rx.doseUnit} onChange={(event) => setRx({ ...rx, doseUnit: event.target.value })} /></div>
                  <div className="space-y-1"><Label>Frequency</Label><Select value={rx.frequencyCode} onValueChange={(frequencyCode) => setRx({ ...rx, frequencyCode })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{medicationFrequencies.map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select></div>
                  <div className="space-y-1"><Label>Route</Label><Input value={rx.route} onChange={(event) => setRx({ ...rx, route: event.target.value })} placeholder="Enter route" /></div>
                  <div className="space-y-1"><Label>Duration (days)</Label><Input type="number" min="1" value={rx.durationDays} onChange={(event) => setRx((current) => {
                    const durationDays = event.target.value;
                    return { ...current, durationDays, validUntil: computePrescriptionExpiry(durationDays) };
                  })} /></div>
                  <div className="space-y-1"><Label>Quantity</Label><Input type="number" min="0.001" step="any" value={rx.quantity} onChange={(event) => setRx({ ...rx, quantity: event.target.value })} /></div>
                  <div className="space-y-1"><Label>Prescription expiry</Label><Input type="date" value={rx.validUntil} readOnly /></div>
                </div>
                <Input aria-label="Prescription instructions" value={rx.instructions} onChange={(event) => setRx({ ...rx, instructions: event.target.value })} placeholder="Patient instructions / PRN reason" />
                <Button disabled={busy || !drugChoice || !rx.dose || !rx.doseUnit || !rx.route || !rx.quantity || !rx.validUntil || (rx.frequencyCode === "PRN" && !rx.instructions.trim())} className="cursor-pointer" onClick={() => void runWithSafety(createPrescription).catch((error: unknown) => toast.error(errorMessage(error, "Prescription could not be saved.")))}>
                  {savingPrescriptionDraft ? <span className="inline-flex items-center gap-2"><PageLoader inline />Saving prescription...</span> : "Create prescription draft"}
                </Button>
                <div className="space-y-2">{encounterData.prescriptions.map((record) => <div key={record.id} className="rounded border p-3 text-sm">
                  <div className="flex justify-between gap-2"><strong>{record.status}</strong><span>{record.validUntil ?? "No expiry date"}</span></div>
                  <p>{record.items.length} medication item(s)</p>
                  <div className="flex gap-2">
                    {record.status === "DRAFT" ? <Button size="sm" disabled={busy} className="cursor-pointer" onClick={() => void issuePrescription(record.id)}>Issue prescription</Button> : null}
                    {canPharmacyWrite && ["DRAFT", "ISSUED", "PARTIALLY_DISPENSED"].includes(record.status) ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || (removingTarget?.entity === "prescription" && removingTarget.id === record.id)}
                        className="cursor-pointer"
                        onClick={() => openPrescriptionRemovalDialog(record.id)}
                      >
                        <Trash2 className="mr-1 size-4" />
                        {removingTarget?.entity === "prescription" && removingTarget.id === record.id
                          ? <span className="inline-flex items-center gap-2"><PageLoader inline />Removing...</span>
                          : "Remove"}
                      </Button>
                    ) : null}
                  </div>
                </div>)}</div>
              </CardContent></Card>

              <Card><CardHeader><CardTitle>Disposition & follow-up</CardTitle></CardHeader><CardContent className="space-y-4">
                <div className="space-y-2"><Label>Disposition</Label><Select value={disposition} onValueChange={setDisposition}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{dispositions.map((item) => <SelectItem key={item} value={item}>{item.replaceAll("_", " ")}</SelectItem>)}</SelectContent></Select></div>
                {disposition === "FOLLOW_UP" ? <div className="space-y-2"><Label>Follow-up date</Label><Input type="date" value={followUpDate} onChange={(event) => setFollowUpDate(event.target.value)} /></div> : null}
                {disposition === "ADMITTED" ? <><div className="space-y-2"><Label>Requested ward</Label><SearchableSelect options={unitOptions} value={requestedUnitId} onValueChange={setRequestedUnitId} placeholder="Select a unit" searchPlaceholder="Search clinical units" /></div><Textarea value={clinicalSummary} onChange={(event) => setClinicalSummary(event.target.value)} placeholder="Admission clinical summary" /></> : null}
                {disposition === "REFERRED_OUT" ? <div className="space-y-3 rounded border p-3">
                  <p className="font-medium">Outgoing referral (required)</p><Input value={referral.facilityName} onChange={(event) => setReferral({ ...referral, facilityName: event.target.value })} placeholder="Receiving facility" />
                  <Input value={referral.specialty} onChange={(event) => setReferral({ ...referral, specialty: event.target.value })} placeholder="Specialty" />
                  <Select value={referral.urgency} onValueChange={(urgency) => setReferral({ ...referral, urgency })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["ROUTINE", "URGENT", "EMERGENCY"].map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select>
                  <Textarea value={referral.reason} onChange={(event) => setReferral({ ...referral, reason: event.target.value })} placeholder="Referral reason" />
                </div> : null}
                <Button disabled={busy || (disposition === "FOLLOW_UP" && !followUpDate) || (disposition === "ADMITTED" && !requestedUnitId) || (disposition === "REFERRED_OUT" && !referral.reason.trim())} className="cursor-pointer" onClick={() => void saveDisposition()}>
                  {savingDisposition ? <span className="inline-flex items-center gap-2"><PageLoader inline />Saving disposition...</span> : "Save disposition"}
                </Button>
              </CardContent></Card>

              <Card><CardHeader><CardTitle>Medical certificate</CardTitle></CardHeader><CardContent className="space-y-4">
                <Select value={certificate.certType} onValueChange={(certType) => setCertificate({ ...certificate, certType })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["SICK_LEAVE", "FITNESS", "ATTENDANCE", "MATERNITY"].map((item) => <SelectItem key={item} value={item}>{item.replaceAll("_", " ")}</SelectItem>)}</SelectContent></Select>
                <div className="grid gap-3 sm:grid-cols-2"><div className="space-y-1"><Label>From</Label><Input type="date" value={certificate.fromDate} onChange={(event) => setCertificate({ ...certificate, fromDate: event.target.value })} /></div><div className="space-y-1"><Label>To</Label><Input type="date" value={certificate.toDate} onChange={(event) => setCertificate({ ...certificate, toDate: event.target.value })} /></div></div>
                <Textarea value={certificate.remarks} onChange={(event) => setCertificate({ ...certificate, remarks: event.target.value })} placeholder="Certificate remarks" />
                <Button variant="outline" disabled={busy} className="cursor-pointer" onClick={() => void issueCertificate()}><Printer className="mr-2 size-4" />Issue & print</Button>
              </CardContent></Card>
            </div> : null}

            <Card><CardHeader><CardTitle className="flex items-center gap-2"><FileText className="size-5" />Signed notes & history</CardTitle></CardHeader>
              <CardContent className="space-y-3">{encounterData.notes.map((note) => <div key={note.id} className="rounded border p-3">
                <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{note.noteType}</Badge><Badge variant={note.status === "SIGNED" ? "default" : "secondary"}>{note.status}</Badge><span className="text-xs text-muted-foreground">Version {note.version}</span>{note.amendsId ? <span className="text-xs">Amendment</span> : null}</div>
                <pre className="mt-2 whitespace-pre-wrap font-sans text-sm">{note.body}</pre>
              </div>)}</CardContent>
            </Card>
          </div>
        )
      ) : null}

      {tab === "formulary" ? (
        <div className="grid gap-6 xl:grid-cols-2">
          <Card><CardHeader><CardTitle>Manage medicines list</CardTitle></CardHeader><CardContent className="space-y-4">
            <fieldset disabled={!isAdmin} className="grid gap-3 sm:grid-cols-2">
              <Input value={medicineForm.code} onChange={(event) => setMedicineForm({ ...medicineForm, code: event.target.value })} placeholder="Code" />
              <Input value={medicineForm.name} onChange={(event) => setMedicineForm({ ...medicineForm, name: event.target.value })} placeholder="Name" />
              <Input value={medicineForm.strength} onChange={(event) => setMedicineForm({ ...medicineForm, strength: event.target.value })} placeholder="Strength" />
              <Input value={medicineForm.brand} onChange={(event) => setMedicineForm({ ...medicineForm, brand: event.target.value })} placeholder="Brand (optional)" />
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={medicineForm.covered} onChange={(event) => setMedicineForm({ ...medicineForm, covered: event.target.checked })} />Covered</label>
              <Input type="number" min="0" step="any" value={medicineForm.nhisTariff} onChange={(event) => setMedicineForm({ ...medicineForm, nhisTariff: event.target.value })} placeholder="NHIS tariff" />
              <Input type="number" min="0" step="any" value={medicineForm.topup} onChange={(event) => setMedicineForm({ ...medicineForm, topup: event.target.value })} placeholder="Top-up" />
              <Input type="number" min="0" step="any" value={medicineForm.selfTariff} onChange={(event) => setMedicineForm({ ...medicineForm, selfTariff: event.target.value })} placeholder="Self tariff" />
            </fieldset>
            <Button disabled={busy || !isAdmin || !medicineForm.code.trim() || !medicineForm.name.trim()} className="cursor-pointer" onClick={() => void saveMedicine()}>Add medicine</Button>
            <div className="space-y-2 text-sm">
              {medicines.map((row) => <div key={row.id} className="rounded border p-2">{row.code} · {row.name}{row.strength ? ` · ${row.strength}` : ""}{row.brand ? ` · ${row.brand}` : ""}</div>)}
            </div>
          </CardContent></Card>
          <Card><CardHeader><CardTitle>Manage investigations list</CardTitle></CardHeader><CardContent className="space-y-4">
            <fieldset disabled={!isAdmin} className="grid gap-3 sm:grid-cols-2">
              <Input value={investigationForm.gDrg} onChange={(event) => setInvestigationForm({ ...investigationForm, gDrg: event.target.value })} placeholder="G-DRG" />
              <Input value={investigationForm.name} onChange={(event) => setInvestigationForm({ ...investigationForm, name: event.target.value })} placeholder="Name" />
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={investigationForm.covered} onChange={(event) => setInvestigationForm({ ...investigationForm, covered: event.target.checked })} />Covered</label>
              <Input type="number" min="0" step="any" value={investigationForm.nhisTariff} onChange={(event) => setInvestigationForm({ ...investigationForm, nhisTariff: event.target.value })} placeholder="NHIS tariff" />
              <Input type="number" min="0" step="any" value={investigationForm.topup} onChange={(event) => setInvestigationForm({ ...investigationForm, topup: event.target.value })} placeholder="Top-up" />
              <Input type="number" min="0" step="any" value={investigationForm.selfTariff} onChange={(event) => setInvestigationForm({ ...investigationForm, selfTariff: event.target.value })} placeholder="Self tariff" />
            </fieldset>
            <Button disabled={busy || !isAdmin || !investigationForm.gDrg.trim() || !investigationForm.name.trim()} className="cursor-pointer" onClick={() => void saveInvestigation()}>Add investigation</Button>
            <div className="space-y-2 text-sm">
              {investigations.map((row) => <div key={row.id} className="rounded border p-2">{row.gDrg} · {row.name}</div>)}
            </div>
          </CardContent></Card>
          <Card><CardHeader><CardTitle>Manage procedures list</CardTitle></CardHeader><CardContent className="space-y-4">
            <fieldset disabled={!isAdmin} className="grid gap-3 sm:grid-cols-2">
              <Input value={procedureForm.gDrg} onChange={(event) => setProcedureForm({ ...procedureForm, gDrg: event.target.value })} placeholder="G-DRG" />
              <Input value={procedureForm.name} onChange={(event) => setProcedureForm({ ...procedureForm, name: event.target.value })} placeholder="Name" />
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={procedureForm.covered} onChange={(event) => setProcedureForm({ ...procedureForm, covered: event.target.checked })} />Covered</label>
              <Input type="number" min="0" step="any" value={procedureForm.nhisTariff} onChange={(event) => setProcedureForm({ ...procedureForm, nhisTariff: event.target.value })} placeholder="NHIS tariff" />
              <Input type="number" min="0" step="any" value={procedureForm.topup} onChange={(event) => setProcedureForm({ ...procedureForm, topup: event.target.value })} placeholder="Top-up" />
              <Input type="number" min="0" step="any" value={procedureForm.selfTariff} onChange={(event) => setProcedureForm({ ...procedureForm, selfTariff: event.target.value })} placeholder="Self tariff" />
            </fieldset>
            <Button disabled={busy || !isAdmin || !procedureForm.gDrg.trim() || !procedureForm.name.trim()} className="cursor-pointer" onClick={() => void saveProcedure()}>Add procedure</Button>
            <div className="space-y-2 text-sm">
              {procedures.map((row) => <div key={row.id} className="rounded border p-2">{row.gDrg} · {row.name}</div>)}
            </div>
          </CardContent></Card>
          <Card><CardHeader><CardTitle>Drug interaction reference</CardTitle></CardHeader><CardContent className="space-y-4">
            <Input value={interactions.genericA} onChange={(event) => setInteractions({ ...interactions, genericA: event.target.value })} placeholder="First generic name (alphabetical)" />
            <Input value={interactions.genericB} onChange={(event) => setInteractions({ ...interactions, genericB: event.target.value })} placeholder="Second generic name" />
            <Select value={interactions.severity} onValueChange={(severity) => setInteractions({ ...interactions, severity })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["MINOR", "MODERATE", "MAJOR", "CONTRAINDICATED"].map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select>
            <Input value={interactions.effect} onChange={(event) => setInteractions({ ...interactions, effect: event.target.value })} placeholder="Clinical effect" />
            <Input value={interactions.management} onChange={(event) => setInteractions({ ...interactions, management: event.target.value })} placeholder="Management guidance" />
            <Input value={interactions.source} onChange={(event) => setInteractions({ ...interactions, source: event.target.value })} placeholder="Evidence source" />
            <Button disabled={busy || !interactions.genericA.trim() || !interactions.genericB.trim()} className="cursor-pointer" onClick={() => void saveInteraction()}>Add interaction</Button>
          </CardContent></Card>
          <Card><CardHeader><CardTitle>Import ICD-10 reference</CardTitle></CardHeader><CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">CSV headers: code, title, chapter, block, is_notifiable, sex_restriction. Import only an authorized ICD-10 dataset.</p>
            <Input type="file" accept=".csv,text/csv" onChange={(event) => void prepareImport("icd10", event.target.files?.[0])} disabled={busy} />
            {preparedImport?.type === "icd10" ? <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => void runImport(true)}>Validate {preparedImport.rows.length} rows</Button><Button disabled={busy || !preparedImport.validated} onClick={() => void runImport(false)}>Import validated codes</Button></div> : null}
          </CardContent></Card>
          <InteractionsList />
        </div>
      ) : null}

      {tab === "policies" && isAdmin ? (
        <div className="grid gap-6 xl:grid-cols-2">
          <Card><CardHeader><CardTitle>Versioned EWS policy configuration</CardTitle></CardHeader><CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">Clinical governance must approve the scoring chart before activation. Configure ranges as JSON; no default clinical thresholds are assumed.</p>
            <p className="text-sm text-muted-foreground">Rules must use <code>parameters</code> (a map of observed field names to arrays of scoring rules) and <code>bands</code> with integer <code>mediumMin</code> and <code>highMin</code> values. Each scoring rule needs integer <code>points</code> and either a numeric <code>min</code>/<code>max</code> range or a categorical <code>value</code>. Use the exact observation keys: temperatureC, pulseBpm, respRate, systolic, diastolic, spo2, weightKg, heightCm, painScore, bloodGlucoseMmol, gcs, avpu, muacCm. Enter only ranges approved by clinical governance; highMin must exceed mediumMin.</p>
            <Input value={policyForm.code} onChange={(event) => setPolicyForm({ ...policyForm, code: event.target.value })} placeholder="Policy code" />
            <Input value={policyForm.name} onChange={(event) => setPolicyForm({ ...policyForm, name: event.target.value })} placeholder="Policy name" />
            <div className="grid grid-cols-2 gap-3"><div className="space-y-1"><Label>Version</Label><Input type="number" min="1" value={policyForm.version} onChange={(event) => setPolicyForm({ ...policyForm, version: event.target.value })} /></div><div className="space-y-1"><Label>Effective from</Label><Input type="date" value={policyForm.effectiveFrom} onChange={(event) => setPolicyForm({ ...policyForm, effectiveFrom: event.target.value })} /></div></div>
            <Textarea value={policyForm.rules} onChange={(event) => setPolicyForm({ ...policyForm, rules: event.target.value })} rows={10} placeholder={'{"parameters":{},"bands":{"mediumMin":0,"highMin":1}}'} />
            <Button disabled={busy || !policyForm.code || !policyForm.name || !policyForm.rules} className="cursor-pointer" onClick={() => void savePolicy()}>
              {savingPolicy ? <span className="inline-flex items-center gap-2"><PageLoader inline />Saving policy...</span> : "Save approved policy version"}
            </Button>
          </CardContent></Card>
          <Card><CardHeader><CardTitle>Configured versions</CardTitle></CardHeader><CardContent className="space-y-3">
            {policies.map((policy) => <div key={policy.id} className="flex items-center justify-between gap-3 rounded border p-3">
              <div><p className="font-medium">{policy.name} · v{policy.version}</p><p className="text-sm text-muted-foreground">{policy.code} · Effective {policy.effectiveFrom}</p></div>
              <div className="flex items-center gap-2"><Badge variant={policy.active ? "default" : "secondary"}>{policy.active ? "Active" : "Inactive"}</Badge>
                <Button size="sm" variant="outline" disabled={busy} className="cursor-pointer" onClick={() => void setPolicyActive(policy)}>{policy.active ? "Deactivate" : "Activate"}</Button></div>
            </div>)}
            {policies.length === 0 ? <p className="text-sm text-muted-foreground">No configured EWS policy.</p> : null}
          </CardContent></Card>
        </div>
      ) : null}

      <Dialog
        open={removalRequest !== null}
        onOpenChange={(open) => {
          if (!open) closeRemovalDialog();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removalRequest?.entityLabel ?? "item"}</DialogTitle>
            <DialogDescription>
              Enter a removal reason. This action is recorded in the patient audit trail.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="removal-reason">Removal reason</Label>
            <Textarea
              id="removal-reason"
              value={removalReason}
              onChange={(event) => setRemovalReason(event.target.value)}
              rows={3}
              placeholder="Explain why this item is being removed"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="cursor-pointer" onClick={closeRemovalDialog}>
              Cancel
            </Button>
            <Button type="button" className="cursor-pointer" disabled={busy} onClick={confirmRemovalWithReason}>
              {removalRequest && removingTarget?.entity === removalRequest.entityLabel && removingTarget.id === removalRequest.id
                ? <span className="inline-flex items-center gap-2"><PageLoader inline />Removing...</span>
                : "Confirm removal"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {safetyRequest ? <SafetyOverrideDialog alerts={safetyAlerts} onCancel={() => { setSafetyRequest(null); setSafetyAlerts([]); }}
        onConfirm={(overrides) => {
          const pending = safetyRequest;
          setSafetyRequest(null);
          setSafetyAlerts([]);
          if (pending.originatingVisitId !== activeVisitIdRef.current ||
            pending.selectionGeneration !== selectionGenerationRef.current) return;
          setBusy(true);
          void pending.operation(overrides).then(async () => {
            toast.success("Clinical action recorded with audited safety override.");
            await loadBase();
            if (encounterId && pending.selectionGeneration === selectionGenerationRef.current) {
              await loadEncounter(encounterId, pending.originatingVisitId, pending.selectionGeneration);
            }
          }).catch((error: unknown) => toast.error(errorMessage(error, "The overridden action could not be completed.")))
            .finally(() => setBusy(false));
        }} /> : null}
    </div>
  );
}

function InteractionsList() {
  const [rows, setRows] = useState<Array<{ id: string; genericA: string; genericB: string; severity: string; effect: string | null }>>([]);
  useEffect(() => {
    clinicalRequest<typeof rows>("drug-interactions?limit=100").then(({ data }) => setRows(data))
      .catch((error: unknown) => toast.error(errorMessage(error, "Interactions could not be loaded.")));
  }, []);
  return (
    <Card><CardHeader><CardTitle>Known interactions</CardTitle></CardHeader><CardContent className="space-y-2">
      {rows.map((row) => <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 text-sm">
        <span>{row.genericA} + {row.genericB}{row.effect ? ` · ${row.effect}` : ""}</span><Badge variant={row.severity === "MAJOR" || row.severity === "CONTRAINDICATED" ? "destructive" : "secondary"}>{row.severity}</Badge>
      </div>)}
      {!rows.length ? <p className="text-sm text-muted-foreground">No interactions have been configured.</p> : null}
    </CardContent></Card>
  );
}
