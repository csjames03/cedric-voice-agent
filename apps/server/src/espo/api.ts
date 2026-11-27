import type { BrowserContext } from 'playwright';

/**
 * EspoCRM REST calls that reuse the page's login.
 * Recon showed the API authenticates through the `auth-token` cookie, and context.request sends the context's
 * cookies automatically, so no token handling is needed.
 */
export interface ContactApiRecord {
  id: string;
  name: string | null;
  salutationName: string | null;
  firstName: string | null;
  lastName: string | null;
  emailAddress: string | null;
  phoneNumber: string | null;
  title: string | null;
  accountId: string | null;
  accountsIds: string[];
  accountsNames: Record<string, string>;
  addressStreet: string | null;
  addressCity: string | null;
  addressState: string | null;
  addressPostalCode: string | null;
  addressCountry: string | null;
  /** YYYY-MM-DD */
  birthday: string | null;
  description: string | null;
}

export interface OpportunityApiRecord {
  id: string;
  name: string;
  stage: string;
  probability: number | null;
  accountName: string | null;
  amount: number | null;
  amountCurrency: string | null;
  closeDate: string | null;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

export class EspoApi {
  constructor(
    private readonly context: BrowserContext,
    private readonly baseUrl: string,
  ) {}

  private url(path: string) {
    return `${this.baseUrl}/api/v1/${path.replace(/^\/+/, '')}`;
  }

  private async get<T>(path: string): Promise<ApiResult<T>> {
    try {
      const res = await this.context.request.get(this.url(path), { timeout: 10_000 });
      if (!res.ok()) return { ok: false, status: res.status(), error: (await res.text()).slice(0, 200) };
      return { ok: true, data: (await res.json()) as T };
    } catch (e) {
      return { ok: false, status: 0, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 200 when the session is logged in, 401 when not. */
  async isAuthenticated(): Promise<boolean> {
    const r = await this.get<unknown>('App/user');
    return r.ok;
  }

  async getContact(id: string): Promise<ApiResult<ContactApiRecord>> {
    const r = await this.get<Partial<ContactApiRecord> & { id: string }>(`Contact/${encodeURIComponent(id)}`);
    if (!r.ok) return r;
    const d = r.data;
    return {
      ok: true,
      data: {
        id: d.id,
        name: d.name ?? null,
        salutationName: d.salutationName ?? null,
        firstName: d.firstName ?? null,
        lastName: d.lastName ?? null,
        emailAddress: d.emailAddress ?? null,
        phoneNumber: d.phoneNumber ?? null,
        title: d.title ?? null,
        accountId: d.accountId ?? null,
        accountsIds: d.accountsIds ?? [],
        accountsNames: d.accountsNames ?? {},
        addressStreet: d.addressStreet ?? null,
        addressCity: d.addressCity ?? null,
        addressState: d.addressState ?? null,
        addressPostalCode: d.addressPostalCode ?? null,
        addressCountry: d.addressCountry ?? null,
        birthday: d.birthday ?? null,
        description: d.description ?? null,
      },
    };
  }

  /** The app's date format, e.g. "MM/DD/YYYY" (user preference, else the system setting). */
  async getDateFormat(): Promise<string> {
    const [user, settings] = await Promise.all([
      this.get<{ preferences?: { dateFormat?: string } }>('App/user'),
      this.get<{ dateFormat?: string }>('Settings'),
    ]);
    return (
      (user.ok && user.data.preferences?.dateFormat) ||
      (settings.ok && settings.data.dateFormat) ||
      'MM/DD/YYYY'
    );
  }

  /** Contacts whose name contains the text (for "edit Maria Santos"). */
  async searchContacts(
    text: string,
  ): Promise<
    ApiResult<{ id: string; name: string; accountName: string | null; emailAddress: string | null }[]>
  > {
    const v = encodeURIComponent(text.trim());
    const r = await this.get<{
      list: { id: string; name: string; accountName: string | null; emailAddress: string | null }[];
    }>(
      `Contact?select=id,name,accountName,emailAddress&maxSize=10&orderBy=createdAt&order=desc&where[0][type]=contains&where[0][attribute]=name&where[0][value]=${v}`,
    );
    return r.ok ? { ok: true, data: r.data.list } : r;
  }

  async getOpportunity(id: string): Promise<ApiResult<OpportunityApiRecord>> {
    return this.get<OpportunityApiRecord>(`Opportunity/${encodeURIComponent(id)}`);
  }

  /** Opportunities whose name OR account name contains the text. (`q=` is only a prefix match on this demo.) */
  async searchOpportunities(text: string): Promise<ApiResult<OpportunityApiRecord[]>> {
    const v = encodeURIComponent(text.trim());
    const w =
      `where[0][type]=or` +
      `&where[0][value][0][type]=contains&where[0][value][0][attribute]=name&where[0][value][0][value]=${v}` +
      `&where[0][value][1][type]=contains&where[0][value][1][attribute]=accountName&where[0][value][1][value]=${v}`;
    const r = await this.get<{ list: OpportunityApiRecord[] }>(
      `Opportunity?select=id,name,stage,probability,accountName,amount,amountCurrency,closeDate&maxSize=10&${w}`,
    );
    return r.ok ? { ok: true, data: r.data.list } : r;
  }

  /** Used by tests to confirm that nothing was saved (e.g. after a cancel). */
  async findContacts(filter: {
    firstName?: string;
    lastName?: string;
  }): Promise<ApiResult<{ id: string; name: string }[]>> {
    const where = Object.entries(filter)
      .filter(([, v]) => v)
      .flatMap(([attr, v], i) => [
        `where[${i}][type]=equals`,
        `where[${i}][attribute]=${attr}`,
        `where[${i}][value]=${encodeURIComponent(v!)}`,
      ]);
    if (!where.length) return { ok: false, status: 0, error: 'findContacts needs at least one filter' };
    const r = await this.get<{ list: { id: string; name: string }[] }>(
      `Contact?select=id,name&maxSize=50&${where.join('&')}`,
    );
    return r.ok ? { ok: true, data: r.data.list } : r;
  }

  async searchAccounts(q: string): Promise<ApiResult<{ id: string; name: string }[]>> {
    const r = await this.get<{ list: { id: string; name: string }[] }>(
      `Account?select=id,name&maxSize=20&q=${encodeURIComponent(q)}`,
    );
    return r.ok ? { ok: true, data: r.data.list } : r;
  }
}
