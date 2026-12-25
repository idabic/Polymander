/** A problem that is safe and useful to show to the user. */
export class UserError extends Error {}

/** Removes anything that looks like a key or token from text that came from outside. */
export function redact(text: string): string {
  return text
    .replace(/\b(sk|sess|rk|pk)-[\w*.-]{6,}/gi, '[key]')
    .replace(/\beyJ[\w-]+\.[\w-]+(\.[\w-]*)?/g, '[token]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [token]');
}

interface ApiErrorLike { status?: number; code?: string | null; message?: string; error?: unknown; name?: string }

function detail(e: ApiErrorLike): string {
  // Both SDKs keep the parsed body in `error`; the useful sentence is nested in it.
  const body = e.error as { message?: unknown; detail?: unknown; error?: { message?: unknown } } | undefined;
  const found = body?.error?.message ?? body?.message ?? body?.detail ?? e.message ?? '';
  const text = redact(String(found)).replace(/\s+/g, ' ').trim();
  return text ? ` ${short(text)}` : '';
}
const short = (t: string): string => (t.length > 300 ? `${t.slice(0, 300)}...` : t);

export function errorCode(e: unknown): string {
  const x = e as { code?: unknown; error?: { code?: unknown; error?: { code?: unknown } } } | null;
  return String(x?.error?.error?.code ?? x?.error?.code ?? x?.code ?? '');
}

/** Turns an SDK or network error into one clear sentence. `offline` replaces the default no-connection text. */
export function explain(e: unknown, vendor: string, offline?: string): UserError {
  if (e instanceof UserError) return e;
  const x = (e ?? {}) as ApiErrorLike;
  const code = errorCode(e);
  if (code === 'insufficient_quota' || x.status === 402)
    return new UserError(`Your ${vendor} account has no credit left for this request.${detail(x)}`);
  switch (x.status) {
    case 401:
      return new UserError(`${vendor} did not accept the key. Open Settings (F9) and enter it again.`);
    case 403:
      return new UserError(`${vendor} does not allow this request for your account.${detail(x)}`);
    case 404:
      return new UserError(`${vendor} does not offer this model to your account. Choose another with F2.${detail(x)}`);
    case 413:
      return new UserError(`This chat is too long for the model. Start a new chat or choose a model with more room.`);
    case 429:
      return new UserError(`${vendor} is limiting requests right now. Wait a little and send again.${detail(x)}`);
  }
  if (x.status && x.status >= 500) return new UserError(`${vendor} has a problem on its side. Try again in a moment.${detail(x)}`);
  if (x.status) return new UserError(`${vendor} refused the request.${detail(x)}`);
  if (isConnectionError(e)) return new UserError(offline ?? `Could not reach ${vendor}. Check your internet connection and send again.`);
  return new UserError(`Something went wrong with ${vendor}.${detail(x)}`);
}

export function isConnectionError(e: unknown): boolean {
  for (let x = e as { name?: string; code?: string; message?: string; cause?: unknown } | undefined, i = 0; x && i < 6; x = x.cause as typeof x, i++) {
    if (/^(ECONN|ENOTFOUND|EAI_|ENET|EHOST|ETIMEDOUT|EPIPE|UND_ERR|ERR_SSL|CERT_)/.test(String(x.code ?? ''))) return true;
    if (/APIConnection|TimeoutError/.test(x.name ?? '') || /^(Connection error|fetch failed|terminated|Request timed out)/i.test(x.message ?? '')) return true;
  }
  return false;
}
