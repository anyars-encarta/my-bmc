import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";

import { db } from "../../db/index.js";
import {
  auditLog,
  bill,
  billLine,
  cashierLedger,
  cashierSession,
  clinicalOrder,
  patient,
  patientDeposit,
  patientPayment,
  receipt,
  refund,
  serviceItem,
  visit,
  waiverRequest,
} from "../../db/schema/index.js";
import {
  captureOrderCharge,
  clearPayBeforeServiceOrders,
  ensureBillsForVisits,
} from "../../lib/billingCore.js";
import { conflict, forbidden, notFound, validationError } from "../../lib/errors.js";
import { requestToPay, verifyCallbackSignature, pollRequestToPay, MomoGatewayError } from "../../lib/momoGateway.js";
import { requireAnyRole } from "../../lib/platform.js";

const router = Router();

const BILLING_READ = ["super_admin", "hospital_admin", "cashier", "billing_officer", "accounts", "doctor", "nurse", "midwife"] as const;
const BILLING_WRITE = ["super_admin", "hospital_admin", "cashier", "billing_officer"] as const;
const ACCOUNTS_WRITE = ["super_admin", "hospital_admin", "accounts"] as const;
const uuid = z.string().uuid();
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paymentMethods = ["CASH", "MOMO", "CARD", "BANK_TRANSFER", "CHEQUE", "DEPOSIT"] as const;
const listLimit = (value: unknown, fallback = 40) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 200) : fallback;
};
const requestId = (value: unknown, field: string) => {
  if (typeof value !== "string" || !uuid.safeParse(value).success) {
    throw validationError(`A valid ${field} reference is required.`, "INVALID_ID");
  }
  return value;
};
const parseBody = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    throw validationError("Some fields are invalid.", "VALIDATION_ERROR", {
      fieldErrors: parsed.error.flatten().fieldErrors,
    });
  }
  return parsed.data;
};
const normalizeAmount = (value: string | number) => Number(Number(value).toFixed(2));
const amountSchema = z.coerce.number().finite().positive().max(999999999999.99);
const optionalText = (limit: number) => z.string().trim().max(limit).nullish().transform((value) => value || null);

const receiptPeriod = () => String(new Date().getUTCFullYear());
const nextReceiptNo = async () => {
  const period = receiptPeriod();
  const result = await db.execute(sql<{ next_value: number }>`
    SELECT next_doc_number('RECEIPT', ${period})::bigint AS next_value
  `);
  const next = Number(result.rows[0]?.next_value ?? 0);
  if (!Number.isFinite(next) || next <= 0) throw new Error("Receipt sequence failed.");
  return `RCP-${period}-${String(next).padStart(6, "0")}`;
};

const activeCashierSession = async (userId: string) => {
  const [session] = await db.select().from(cashierSession).where(and(
    eq(cashierSession.cashierUserId, userId),
    eq(cashierSession.status, "OPEN"),
  )).orderBy(desc(cashierSession.openedAt)).limit(1);
  return session ?? null;
};

const billSummary = async (billId: string) => {
  const [record] = await db.select({
    bill,
    patientName: sql<string>`concat(${patient.firstName}, ' ', ${patient.lastName})`,
    visitNo: visit.visitNo,
  }).from(bill)
    .innerJoin(patient, eq(patient.id, bill.patientId))
    .leftJoin(visit, eq(visit.id, bill.visitId))
    .where(eq(bill.id, billId))
    .limit(1);
  return record ?? null;
};

const recomputeBillStatus = async (billId: string) => {
  await db.execute(sql`
    UPDATE bill b
    SET
      patient_amount = GREATEST(0, b.gross_amount - b.discount_amount - b.waiver_amount - b.insurer_amount),
      status = CASE
        WHEN b.status = 'CANCELLED' THEN b.status
        WHEN (b.gross_amount - b.discount_amount - b.waiver_amount - b.insurer_amount) <= 0 THEN 'PAID'
        WHEN b.paid_amount + b.deposit_applied = 0 THEN CASE WHEN b.status = 'OPEN' THEN 'OPEN' ELSE 'FINALISED' END
        WHEN b.paid_amount + b.deposit_applied >= (b.gross_amount - b.discount_amount - b.waiver_amount - b.insurer_amount) THEN 'PAID'
        ELSE 'PARTIALLY_PAID'
      END,
      version = b.version + 1
    WHERE b.id = ${billId}::uuid
  `);
};

const confirmPayment = async (paymentId: string, actorUserId: string | null, includeCashierLedger: boolean) => {
  const [payment] = await db.select().from(patientPayment).where(eq(patientPayment.id, paymentId)).limit(1);
  if (!payment) throw notFound("Payment not found.", "PAYMENT_NOT_FOUND");
  if (payment.status === "CONFIRMED" || payment.status === "REVERSED") return payment;
  if (payment.status !== "PENDING") throw conflict("Only pending payments can be confirmed.", "PAYMENT_STATE_CONFLICT");
  const receiptNo = await nextReceiptNo();
  const updates = await db.execute(sql<{ payment_id: string }>`
    WITH confirmed AS (
      UPDATE patient_payment
      SET status = 'CONFIRMED',
          provider_checked_at = now()
      WHERE id = ${paymentId}::uuid AND status = 'PENDING'
      RETURNING id, bill_id, amount, method, cashier_session_id
    ),
    bill_update AS (
      UPDATE bill b
      SET paid_amount = b.paid_amount + confirmed.amount
      FROM confirmed
      WHERE b.id = confirmed.bill_id
        AND (COALESCE(b.paid_amount, 0) + COALESCE(b.deposit_applied, 0) + confirmed.amount) <= COALESCE(b.patient_amount, 0)
      RETURNING b.id
    ),
    ledger_entry AS (
      INSERT INTO cashier_ledger (cashier_session_id, entry_type, method, amount, ref_type, ref_id, created_by)
      SELECT confirmed.cashier_session_id, 'PAYMENT_IN', confirmed.method, confirmed.amount, 'patient_payment', confirmed.id, ${actorUserId}
      FROM confirmed
      INNER JOIN bill_update ON bill_update.id = confirmed.bill_id
      WHERE ${includeCashierLedger} = true
      RETURNING id
    ),
    new_receipt AS (
      INSERT INTO receipt (receipt_no, patient_payment_id, bill_id)
      SELECT ${receiptNo}, confirmed.id, confirmed.bill_id
      FROM confirmed
      INNER JOIN bill_update ON bill_update.id = confirmed.bill_id
      ON CONFLICT (patient_payment_id) DO NOTHING
      RETURNING id
    )
    SELECT confirmed.id AS payment_id FROM confirmed
    INNER JOIN bill_update ON bill_update.id = confirmed.bill_id
  `);
  const changed = updates.rows[0];
  if (!changed) {
    await db.update(patientPayment).set({
      status: "FAILED",
      providerStatus: "OVERPAYMENT_BLOCKED",
      providerCheckedAt: new Date(),
    }).where(eq(patientPayment.id, paymentId));
    throw conflict("Payment exceeds the bill balance and cannot be confirmed.", "BILL_OVERPAYMENT_NOT_ALLOWED");
  }
  await recomputeBillStatus(payment.billId);
  await clearPayBeforeServiceOrders(payment.billId, actorUserId);
  const [confirmed] = await db.select().from(patientPayment).where(eq(patientPayment.id, paymentId)).limit(1);
  if (!confirmed) throw new Error("Payment confirmation failed.");
  return confirmed;
};

const outstandingBalance = (record: {
  patientAmount: string | number | null;
  paidAmount: string | number | null;
  depositApplied: string | number | null;
}) => {
  const patientAmount = Number(record.patientAmount ?? 0);
  const paidAmount = Number(record.paidAmount ?? 0);
  const depositApplied = Number(record.depositApplied ?? 0);
  return Math.max(0, patientAmount - paidAmount - depositApplied);
};

const assertNotOverpaying = (
  amount: number,
  billRecord: {
    patientAmount: string | number | null;
    paidAmount: string | number | null;
    depositApplied: string | number | null;
  },
) => {
  const remaining = outstandingBalance(billRecord);
  if (remaining <= 0) {
    throw conflict("This bill is already fully paid.", "BILL_ALREADY_PAID");
  }
  if (amount > remaining + 0.000001) {
    throw conflict(`Payment exceeds the remaining balance (${remaining.toFixed(2)}).`, "BILL_OVERPAYMENT_NOT_ALLOWED");
  }
};

const confirmPaymentWithOverpayGuard = async (
  paymentId: string,
  actorUserId: string | null,
  includeCashierLedger: boolean,
) => {
  try {
    return await confirmPayment(paymentId, actorUserId, includeCashierLedger);
  } catch (error) {
    const [existing] = await db.select().from(patientPayment).where(eq(patientPayment.id, paymentId)).limit(1);
    if (!existing) throw notFound("Payment not found.", "PAYMENT_NOT_FOUND");
    throw error;
  }
};

const paymentPayloadSchema = z.object({
  method: z.enum(paymentMethods),
  amount: amountSchema,
  tendered: z.coerce.number().finite().positive().max(999999999999.99).optional(),
  momoPhone: z.string().trim().min(10).max(20).optional(),
  reference: optionalText(100),
});

router.get("/bills", requireAnyRole(BILLING_READ), async (req, res, next) => {
  try {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";
    const patientId = typeof req.query.patientId === "string" && uuid.safeParse(req.query.patientId).success
      ? req.query.patientId
      : null;
    const limit = listLimit(req.query.limit);
    const rows = await db.select({
      bill,
      patientName: sql<string>`concat(${patient.firstName}, ' ', ${patient.lastName})`,
      visitNo: visit.visitNo,
    }).from(bill)
      .innerJoin(patient, eq(patient.id, bill.patientId))
      .leftJoin(visit, eq(visit.id, bill.visitId))
      .where(and(
        patientId ? eq(bill.patientId, patientId) : undefined,
        status ? eq(bill.status, status as any) : undefined,
        q ? or(
          ilike(bill.billNo, `%${q}%`),
          ilike(patient.firstName, `%${q}%`),
          ilike(patient.lastName, `%${q}%`),
          ilike(visit.visitNo, `%${q}%`),
        ) : undefined,
      ))
      .orderBy(desc(bill.createdAt))
      .limit(limit);
    res.json({
      data: rows.map((row) => ({
        ...row.bill,
        patientName: row.patientName,
        visitNo: row.visitNo,
      })),
    });
  } catch (error) {
    next(error);
  }
});

router.get("/bills/:id", requireAnyRole(BILLING_READ), async (req, res, next) => {
  try {
    const id = requestId(req.params.id, "bill");
    const summary = await billSummary(id);
    if (!summary) throw notFound("Bill not found.", "BILL_NOT_FOUND");
    const lines = await db.select().from(billLine).where(eq(billLine.billId, id)).orderBy(asc(billLine.lineNo));
    const payments = await db.select().from(patientPayment).where(eq(patientPayment.billId, id)).orderBy(desc(patientPayment.receivedAt));
    const receipts = payments.length
      ? await db.select().from(receipt).where(inArray(receipt.patientPaymentId, payments.map((item) => item.id))).orderBy(desc(receipt.issuedAt))
      : [];
    res.json({
      data: {
        ...summary.bill,
        patientName: summary.patientName,
        visitNo: summary.visitNo,
        lines,
        payments,
        receipts,
      },
    });
  } catch (error) {
    next(error);
  }
});

const manualLineSchema = z.object({
  serviceItemId: uuid,
  quantity: z.coerce.number().positive().max(1_000_000).default(1),
  unitPrice: z.coerce.number().min(0).max(999999999999.99).nullish(),
  serviceDate: dateOnly.default(new Date().toISOString().slice(0, 10)),
  description: optionalText(300),
});

router.post("/bills/:id/lines", requireAnyRole(["super_admin", "hospital_admin", "billing_officer"]), async (req, res, next) => {
  try {
    const id = requestId(req.params.id, "bill");
    const payload = parseBody(manualLineSchema, req.body);
    const [targetBill] = await db.select().from(bill).where(eq(bill.id, id)).limit(1);
    if (!targetBill) throw notFound("Bill not found.", "BILL_NOT_FOUND");
    if (targetBill.status !== "OPEN") throw conflict("Only open bills can be edited.", "BILL_NOT_OPEN");
    const [service] = await db.select({ id: serviceItem.id, name: serviceItem.name, active: serviceItem.active })
      .from(serviceItem).where(eq(serviceItem.id, payload.serviceItemId)).limit(1);
    if (!service?.active) throw validationError("Choose an active service.", "SERVICE_ITEM_INVALID");
    const amount = payload.unitPrice === undefined || payload.unitPrice === null ? null : String(payload.unitPrice);
    const result = await db.execute(sql<{ id: string }>`
      WITH next_line AS (
        SELECT COALESCE(MAX(line_no), 0) + 1 AS line_no
        FROM bill_line
        WHERE bill_id = ${id}::uuid
      ),
      inserted AS (
        INSERT INTO bill_line (
          bill_id, line_no, service_item_id, description, source_type, quantity, unit_price,
          gross_amount, discount_amount, covered_amount, patient_amount, status, price_flag, service_date
        )
        SELECT
          ${id}::uuid, next_line.line_no, ${service.id}::uuid, COALESCE(${payload.description}, ${service.name}),
          'MANUAL', ${String(payload.quantity)}::numeric, COALESCE(${amount}::numeric, 0),
          (${String(payload.quantity)}::numeric * COALESCE(${amount}::numeric, 0)),
          0, 0, (${String(payload.quantity)}::numeric * COALESCE(${amount}::numeric, 0)),
          CASE WHEN ${amount}::numeric IS NULL THEN 'PENDING' ELSE 'BILLED' END,
          CASE WHEN ${amount}::numeric IS NULL THEN 'PRICE_MISSING' ELSE NULL END,
          ${payload.serviceDate}::date
        FROM next_line
        RETURNING id
      )
      SELECT id FROM inserted
    `);
    const inserted = result.rows[0];
    if (!inserted) throw new Error("Manual bill line could not be created.");
    await db.execute(sql`
      UPDATE bill
      SET gross_amount = (
            SELECT COALESCE(SUM(gross_amount), 0) FROM bill_line
            WHERE bill_id = ${id}::uuid AND status <> 'VOIDED'
          ),
          discount_amount = (
            SELECT COALESCE(SUM(discount_amount), 0) FROM bill_line
            WHERE bill_id = ${id}::uuid AND status <> 'VOIDED'
          ),
          version = version + 1
      WHERE id = ${id}::uuid
    `);
    await recomputeBillStatus(id);
    res.status(201).json({ data: { id: inserted.id } });
  } catch (error) {
    next(error);
  }
});

router.post("/bills/:id/lines/:lineId/void", requireAnyRole(["super_admin", "hospital_admin", "billing_officer"]), async (req, res, next) => {
  try {
    const id = requestId(req.params.id, "bill");
    const lineId = requestId(req.params.lineId, "bill line");
    const payload = parseBody(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    const [updated] = await db.update(billLine).set({
      status: "VOIDED",
      voidedBy: req.user?.id ?? null,
      voidedReason: payload.reason,
    }).where(and(
      eq(billLine.id, lineId),
      eq(billLine.billId, id),
      sql`${billLine.status} <> 'VOIDED'`,
    )).returning({ id: billLine.id });
    if (!updated) throw conflict("This bill line cannot be voided.", "BILL_LINE_STATE_CONFLICT");
    await db.execute(sql`
      UPDATE bill
      SET gross_amount = (
            SELECT COALESCE(SUM(gross_amount), 0) FROM bill_line
            WHERE bill_id = ${id}::uuid AND status <> 'VOIDED'
          ),
          discount_amount = (
            SELECT COALESCE(SUM(discount_amount), 0) FROM bill_line
            WHERE bill_id = ${id}::uuid AND status <> 'VOIDED'
          ),
          version = version + 1
      WHERE id = ${id}::uuid
    `);
    await recomputeBillStatus(id);
    res.json({ data: { id: updated.id, status: "VOIDED" } });
  } catch (error) {
    next(error);
  }
});

router.post("/bills/:id/finalise", requireAnyRole(["super_admin", "hospital_admin", "billing_officer"]), async (req, res, next) => {
  try {
    const id = requestId(req.params.id, "bill");
    const [targetBill] = await db.select().from(bill).where(eq(bill.id, id)).limit(1);
    if (!targetBill) throw notFound("Bill not found.", "BILL_NOT_FOUND");
    if (targetBill.status !== "OPEN") throw conflict("Only open bills can be finalised.", "BILL_NOT_OPEN");
    const [blocking] = await db.select({ id: billLine.id, flag: billLine.priceFlag, status: billLine.status })
      .from(billLine)
      .where(and(
        eq(billLine.billId, id),
        inArray(billLine.status, ["PENDING"]),
      ))
      .limit(1);
    if (blocking) throw conflict("Resolve pending or missing-price lines before finalising.", "PRICE_MISSING");
    const [updated] = await db.update(bill).set({
      status: "FINALISED",
      finalisedAt: new Date(),
      finalisedBy: req.user?.id ?? null,
      version: sql`${bill.version} + 1`,
    }).where(and(eq(bill.id, id), eq(bill.status, "OPEN"))).returning();
    if (!updated) throw conflict("Bill finalisation conflicted with another update.", "BILL_STATE_CONFLICT");
    await recomputeBillStatus(id);
    res.json({ data: updated });
  } catch (error) {
    next(error);
  }
});

router.post("/bills/:id/reopen", requireAnyRole(["super_admin", "hospital_admin", "billing_officer"]), async (req, res, next) => {
  try {
    const id = requestId(req.params.id, "bill");
    const payload = parseBody(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    const [updated] = await db.update(bill).set({
      status: "OPEN",
      finalisedAt: null,
      finalisedBy: null,
      version: sql`${bill.version} + 1`,
    }).where(and(eq(bill.id, id), inArray(bill.status, ["FINALISED", "PARTIALLY_PAID"]))).returning();
    if (!updated) throw conflict("Only finalised bills can be reopened.", "BILL_STATE_CONFLICT");
    await db.insert(auditLog).values({
      action: "OVERRIDE",
      entityType: "bill",
      entityId: id,
      actorUserId: req.user?.id ?? null,
      actorRoles: req.user?.roles ?? [],
      reason: payload.reason,
      before: { status: "FINALISED" },
      after: { status: "OPEN" },
    });
    res.json({ data: updated });
  } catch (error) {
    next(error);
  }
});

router.post("/bills/:id/payments", requireAnyRole(BILLING_WRITE), async (req, res, next) => {
  try {
    if (!req.user?.id) throw forbidden("Sign in before recording payments.");
    const idempotencyKey = req.get("Idempotency-Key")?.trim();
    if (!idempotencyKey || idempotencyKey.length < 8) {
      throw validationError("Idempotency-Key header is required for payments.", "PAYMENT_IDEMPOTENCY_REQUIRED");
    }
    const id = requestId(req.params.id, "bill");
    const payload = parseBody(paymentPayloadSchema, req.body);
    const summary = await billSummary(id);
    if (!summary) throw notFound("Bill not found.", "BILL_NOT_FOUND");
    if (!["OPEN", "FINALISED", "PARTIALLY_PAID"].includes(summary.bill.status)) {
      throw conflict("This bill is not accepting payments.", "BILL_PAYMENT_NOT_ALLOWED");
    }
    const amount = normalizeAmount(payload.amount);
    if (amount <= 0) throw validationError("Payment amount must be greater than zero.", "PAYMENT_AMOUNT_INVALID");
    assertNotOverpaying(amount, {
      patientAmount: summary.bill.patientAmount,
      paidAmount: summary.bill.paidAmount,
      depositApplied: summary.bill.depositApplied,
    });
    const [existing] = await db.select().from(patientPayment).where(eq(patientPayment.idempotencyKey, idempotencyKey)).limit(1);
    if (existing) {
      const [existingReceipt] = await db.select().from(receipt).where(eq(receipt.patientPaymentId, existing.id)).limit(1);
      res.json({ data: { payment: existing, receipt: existingReceipt ?? null, idempotent: true } });
      return;
    }
    if (payload.method === "CASH") {
      const session = await activeCashierSession(req.user.id);
      if (!session) throw conflict("Open a cashier session before taking cash.", "CASHIER_SESSION_REQUIRED");
      const tendered = payload.tendered ?? amount;
      if (tendered < amount) throw validationError("Tendered amount cannot be less than the payment.", "CASH_TENDERED_TOO_LOW");
      const change = normalizeAmount(tendered - amount);
      const [created] = await db.insert(patientPayment).values({
        idempotencyKey,
        billId: id,
        patientId: summary.bill.patientId,
        method: payload.method,
        amount: String(amount),
        status: "PENDING",
        tendered: String(normalizeAmount(tendered)),
        changeGiven: String(change),
        cashierSessionId: session.id,
        receivedBy: req.user.id,
      }).returning();
      if (!created) throw new Error("Cash payment could not be recorded.");
      const confirmed = await confirmPaymentWithOverpayGuard(created.id, req.user.id, true);
      const [issuedReceipt] = await db.select().from(receipt).where(eq(receipt.patientPaymentId, confirmed.id)).limit(1);
      res.status(201).json({ data: { payment: confirmed, receipt: issuedReceipt ?? null } });
      return;
    }
    if (payload.method === "MOMO") {
      if (!payload.momoPhone) throw validationError("MoMo number is required.", "MOMO_PHONE_REQUIRED");
      const [created] = await db.insert(patientPayment).values({
        idempotencyKey,
        billId: id,
        patientId: summary.bill.patientId,
        method: "MOMO",
        amount: String(amount),
        status: "PENDING",
        momoPhone: payload.momoPhone,
        receivedBy: req.user.id,
      }).returning();
      if (!created) throw new Error("MoMo payment could not be started.");
      const request = await requestToPay({
        phone: payload.momoPhone,
        amount: String(amount),
        externalId: created.id,
      });
      const [updated] = await db.update(patientPayment).set({
        momoReferenceId: request.referenceId,
        providerStatus: request.providerStatus,
      }).where(eq(patientPayment.id, created.id)).returning();
      res.status(202).json({ data: { payment: updated, momo: { referenceId: request.referenceId, status: request.providerStatus } } });
      return;
    }
    const [created] = await db.insert(patientPayment).values({
      idempotencyKey,
      billId: id,
      patientId: summary.bill.patientId,
      method: payload.method,
      amount: String(amount),
      status: "PENDING",
      providerStatus: payload.reference,
      receivedBy: req.user.id,
    }).returning();
    if (!created) throw new Error("Payment could not be recorded.");
    const confirmed = await confirmPaymentWithOverpayGuard(created.id, req.user.id, false);
    const [issuedReceipt] = await db.select().from(receipt).where(eq(receipt.patientPaymentId, confirmed.id)).limit(1);
    res.status(201).json({ data: { payment: confirmed, receipt: issuedReceipt ?? null } });
  } catch (error) {
    next(error);
  }
});

router.post("/payments/momo/request", requireAnyRole(BILLING_WRITE), async (req, res, next) => {
  try {
    const payload = parseBody(z.object({
      paymentId: uuid,
      phone: z.string().trim().min(10).max(20).optional(),
    }), req.body);
    const [current] = await db.select().from(patientPayment).where(eq(patientPayment.id, payload.paymentId)).limit(1);
    if (!current) throw notFound("Payment not found.", "PAYMENT_NOT_FOUND");
    if (current.method !== "MOMO") throw conflict("This is not a MoMo payment.", "PAYMENT_METHOD_MISMATCH");
    if (current.status !== "PENDING") {
      res.json({ data: current });
      return;
    }
    const momoPhone = payload.phone ?? current.momoPhone;
    if (!momoPhone) throw validationError("MoMo number is required.", "MOMO_PHONE_REQUIRED");
    const request = await requestToPay({
      phone: momoPhone,
      amount: current.amount,
      externalId: current.id,
    });
    const [updated] = await db.update(patientPayment).set({
      momoReferenceId: request.referenceId,
      momoPhone,
      providerStatus: request.providerStatus,
    }).where(eq(patientPayment.id, current.id)).returning();
    res.status(202).json({ data: updated });
  } catch (error) {
    next(error);
  }
});

router.get("/payments/:id", requireAnyRole(BILLING_READ), async (req, res, next) => {
  try {
    const id = requestId(req.params.id, "payment");
    const [current] = await db.select().from(patientPayment).where(eq(patientPayment.id, id)).limit(1);
    if (!current) throw notFound("Payment not found.", "PAYMENT_NOT_FOUND");
    if (current.method === "MOMO" && current.status === "PENDING" && current.momoReferenceId) {
      const polled = await pollRequestToPay(current.momoReferenceId);
      const [updated] = await db.update(patientPayment).set({
        providerStatus: polled.providerStatus,
        providerCheckedAt: new Date(),
      }).where(eq(patientPayment.id, id)).returning();
      if (polled.providerStatus === "SUCCESSFUL") {
        const confirmed = await confirmPaymentWithOverpayGuard(id, req.user?.id ?? null, false);
        const [issuedReceipt] = await db.select().from(receipt).where(eq(receipt.patientPaymentId, confirmed.id)).limit(1);
        res.json({ data: { ...confirmed, receipt: issuedReceipt ?? null } });
        return;
      }
      if (polled.providerStatus === "FAILED") {
        await db.update(patientPayment).set({ status: "FAILED" }).where(eq(patientPayment.id, id));
      }
      res.json({ data: updated });
      return;
    }
    const [issuedReceipt] = await db.select().from(receipt).where(eq(receipt.patientPaymentId, id)).limit(1);
    res.json({ data: { ...current, receipt: issuedReceipt ?? null } });
  } catch (error) {
    next(error);
  }
});

router.post("/integrations/momo/callback", async (req, res, next) => {
  try {
    const signature = req.get("x-momo-signature");
    if (!signature) throw forbidden("Missing MoMo signature.", "MOMO_SIGNATURE_REQUIRED");
    const bodyText = ((req as { rawBody?: Buffer }).rawBody?.toString("utf8")) ?? JSON.stringify(req.body ?? {});
    if (!verifyCallbackSignature(bodyText, signature)) {
      throw forbidden("Invalid MoMo callback signature.", "MOMO_SIGNATURE_INVALID");
    }
    const payload = parseBody(z.object({
      externalId: z.string().uuid().optional(),
      referenceId: z.string().trim().min(1).max(120).optional(),
      status: z.string().trim().min(1).max(40),
    }).refine((value) => Boolean(value.externalId || value.referenceId), {
      message: "externalId or referenceId is required.",
      path: ["externalId"],
    }), req.body);
    const status = payload.status.toUpperCase();
    const target = await db.select({ id: patientPayment.id, status: patientPayment.status })
      .from(patientPayment)
      .where(payload.externalId ? eq(patientPayment.id, payload.externalId) : eq(patientPayment.momoReferenceId, payload.referenceId ?? ""))
      .limit(1);
    if (!target[0]) {
      await db.insert(auditLog).values({
        action: "CREATE",
        entityType: "momo_reconciliation",
        entityId: payload.referenceId ?? payload.externalId ?? randomUUID(),
        reason: "Unmatched MoMo callback",
        after: payload,
      });
      res.status(202).json({ data: { accepted: true, matched: false } });
      return;
    }
    const paymentId = target[0].id;
    await db.update(patientPayment).set({
      providerStatus: status,
      providerCheckedAt: new Date(),
      ...(payload.referenceId ? { momoReferenceId: payload.referenceId } : {}),
    }).where(eq(patientPayment.id, paymentId));
    if (status === "SUCCESSFUL") {
      const confirmed = await confirmPaymentWithOverpayGuard(paymentId, null, false);
      res.json({ data: { accepted: true, matched: true, paymentId: confirmed.id, status: confirmed.status } });
      return;
    }
    if (status === "FAILED") {
      await db.update(patientPayment).set({ status: "FAILED" }).where(eq(patientPayment.id, paymentId));
    }
    res.json({ data: { accepted: true, matched: true } });
  } catch (error) {
    if (error instanceof MomoGatewayError) {
      res.status(error.statusCode).json({
        type: "https://hams.example/problems/momo-gateway",
        title: "MoMo gateway error",
        status: error.statusCode,
        error: "MoMo gateway error",
        message: error.message,
        code: "MOMO_GATEWAY_ERROR",
        details: error.details,
      });
      return;
    }
    next(error);
  }
});

router.post("/payments/:id/reverse", requireAnyRole(["super_admin", "hospital_admin", "cashier", "accounts"]), async (req, res, next) => {
  try {
    if (!req.user?.id) throw forbidden("Sign in before reversing a payment.");
    const id = requestId(req.params.id, "payment");
    const payload = parseBody(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    const [current] = await db.select().from(patientPayment).where(eq(patientPayment.id, id)).limit(1);
    if (!current) throw notFound("Payment not found.", "PAYMENT_NOT_FOUND");
    if (current.status !== "CONFIRMED") throw conflict("Only confirmed payments can be reversed.", "PAYMENT_STATE_CONFLICT");
    const [alreadyReversed] = await db.select({ id: patientPayment.id }).from(patientPayment).where(eq(patientPayment.reversalOfId, id)).limit(1);
    if (alreadyReversed) throw conflict("This payment is already reversed.", "PAYMENT_ALREADY_REVERSED");
    const reverseIdempotency = `reverse-${id}-${Date.now()}`;
    const [reversal] = await db.insert(patientPayment).values({
      idempotencyKey: reverseIdempotency,
      billId: current.billId,
      patientId: current.patientId,
      method: current.method,
      amount: current.amount,
      status: "REVERSED",
      cashierSessionId: current.cashierSessionId,
      receivedBy: req.user.id,
      reversalOfId: current.id,
      reversalReason: payload.reason,
    }).returning();
    if (!reversal) throw new Error("Payment reversal could not be recorded.");
    await db.execute(sql`
      UPDATE bill
      SET paid_amount = GREATEST(0, paid_amount - ${current.amount}::numeric),
          version = version + 1
      WHERE id = ${current.billId}::uuid
    `);
    if (current.cashierSessionId) {
      await db.insert(cashierLedger).values({
        cashierSessionId: current.cashierSessionId,
        entryType: "REVERSAL",
        method: current.method,
        amount: `-${current.amount}`,
        refType: "patient_payment",
        refId: reversal.id,
        createdBy: req.user.id,
      });
    }
    await db.update(patientPayment).set({
      status: "REVERSED",
    }).where(eq(patientPayment.id, current.id));
    await recomputeBillStatus(current.billId);
    res.status(201).json({ data: reversal });
  } catch (error) {
    next(error);
  }
});

router.get("/receipts/:id.pdf", requireAnyRole(BILLING_READ), async (req, res, next) => {
  try {
    const id = requestId(req.params.id, "receipt");
    const [record] = await db.select({
      receipt,
      payment: patientPayment,
      bill,
      patientName: sql<string>`concat(${patient.firstName}, ' ', ${patient.lastName})`,
    }).from(receipt)
      .innerJoin(patientPayment, eq(patientPayment.id, receipt.patientPaymentId))
      .innerJoin(bill, eq(bill.id, receipt.billId))
      .innerJoin(patient, eq(patient.id, bill.patientId))
      .where(eq(receipt.id, id))
      .limit(1);
    if (!record) throw notFound("Receipt not found.", "RECEIPT_NOT_FOUND");
    const duplicate = record.receipt.printedCount > 0 ? "DUPLICATE" : "";
    const content = [
      `<h1>Receipt ${record.receipt.receiptNo}</h1>`,
      duplicate ? `<h2 style="color:#b91c1c">${duplicate}</h2>` : "",
      `<p>Patient: ${record.patientName}</p>`,
      `<p>Bill: ${record.bill.billNo}</p>`,
      `<p>Amount: GHS ${record.payment.amount}</p>`,
      `<p>Method: ${record.payment.method}</p>`,
      `<p>Issued: ${new Date(record.receipt.issuedAt).toLocaleString()}</p>`,
    ].join("");
    res.type("text/html").send(`<!doctype html><html><body style="font-family:sans-serif">${content}</body></html>`);
  } catch (error) {
    next(error);
  }
});

router.post("/receipts/:id/reprint", requireAnyRole(BILLING_WRITE), async (req, res, next) => {
  try {
    const id = requestId(req.params.id, "receipt");
    const [updated] = await db.update(receipt).set({
      printedCount: sql`${receipt.printedCount} + 1`,
    }).where(eq(receipt.id, id)).returning();
    if (!updated) throw notFound("Receipt not found.", "RECEIPT_NOT_FOUND");
    res.json({ data: updated });
  } catch (error) {
    next(error);
  }
});

const sessionOpenSchema = z.object({
  tillCode: z.string().trim().min(1).max(20),
  openingFloat: z.coerce.number().min(0).max(999999999999.99).default(0),
});
const sessionCloseSchema = z.object({
  countedCash: z.coerce.number().min(0).max(999999999999.99),
});
const sessionReconcileSchema = z.object({
  note: z.string().trim().min(3).max(300),
});

router.get("/cashier-sessions", requireAnyRole(["super_admin", "hospital_admin", "cashier", "accounts"]), async (req, res, next) => {
  try {
    const status = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "";
    const mine = req.query.mine === "true";
    const rows = await db.select().from(cashierSession).where(and(
      mine && req.user?.id ? eq(cashierSession.cashierUserId, req.user.id) : undefined,
      status ? eq(cashierSession.status, status as any) : undefined,
    )).orderBy(desc(cashierSession.openedAt)).limit(listLimit(req.query.limit, 50));
    res.json({ data: rows });
  } catch (error) {
    next(error);
  }
});

router.post("/cashier-sessions", requireAnyRole(["super_admin", "hospital_admin", "cashier"]), async (req, res, next) => {
  try {
    if (!req.user?.id) throw forbidden("Sign in before opening a cashier session.");
    const payload = parseBody(sessionOpenSchema, req.body);
    const current = await activeCashierSession(req.user.id);
    if (current) throw conflict("Close the current session before opening another.", "CASHIER_SESSION_ALREADY_OPEN");
    const [created] = await db.insert(cashierSession).values({
      cashierUserId: req.user.id,
      tillCode: payload.tillCode,
      openingFloat: String(normalizeAmount(payload.openingFloat)),
      status: "OPEN",
    }).returning();
    if (!created) throw new Error("Cashier session could not be opened.");
    if (payload.openingFloat > 0) {
      await db.insert(cashierLedger).values({
        cashierSessionId: created.id,
        entryType: "FLOAT_IN",
        method: "CASH",
        amount: String(normalizeAmount(payload.openingFloat)),
        createdBy: req.user.id,
      });
    }
    res.status(201).json({ data: created });
  } catch (error) {
    next(error);
  }
});

router.post("/cashier-sessions/:id/close", requireAnyRole(["super_admin", "hospital_admin", "cashier"]), async (req, res, next) => {
  try {
    if (!req.user?.id) throw forbidden("Sign in before closing a cashier session.");
    const id = requestId(req.params.id, "cashier session");
    const payload = parseBody(sessionCloseSchema, req.body);
    const [session] = await db.select().from(cashierSession).where(eq(cashierSession.id, id)).limit(1);
    if (!session) throw notFound("Cashier session not found.", "CASHIER_SESSION_NOT_FOUND");
    if (session.status !== "OPEN") throw conflict("Only open sessions can be closed.", "CASHIER_SESSION_STATE_CONFLICT");
    if (session.cashierUserId !== req.user.id && !req.user.roles?.includes("super_admin") && !req.user.roles?.includes("hospital_admin")) {
      throw forbidden("Only the cashier can close this session.", "CASHIER_SESSION_FORBIDDEN");
    }
    const [ledger] = await db.execute<{ expected_cash: string }>(sql`
      SELECT (
        ${session.openingFloat}::numeric
        + COALESCE(SUM(CASE WHEN entry_type IN ('PAYMENT_IN', 'FLOAT_IN', 'REVERSAL', 'VARIANCE_ADJ') THEN amount ELSE 0 END), 0)
        - COALESCE(SUM(CASE WHEN entry_type IN ('REFUND_OUT', 'SAFE_DROP') THEN amount ELSE 0 END), 0)
      )::numeric(14,2) AS expected_cash
      FROM cashier_ledger
      WHERE cashier_session_id = ${id}::uuid
    `).then((result) => result.rows);
    const expected = normalizeAmount(Number(ledger?.expected_cash ?? 0));
    const counted = normalizeAmount(payload.countedCash);
    const [closed] = await db.update(cashierSession).set({
      closedAt: new Date(),
      expectedCash: String(expected),
      countedCash: String(counted),
      variance: String(normalizeAmount(counted - expected)),
      status: "CLOSED",
    }).where(and(eq(cashierSession.id, id), eq(cashierSession.status, "OPEN"))).returning();
    if (!closed) throw conflict("Session close conflicted with another update.", "CASHIER_SESSION_STATE_CONFLICT");
    res.json({ data: closed });
  } catch (error) {
    next(error);
  }
});

router.post("/cashier-sessions/:id/reconcile", requireAnyRole(["super_admin", "hospital_admin", "accounts"]), async (req, res, next) => {
  try {
    const id = requestId(req.params.id, "cashier session");
    const payload = parseBody(sessionReconcileSchema, req.body);
    const [current] = await db.select().from(cashierSession).where(eq(cashierSession.id, id)).limit(1);
    if (!current) throw notFound("Cashier session not found.", "CASHIER_SESSION_NOT_FOUND");
    if (current.status !== "CLOSED") throw conflict("Only closed sessions can be reconciled.", "CASHIER_SESSION_STATE_CONFLICT");
    const variance = Math.abs(Number(current.variance ?? "0"));
    const tolerance = Number(process.env.HAMS_CASHIER_VARIANCE_TOLERANCE ?? "0");
    if (variance > tolerance && payload.note.trim().length < 8) {
      throw validationError("A supervisor note is required for this variance.", "CASHIER_VARIANCE_NOTE_REQUIRED");
    }
    const [updated] = await db.update(cashierSession).set({
      status: "RECONCILED",
      reconciledAt: new Date(),
      reconciledBy: req.user?.id ?? null,
      note: payload.note,
    }).where(and(eq(cashierSession.id, id), eq(cashierSession.status, "CLOSED"))).returning();
    if (!updated) throw conflict("Session reconcile conflicted with another update.", "CASHIER_SESSION_STATE_CONFLICT");
    res.json({ data: updated });
  } catch (error) {
    next(error);
  }
});

router.post("/orders/:id/payment-override", requireAnyRole(["super_admin", "hospital_admin", "cashier", "billing_officer", "unit_manager"]), async (req, res, next) => {
  try {
    const id = requestId(req.params.id, "order");
    const payload = parseBody(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    const [updated] = await db.update(clinicalOrder).set({
      paymentClearedAt: new Date(),
    }).where(and(
      eq(clinicalOrder.id, id),
      eq(clinicalOrder.paymentRequired, true),
      sql`${clinicalOrder.paymentClearedAt} IS NULL`,
    )).returning();
    if (!updated) throw conflict("This order cannot be overridden.", "ORDER_PAYMENT_OVERRIDE_CONFLICT");
    await db.insert(auditLog).values({
      action: "OVERRIDE",
      entityType: "clinical_order",
      entityId: id,
      patientId: updated.patientId,
      actorUserId: req.user?.id ?? null,
      actorRoles: req.user?.roles ?? [],
      reason: payload.reason,
      after: { paymentClearedAt: updated.paymentClearedAt, override: true },
    });
    res.json({ data: updated });
  } catch (error) {
    next(error);
  }
});

router.get("/billing/receivables", requireAnyRole(["super_admin", "hospital_admin", "accounts", "billing_officer"]), async (req, res, next) => {
  try {
    const bucket = typeof req.query.bucket === "string" ? req.query.bucket : "";
    const rows = await db.execute<{
      bill_id: string;
      bill_no: string;
      patient_name: string;
      balance: string;
      age_days: number;
      bucket: string;
    }>(sql`
      SELECT
        b.id AS bill_id,
        b.bill_no,
        concat(p.first_name, ' ', p.last_name) AS patient_name,
        b.balance::text AS balance,
        GREATEST(0, DATE_PART('day', now() - COALESCE(b.finalised_at, b.created_at)))::int AS age_days,
        CASE
          WHEN DATE_PART('day', now() - COALESCE(b.finalised_at, b.created_at)) < 30 THEN '0-29'
          WHEN DATE_PART('day', now() - COALESCE(b.finalised_at, b.created_at)) < 60 THEN '30-59'
          WHEN DATE_PART('day', now() - COALESCE(b.finalised_at, b.created_at)) < 90 THEN '60-89'
          ELSE '90+'
        END AS bucket
      FROM bill b
      INNER JOIN patient p ON p.id = b.patient_id
      WHERE b.balance > 0
        AND b.status IN ('FINALISED', 'PARTIALLY_PAID')
        AND (${bucket} = '' OR
          CASE
            WHEN DATE_PART('day', now() - COALESCE(b.finalised_at, b.created_at)) < 30 THEN '0-29'
            WHEN DATE_PART('day', now() - COALESCE(b.finalised_at, b.created_at)) < 60 THEN '30-59'
            WHEN DATE_PART('day', now() - COALESCE(b.finalised_at, b.created_at)) < 90 THEN '60-89'
            ELSE '90+'
          END = ${bucket})
      ORDER BY b.created_at DESC
      LIMIT ${listLimit(req.query.limit, 100)}
    `);
    res.json({ data: rows.rows });
  } catch (error) {
    next(error);
  }
});

router.get("/billing/pending-price", requireAnyRole(["super_admin", "hospital_admin", "billing_officer", "accounts"]), async (_req, res, next) => {
  try {
    const rows = await db.select({
      lineId: billLine.id,
      billId: bill.id,
      billNo: bill.billNo,
      sourceType: billLine.sourceType,
      sourceId: billLine.sourceId,
      description: billLine.description,
      quantity: billLine.quantity,
      patientName: sql<string>`concat(${patient.firstName}, ' ', ${patient.lastName})`,
    }).from(billLine)
      .innerJoin(bill, eq(bill.id, billLine.billId))
      .innerJoin(patient, eq(patient.id, bill.patientId))
      .where(and(
        eq(billLine.status, "PENDING"),
        eq(billLine.priceFlag, "PRICE_MISSING"),
      ))
      .orderBy(asc(bill.createdAt));
    res.json({ data: rows });
  } catch (error) {
    next(error);
  }
});

router.get("/billing/momo-reconciliation", requireAnyRole(["super_admin", "hospital_admin", "billing_officer", "accounts"]), async (_req, res, next) => {
  try {
    const rows = await db.execute<{
      entity_id: string;
      occurred_at: string;
      payload: unknown;
      reason: string | null;
    }>(sql`
      SELECT created.entity_id, created.occurred_at::text, created.after AS payload, created.reason
      FROM audit_log created
      WHERE created.entity_type = 'momo_reconciliation'
        AND created.action = 'CREATE'
        AND NOT EXISTS (
          SELECT 1
          FROM audit_log resolved
          WHERE resolved.entity_type = created.entity_type
            AND resolved.entity_id = created.entity_id
            AND resolved.action = 'UPDATE'
        )
      ORDER BY created.occurred_at DESC
      LIMIT 200
    `);
    res.json({ data: rows.rows });
  } catch (error) {
    next(error);
  }
});

router.post("/billing/momo-reconciliation/:entityId/resolve", requireAnyRole(["super_admin", "hospital_admin", "billing_officer", "accounts"]), async (req, res, next) => {
  try {
    const entityId = typeof req.params.entityId === "string" && req.params.entityId.trim()
      ? req.params.entityId.trim()
      : "";
    if (!entityId) throw validationError("A reconciliation item reference is required.", "MOMO_RECON_ITEM_REQUIRED");
    const payload = parseBody(z.object({ note: z.string().trim().min(3).max(300) }), req.body);
    await db.insert(auditLog).values({
      action: "UPDATE",
      entityType: "momo_reconciliation",
      entityId,
      actorUserId: req.user?.id ?? null,
      actorRoles: req.user?.roles ?? [],
      reason: payload.note,
      after: { resolved: true },
    });
    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

const depositSchema = z.object({
  patientId: uuid,
  admissionId: uuid.nullish().transform((value) => value ?? null),
  amount: amountSchema,
});
router.get("/deposits", requireAnyRole(BILLING_READ), async (req, res, next) => {
  try {
    const patientId = typeof req.query.patientId === "string" && uuid.safeParse(req.query.patientId).success
      ? req.query.patientId
      : null;
    const rows = await db.select().from(patientDeposit).where(
      patientId ? eq(patientDeposit.patientId, patientId) : undefined,
    ).orderBy(desc(patientDeposit.id)).limit(listLimit(req.query.limit, 100));
    res.json({ data: rows });
  } catch (error) {
    next(error);
  }
});
router.post("/deposits", requireAnyRole(["super_admin", "hospital_admin", "cashier", "billing_officer"]), async (req, res, next) => {
  try {
    if (!req.user?.id) throw forbidden("Sign in before recording deposits.");
    const payload = parseBody(depositSchema, req.body);
    const amount = normalizeAmount(payload.amount);
    const idempotencyKey = req.get("Idempotency-Key")?.trim() || `deposit-${randomUUID()}`;
    const [payment] = await db.insert(patientPayment).values({
      idempotencyKey,
      billId: (await db.select({ id: bill.id }).from(bill).where(eq(bill.patientId, payload.patientId)).orderBy(desc(bill.createdAt)).limit(1))[0]?.id ?? (() => { throw validationError("Create a bill for this patient before taking a deposit.", "DEPOSIT_BILL_REQUIRED"); })(),
      patientId: payload.patientId,
      method: "DEPOSIT",
      amount: String(amount),
      status: "PENDING",
      receivedBy: req.user.id,
    }).returning();
    if (!payment) throw new Error("Deposit payment could not be recorded.");
    const confirmed = await confirmPaymentWithOverpayGuard(payment.id, req.user.id, false);
    const [created] = await db.insert(patientDeposit).values({
      patientId: payload.patientId,
      admissionId: payload.admissionId,
      amount: String(amount),
      balance: String(amount),
      receivedPaymentId: confirmed.id,
      status: "ACTIVE",
    }).returning();
    res.status(201).json({ data: created });
  } catch (error) {
    next(error);
  }
});

const refundSchema = z.object({
  patientPaymentId: uuid.nullish().transform((value) => value ?? null),
  depositId: uuid.nullish().transform((value) => value ?? null),
  billId: uuid.nullish().transform((value) => value ?? null),
  amount: amountSchema,
  reason: z.string().trim().min(3).max(300),
});
router.get("/refunds", requireAnyRole(["super_admin", "hospital_admin", "cashier", "accounts", "billing_officer"]), async (_req, res, next) => {
  try {
    const rows = await db.select().from(refund).orderBy(desc(refund.id)).limit(100);
    res.json({ data: rows });
  } catch (error) {
    next(error);
  }
});
router.post("/refunds", requireAnyRole(["super_admin", "hospital_admin", "cashier"]), async (req, res, next) => {
  try {
    if (!req.user?.id) throw forbidden("Sign in before requesting a refund.");
    const payload = parseBody(refundSchema, req.body);
    const [created] = await db.insert(refund).values({
      patientPaymentId: payload.patientPaymentId,
      depositId: payload.depositId,
      billId: payload.billId,
      amount: String(normalizeAmount(payload.amount)),
      reason: payload.reason,
      requestedBy: req.user.id,
      status: "REQUESTED",
    }).returning();
    res.status(201).json({ data: created });
  } catch (error) {
    next(error);
  }
});
router.post("/refunds/:id/approve", requireAnyRole(["super_admin", "hospital_admin", "accounts"]), async (req, res, next) => {
  try {
    if (!req.user?.id) throw forbidden("Sign in before approving refunds.");
    const id = requestId(req.params.id, "refund");
    const payload = parseBody(z.object({
      paidVia: z.enum(paymentMethods),
      cashierSessionId: uuid.nullish().transform((value) => value ?? null),
    }), req.body);
    const [current] = await db.select().from(refund).where(eq(refund.id, id)).limit(1);
    if (!current) throw notFound("Refund not found.", "REFUND_NOT_FOUND");
    if (current.status !== "REQUESTED") throw conflict("Refund is no longer awaiting approval.", "REFUND_STATE_CONFLICT");
    if (current.requestedBy === req.user.id) throw conflict("Refund approver must differ from requester.", "REFUND_FOUR_EYES_REQUIRED");
    const [updated] = await db.update(refund).set({
      status: "APPROVED",
      approvedBy: req.user.id,
      paidVia: payload.paidVia,
      cashierSessionId: payload.cashierSessionId,
    }).where(and(eq(refund.id, id), eq(refund.status, "REQUESTED"))).returning();
    if (!updated) throw conflict("Refund approval conflicted with another update.", "REFUND_STATE_CONFLICT");
    res.json({ data: updated });
  } catch (error) {
    next(error);
  }
});

const waiverSchema = z.object({
  billId: uuid,
  billLineId: uuid.nullish().transform((value) => value ?? null),
  amount: amountSchema,
  reasonCode: z.enum(["INDIGENT", "EMERGENCY", "STAFF", "CHARITY", "ADMIN_ERROR", "OTHER"]),
  note: optionalText(500),
});
router.get("/waivers", requireAnyRole(["super_admin", "hospital_admin", "billing_officer", "accounts"]), async (_req, res, next) => {
  try {
    const rows = await db.select().from(waiverRequest).orderBy(desc(waiverRequest.decidedAt)).limit(100);
    res.json({ data: rows });
  } catch (error) {
    next(error);
  }
});
router.post("/waivers", requireAnyRole(["super_admin", "hospital_admin", "billing_officer"]), async (req, res, next) => {
  try {
    if (!req.user?.id) throw forbidden("Sign in before requesting waivers.");
    const payload = parseBody(waiverSchema, req.body);
    const [created] = await db.insert(waiverRequest).values({
      billId: payload.billId,
      billLineId: payload.billLineId,
      amount: String(normalizeAmount(payload.amount)),
      reasonCode: payload.reasonCode,
      note: payload.note,
      requestedBy: req.user.id,
      status: "REQUESTED",
    }).returning();
    res.status(201).json({ data: created });
  } catch (error) {
    next(error);
  }
});
router.post("/waivers/:id/decide", requireAnyRole(["super_admin", "hospital_admin", "billing_officer"]), async (req, res, next) => {
  try {
    if (!req.user?.id) throw forbidden("Sign in before deciding waivers.");
    const id = requestId(req.params.id, "waiver");
    const payload = parseBody(z.object({
      decision: z.enum(["APPROVED", "REJECTED"]),
      note: optionalText(500),
    }), req.body);
    const [current] = await db.select().from(waiverRequest).where(eq(waiverRequest.id, id)).limit(1);
    if (!current) throw notFound("Waiver request not found.", "WAIVER_NOT_FOUND");
    if (current.status !== "REQUESTED") throw conflict("Waiver is no longer awaiting decision.", "WAIVER_STATE_CONFLICT");
    if (current.requestedBy === req.user.id) throw conflict("Waiver approver must differ from requester.", "WAIVER_FOUR_EYES_REQUIRED");
    const [updated] = await db.update(waiverRequest).set({
      status: payload.decision,
      decidedBy: req.user.id,
      decidedAt: new Date(),
      note: payload.note ?? current.note,
    }).where(and(eq(waiverRequest.id, id), eq(waiverRequest.status, "REQUESTED"))).returning();
    if (!updated) throw conflict("Waiver decision conflicted with another update.", "WAIVER_STATE_CONFLICT");
    if (updated.status === "APPROVED") {
      await db.execute(sql`
        UPDATE bill
        SET waiver_amount = waiver_amount + ${updated.amount}::numeric,
            version = version + 1
        WHERE id = ${updated.billId}::uuid
      `);
      await recomputeBillStatus(updated.billId);
    }
    res.json({ data: updated });
  } catch (error) {
    next(error);
  }
});

router.get("/billing/payment-gates", requireAnyRole(BILLING_READ), async (_req, res, next) => {
  try {
    const rows = await db.select({
      id: clinicalOrder.id,
      orderNo: clinicalOrder.orderNo,
      orderedAt: clinicalOrder.orderedAt,
      orderType: clinicalOrder.orderType,
      priority: clinicalOrder.priority,
      patientName: sql<string>`concat(${patient.firstName}, ' ', ${patient.lastName})`,
      visitNo: visit.visitNo,
    }).from(clinicalOrder)
      .innerJoin(patient, eq(patient.id, clinicalOrder.patientId))
      .innerJoin(visit, eq(visit.id, clinicalOrder.visitId))
      .where(and(eq(clinicalOrder.paymentRequired, true), sql`${clinicalOrder.paymentClearedAt} IS NULL`))
      .orderBy(asc(clinicalOrder.orderedAt))
      .limit(200);
    res.json({ data: rows });
  } catch (error) {
    next(error);
  }
});

router.post("/billing/capture/visit/:visitId", requireAnyRole(["super_admin", "hospital_admin", "billing_officer"]), async (req, res, next) => {
  try {
    const visitId = requestId(req.params.visitId, "visit");
    await ensureBillsForVisits([visitId], req.user?.id ?? null);
    const [opened] = await db.select({ id: bill.id }).from(bill).where(eq(bill.visitId, visitId)).orderBy(desc(bill.createdAt)).limit(1);
    if (!opened) throw notFound("Visit bill not found.", "BILL_NOT_FOUND");
    res.json({ data: opened });
  } catch (error) {
    next(error);
  }
});

router.post("/billing/capture/order/:orderId", requireAnyRole(["super_admin", "hospital_admin", "billing_officer"]), async (req, res, next) => {
  try {
    const orderId = requestId(req.params.orderId, "order");
    await captureOrderCharge(orderId, req.user?.id ?? null);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

export default router;

