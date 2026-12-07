import { Member, Group, YearConfig, MemberYearSubscription, PaymentRecord, Qitta, MarriageAid, Expense, FundSettings, SystemUser, PageId, CashTransaction, CashTransactionCategory, CashTransactionDirection, Due, DueType, AuditLog } from '../types';
import { toHalalas, fromHalalas } from '../utils/formatters';

const API_BASE = '/api';

async function apiCall<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const token = getCookie('sf_session');
  const headers: HeadersInit = {
    'Content-Type': 'application/json',
  };
  
  if (token) {
    (headers as Record<string, string>)['Authorization'] = `Bearer ${token}`;
  }
  
  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers: {
      ...headers,
      ...options?.headers,
    },
  });
  
  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: 'Request failed' }));
    throw new Error(error.error || `HTTP ${response.status}`);
  }
  
  return response.json();
}

function getCookie(name: string): string | null {
  const value = `; ${document.cookie}`;
  const parts = value.split(`; ${name}=`);
  if (parts.length === 2) return parts.pop()?.split(';').shift() || null;
  return null;
}

// ============================================================
// YEAR CONFIGS
// ============================================================
export async function listYearConfigs(): Promise<YearConfig[]> {
  const data = await apiCall<{ yearConfigs: YearConfig[] }>('/year-configs');
  return data.yearConfigs || [];
}

export async function getYearConfig(year: number): Promise<YearConfig | null> {
  const data = await apiCall<{ yearConfig: YearConfig | null }>(`/year-configs/${year}`);
  return data.yearConfig;
}

export async function createYearConfig(data: { year: number; foundingFee: number; monthlyFee: number; monthsCount: number }): Promise<{ success: boolean; message: string }> {
  return apiCall('/year-configs', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateYearConfig(year: number, data: Partial<{ foundingFee: number; monthlyFee: number; monthsCount: number }>): Promise<{ success: boolean; message: string }> {
  return apiCall(`/year-configs/${year}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteYearConfig(year: number): Promise<{ success: boolean; message: string }> {
  return apiCall(`/year-configs/${year}`, {
    method: 'DELETE',
  });
}

// ============================================================
// GROUPS
// ============================================================
export async function createGroup(data: { name: string; leaderId: string; description: string }): Promise<any> {
  return apiCall('/groups', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateGroup(groupId: string, data: { name: string; description: string; leaderId: string }): Promise<any> {
  return apiCall(`/groups/${groupId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function archiveGroup(groupId: string): Promise<any> {
  return apiCall('/groups/archive', {
    method: 'POST',
    body: JSON.stringify({ groupId }),
  });
}

export async function restoreGroup(groupId: string): Promise<any> {
  return apiCall('/groups/restore', {
    method: 'POST',
    body: JSON.stringify({ groupId }),
  });
}

export async function deleteGroup(groupId: string): Promise<any> {
  return apiCall('/groups/delete', {
    method: 'POST',
    body: JSON.stringify({ groupId }),
  });
}

export async function changeGroupLeader(groupId: string, newLeaderId: string, newLeaderUserId?: string): Promise<any> {
  return apiCall('/groups/change-leader', {
    method: 'POST',
    body: JSON.stringify({ groupId, newLeaderId, newLeaderUserId }),
  });
}

export async function assignMemberToGroup(memberId: string, groupId: string): Promise<any> {
  return apiCall('/groups/assign-member', {
    method: 'POST',
    body: JSON.stringify({ memberId, groupId }),
  });
}

export async function removeMemberFromGroup(memberId: string): Promise<any> {
  return apiCall('/groups/remove-member', {
    method: 'POST',
    body: JSON.stringify({ memberId }),
  });
}

export async function batchMoveMembers(memberIds: string[], targetGroupId: string): Promise<any> {
  return apiCall('/groups/batch-move', {
    method: 'POST',
    body: JSON.stringify({ memberIds, targetGroupId }),
  });
}

// ============================================================
// DUES
// ============================================================
export interface DuesFilters {
  year?: number;
  groupId?: string;
  memberId?: string;
  type?: string;
  status?: string;
}

export async function listDues(filters?: DuesFilters): Promise<any[]> {
  const params = new URLSearchParams();
  if (filters?.year) params.set('year', filters.year.toString());
  if (filters?.groupId) params.set('groupId', filters.groupId);
  if (filters?.memberId) params.set('memberId', filters.memberId);
  if (filters?.type) params.set('type', filters.type);
  if (filters?.status) params.set('status', filters.status);
  
  const query = params.toString() ? `?${params.toString()}` : '';
  const data = await apiCall<{ dues: any[] }>(`/dues${query}`);
  return data.dues || [];
}

export async function getDuesByMemberYear(memberId: string, year: number): Promise<any[]> {
  const data = await apiCall<{ dues: any[] }>(`/dues/member/${memberId}/year/${year}`);
  return data.dues || [];
}

export async function createDuesForYear(year: number): Promise<{ success: boolean; created: number; message: string }> {
  return apiCall(`/dues/create/${year}`, {
    method: 'POST',
  });
}

export async function updateDuesStatus(duesId: string, data: { paidAmountHalalas: number; status?: string }): Promise<any> {
  return apiCall(`/dues/${duesId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function refreshDues(year: number): Promise<{ success: boolean; created: number; skipped: number; message: string }> {
  return apiCall(`/dues/refresh/${year}`, {
    method: 'POST',
  });
}

// ============================================================
// PAYMENTS
// ============================================================
export interface PaymentRecordInput {
  memberId: string;
  year: number;
  allocatedToFounding: number;
  allocatedMonthIndices: number[];
  amount: number;
  paymentMethod: string;
  date: string;
  notes?: string;
  idempotencyKey: string;
}

export async function recordPayment(data: PaymentRecordInput): Promise<{ success: boolean; paymentId: string; message: string }> {
  return apiCall('/payments', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export interface PaymentsFilters {
  memberId?: string;
  year?: number;
  groupId?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

export async function listPayments(filters?: PaymentsFilters): Promise<any[]> {
  const params = new URLSearchParams();
  if (filters?.memberId) params.set('memberId', filters.memberId);
  if (filters?.year) params.set('year', filters.year.toString());
  if (filters?.groupId) params.set('groupId', filters.groupId);
  if (filters?.dateFrom) params.set('dateFrom', filters.dateFrom);
  if (filters?.dateTo) params.set('dateTo', filters.dateTo);
  if (filters?.limit) params.set('limit', filters.limit.toString());
  
  const query = params.toString() ? `?${params.toString()}` : '';
  const data = await apiCall<{ payments: any[] }>(`/payments${query}`);
  return data.payments || [];
}

export async function getPaymentDetails(paymentId: string): Promise<any | null> {
  try {
    const data = await apiCall<{ payment: any }>(`/payments/${paymentId}`);
    return data.payment;
  } catch {
    return null;
  }
}

// ============================================================
// OVERDUE
// ============================================================
export interface OverdueFilters {
  year?: number;
  groupId?: string;
  memberId?: string;
  type?: string;
  status?: string;
}

export async function getOverdueDues(filters?: OverdueFilters): Promise<any[]> {
  const params = new URLSearchParams();
  if (filters?.year) params.set('year', filters.year.toString());
  if (filters?.groupId) params.set('groupId', filters.groupId);
  if (filters?.memberId) params.set('memberId', filters.memberId);
  if (filters?.type) params.set('type', filters.type);
  if (filters?.status) params.set('status', filters.status);
  
  const query = params.toString() ? `?${params.toString()}` : '';
  const data = await apiCall<{ overdue: any[] }>(`/overdue${query}`);
  return data.overdue || [];
}

export async function getOverdueSummary(year?: number): Promise<any> {
  const query = year ? `?year=${year}` : '';
  const data = await apiCall<{ summary: any }>(`/overdue/summary${query}`);
  return data.summary;
}

export async function getMemberOverdueDetails(memberId: string, year?: number): Promise<any> {
  const query = year ? `?year=${year}` : '';
  const data = await apiCall<{ details: any }>(`/overdue/member/${memberId}${query}`);
  return data.details;
}

// ============================================================
// USERS
// ============================================================
export async function createUser(data: { name: string; username: string; password: string; role: string; groupId?: string; groupName: string; permissions: string[]; status: string }): Promise<any> {
  return apiCall('/users', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateUser(userId: string, data: { name: string; username: string; role: string; groupId?: string; groupName: string; permissions: string[]; status: string }): Promise<any> {
  return apiCall(`/users/${userId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function disableUser(userId: string): Promise<any> {
  return apiCall(`/users/${userId}`, {
    method: 'DELETE',
  });
}

export async function listUsers(): Promise<any[]> {
  const data = await apiCall<{ users: any[] }>('/users');
  return data.users || [];
}

// ============================================================
// QITTAT
// ============================================================
export interface QittaParticipant {
  member_id: string;
  member_name: string;
  share_amount?: number;
}

export interface CreateQittaData {
  name: string;
  reason: string;
  description?: string;
  total_amount: number;
  distribution_mode: 'equal' | 'custom';
  participants: QittaParticipant[];
}

export async function listQittat(filters?: { status?: string; limit?: number }): Promise<any[]> {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.limit) params.set('limit', filters.limit.toString());
  
  const query = params.toString() ? `?${params.toString()}` : '';
  const data = await apiCall<{ qittat: any[] }>(`/qittat${query}`);
  return data.qittat || [];
}

export async function getQittaDetails(qittaId: string): Promise<any | null> {
  try {
    const data = await apiCall<{ qitta: any }>(`/qittat/${qittaId}`);
    return data.qitta;
  } catch {
    return null;
  }
}

export async function createQitta(data: CreateQittaData): Promise<{ success: boolean; qittaId: string; message: string }> {
  return apiCall('/qittat', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function recordQittaPayment(data: { qittaId: string; memberId: string; amount: number; notes?: string }): Promise<any> {
  return apiCall('/qittat/payment', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateQitta(qittaId: string, data: Partial<{ name: string; reason: string; description: string; status: string }>): Promise<any> {
  return apiCall(`/qittat/${qittaId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// ============================================================
// MARRIAGE AID
// ============================================================
export async function listMarriageAids(filters?: { status?: string; year?: number; limit?: number }): Promise<any[]> {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.year) params.set('year', filters.year.toString());
  if (filters?.limit) params.set('limit', filters.limit.toString());
  
  const query = params.toString() ? `?${params.toString()}` : '';
  const data = await apiCall<{ aids: any[] }>(`/marriage-aids${query}`);
  return data.aids || [];
}

export async function createMarriageAid(data: { memberId: string; amount: number; dueDate: string; notes?: string }): Promise<any> {
  return apiCall('/marriage-aids', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function disburseMarriageAid(aidId: string, disbursementDate?: string): Promise<any> {
  return apiCall(`/marriage-aids/${aidId}/disburse`, {
    method: 'POST',
    body: JSON.stringify({ disbursementDate }),
  });
}

export async function updateMarriageAid(aidId: string, data: Partial<{ amount: number; dueDate: string; status: string; notes: string }>): Promise<any> {
  return apiCall(`/marriage-aids/${aidId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function getMarriageAidStats(): Promise<any> {
  const data = await apiCall<{ stats: any }>('/marriage-aids/stats');
  return data.stats;
}

// ============================================================
// EXPENSES
// ============================================================
export interface ExpenseFilters {
  year?: number;
  category?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

export async function listExpenses(filters?: ExpenseFilters): Promise<any[]> {
  const params = new URLSearchParams();
  if (filters?.year) params.set('year', filters.year.toString());
  if (filters?.category) params.set('category', filters.category);
  if (filters?.dateFrom) params.set('dateFrom', filters.dateFrom);
  if (filters?.dateTo) params.set('dateTo', filters.dateTo);
  if (filters?.limit) params.set('limit', filters.limit.toString());
  
  const query = params.toString() ? `?${params.toString()}` : '';
  const data = await apiCall<{ expenses: any[] }>(`/expenses${query}`);
  return data.expenses || [];
}

export async function getExpenseDetails(expenseId: string): Promise<any | null> {
  try {
    const data = await apiCall<{ expense: any }>(`/expenses/${expenseId}`);
    return data.expense;
  } catch {
    return null;
  }
}

export interface CreateExpenseData {
  title: string;
  reason: string;
  category: string;
  amount: number;
  date: string;
  year?: number;
  notes?: string;
}

export async function createExpense(data: CreateExpenseData): Promise<any> {
  return apiCall('/expenses', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateExpense(expenseId: string, data: Partial<{ title: string; reason: string; category: string; amount: number; date: string; notes: string }>): Promise<any> {
  return apiCall(`/expenses/${expenseId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteExpense(expenseId: string): Promise<any> {
  return apiCall(`/expenses/${expenseId}`, {
    method: 'DELETE',
  });
}

export async function getBalance(): Promise<any> {
  const data = await apiCall<{ balance: any }>('/balance');
  return data.balance;
}

// ============================================================
// CASH TRANSACTIONS (Unified Cash Ledger)
// ============================================================
export interface CashTransactionFilters {
  year?: number;
  memberId?: string;
  groupId?: string;
  category?: string;
  direction?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

export async function listCashTransactions(filters?: CashTransactionFilters): Promise<any[]> {
  const params = new URLSearchParams();
  if (filters?.year) params.set('year', filters.year.toString());
  if (filters?.memberId) params.set('memberId', filters.memberId);
  if (filters?.groupId) params.set('groupId', filters.groupId);
  if (filters?.category) params.set('category', filters.category);
  if (filters?.direction) params.set('direction', filters.direction);
  if (filters?.dateFrom) params.set('dateFrom', filters.dateFrom);
  if (filters?.dateTo) params.set('dateTo', filters.dateTo);
  if (filters?.limit) params.set('limit', filters.limit.toString());
  
  const query = params.toString() ? `?${params.toString()}` : '';
  const data = await apiCall<{ transactions: any[] }>(`/cash-transactions${query}`);
  return data.transactions || [];
}

export async function getCashTransactionsByYear(year: number): Promise<any[]> {
  const data = await apiCall<{ transactions: any[] }>(`/cash-transactions/by-year/${year}`);
  return data.transactions || [];
}

export async function getCashTransactionsByMember(memberId: string): Promise<any[]> {
  const data = await apiCall<{ transactions: any[] }>(`/cash-transactions/by-member/${memberId}`);
  return data.transactions || [];
}

export async function getCashTransactionsByGroup(groupId: string): Promise<any[]> {
  const data = await apiCall<{ transactions: any[] }>(`/cash-transactions/by-group/${groupId}`);
  return data.transactions || [];
}

export async function getCashTransactionDetails(transactionId: string): Promise<any | null> {
  try {
    const data = await apiCall<{ transaction: any }>(`/cash-transactions/${transactionId}`);
    return data.transaction;
  } catch {
    return null;
  }
}

export interface CreateCashTransactionData {
  direction: 'income' | 'expense';
  category: string;
  amount: number;
  date: string;
  year: number;
  memberId?: string;
  memberName?: string;
  groupId?: string;
  groupName?: string;
  sourceType: string;
  sourceId: string;
  description?: string;
  notes?: string;
  idempotencyKey: string;
}

export async function createCashTransaction(data: CreateCashTransactionData): Promise<any> {
  return apiCall('/cash-transactions', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function checkCashTransactionIdempotency(idempotencyKey: string): Promise<{ exists: boolean; existingId?: string }> {
  return apiCall('/cash-transactions/check-idempotency', {
    method: 'POST',
    body: JSON.stringify({ idempotencyKey }),
  });
}

export async function getFundBalance(): Promise<any> {
  const data = await apiCall<{ balance: any }>('/balance');
  return data.balance;
}

// ============================================================
// MEMBERS IMPORT
// ============================================================
export interface ImportMemberData {
  name: string;
  nationalId: string;
  birthDate: string;
  groupId: string;
  groupName: string;
  memberStatus: 'نشط' | 'موقوف';
  joinDate: string;
}

export interface ImportMembersResult {
  imported: number;
  skipped: number;
  errors: string[];
  details: string[];
}

export async function importMembers(members: ImportMemberData[]): Promise<ImportMembersResult> {
  const data = await apiCall<{ result: ImportMembersResult }>('/members/import', {
    method: 'POST',
    body: JSON.stringify({ members }),
  });
  return data.result;
}

export async function createMember(data: { name: string; nationalId: string; birthDate: string; groupId: string }): Promise<any> {
  return apiCall('/members', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// ============================================================
// REPORTS
// ============================================================
export async function getDashboardStats(): Promise<any> {
  const data = await apiCall<{ stats: any }>('/reports/dashboard');
  return data.stats;
}

export async function getFinancialReport(params: { year?: number; groupId?: string; dateFrom?: string; dateTo?: string }): Promise<any> {
  const searchParams = new URLSearchParams();
  if (params?.year) searchParams.set('year', params.year.toString());
  if (params?.groupId) searchParams.set('groupId', params.groupId);
  if (params?.dateFrom) searchParams.set('dateFrom', params.dateFrom);
  if (params?.dateTo) searchParams.set('dateTo', params.dateTo);
  
  const query = searchParams.toString() ? `?${searchParams.toString()}` : '';
  const data = await apiCall<{ report: any }>(`/reports/financial${query}`);
  return data.report;
}

export async function getMemberFinancialReport(memberId: string): Promise<any> {
  const data = await apiCall<{ report: any }>(`/reports/member/${memberId}`);
  return data.report;
}