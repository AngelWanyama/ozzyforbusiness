const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:8000/api/v1';

// Carries the real HTTP status alongside the message, so callers can branch on e.g.
// "was this a 403 (not permitted)?" reliably instead of guessing from the message text.
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

class ApiClient {
  private baseUrl = API_BASE;

  getToken(): string | null {
    return localStorage.getItem('ozzy_access_token');
  }

  setToken(token: string) {
    localStorage.setItem('ozzy_access_token', token);
  }

  clearToken() {
    localStorage.removeItem('ozzy_access_token');
  }

  async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const token = this.getToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(options.headers as Record<string, string>) };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch(`${this.baseUrl}${endpoint}`, { ...options, headers });
    // 401 = not logged in (or the session expired) -> force back to login.
    // 403 = logged in, but not allowed to do this (e.g. a Worker hitting an owner-only endpoint) ->
    // let the calling page decide what to show instead of silently logging the person out.
    if (res.status === 401) { this.clearToken(); window.location.hash = '#/login'; throw new ApiError('Auth failed', 401); }
    if (res.status === 403) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(data.detail || 'You do not have permission to do that.', 403);
    }
    if (res.headers.get('content-type')?.includes('application/pdf')) return res as any;
    const data = await res.json();
    if (!res.ok) throw new ApiError(data.detail || `Request failed: ${res.status}`, res.status);
    return data;
  }

  // === Auth ===
  async requestOTP(phoneNumber: string) {
    return this.request<{ message: string; debug_code: string }>('/auth/otp/request', {
      method: 'POST', body: JSON.stringify({ phone_number: phoneNumber }),
    });
  }

  async verifyOTP(phoneNumber: string, code: string) {
    const data = await this.request<{ access_token: string; token_type: string }>('/auth/otp/verify', {
      method: 'POST', body: JSON.stringify({ phone_number: phoneNumber, code }),
    });
    this.setToken(data.access_token);
    return data;
  }

  async register(phoneNumber: string, password: string) {
    const data = await this.request<{ access_token: string; token_type: string }>('/auth/register', {
      method: 'POST', body: JSON.stringify({ phone_number: phoneNumber, password }),
    });
    this.setToken(data.access_token);
    return data;
  }

  async loginWithPassword(phoneNumber: string, password: string) {
    const data = await this.request<{ access_token: string; token_type: string }>('/auth/login', {
      method: 'POST', body: JSON.stringify({ phone_number: phoneNumber, password }),
    });
    this.setToken(data.access_token);
    return data;
  }

  // === Transactions ===
  async getTransactions(skip = 0, limit = 200) {
    return this.request<{ total: number; items: any[] }>(`/transactions?skip=${skip}&limit=${limit}`);
  }

  async createTransaction(data: any) {
    return this.request('/transactions', { method: 'POST', body: JSON.stringify(data) });
  }

  // Correcting an entry: owner only, the server scopes it to her own business and refuses a
  // Worker outright. Both return the updated/deleted record, so the page re-reads real state.
  async updateTransaction(id: string, data: any) {
    return this.request<any>(`/transactions/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  }

  async deleteTransaction(id: string) {
    return this.request<{ ok: boolean; message: string }>(`/transactions/${id}`, { method: 'DELETE' });
  }

  // === Chat/NLP ===
  async processChat(text: string) {
    return this.request<any>('/chat/process', { method: 'POST', body: JSON.stringify({ text }) });
  }

  async confirmChatProposal(proposalId: string) {
    return this.request<any>('/chat/confirm', { method: 'POST', body: JSON.stringify({ proposal_id: proposalId }) });
  }

  async cancelChatProposal(proposalId: string) {
    return this.request<any>('/chat/cancel', { method: 'POST', body: JSON.stringify({ proposal_id: proposalId }) });
  }

  // === Reports ===
  async getReportSummary() {
    return this.request<any>('/reports/summary');
  }

  async getAccountingReport(params: { type: string; period: string }) {
    return this.request<any>(`/reports/accounting?type=${params.type}&period=${params.period}`);
  }

  // === Summaries ===
  async getLatestSummary() {
    return this.request<any>('/summaries/latest');
  }

  async getDailySummary(date: string) {
    return this.request<any>(`/summaries/daily?date=${date}`);
  }

  // === Inventory (Backend: GET + POST + PUT + stock-adjust) ===
  async getInventory(skip = 0, limit = 100) {
    return this.request<any[]>(`/inventory?skip=${skip}&limit=${limit}`);
  }

  async createItem(data: any) {
    return this.request('/inventory', { method: 'POST', body: JSON.stringify(data) });
  }

  async updateItem(id: string, data: any) {
    return this.request(`/inventory/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  }

  async adjustStock(id: string, amount: number) {
    return this.request(`/inventory/${id}/adjust-stock`, { method: 'POST', body: JSON.stringify({ adjustment_amount: amount }) });
  }

  // === Invoices (Full CRUD + Generate + PDF) ===
  async getInvoices(skip = 0, limit = 100) {
    return this.request<any[]>(`/invoices?skip=${skip}&limit=${limit}`);
  }

  async getInvoice(id: string) {
    return this.request<any>(`/invoices/${id}`);
  }

  async generateInvoiceFromText(text: string) {
    return this.request<any>('/invoices/generate', { method: 'POST', body: JSON.stringify({ text }) });
  }

  async updateInvoice(id: string, data: any) {
    return this.request(`/invoices/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  }

  async deleteInvoice(id: string) {
    return this.request(`/invoices/${id}`, { method: 'DELETE' });
  }

  async getInvoicePdf(id: string) {
    const token = this.getToken();
    const res = await fetch(`${this.baseUrl}/invoices/${id}/pdf`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    return res;
  }

  // === Users ===
  async getUserPlan() {
    return this.request<any>('/users/plan');
  }

  async getMe() {
    return this.request<any>('/users/me');
  }

  async updateMe(data: {
    business_name?: string; business_type?: string; currency?: string;
    owner_name?: string; business_description?: string; years_in_business?: number;
    email?: string; notifications_enabled?: boolean; receipt_template?: string;
  }) {
    return this.request('/users/me', { method: 'PATCH', body: JSON.stringify(data) });
  }

  async uploadLogo(file: File) {
    const token = this.getToken();
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(`${this.baseUrl}/users/me/logo`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    });
    if (res.status === 401) { this.clearToken(); window.location.hash = '#/login'; throw new Error('Auth failed'); }
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || `Request failed: ${res.status}`);
    return data;
  }

  async changePassword(currentPassword: string, newPassword: string) {
    return this.request<{ ok: boolean }>('/users/me/change-password', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
  }

  async getUserUsage() {
    return this.request<any>('/users/usage');
  }

  async upgradePlan() {
    return this.request('/users/upgrade', { method: 'POST', body: JSON.stringify({}) });
  }
}

export const api = new ApiClient();
export default api;