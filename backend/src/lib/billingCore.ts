import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import { db } from "../db/index.js";
import {
  bill,
  billLine,
  clinicalOrder,
  investigation,
  medicine,
  procedureCatalog,
  prescription,
  prescriptionItem,
  priceList,
  priceListItem,
  serviceItem,
  visit,
} from "../db/schema/index.js";
import { conflict, validationError } from "./errors.js";

const BILL_SEQUENCE_TYPE = "BILL";
const serviceCategoryByOrderType: Record<string, string> = {
  LAB: "LAB",
  IMAGING: "IMAGING",
  PROCEDURE: "PROCEDURE",
  MEDICATION: "DRUG",
  NURSING: "NURSING",
  REFERRAL: "OTHER",
  CONSULT_REQUEST: "CONSULTATION",
  DIET: "OTHER",
};

const yearKey = (date: Date) => String(date.getUTCFullYear());

const nextNumber = async (docType: string, period: string) => {
  const result = await db.execute(sql<{ next_value: number }>`
    SELECT next_doc_number(${docType}, ${period})::bigint AS next_value
  `);
  const next = Number(result.rows[0]?.next_value ?? 0);
  if (!Number.isFinite(next) || next <= 0) throw new Error("Document sequence failed.");
  return next;
};

const formatNumber = (prefix: string, period: string, value: number) =>
  `${prefix}-${period}-${String(value).padStart(6, "0")}`;

const pickPriceList = async (visitId: string) => {
  const [picked] = await db.execute<{
    visit_id: string;
    patient_id: string;
    payer_type: string;
    patient_insurance_id: string | null;
    price_list_id: string;
  }>(sql`
    WITH visit_row AS (
      SELECT id AS visit_id, patient_id, payer_type, patient_insurance_id
      FROM visit
      WHERE id = ${visitId}::uuid
      LIMIT 1
    )
    SELECT visit_row.visit_id, visit_row.patient_id, visit_row.payer_type, visit_row.patient_insurance_id, selected.id AS price_list_id
    FROM visit_row
    CROSS JOIN LATERAL (
      SELECT pl.id
      FROM price_list pl
      WHERE pl.active = true
        AND (pl.payer_type = visit_row.payer_type OR pl.is_default = true)
      ORDER BY (pl.payer_type = visit_row.payer_type) DESC, pl.is_default DESC, pl.name ASC
      LIMIT 1
    ) selected
  `).then((result) => result.rows);
  if (!picked) throw validationError("The visit is missing or cannot be billed.", "VISIT_BILLING_CONTEXT_MISSING");
  return picked;
};

const ensureOpenBill = async (visitId: string, actorUserId: string | null) => {
  const [existing] = await db.select({
    id: bill.id,
    priceListId: bill.priceListId,
    patientId: bill.patientId,
  }).from(bill).where(and(eq(bill.visitId, visitId), eq(bill.status, "OPEN"))).orderBy(desc(bill.createdAt)).limit(1);
  if (existing) return existing;

  const context = await pickPriceList(visitId);
  const period = yearKey(new Date());
  const next = await nextNumber(BILL_SEQUENCE_TYPE, period);
  const billNo = formatNumber("BIL", period, next);
  const [created] = await db.insert(bill).values({
    billNo,
    patientId: context.patient_id,
    visitId,
    payerType: context.payer_type,
    patientInsuranceId: context.patient_insurance_id,
    priceListId: context.price_list_id,
    createdBy: actorUserId,
    status: "OPEN",
  }).returning({
    id: bill.id,
    priceListId: bill.priceListId,
    patientId: bill.patientId,
  });
  if (!created) throw new Error("Bill creation failed.");
  return created;
};

const recomputeBillTotals = async (billId: string) => {
  await db.execute(sql`
    WITH totals AS (
      SELECT
        ${billId}::uuid AS bill_id,
        COALESCE(SUM(CASE WHEN status <> 'VOIDED' THEN gross_amount ELSE 0 END), 0)::numeric(14,2) AS gross_amount,
        COALESCE(SUM(CASE WHEN status <> 'VOIDED' THEN discount_amount ELSE 0 END), 0)::numeric(14,2) AS discount_amount
      FROM bill_line
      WHERE bill_id = ${billId}::uuid
    )
    UPDATE bill b
    SET
      gross_amount = totals.gross_amount,
      discount_amount = totals.discount_amount,
      patient_amount = GREATEST(
        0,
        totals.gross_amount - totals.discount_amount - COALESCE(b.waiver_amount, 0) - COALESCE(b.insurer_amount, 0)
      ),
      status = CASE
        WHEN b.status = 'CANCELLED' THEN b.status
        WHEN (
          totals.gross_amount - totals.discount_amount - COALESCE(b.waiver_amount, 0) - COALESCE(b.insurer_amount, 0)
        ) <= 0 THEN 'PAID'
        WHEN COALESCE(b.paid_amount, 0) + COALESCE(b.deposit_applied, 0) <= 0 THEN 'FINALISED'
        WHEN COALESCE(b.paid_amount, 0) + COALESCE(b.deposit_applied, 0) >= (
          totals.gross_amount - totals.discount_amount - COALESCE(b.waiver_amount, 0) - COALESCE(b.insurer_amount, 0)
        ) THEN 'PAID'
        ELSE 'PARTIALLY_PAID'
      END,
      version = b.version + 1
    FROM totals
    WHERE b.id = totals.bill_id
  `);
};

const resolveFallbackServiceItem = async (orderType: string) => {
  const category = serviceCategoryByOrderType[orderType] ?? "OTHER";
  const [resolved] = await db.select({
    id: serviceItem.id,
  }).from(serviceItem).where(and(eq(serviceItem.active, true), eq(serviceItem.category, category))).orderBy(asc(serviceItem.name)).limit(1);
  if (!resolved) {
    throw validationError("No active service is configured to bill this order type.", "ORDER_BILLING_SERVICE_MISSING");
  }
  return resolved.id;
};

const resolvePrice = async (priceListId: string, serviceItemId: string, serviceDate: string) => {
  const [price] = await db.select({
    amount: priceListItem.price,
  }).from(priceListItem).where(and(
    eq(priceListItem.priceListId, priceListId),
    eq(priceListItem.serviceItemId, serviceItemId),
    sql`${priceListItem.effectiveFrom} <= ${serviceDate}::date`,
    sql`(${priceListItem.effectiveTo} IS NULL OR ${priceListItem.effectiveTo} >= ${serviceDate}::date)`,
  )).orderBy(desc(priceListItem.effectiveFrom)).limit(1);
  return price?.amount ?? null;
};

const insertLine = async (input: {
  billId: string;
  serviceItemId: string;
  description: string;
  sourceType: "VISIT" | "ORDER";
  sourceId: string;
  quantity: string;
  unitPrice: string | null;
  serviceDate: string;
  performedUnitId: string | null;
}) => {
  const inserted = await db.execute(sql`
    WITH next_line AS (
      SELECT COALESCE(MAX(line_no), 0) + 1 AS line_no
      FROM bill_line
      WHERE bill_id = ${input.billId}::uuid
    )
    INSERT INTO bill_line (
      id, bill_id, line_no, service_item_id, description, source_type, source_id,
      quantity, unit_price, gross_amount, discount_amount, covered_amount, patient_amount,
      status, price_flag, service_date, performed_unit_id
    )
    SELECT
      ${randomUUID()}::uuid, ${input.billId}::uuid, next_line.line_no, ${input.serviceItemId}::uuid,
      ${input.description}, ${input.sourceType}, ${input.sourceId}::uuid,
      ${input.quantity}::numeric, COALESCE(${input.unitPrice}::numeric, 0),
      (${input.quantity}::numeric * COALESCE(${input.unitPrice}::numeric, 0)),
      0, 0, (${input.quantity}::numeric * COALESCE(${input.unitPrice}::numeric, 0)),
      CASE WHEN ${input.unitPrice}::numeric IS NULL THEN 'PENDING' ELSE 'BILLED' END,
      CASE WHEN ${input.unitPrice}::numeric IS NULL THEN 'PRICE_MISSING' ELSE NULL END,
      ${input.serviceDate}::date, ${input.performedUnitId}::uuid
    FROM next_line
    ON CONFLICT DO NOTHING
    RETURNING id
  `);
  return inserted.rows.length > 0;
};

export const captureVisitCharge = async (
  visitId: string,
  actorUserId: string | null,
  preferredServiceItemId?: string | null,
) => {
  const [visitRow] = await db.select({
    id: visit.id,
    visitType: visit.visitType,
    visitDate: visit.visitDate,
    unitId: visit.currentUnitId,
  }).from(visit).where(eq(visit.id, visitId)).limit(1);
  if (!visitRow || visitRow.visitType === "INPATIENT") return;
  const openBill = await ensureOpenBill(visitId, actorUserId);
  const [preferredService] = preferredServiceItemId
    ? await db.select({
      id: serviceItem.id,
      name: serviceItem.name,
    }).from(serviceItem).where(and(
      eq(serviceItem.id, preferredServiceItemId),
      eq(serviceItem.active, true),
      eq(serviceItem.isBillable, true),
    )).limit(1)
    : [];
  const [consultation] = preferredService
    ? [preferredService]
    : await db.select({
    id: serviceItem.id,
    name: serviceItem.name,
  }).from(serviceItem).where(and(eq(serviceItem.active, true), eq(serviceItem.category, "CONSULTATION"))).orderBy(asc(serviceItem.name)).limit(1);
  if (!consultation) return;
  const unitPrice = await resolvePrice(openBill.priceListId, consultation.id, visitRow.visitDate);
  const inserted = await insertLine({
    billId: openBill.id,
    serviceItemId: consultation.id,
    description: consultation.name,
    sourceType: "VISIT",
    sourceId: visitId,
    quantity: "1",
    unitPrice,
    serviceDate: visitRow.visitDate,
    performedUnitId: visitRow.unitId,
  });
  if (inserted) await recomputeBillTotals(openBill.id);
};

export const captureOrderCharge = async (orderId: string, actorUserId: string | null) => {
  const [orderRow] = await db.select({
    id: clinicalOrder.id,
    visitId: clinicalOrder.visitId,
    orderType: clinicalOrder.orderType,
    serviceItemId: clinicalOrder.serviceItemId,
    quantity: clinicalOrder.quantity,
    clinicalIndication: clinicalOrder.clinicalIndication,
    orderedAt: clinicalOrder.orderedAt,
  }).from(clinicalOrder).where(eq(clinicalOrder.id, orderId)).limit(1);
  if (!orderRow) return;
  const [existingLine] = await db.select({ id: billLine.id })
    .from(billLine)
    .where(and(eq(billLine.sourceType, "ORDER"), eq(billLine.sourceId, orderId), sql`${billLine.status} <> 'VOIDED'`))
    .limit(1);
  if (existingLine) return;
  const openBill = await ensureOpenBill(orderRow.visitId, actorUserId);
  const sourceServiceItemId = orderRow.serviceItemId ?? await resolveFallbackServiceItem(orderRow.orderType);
  const [service] = await db.select({
    name: serviceItem.name,
  }).from(serviceItem).where(eq(serviceItem.id, sourceServiceItemId)).limit(1);
  if (!service) throw validationError("The order service item is unavailable.", "ORDER_BILLING_SERVICE_MISSING");
  const serviceDate = orderRow.orderedAt.toISOString().slice(0, 10);
  const [visitRow] = await db.select({
    payerType: visit.payerType,
  }).from(visit).where(eq(visit.id, orderRow.visitId)).limit(1);
  const payerType = visitRow?.payerType ?? "CASH";
  const asMoney = (value: string | null | undefined) => {
    const parsed = Number(value ?? "");
    return Number.isFinite(parsed) ? parsed : null;
  };
  const selectTariff = (values: { nhisTariff: string | null; topup: string | null; selfTariff: string | null }) => {
    const nhis = asMoney(values.nhisTariff);
    const topup = asMoney(values.topup);
    const self = asMoney(values.selfTariff);
    if (payerType === "NHIS") {
      const combined = (nhis ?? 0) + (topup ?? 0);
      if (combined > 0) return combined.toFixed(2);
      return self !== null ? self.toFixed(2) : null;
    }
    if (self !== null) return self.toFixed(2);
    if (topup !== null) return topup.toFixed(2);
    if (nhis !== null) return nhis.toFixed(2);
    return null;
  };
  let unitPrice: string | null = null;
  if (orderRow.orderType === "MEDICATION") {
    const medItems = await db.select({
      quantityPrescribed: prescriptionItem.quantityPrescribed,
      nhisTariff: medicine.nhisTariff,
      topup: medicine.topup,
      selfTariff: medicine.selfTariff,
    }).from(prescriptionItem)
      .innerJoin(prescription, eq(prescription.id, prescriptionItem.prescriptionId))
      .innerJoin(medicine, eq(medicine.id, prescriptionItem.drugId))
      .where(and(
        eq(prescription.orderId, orderId),
        sql`${prescriptionItem.status} <> 'CANCELLED'`,
      ));
    if (medItems.length) {
      const total = medItems.reduce((sum, item) => {
        const quantity = asMoney(item.quantityPrescribed) ?? 0;
        const tariff = asMoney(selectTariff(item));
        return sum + quantity * (tariff ?? 0);
      }, 0);
      unitPrice = total.toFixed(2);
    }
  } else {
    const gdrgCode = orderRow.clinicalIndication?.split(" · ")[0]?.trim() ?? "";
    if (gdrgCode && (orderRow.orderType === "LAB" || orderRow.orderType === "PROCEDURE")) {
      const [catalogPrice] = orderRow.orderType === "LAB"
        ? await db.select({
          nhisTariff: investigation.nhisTariff,
          topup: investigation.topup,
          selfTariff: investigation.selfTariff,
        }).from(investigation).where(and(
          eq(investigation.active, true),
          sql`lower(${investigation.gDrg}) = lower(${gdrgCode})`,
        )).limit(1)
        : await db.select({
          nhisTariff: procedureCatalog.nhisTariff,
          topup: procedureCatalog.topup,
          selfTariff: procedureCatalog.selfTariff,
        }).from(procedureCatalog).where(and(
          eq(procedureCatalog.active, true),
          sql`lower(${procedureCatalog.gDrg}) = lower(${gdrgCode})`,
        )).limit(1);
      if (catalogPrice) unitPrice = selectTariff(catalogPrice);
    }
  }
  if (unitPrice === null) {
    unitPrice = await resolvePrice(openBill.priceListId, sourceServiceItemId, serviceDate);
  }
  const inserted = await insertLine({
    billId: openBill.id,
    serviceItemId: sourceServiceItemId,
    description: service.name,
    sourceType: "ORDER",
    sourceId: orderId,
    quantity: orderRow.quantity,
    unitPrice,
    serviceDate,
    performedUnitId: null,
  });
  if (inserted) await recomputeBillTotals(openBill.id);
};

export const voidOrderCharge = async (orderId: string, reason: string, actorUserId: string | null) => {
  const [target] = await db.select({
    id: billLine.id,
    billId: billLine.billId,
    status: billLine.status,
  }).from(billLine).where(and(eq(billLine.sourceType, "ORDER"), eq(billLine.sourceId, orderId))).limit(1);
  if (!target || target.status === "VOIDED") return;
  const [updated] = await db.update(billLine).set({
    status: "VOIDED",
    voidedBy: actorUserId,
    voidedReason: reason,
  }).where(and(eq(billLine.id, target.id), sql`${billLine.status} <> 'VOIDED'`)).returning({
    id: billLine.id,
  });
  if (!updated) throw conflict("The bill line changed while cancellation was being recorded.", "BILL_LINE_STATE_CONFLICT");
  await recomputeBillTotals(target.billId);
};

export const clearPayBeforeServiceOrders = async (billId: string, actorUserId: string | null) => {
  const [currentBill] = await db.select({
    id: bill.id,
    visitId: bill.visitId,
    paidAmount: bill.paidAmount,
    depositApplied: bill.depositApplied,
  }).from(bill).where(eq(bill.id, billId)).limit(1);
  if (!currentBill?.visitId) return [];
  const updated = await db.execute<{ id: string }>(sql`
    WITH available AS (
      SELECT (${currentBill.paidAmount}::numeric + ${currentBill.depositApplied}::numeric) AS amount
    ),
    gated AS (
      SELECT
        orders.id,
        COALESCE(lines.patient_amount, 0)::numeric AS line_amount,
        SUM(COALESCE(lines.patient_amount, 0)::numeric) OVER (ORDER BY orders.ordered_at, orders.id) AS running_total
      FROM clinical_order orders
      LEFT JOIN bill_line lines
        ON lines.source_type = 'ORDER'
       AND lines.source_id = orders.id
       AND lines.status <> 'VOIDED'
      WHERE orders.visit_id = ${currentBill.visitId}::uuid
        AND orders.payment_required = true
        AND orders.payment_cleared_at IS NULL
      ORDER BY orders.ordered_at, orders.id
    ),
    eligible AS (
      SELECT gated.id
      FROM gated
      CROSS JOIN available
      WHERE gated.running_total <= available.amount
    )
    UPDATE clinical_order
    SET payment_cleared_at = now()
    WHERE id IN (SELECT id FROM eligible)
    RETURNING id
  `);
  if (updated.rows.length === 0) return [];
  if (actorUserId) {
    await db.execute(sql`
      INSERT INTO audit_log (
        action, entity_type, entity_id, actor_user_id, actor_roles, reason, after
      )
      SELECT
        'OVERRIDE', 'clinical_order', row.id::text, ${actorUserId}, ARRAY['cashier']::text[],
        'Order auto-cleared after confirmed payment.',
        jsonb_build_object('paymentClearedAt', now())
      FROM jsonb_to_recordset(${JSON.stringify(updated.rows)}::jsonb) AS row(id text)
    `);
  }
  return updated.rows.map((row) => row.id);
};

export const ensureBillsForVisits = async (visitIds: string[], actorUserId: string | null) => {
  for (const visitId of visitIds) {
    // Keep deterministic one-by-one behavior so a failure identifies the exact visit.
    // This is invoked only from explicit capture points.
    await ensureOpenBill(visitId, actorUserId);
  }
};

