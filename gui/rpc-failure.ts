import { t, type Translator } from "./i18n.ts";

export interface RpcFailureLike {
  readonly status: number;
  readonly error?: string;
  readonly text?: string;
}

export function isRpcPermissionRevoked(res: RpcFailureLike): boolean {
  if (res.status === 403) return true;
  const msg = `${res.error ?? ""} ${res.text ?? ""}`.toLowerCase();
  return (
    msg.includes("prohibid") ||
    msg.includes("forbidden") ||
    msg.includes("capability") ||
    msg.includes("server-rpc") ||
    msg.includes("not allowed")
  );
}

export function isTransientReloadFailure(res: RpcFailureLike): boolean {
  if (isRpcPermissionRevoked(res)) return false;
  return res.status === 0 || res.status === 404 || res.status === 502 || res.status === 503;
}

export type RpcFailureKind = "revoked" | "transient" | "error";

export function classifyRpcFailure(res: RpcFailureLike): RpcFailureKind {
  if (isRpcPermissionRevoked(res)) return "revoked";
  if (isTransientReloadFailure(res)) return "transient";
  return "error";
}

export function formatRpcBlockedMessage(res: RpcFailureLike, translator?: Translator): string {
  if (!translator) return `RPC bloqueado (${res.status}): ${res.error ?? res.text ?? "sin detalle"}`;
  return t(translator, "rpc.blocked", { status: res.status, detail: res.error ?? res.text ?? t(translator, "rpc.noDetail") });
}

export function formatRpcActionError(res: RpcFailureLike, fallbackMessage: string): string {
  const detail = res.error?.trim();
  return detail ? detail : fallbackMessage;
}

export function repliedFalseErrorMessage(payload: unknown, translator?: Translator): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("replied" in payload)) return null;
  if (payload.replied !== false) return null;
  return translator ? t(translator, "rpc.deliverFailed") : "No se pudo entregar la respuesta: la sesión del hilo ya no está disponible. Escribe un mensaje para recuperarla.";
}
