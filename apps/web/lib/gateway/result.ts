/** `retryAfter` is the whole seconds a `rate_limited` answer asked for, when it said. */
/** `workspaceIds`: the rooms a refusal names, as `organization_has_workrooms` does (decision 278). IDs only. `details`: a refusal's named facts, such as `cycle_overlap`'s. */
export type GatewayResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; retryAfter?: number; message?: string; workspaceIds?: string[]; details?: Record<string, unknown> };

export async function toResult<T>(response: Response): Promise<GatewayResult<T>> {
  const body = await response.json().catch(() => null);
  if (response.ok) return { ok: true, data: body as T };
  const error = (body as { error?: { code?: string; message?: unknown } } | null)?.error;
  const code = error?.code ?? "error";
  // The server's message, kept only where it says more than the code. It's never shown as it is: a screen picks its own
  // sentence, as the merge control does for an approval Podster didn't record.
  const message = typeof error?.message === "string" && error.message !== code ? error.message : undefined;
  const retryAfter = response.headers.get("retry-after");
  const named = (body as { workspace_ids?: unknown } | null)?.workspace_ids;
  const workspaceIds = Array.isArray(named) ? named.filter((id): id is string => typeof id === "string") : undefined;
  // Facts a refusal names beside its code, such as the cycle a `cycle_overlap` clashes with: IDs and dates, never shown as they are.
  const rawDetails = (error as { details?: unknown } | undefined)?.details;
  const details = rawDetails && typeof rawDetails === "object" && !Array.isArray(rawDetails) ? (rawDetails as Record<string, unknown>) : undefined;
  const failure = { ok: false as const, status: response.status, code, ...(message ? { message } : {}), ...(workspaceIds ? { workspaceIds } : {}), ...(details ? { details } : {}) };
  return retryAfter && /^\d+$/.test(retryAfter) ? { ...failure, retryAfter: Number(retryAfter) } : failure;
}
