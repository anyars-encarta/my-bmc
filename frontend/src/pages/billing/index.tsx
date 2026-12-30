import { AlertTriangle, Printer, RefreshCw, Wallet } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect, type SearchableSelectOption } from "@/components/ui/searchable-select";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useDebouncedValue } from "@/hooks/use-registry";
import { errorMessage, registryRequest, withQuery } from "@/lib/patients-api";
import type { PatientSummary } from "@/types/patients";

type BillRow = {
  id: string;
  billNo: string;
  status: string;
  patientName: string;
  visitNo: string | null;
  patientAmount: string;
  paidAmount: string;
  balance: string;
  createdAt: string;
};
type BillDetails = BillRow & {
  lines: Array<{ id: string; description: string; quantity: string; unitPrice: string; patientAmount: string; status: string; priceFlag: string | null }>;
  payments: Array<{ id: string; method: string; amount: string; status: string; receivedAt: string; providerStatus: string | null }>;
  receipts: Array<{ id: string; receiptNo: string; issuedAt: string; printedCount: number }>;
};
type CashierSession = {
  id: string;
  tillCode: string;
  status: string;
  openingFloat: string;
  expectedCash: string | null;
  countedCash: string | null;
  variance: string | null;
  openedAt: string;
};
type PaymentGate = {
  id: string;
  orderNo: string;
  orderedAt: string;
  orderType: string;
  priority: string;
  patientName: string;
  visitNo: string | null;
};
type MomoReconItem = {
  entity_id: string;
  occurred_at: string;
  reason: string | null;
  payload: Record<string, unknown> | null;
};
type BillingPatientChoice = {
  id: string;
  name: string;
  mrn: string | null;
  phone: string | null;
};

const money = (value: string | number | null | undefined) => {
  const parsed = Number(value ?? 0);
  return `GHS ${Number.isFinite(parsed) ? parsed.toFixed(2) : "0.00"}`;
};

const openPrintPopup = () => {
  const popup = window.open("", "_blank", "width=420,height=740");
  if (!popup) {
    toast.error("Allow pop-ups to print receipts.");
    return null;
  }
  popup.opener = null;
  popup.document.write("<!doctype html><html><body style='font-family:sans-serif;padding:16px'>Preparing receipt…</body></html>");
  popup.document.close();
  return popup;
};

const withPrintAutoClose = (html: string) => {
  const script = `<script>(function(){const closePopup=()=>{setTimeout(()=>window.close(),50);};window.addEventListener('afterprint',closePopup);const media=window.matchMedia&&window.matchMedia('print');if(media&&media.addEventListener){media.addEventListener('change',function(event){if(!event.matches){closePopup();}});}})();</script>`;
  return html.includes("</body>") ? html.replace("</body>", `${script}</body>`) : `${html}${script}`;
};

const printReceiptPopup = async (receiptId: string, popup?: Window | null) => {
  const target = popup ?? openPrintPopup();
  if (!target) return;
  try {
    const response = await fetch(`/api/v1/receipts/${receiptId}.pdf`, {
      credentials: "include",
      headers: { Accept: "text/html" },
    });
    if (!response.ok) throw new Error("Receipt could not be loaded.");
    const html = await response.text();
    target.document.open();
    target.document.write(withPrintAutoClose(html));
    target.document.close();
    window.setTimeout(() => {
      target.focus();
      target.print();
    }, 120);
  } catch (error) {
    target.close();
    toast.error(errorMessage(error, "Receipt could not be printed."));
  }
};

function BillingPatientSearch({
  value,
  onChange,
}: {
  value: BillingPatientChoice | null;
  onChange: (choice: BillingPatientChoice | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<PatientSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const query = useDebouncedValue(term.trim(), 300);

  useEffect(() => {
    if (!open || query.length < 2) {
      setResults([]);
      return;
    }
    let active = true;
    setLoading(true);
    registryRequest<PatientSummary[]>(withQuery("patients", { q: query, limit: 20 }))
      .then(({ data }) => {
        if (active) setResults(data.filter((row) => !row.masked));
      })
      .catch((error: unknown) => {
        if (!active) return;
        setResults([]);
        toast.error(errorMessage(error, "Patient search failed."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, query]);

  return (
    <div className="relative">
      <Button type="button" variant="outline" className="w-full justify-start font-normal" onClick={() => setOpen((state) => !state)}>
        <span className="truncate">
          {value ? `${value.name} · MRN: ${value.mrn ?? "Unavailable"} · Phone: ${value.phone ?? "Unavailable"}` : "Search patient by name"}
        </span>
      </Button>
      {open ? (
        <div className="absolute z-30 mt-1 w-full rounded-md border bg-popover p-2 shadow-lg">
          <Input autoFocus value={term} onChange={(event) => setTerm(event.target.value)} placeholder="Type at least 2 characters" />
          <div className="max-h-56 overflow-y-auto py-1">
            {query.length < 2 ? <p className="p-2 text-sm text-muted-foreground">Type at least 2 characters.</p> : null}
            {loading ? <p className="p-2 text-sm text-muted-foreground">Searching…</p> : null}
            {!loading && query.length >= 2 && results.length === 0 ? <p className="p-2 text-sm text-muted-foreground">No matching patients.</p> : null}
            {results.map((patient) => (
              <button
                type="button"
                key={patient.id}
                className="block w-full rounded-sm px-2 py-2 text-left text-sm hover:bg-accent"
                onClick={() => {
                  onChange({
                    id: patient.id,
                    name: patient.fullName,
                    mrn: patient.mrn,
                    phone: patient.phone ?? null,
                  });
                  setOpen(false);
                  setTerm("");
                }}
              >
                <span className="block font-medium">{patient.fullName}</span>
                <span className="block text-xs text-muted-foreground">
                  MRN: {patient.mrn ?? "Unavailable"} · Phone: {patient.phone ?? "Unavailable"}
                </span>
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>Close</Button>
            {value ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => {
                onChange(null);
                setOpen(false);
              }}
              >
                Clear
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function BillingPage() {
  const [query, setQuery] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<BillingPatientChoice | null>(null);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [bills, setBills] = useState<BillRow[]>([]);
  const [selectedBillId, setSelectedBillId] = useState("");
  const [billDetails, setBillDetails] = useState<BillDetails | null>(null);
  const [session, setSession] = useState<CashierSession | null>(null);
  const [gates, setGates] = useState<PaymentGate[]>([]);
  const [momoRecon, setMomoRecon] = useState<MomoReconItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState("CASH");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [tenderedAmount, setTenderedAmount] = useState("");
  const [momoPhone, setMomoPhone] = useState("");
  const [openTillCode, setOpenTillCode] = useState("");
  const [openingFloat, setOpeningFloat] = useState("0");
  const [blindCount, setBlindCount] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideOrderId, setOverrideOrderId] = useState("");

  const billOptions = useMemo<SearchableSelectOption[]>(
    () => bills.map((bill) => ({
      value: bill.id,
      label: `${bill.billNo} · ${bill.patientName}`,
      keywords: `${bill.status} ${bill.visitNo ?? ""} ${bill.balance}`,
    })),
    [bills],
  );

  const refreshSessions = async () => {
    const result = await registryRequest<CashierSession[]>(withQuery("cashier-sessions", { mine: true, status: "OPEN", limit: 1 }));
    setSession(result.data[0] ?? null);
  };
  const refreshBills = async () => {
    const result = await registryRequest<BillRow[]>(withQuery("bills", {
      q: query || undefined,
      patientId: selectedPatient?.id ?? undefined,
      status: statusFilter === "ALL" ? undefined : statusFilter,
      limit: 80,
    }));
    setBills(result.data);
    if (!selectedBillId && result.data[0]?.id) setSelectedBillId(result.data[0].id);
  };
  const refreshBillDetails = async (billId: string) => {
    const result = await registryRequest<BillDetails>(`bills/${billId}`);
    setBillDetails(result.data);
  };
  const refreshGates = async () => {
    const result = await registryRequest<PaymentGate[]>("billing/payment-gates");
    setGates(result.data);
  };
  const refreshMomoRecon = async () => {
    const result = await registryRequest<MomoReconItem[]>("billing/momo-reconciliation");
    setMomoRecon(result.data);
  };
  const refreshAll = async () => {
    await Promise.all([refreshSessions(), refreshBills(), refreshGates(), refreshMomoRecon()]);
    if (selectedBillId) await refreshBillDetails(selectedBillId);
  };

  useEffect(() => {
    refreshAll().catch((error: unknown) => toast.error(errorMessage(error, "Billing data could not be loaded.")));
  }, []);

  useEffect(() => {
    refreshBills().catch((error: unknown) => toast.error(errorMessage(error, "Bills could not be loaded.")));
  }, [query, selectedPatient, statusFilter]);

  useEffect(() => {
    if (!selectedBillId) {
      setBillDetails(null);
      return;
    }
    refreshBillDetails(selectedBillId).catch((error: unknown) => toast.error(errorMessage(error, "Bill details could not be loaded.")));
  }, [selectedBillId]);

  const openSession = async () => {
    if (!openTillCode.trim()) {
      toast.error("Enter a till code.");
      return;
    }
    setBusy(true);
    try {
      await registryRequest<CashierSession>("cashier-sessions", {
        method: "POST",
        body: { tillCode: openTillCode.trim(), openingFloat: Number(openingFloat || 0) },
      });
      toast.success("Cashier session opened.");
      setOpenTillCode("");
      setOpeningFloat("0");
      await refreshSessions();
    } catch (error) {
      toast.error(errorMessage(error, "Cashier session could not be opened."));
    } finally {
      setBusy(false);
    }
  };

  const closeSession = async () => {
    if (!session) return;
    if (blindCount === "") {
      toast.error("Enter the blind count.");
      return;
    }
    setBusy(true);
    try {
      await registryRequest<CashierSession>(`cashier-sessions/${session.id}/close`, {
        method: "POST",
        body: { countedCash: Number(blindCount) },
      });
      toast.success("Cashier session closed.");
      setBlindCount("");
      await refreshSessions();
      await refreshBills();
    } catch (error) {
      toast.error(errorMessage(error, "Cashier session could not be closed."));
    } finally {
      setBusy(false);
    }
  };

  const takePayment = async () => {
    if (!billDetails) return;
    const amount = Number(paymentAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error("Enter a valid payment amount.");
      return;
    }
    if (paymentMethod === "MOMO" && !momoPhone.trim()) {
      toast.error("Enter the MoMo number.");
      return;
    }
    if (paymentMethod === "CASH" && !session) {
      toast.error("Open a cashier session before taking cash.");
      return;
    }
    setBusy(true);
    try {
      const { data } = await registryRequest<{ payment: { id: string }; receipt?: { id: string } | null }>(`bills/${billDetails.id}/payments`, {
        method: "POST",
        headers: { "Idempotency-Key": `ui-${crypto.randomUUID()}` },
        body: {
          method: paymentMethod,
          amount,
          tendered: paymentMethod === "CASH" ? Number(tenderedAmount || amount) : undefined,
          momoPhone: paymentMethod === "MOMO" ? momoPhone.trim() : undefined,
        },
      });
      toast.success(paymentMethod === "MOMO" ? "MoMo request submitted." : "Payment confirmed.");
      if (data.receipt?.id) {
        await printReceiptPopup(data.receipt.id);
      }
      setPaymentAmount("");
      setTenderedAmount("");
      setMomoPhone("");
      await refreshBillDetails(billDetails.id);
      await refreshBills();
      await refreshGates();
    } catch (error) {
      toast.error(errorMessage(error, "Payment could not be recorded."));
    } finally {
      setBusy(false);
    }
  };

  const reprintReceipt = async (receiptId: string) => {
    const printWindow = openPrintPopup();
    if (!printWindow) return;
    try {
      await registryRequest(`receipts/${receiptId}/reprint`, { method: "POST" });
      await printReceiptPopup(receiptId, printWindow);
      if (billDetails) await refreshBillDetails(billDetails.id);
    } catch (error) {
      printWindow.close();
      toast.error(errorMessage(error, "Receipt could not be reprinted."));
    }
  };

  const overrideGate = async () => {
    if (!overrideOrderId) {
      toast.error("Select an order to override.");
      return;
    }
    if (!overrideReason.trim() || overrideReason.trim().length < 3) {
      toast.error("Enter a reason for the override.");
      return;
    }
    setBusy(true);
    try {
      await registryRequest(`orders/${overrideOrderId}/payment-override`, {
        method: "POST",
        body: { reason: overrideReason.trim() },
      });
      toast.success("Order payment gate overridden.");
      setOverrideReason("");
      setOverrideOrderId("");
      await refreshGates();
    } catch (error) {
      toast.error(errorMessage(error, "Order override failed."));
    } finally {
      setBusy(false);
    }
  };

  const resolveRecon = async (itemId: string) => {
    setBusy(true);
    try {
      await registryRequest(`billing/momo-reconciliation/${encodeURIComponent(itemId)}/resolve`, {
        method: "POST",
        body: { note: "Reviewed and reconciled by billing officer." },
      });
      toast.success("Reconciliation item resolved.");
      await refreshMomoRecon();
    } catch (error) {
      toast.error(errorMessage(error, "Could not resolve reconciliation item."));
    } finally {
      setBusy(false);
    }
  };

  const billTotals = useMemo(() => {
    if (!billDetails) return { patientTotal: 0, paid: 0, balance: 0 };
    const patientTotal = billDetails.lines
      .filter((line) => line.status !== "VOIDED")
      .reduce((sum, line) => sum + Number(line.patientAmount || 0), 0);
    const paid = billDetails.payments
      .filter((payment) => payment.status === "CONFIRMED")
      .reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    const fallbackTotal = Number(billDetails.patientAmount || 0);
    const resolvedTotal = patientTotal > 0 ? patientTotal : fallbackTotal;
    return {
      patientTotal: resolvedTotal,
      paid,
      balance: Math.max(0, resolvedTotal - paid),
    };
  }, [billDetails]);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Billing & cashier</h1>
          <p className="text-sm text-muted-foreground">Manage bills, payments (cash/MoMo), receipts and payment gates.</p>
        </div>
        <Button type="button" variant="outline" onClick={() => refreshAll().catch((error: unknown) => toast.error(errorMessage(error, "Refresh failed.")))}>
          <RefreshCw className="mr-2 size-4" /> Refresh
        </Button>
      </div>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><Wallet className="size-4" /> Cashier till</CardTitle></CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2">
          {!session ? (
            <>
              <div className="space-y-2">
                <Label>Till code</Label>
                <Input value={openTillCode} onChange={(event) => setOpenTillCode(event.target.value)} placeholder="Front desk till" />
              </div>
              <div className="space-y-2">
                <Label>Opening float (GHS)</Label>
                <Input type="number" min="0" step="0.01" value={openingFloat} onChange={(event) => setOpeningFloat(event.target.value)} />
              </div>
              <div className="md:col-span-2">
                <Button type="button" disabled={busy} onClick={openSession}>Open cashier session</Button>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1">
                <p className="text-sm text-muted-foreground">Current till</p>
                <p className="font-medium">{session.tillCode}</p>
              </div>
              <div className="space-y-1">
                <p className="text-sm text-muted-foreground">Opened</p>
                <p className="font-medium">{new Date(session.openedAt).toLocaleString()}</p>
              </div>
              <div className="space-y-2">
                <Label>Blind count (GHS)</Label>
                <Input type="number" min="0" step="0.01" value={blindCount} onChange={(event) => setBlindCount(event.target.value)} />
              </div>
              <div className="md:col-span-2">
                <Button type="button" variant="destructive" disabled={busy} onClick={closeSession}>Close session</Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Bills</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-2 md:col-span-2">
              <Label>Search by patient</Label>
              <BillingPatientSearch value={selectedPatient} onChange={setSelectedPatient} />
            </div>
            <div className="space-y-2">
              <Label>Status</Label>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger><SelectValue placeholder="Any status" /></SelectTrigger>
                <SelectContent>
                  {["ALL", "OPEN", "FINALISED", "PARTIALLY_PAID", "PAID"].map((item) => (
                    <SelectItem key={item} value={item}>{item === "ALL" ? "Any status" : item}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-2">
            <Label>Search by bill number or visit number</Label>
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Bill or visit search" />
          </div>

          <div className="space-y-2">
            <Label>Bill</Label>
            <SearchableSelect
              options={billOptions}
              value={selectedBillId}
              onValueChange={setSelectedBillId}
              placeholder="Select a bill"
              searchPlaceholder="Search bill or patient..."
            />
          </div>

          {billDetails ? (
            <div className="space-y-4 rounded-md border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={billTotals.balance === 0 ? "default" : "secondary"}>{billDetails.status}</Badge>
                <span className="text-sm text-muted-foreground">{billDetails.billNo} · {billDetails.patientName}</span>
              </div>
              <div className="grid gap-2 text-sm md:grid-cols-3">
                <p><span className="text-muted-foreground">Patient total:</span> {money(billTotals.patientTotal)}</p>
                <p><span className="text-muted-foreground">Paid:</span> {money(billTotals.paid)}</p>
                <p><span className="text-muted-foreground">Balance:</span> {money(billTotals.balance)}</p>
              </div>
              <div className="space-y-2">
                <h3 className="font-medium">Bill lines</h3>
                <div className="space-y-2 text-sm">
                  {billDetails.lines.map((line) => (
                    <div key={line.id} className="flex items-center justify-between rounded border px-3 py-2">
                      <div>
                        <p className="font-medium">{line.description}</p>
                        <p className="text-muted-foreground">Qty {line.quantity} · Unit {money(line.unitPrice)} {line.priceFlag === "PRICE_MISSING" ? "· Price missing" : ""}</p>
                      </div>
                      <div className="text-right">
                        <p>{money(line.patientAmount)}</p>
                        <Badge variant={line.status === "PENDING" ? "destructive" : "secondary"}>{line.status}</Badge>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid gap-3 rounded border p-3 md:grid-cols-4">
                <div className="space-y-2">
                  <Label>Payment method</Label>
                  <Select value={paymentMethod} onValueChange={setPaymentMethod}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {["CASH", "MOMO", "CARD", "BANK_TRANSFER", "CHEQUE"].map((method) => (
                        <SelectItem key={method} value={method}>{method}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Amount (GHS)</Label>
                  <Input type="number" min="0" step="0.01" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} />
                </div>
                {paymentMethod === "CASH" ? (
                  <div className="space-y-2">
                    <Label>Tendered (GHS)</Label>
                    <Input type="number" min="0" step="0.01" value={tenderedAmount} onChange={(event) => setTenderedAmount(event.target.value)} />
                  </div>
                ) : null}
                {paymentMethod === "MOMO" ? (
                  <div className="space-y-2">
                    <Label>MoMo number</Label>
                    <Input value={momoPhone} onChange={(event) => setMomoPhone(event.target.value)} placeholder="024..." />
                  </div>
                ) : null}
                <div className="md:col-span-4">
                  <Button type="button" disabled={busy} onClick={takePayment}>Record payment</Button>
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="font-medium">Receipts</h3>
                {billDetails.receipts.length === 0 ? <p className="text-sm text-muted-foreground">No receipts yet.</p> : (
                  <div className="space-y-2">
                    {billDetails.receipts.map((item) => (
                      <div key={item.id} className="flex items-center justify-between rounded border px-3 py-2 text-sm">
                        <p>{item.receiptNo} · printed {item.printedCount} time(s)</p>
                        <Button type="button" size="sm" variant="outline" onClick={() => reprintReceipt(item.id)}>
                          <Printer className="mr-2 size-4" /> Reprint
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Select a bill to view details.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><AlertTriangle className="size-4" /> Payment-gated orders</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {gates.length === 0 ? <p className="text-sm text-muted-foreground">No orders are currently gated.</p> : (
            <div className="space-y-2">
              {gates.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={`w-full rounded border px-3 py-2 text-left text-sm ${overrideOrderId === item.id ? "border-primary" : ""}`}
                  onClick={() => setOverrideOrderId(item.id)}
                >
                  <p className="font-medium">{item.orderNo} · {item.patientName}</p>
                  <p className="text-muted-foreground">{item.orderType} · {item.priority} · {item.visitNo ?? "No visit number"}</p>
                </button>
              ))}
            </div>
          )}
          <div className="space-y-2">
            <Label>Override reason</Label>
            <Textarea value={overrideReason} onChange={(event) => setOverrideReason(event.target.value)} placeholder="Reason for payment override" />
          </div>
          <Button type="button" variant="secondary" disabled={busy || !overrideOrderId} onClick={overrideGate}>
            Override selected order
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>MoMo reconciliation queue</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {momoRecon.length === 0 ? <p className="text-sm text-muted-foreground">No unmatched MoMo callbacks.</p> : momoRecon.map((item) => (
            <div key={item.entity_id} className="flex items-center justify-between rounded border px-3 py-2 text-sm">
              <div>
                <p className="font-medium">{String(item.payload?.referenceId ?? item.payload?.externalId ?? "Unmatched callback")}</p>
                <p className="text-muted-foreground">{new Date(item.occurred_at).toLocaleString()}</p>
              </div>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => resolveRecon(item.entity_id)}>
                Resolve
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

