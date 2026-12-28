import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import { getMomoTransferStatus, initiateMomoTransfer, MomoApiError, MomoConfigError } from "./momo.js";

export class MomoGatewayError extends Error {
  statusCode: number;
  details?: unknown;

  constructor(message: string, statusCode = 502, details?: unknown) {
    super(message);
    this.name = "MomoGatewayError";
    this.statusCode = statusCode;
    this.details = details;
  }
}

const normalizePhone = (value: string) => value.replace(/[^\d]/g, "");

export const requestToPay = async (input: {
  phone: string;
  amount: string;
  externalId: string;
  currency?: string;
}) => {
  const phone = normalizePhone(input.phone);
  if (phone.length < 10) {
    throw new MomoGatewayError("Enter a valid MoMo number.", 422);
  }
  try {
    const transfer = await initiateMomoTransfer({
      amount: input.amount,
      currency: input.currency ?? "GHS",
      phoneNumber: phone,
      externalId: input.externalId,
      payerMessage: "Patient payment collection",
      payeeNote: "Patient payment",
    });
    return {
      referenceId: transfer.referenceId,
      providerStatus: "PENDING" as const,
      phone,
    };
  } catch (error) {
    if (error instanceof MomoConfigError || error instanceof MomoApiError) {
      throw new MomoGatewayError(error.message, error.statusCode, "details" in error ? error.details : undefined);
    }
    throw new MomoGatewayError(error instanceof Error ? error.message : "MoMo request failed.");
  }
};

const mapTransferStatus = (status: "SUCCESSFUL" | "FAILED" | "PENDING" | "UNKNOWN") => {
  if (status === "SUCCESSFUL") return "SUCCESSFUL";
  if (status === "FAILED") return "FAILED";
  if (status === "PENDING") return "PENDING";
  return "UNKNOWN";
};

export const pollRequestToPay = async (referenceId: string) => {
  try {
    const status = await getMomoTransferStatus(referenceId);
    return {
      providerStatus: mapTransferStatus(status.status),
      reason: status.reason ?? null,
    };
  } catch (error) {
    if (error instanceof MomoConfigError || error instanceof MomoApiError) {
      throw new MomoGatewayError(error.message, error.statusCode, "details" in error ? error.details : undefined);
    }
    throw new MomoGatewayError(error instanceof Error ? error.message : "Unable to poll MoMo status.");
  }
};

const toBuffer = (value: string) => Buffer.from(value, "utf8");

export const signCallbackPayload = (payload: string, secret: string) =>
  createHmac("sha256", secret).update(payload).digest("hex");

export const verifyCallbackSignature = (payload: string, signature: string) => {
  const secret = process.env.HAMS_MOMO_CALLBACK_SECRET?.trim();
  if (!secret) throw new MomoGatewayError("MoMo callback secret is not configured.", 503);
  const expected = signCallbackPayload(payload, secret);
  const left = toBuffer(expected);
  const right = toBuffer(signature.trim().toLowerCase());
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
};

export const makeMockReference = () => `momo-${randomUUID()}`;

