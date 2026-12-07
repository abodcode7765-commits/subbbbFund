import React, { useState, useRef, useEffect, useCallback } from 'react';
import { firestoreService, MemberDirectoryEntry, ImportResult } from './services/firestore';
import { 
  createGroup as apiCreateGroup, 
  updateGroup as apiUpdateGroup, 
  archiveGroup as apiArchiveGroup, 
  restoreGroup as apiRestoreGroup, 
  deleteGroup as apiDeleteGroup, 
  changeGroupLeader as apiChangeGroupLeader,
  assignMemberToGroup as apiAssignMemberToGroup,
  removeMemberFromGroup as apiRemoveMemberFromGroup,
  batchMoveMembers as apiBatchMoveMembers,
} from './services/api';
import {
  CashTransaction,
  CashTransactionCategory,
  CashTransactionDirection,
  Due,
  DueType,
  Expense,
  FundSettings,
  Group,
  MarriageAid,
  MarriageAidStatus,
  Member,
  MemberYearSubscription,
  MemberStatus,
  MonthCellStatus,
  PageId,
  PaymentRecord,
  Qitta,
  QittaParticipantStatus,
  SystemUser,
  YearConfig,
  AuditLog,
  Notification,
  NotificationType,
} from './types';
import { 
  addCurrency,
  applyPaymentToSubscription,
  computeMemberYearTotals,
  createDefaultSubscription,
  deriveMemberOverallStatus,
  deriveSubscriptionCellStatuses,
  formatCurrency,
  fromHalalas,
  getTodayIsoDate,
  recalculateExpensesRunningBalance,
  reversePaymentFromSubscription,
  roundCurrency,
  toHalalas,
  isFutureScheduledYear,
  isSubscriptionRowOverdue,
  ARABIC_MONTHS,
  getMonthPaidAmounts,
  formatNumber,
  distributeAmountExactly,
  subtractCurrency,
} from './utils/formatters';
import { getAuth, updatePassword } from 'firebase/auth';
import { doc, setDoc, serverTimestamp, getDoc } from 'firebase/firestore';
import { db } from './config/firebase';

// Module-level variable to track last manual year config save
// Used by App.tsx to prevent network recovery from overwriting recent saves
export let lastManualYearConfigSave = 0;

export function setLastManualYearConfigSave() {
  lastManualYearConfigSave = Date.now();
}

export interface AppHandlers {
  members: Member[];
  setMembers: React.Dispatch<React.SetStateAction<Member[]>>;
  groups: Group[];
  setGroups: React.Dispatch<React.SetStateAction<Group[]>>;
  yearConfigs: YearConfig[];
  setYearConfigs: React.Dispatch<React.SetStateAction<YearConfig[]>>;
  subscriptions: MemberYearSubscription[];
  setSubscriptions: React.Dispatch<React.SetStateAction<MemberYearSubscription[]>>;
  dues: Due[];
  setDues: React.Dispatch<React.SetStateAction<Due[]>>;
  payments: PaymentRecord[];
  setPayments: React.Dispatch<React.SetStateAction<PaymentRecord[]>>;
  qittat: Qitta[];
  setQittat: React.Dispatch<React.SetStateAction<Qitta[]>>;
  marriageAids: MarriageAid[];
  setMarriageAids: React.Dispatch<React.SetStateAction<MarriageAid[]>>;
  expenses: Expense[];
  setExpenses: React.Dispatch<React.SetStateAction<Expense[]>>;
  cashTransactions: CashTransaction[];
  setCashTransactions: React.Dispatch<React.SetStateAction<CashTransaction[]>>;
  settings: FundSettings;
  setSettings: React.Dispatch<React.SetStateAction<FundSettings>>;
  auditLogs: AuditLog[];
  setAuditLogs: React.Dispatch<React.SetStateAction<AuditLog[]>>;
  usersList: SystemUser[];
  setUsersList: React.Dispatch<React.SetStateAction<SystemUser[]>>;
  notify: (message: string, type?: 'success' | 'info' | 'warning') => void;
  user: SystemUser | null;
  refreshUser: () => Promise<void>;
}

export function useHandlers(ctx: AppHandlers) {
  const { members, setMembers, groups, setGroups, yearConfigs, setYearConfigs,
    subscriptions, setSubscriptions, dues, setDues, payments, setPayments, qittat, setQittat,
    marriageAids, setMarriageAids, expenses, setExpenses, cashTransactions, setCashTransactions,
    settings, setSettings, auditLogs, setAuditLogs, usersList, setUsersList, notify, user, refreshUser } = ctx;

  const [isAuditLoading, setIsAuditLoading] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const syncMembersStatus = (
    nextSubs: MemberYearSubscription[],
    nextConfigs: YearConfig[] = yearConfigs
  ) => {
    setMembers((prev) =>
      prev.map((m) => ({
        ...m,
        subscriptionStatus: deriveMemberOverallStatus(m.id, nextSubs, nextConfigs),
      }))
    );
  };

  // ==================== NOTIFICATION HELPERS ====================

  // Cache for recipient IDs to avoid repeated Firestore reads
  const recipientCache = useRef<{ 
    fundManagers: string[]; 
    groupLeaders: Map<string, string[]>;
    qittaManagers: string[];
    lastFetch: number;
  }>({
    fundManagers: [],
    groupLeaders: new Map(),
    qittaManagers: [],
    lastFetch: 0,
  });

  const CACHE_TTL = 5 * 60 * 1000; // 5 minutes (قرار رقم 5)

  const fetchRecipientIds = async () => {
    const now = Date.now();
    if (now - recipientCache.current.lastFetch < CACHE_TTL && recipientCache.current.fundManagers.length > 0) {
      return; // Use cached data
    }

    try {
      const { firestoreService } = await import('./services/firestore');
      
      // Fetch all system users with relevant roles
      const allUsers = await firestoreService.listSystemUsers?.() ?? [];
      
      recipientCache.current.fundManagers = allUsers
        .filter(u => u.role === 'مدير الصندوق' && u.status === 'نشط')
        .map(u => u.id);
      
      recipientCache.current.qittaManagers = allUsers
        .filter(u => u.role === 'مسؤول القطات' && u.status === 'نشط')
        .map(u => u.id);
      
      // Build group leaders map
      const leadersMap = new Map<string, string[]>();
      allUsers
        .filter(u => u.role === 'رئيس المجموعة' && u.status === 'نشط' && u.groupId)
        .forEach(u => {
          const existing = leadersMap.get(u.groupId!) || [];
          existing.push(u.id);
          leadersMap.set(u.groupId!, existing);
        });
      recipientCache.current.groupLeaders = leadersMap;
      
      recipientCache.current.lastFetch = now;
    } catch (error) {
      console.error('Error fetching recipient IDs:', error);
      // Fallback to current user if they have the role
      if (user?.role === 'مدير الصندوق') recipientCache.current.fundManagers = [user.id];
      if (user?.role === 'مسؤول القطات') recipientCache.current.qittaManagers = [user.id];
      if (user?.role === 'رئيس المجموعة' && user.groupId) {
        const existing = recipientCache.current.groupLeaders.get(user.groupId) || [];
        existing.push(user.id);
        recipientCache.current.groupLeaders.set(user.groupId, existing);
      }
    }
  };

  const getFundManagerIds = (): string[] => {
    // Ensure cache is fresh (will be populated on first notification send)
    return recipientCache.current.fundManagers;
  };

  const getGroupLeaderIds = (groupId: string): string[] => {
    return recipientCache.current.groupLeaders.get(groupId) || [];
  };

  const getQittaManagerIds = (): string[] => {
    return recipientCache.current.qittaManagers;
  };

  // Ensure cache is initialized before first use
  const ensureCacheInitialized = async () => {
    if (recipientCache.current.lastFetch === 0) {
      await fetchRecipientIds();
    }
  };

  const createNotificationForUsers = async (
    userIds: string[],
    notification: Omit<Notification, 'id' | 'createdAt' | 'recipientUserId'>
  ) => {
    if (!userIds.length) return;
    try {
      await firestoreService.createNotificationsForUsers(userIds, notification);
    } catch (error) {
      console.error('Error creating notifications:', error);
    }
  };

  const createSystemNotification = async (
    notification: Omit<Notification, 'id' | 'createdAt' | 'recipientUserId'>
  ) => {
    await ensureCacheInitialized();
    const managerIds = getFundManagerIds();
    await createNotificationForUsers(managerIds, notification);
  };

  const createGroupNotification = async (
    groupId: string,
    notification: Omit<Notification, 'id' | 'createdAt' | 'recipientUserId'>
  ) => {
    await ensureCacheInitialized();
    const leaderIds = getGroupLeaderIds(groupId);
    const managerIds = getFundManagerIds();
    const allIds = [...new Set([...leaderIds, ...managerIds])];
    await createNotificationForUsers(allIds, notification);
  };

  // Payment notification
  const notifyPaymentRecorded = async (payment: PaymentRecord, isNew: boolean = true) => {
    if (!settings.notifyOnPayment) return;
    
    await createGroupNotification(payment.groupId || '', {
      type: 'payment',
      priority: 'normal',
      title: isNew ? 'عملية سداد جديدة' : 'تم تحديث عملية سداد',
      description: `تم تسجيل سداد ${payment.memberName} بمبلغ ${formatCurrency(payment.amount)} للعضو ${payment.memberName}.`,
      entityType: 'payments',
      entityId: payment.id,
      dedupeKey: `payment_${payment.id}`,
      actionUrl: 'payments',
      metadata: { memberId: payment.memberId, amount: payment.amount, groupId: payment.groupId },
      read: false,
    });
  };

  // Expense notification
  const notifyExpenseRecorded = async (expense: Expense) => {
    await createSystemNotification({
      type: 'expense',
      priority: 'normal',
      title: 'مصروف جديد',
      description: `تم تسجيل مصروف "${expense.title}" بمبلغ ${formatCurrency(expense.amount)}.`,
      entityType: 'expenses',
      entityId: expense.id,
      dedupeKey: `expense_${expense.id}`,
      actionUrl: 'expenses',
      metadata: { amount: expense.amount, category: expense.category, year: expense.year },
      read: false,
    });
  };

  // Qitta notifications
  const notifyQittaCreated = async (qitta: Qitta) => {
    const groupId = qitta.participants[0]?.groupId ?? '';
    await createGroupNotification(groupId, {
      type: 'qitta_created',
      priority: 'normal',
      title: 'قطة جديدة',
      description: `تم إنشاء قطة "${qitta.name}" بمبلغ ${formatCurrency(qitta.totalAmount)}.`,
      entityType: 'qittat',
      entityId: qitta.id,
      dedupeKey: `qitta_created_${qitta.id}`,
      actionUrl: 'qittat',
      metadata: { totalAmount: qitta.totalAmount, participantsCount: qitta.participants.length },
      read: false,
    });
  };

  const notifyQittaPayment = async (qitta: Qitta, participant: Qitta['participants'][0]) => {
    await createGroupNotification(participant.groupId, {
      type: 'qitta_payment',
      priority: 'normal',
      title: 'دفعة قطة',
      description: `سدد ${participant.memberName} مبلغ ${formatCurrency(participant.paidAmount)} في قطة "${qitta.name}".`,
      entityType: 'qittat',
      entityId: qitta.id,
      dedupeKey: `qitta_payment_${qitta.id}_${participant.memberId}`,
      actionUrl: 'qittat',
      metadata: { participantId: participant.memberId, amount: participant.paidAmount },
      read: false,
    });
  };

  const notifyQittaCompleted = async (qitta: Qitta) => {
    const groupId = qitta.participants[0]?.groupId ?? '';
    await createGroupNotification(groupId, {
      type: 'qitta_completed',
      priority: 'high',
      title: 'اكتمل تحصيل القطة',
      description: `تم تحصيل كامل مبلغ القطة "${qitta.name}" (${formatCurrency(qitta.totalAmount)}).`,
      entityType: 'qittat',
      entityId: qitta.id,
      dedupeKey: `qitta_completed_${qitta.id}`,
      actionUrl: 'qittat',
      metadata: { totalAmount: qitta.totalAmount },
      read: false,
    });
  };

  // Marriage Aid notifications
  const notifyMarriageAidCreated = async (aid: MarriageAid) => {
    if (!settings.notifyOnMarriageAid) return;
    
    await createSystemNotification({
      type: 'marriage_aid_created',
      priority: 'normal',
      title: 'معونة زواج جديدة',
      description: `تم تسجيل معونة زواج للعضو ${aid.memberName} بمبلغ ${formatCurrency(aid.amount)}.`,
      entityType: 'marriage_aids',
      entityId: aid.id,
      dedupeKey: `marriage_aid_created_${aid.id}`,
      actionUrl: 'marriage-aid',
      metadata: { memberId: aid.memberId, amount: aid.amount, dueDate: aid.dueDate },
      read: false,
    });
  };

  const notifyMarriageAidDue = async (aid: MarriageAid) => {
    if (!settings.notifyOnMarriageAid) return;
    
    await createSystemNotification({
      type: 'marriage_aid_due',
      priority: 'high',
      title: 'معونة زواج مستحقة',
      description: `معونة الزواج للعضو ${aid.memberName} مستحقة للصرف بمبلغ ${formatCurrency(aid.amount)}.`,
      entityType: 'marriage_aids',
      entityId: aid.id,
      dedupeKey: `marriage_aid_due_${aid.id}`,
      actionUrl: 'marriage-aid',
      metadata: { memberId: aid.memberId, amount: aid.amount, dueDate: aid.dueDate },
      read: false,
    });
  };

  const notifyMarriageAidDisbursed = async (aid: MarriageAid) => {
    if (!settings.notifyOnMarriageAid) return;
    
    await createSystemNotification({
      type: 'marriage_aid_disbursed',
      priority: 'normal',
      title: 'تم صرف معونة الزواج',
      description: `تم صرف معونة الزواج للعضو ${aid.memberName} بمبلغ ${formatCurrency(aid.amount)}.`,
      entityType: 'marriage_aids',
      entityId: aid.id,
      dedupeKey: `marriage_aid_disbursed_${aid.id}`,
      actionUrl: 'marriage-aid',
      metadata: { memberId: aid.memberId, amount: aid.amount, disbursementDate: aid.disbursementDate },
      read: false,
    });
  };

  // Member notifications
  const notifyMemberCreated = async (member: Member) => {
    await createGroupNotification(member.groupId, {
      type: 'member_created',
      priority: 'low',
      title: 'عضو جديد',
      description: `تم إضافة عضو جديد "${member.name}" للمجموعة ${member.groupName}.`,
      entityType: 'members',
      entityId: member.id,
      dedupeKey: `member_created_${member.id}`,
      actionUrl: 'members',
      metadata: { groupId: member.groupId, nationalId: member.nationalId },
      read: false,
    });
  };

  const notifyMemberArchived = async (member: Member) => {
    await createGroupNotification(member.groupId, {
      type: 'member_archived',
      priority: 'normal',
      title: 'إيقاف عضو',
      description: `تم إيقاف/أرشفة العضو "${member.name}" مع الحفاظ على سجله المالي.`,
      entityType: 'members',
      entityId: member.id,
      dedupeKey: `member_archived_${member.id}`,
      actionUrl: 'members',
      metadata: { groupId: member.groupId },
      read: false,
    });
  };

  const notifyMemberRestored = async (member: Member) => {
    await createGroupNotification(member.groupId, {
      type: 'member_restored',
      priority: 'normal',
      title: 'إعادة تفعيل عضو',
      description: `تمت إعادة تفعيل العضو "${member.name}".`,
      entityType: 'members',
      entityId: member.id,
      dedupeKey: `member_restored_${member.id}`,
      actionUrl: 'members',
      metadata: { groupId: member.groupId },
      read: false,
    });
  };

  const notifyMemberGroupChanged = async (member: Member, oldGroupId: string) => {
    await createGroupNotification(oldGroupId, {
      type: 'member_group_changed',
      priority: 'normal',
      title: 'نقل عضو',
      description: `تم نقل العضو "${member.name}" من المجموعة ${groups.find(g => g.id === oldGroupId)?.name} إلى ${member.groupName}.`,
      entityType: 'members',
      entityId: member.id,
      dedupeKey: `member_group_changed_${member.id}`,
      actionUrl: 'members',
      metadata: { oldGroupId, newGroupId: member.groupId },
      read: false,
    });
    
    await createGroupNotification(member.groupId, {
      type: 'member_group_changed',
      priority: 'normal',
      title: 'عضو جديد في المجموعة',
      description: `انضم العضو "${member.name}" للمجموعة ${member.groupName}.`,
      entityType: 'members',
      entityId: member.id,
      dedupeKey: `member_group_changed_${member.id}_new`,
      actionUrl: 'members',
      metadata: { oldGroupId, newGroupId: member.groupId },
      read: false,
    });
  };

  // Group notifications
  const notifyGroupCreated = async (group: Group) => {
    await createSystemNotification({
      type: 'group_created',
      priority: 'low',
      title: 'مجموعة جديدة',
      description: `تم إنشاء مجموعة "${group.name}" برئاسة ${group.leaderName}.`,
      entityType: 'groups',
      entityId: group.id,
      dedupeKey: `group_created_${group.id}`,
      actionUrl: 'groups',
      metadata: { leaderId: group.leaderId, leaderName: group.leaderName },
      read: false,
    });
  };

  const notifyGroupLeaderChanged = async (group: Group, newLeaderName: string) => {
    await createSystemNotification({
      type: 'group_leader_changed',
      priority: 'normal',
      title: 'تغيير رئيس المجموعة',
      description: `تم تعيين ${newLeaderName} رئيساً لمجموعة "${group.name}".`,
      entityType: 'groups',
      entityId: group.id,
      dedupeKey: `group_leader_changed_${group.id}`,
      actionUrl: 'groups',
      metadata: { newLeaderName, groupName: group.name },
      read: false,
    });
    
    // Also notify the new leader if they have a user account
    if (group.leaderUserId) {
      await createNotificationForUsers([group.leaderUserId], {
        type: 'group_leader_changed',
        priority: 'high',
        title: 'تم تعيينك رئيساً للمجموعة',
        description: `تم تعيينك رئيساً لمجموعة "${group.name}".`,
        entityType: 'groups',
        entityId: group.id,
        dedupeKey: `group_leader_changed_${group.id}_leader`,
        actionUrl: 'groups',
        metadata: { groupName: group.name },
        read: false,
      });
    }
  };

  // Overdue reminder
  const notifyOverdueReminder = async (overdueCount: number, totalAmount: number, year: number) => {
    if (!settings.notifyOnOverdue) return;
    
    await createSystemNotification({
      type: 'overdue_reminder',
      priority: 'high',
      title: 'تذكير بالمستحقات المتأخرة',
      description: `يوجد ${overdueCount} عضو لديهم مستحقات متأخرة بإجمالي ${formatCurrency(totalAmount)} للسنة ${year}.`,
      entityType: 'overdue',
      entityId: `overdue_${year}_${new Date().toISOString().split('T')[0]}`,
      dedupeKey: `overdue_reminder_${year}_${new Date().toISOString().split('T')[0]}`,
      actionUrl: 'overdue',
      metadata: { overdueCount, totalAmount, year },
      read: false,
    });
  };

  // Subscription reminder
  const notifySubscriptionReminder = async (year: number, dueCount: number, totalDue: number) => {
    await createSystemNotification({
      type: 'subscription_reminder',
      priority: 'normal',
      title: 'تذكير الاشتراكات الشهرية',
      description: `موعد سداد الاشتراكات للسنة ${year} - ${dueCount} عضو عليهم مستحقات بإجمالي ${formatCurrency(totalDue)}.`,
      entityType: 'subscriptions',
      entityId: `subscription_reminder_${year}_${new Date().toISOString().split('T')[0]}`,
      dedupeKey: `subscription_reminder_${year}_${new Date().toISOString().split('T')[0]}`,
      actionUrl: 'subscriptions',
      metadata: { year, dueCount, totalDue },
      read: false,
    });
  };

  // Check and send monthly reminders
  const checkMonthlyReminders = async () => {
    // Use fixed Asia/Riyadh timezone for reminders (قرار رقم 1)
    const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Riyadh' }));
    const reminderDay = settings.monthlyReminderDay ?? 25;
    
    // Only run on the reminder day
    if (today.getDate() !== reminderDay) return;
    
    // Check if we already sent reminder for this month
    const reminderKey = `monthly_reminder_${today.getFullYear()}_${today.getMonth() + 1}`;
    const existing = await firestoreService.checkNotificationDedupe(reminderKey);
    if (existing) return;
    
    // Get active year config
    const activeYear = yearConfigs.find(y => y.year === today.getFullYear()) ?? yearConfigs[0];
    if (!activeYear) return;
    
    // Calculate overdue stats
    const activeMembers = members.filter(m => m.memberStatus === 'نشط');
    let overdueCount = 0;
    let totalOverdueAmount = 0;
    let dueCount = 0;
    let totalDueAmount = 0;
    
    for (const member of activeMembers) {
      const sub = subscriptions.find(s => s.memberId === member.id && s.year === activeYear.year);
      const totals = computeMemberYearTotals(sub, activeYear);
      
      if (totals.remaining > 0) {
        overdueCount++;
        totalOverdueAmount += totals.remaining;
      }
      if (totals.totalDue > 0) {
        dueCount++;
        totalDueAmount += totals.totalDue;
      }
    }
    
    // Send notifications
    if (overdueCount > 0) {
      await notifyOverdueReminder(overdueCount, totalOverdueAmount, activeYear.year);
    }
    
    await notifySubscriptionReminder(activeYear.year, dueCount, totalDueAmount);
  };

  // Call checkMonthlyReminders on app load
  useEffect(() => {
    if (user) {
      checkMonthlyReminders();
    }
  }, [user]);

  const handleAddMember = (data: {
    name: string;
    nationalId: string;
    birthDate: string;
    groupId: string;
  }): { ok: boolean; error?: string } => {
    const cleanNationalId = data.nationalId.trim();
    const cleanName = data.name.trim();

    if (!cleanName) {
      return { ok: false, error: 'يرجى إدخال الاسم الكامل للعضو.' };
    }
    if (!cleanNationalId) {
      return { ok: false, error: 'يرجى إدخال رقم الهوية.' };
    }
    if (!data.birthDate) {
      return { ok: false, error: 'يرجى تحديد تاريخ الميلاد.' };
    }
    if (data.birthDate > getTodayIsoDate()) {
      return { ok: false, error: 'تاريخ الميلاد لا يمكن أن يكون في المستقبل.' };
    }
    if (!data.groupId) {
      return { ok: false, error: 'يرجى اختيار المجموعة.' };
    }

    const grp = groups.find((g) => g.id === data.groupId);
    if (!grp) {
      return { ok: false, error: 'يرجى اختيار مجموعة صحيحة.' };
    }

    const newMemberData = {
      name: cleanName,
      nationalId: cleanNationalId,
      birthDate: data.birthDate,
      groupId: grp.id,
      groupName: grp.name,
      joinDate: getTodayIsoDate(),
      memberStatus: 'نشط' as const,
      subscriptionStatus: 'متأخر' as const,
    };

    firestoreService.createMember(newMemberData)
      .then(newMember => {
        const initialSubs: MemberYearSubscription[] = yearConfigs.map((yc) =>
          createDefaultSubscription(newMember.id, yc.year)
        );

        // Sync member directory (already done in transaction)
        setMembers((prev) => [newMember, ...prev]);
        setSubscriptions((prev) => [...prev, ...initialSubs]);
        notify(`تمت إضافة العضو "${newMember.name}" بنجاح.`);
        // Notify member created
        notifyMemberCreated(newMember);
      })
      .catch(error => {
        console.error('Error adding member:', error);
        let errorMsg = 'فشل إضافة العضو. يرجى المحاولة مرة أخرى.';
        if (error.message === 'DUPLICATE_NATIONAL_ID') {
          errorMsg = 'رقم الهوية مسجل مسبقاً لعضو آخر في الصندوق.';
        } else if (error.message === 'GROUP_NOT_FOUND') {
          errorMsg = 'المجموعة المحددة غير موجودة.';
        }
        notify(errorMsg, 'warning');
      });
    return { ok: true };
  };

  const handleUpdateMember = (updated: Member): { ok: boolean; error?: string } => {
    const cleanNationalId = updated.nationalId.trim();
    const cleanName = updated.name.trim();

    if (!cleanName) {
      return { ok: false, error: 'يرجى إدخال الاسم الكامل للعضو.' };
    }
    if (!cleanNationalId) {
      return { ok: false, error: 'يرجى إدخال رقم الهوية.' };
    }
    if (!updated.birthDate) {
      return { ok: false, error: 'يرجى تحديد تاريخ الميلاد.' };
    }
    if (updated.birthDate > getTodayIsoDate()) {
      return { ok: false, error: 'تاريخ الميلاد لا يمكن أن يكون في المستقبل.' };
    }
    if (!updated.groupId) {
      return { ok: false, error: 'يرجى اختيار المجموعة.' };
    }

    const grp = groups.find((g) => g.id === updated.groupId);
    const oldMember = members.find(m => m.id === updated.id);
    const oldGroupId = oldMember?.groupId;
    
    const normalized: Member = {
      ...updated,
      name: cleanName,
      nationalId: cleanNationalId,
      groupName: grp?.name ?? updated.groupName,
    };

    firestoreService.updateMember(normalized.id, normalized)
      .then(() => {
        // Sync member directory (already done in transaction)
        setMembers((prev) => prev.map((m) => (m.id === normalized.id ? normalized : m)));
        setGroups((prev) =>
          prev.map((g) =>
            g.leaderId === normalized.id ? { ...g, leaderName: normalized.name } : g
          )
        );
        setPayments((prev) =>
          prev.map((p) =>
            p.memberId === normalized.id
              ? {
                  ...p,
                  memberName: normalized.name,
                  nationalId: normalized.nationalId,
                  groupId: normalized.groupId,
                  groupName: normalized.groupName,
                }
              : p
          )
        );
        setQittat((prev) =>
          prev.map((q) => ({
            ...q,
            participants: q.participants.map((pt) =>
              pt.memberId === normalized.id ? { ...pt, memberName: normalized.name } : pt
            ),
          }))
        );
        setMarriageAids((prev) =>
          prev.map((a) =>
            a.memberId === normalized.id
              ? {
                  ...a,
                  memberName: normalized.name,
                  nationalId: normalized.nationalId,
                  birthDate: normalized.birthDate,
                }
              : a
          )
        );

        notify(`تم تحديث بيانات العضو "${normalized.name}".`);
        
        // Notify group change if group was changed
        if (oldMember && oldGroupId && oldGroupId !== normalized.groupId) {
          notifyMemberGroupChanged(normalized, oldGroupId);
        }
      })
      .catch(error => {
        console.error('Error updating member:', error);
        let errorMsg = 'فشل تحديث العضو. يرجى المحاولة مرة أخرى.';
        if (error.message === 'DUPLICATE_NATIONAL_ID') {
          errorMsg = 'رقم الهوية مسجل مسبقاً لعضو آخر.';
        } else if (error.message === 'GROUP_NOT_FOUND') {
          errorMsg = 'المجموعة المحددة غير موجودة.';
        } else if (error.message === 'MEMBER_NOT_FOUND') {
          errorMsg = 'العضو غير موجود.';
        }
        notify(errorMsg, 'warning');
      });

    return { ok: true };
  };

  const handleToggleArchiveMember = (id: string) => {
    const target = members.find((m) => m.id === id);
    if (!target) return;
    const nextStatus = target.memberStatus === 'نشط' ? 'موقوف' : 'نشط';
    firestoreService.toggleArchiveMember(id)
      .then(() => {
        setMembers((prev) =>
          prev.map((m) => (m.id === id ? { ...m, memberStatus: nextStatus } : m))
        );

        notify(
          nextStatus === 'موقوف'
            ? `تم إيقاف/أرشفة العضو "${target.name}" مع الحفاظ على كامل سجله المالي.`
            : `تمت إعادة تفعيل العضو "${target.name}".`,
          nextStatus === 'موقوف' ? 'warning' : 'success'
        );
        
        if (nextStatus === 'موقوف') {
          notifyMemberArchived(target);
        } else {
          notifyMemberRestored(target);
        }
      })
      .catch(error => {
        console.error('Error toggling member status:', error);
        let errorMsg = 'فشل تحديث حالة العضو.';
        if (error.message === 'MEMBER_NOT_FOUND') {
          errorMsg = 'العضو غير موجود.';
        }
        notify(errorMsg, 'warning');
      });
  };

  const handleCreateGroup = async (data: { name: string; leaderId: string; description: string }) => {
    try {
      if (!data.name.trim()) {
        notify('اسم المجموعة مطلوب.', 'warning');
        return;
      }
      if (!data.leaderId) {
        notify('يرجى اختيار رئيس للمجموعة.', 'warning');
        return;
      }

      const result = await apiCreateGroup({
        name: data.name.trim(),
        leaderId: data.leaderId,
        description: data.description.trim(),
      });

      // Refresh groups list
      const updatedGroups = await firestoreService.listGroups();
      setGroups(updatedGroups);
      notify(`تم إنشاء "${data.name.trim()}" بنجاح.`);
      
      // Notify group created
      const newGroup = updatedGroups.find(g => g.name === data.name.trim());
      if (newGroup) {
        notifyGroupCreated(newGroup);
      }
    } catch (error: any) {
      console.error('Error creating group:', error);
      notify(error.message || 'فشل إنشاء المجموعة. يرجى المحاولة مرة أخرى.', 'warning');
    }
  };

  const handleUpdateGroup = async (updatedGroup: Group) => {
    try {
      const result = await apiUpdateGroup(updatedGroup.id, {
        name: updatedGroup.name,
        description: updatedGroup.description,
        leaderId: updatedGroup.leaderId,
      });

      // Update local state
      setGroups((prev) => prev.map((g) => (g.id === updatedGroup.id ? updatedGroup : g)));
      
      // Update related entities' group names
      setMembers((prev) =>
        prev.map((m) =>
          m.groupId === updatedGroup.id ? { ...m, groupName: updatedGroup.name } : m
        )
      );
      setPayments((prev) =>
        prev.map((p) =>
          p.groupId === updatedGroup.id ? { ...p, groupName: updatedGroup.name } : p
        )
      );
      setUsersList((prev) =>
        prev.map((u) =>
          u.groupId === updatedGroup.id ? { ...u, groupName: updatedGroup.name } : u
        )
      );
      notify(`تم تحديث بيانات "${updatedGroup.name}".`);
    } catch (error: any) {
      console.error('Error updating group:', error);
      notify(error.message || 'فشل تحديث المجموعة.', 'warning');
    }
  };

  const handleChangeGroupLeader = async (groupId: string, newLeaderId: string, newLeaderUserId?: string) => {
    try {
      const leader = members.find((m) => m.id === newLeaderId);
      if (!leader) {
        notify('العضو المحدد غير موجود.', 'warning');
        return;
      }

      const result = await apiChangeGroupLeader(groupId, newLeaderId, newLeaderUserId);

      // Update local state
      setGroups((prev) =>
        prev.map((g) =>
          g.id === groupId
            ? {
                ...g,
                leaderId: leader.id,
                leaderUserId: newLeaderUserId ?? newLeaderUserId,
                leaderName: leader.name,
              }
            : g
        )
      );

      // Refresh users to update their group info
      const updatedUsers = await firestoreService.listUsers();
      // Note: We don't have setUsersList in the new handler interface, but we can refresh
      notify(`تم تعيين "${leader.name}" رئيساً للمجموعة.`);
      
      // Notify group leader changed
      const group = groups.find(g => g.id === groupId);
      if (group) {
        notifyGroupLeaderChanged({ ...group, leaderId: leader.id, leaderName: leader.name, leaderUserId: newLeaderUserId }, leader.name);
      }
    } catch (error: any) {
      console.error('Error changing group leader:', error);
      notify(error.message || 'فشل تغيير رئيس المجموعة.', 'warning');
    }
  };

  const handleAssignMemberToGroup = async (memberId: string, groupId: string) => {
    try {
      const result = await apiAssignMemberToGroup(memberId, groupId);

      // Refresh members and groups
      const [updatedMembers, updatedGroups] = await Promise.all([
        firestoreService.listMembers(),
        firestoreService.listGroups(),
      ]);
      setMembers(updatedMembers);
      setGroups(updatedGroups);
      notify('تم تعيين العضو للمجموعة بنجاح.');
      
      // Notify member group changed
      const member = updatedMembers.find(m => m.id === memberId);
      const oldGroup = groups.find(g => g.id === groupId);
      if (member) {
        // We need the old group ID - for simplicity we'll use a placeholder
        // In a real implementation, we'd track the old group before the change
        notifyMemberGroupChanged(member, '');
      }
    } catch (error: any) {
      console.error('Error assigning member to group:', error);
      notify(error.message || 'فشل تعيين العضو للمجموعة.', 'warning');
    }
  };

  const handleRemoveMemberFromGroup = async (memberId: string) => {
    try {
      const result = await apiRemoveMemberFromGroup(memberId);

      // Refresh members
      const updatedMembers = await firestoreService.listMembers();
      setMembers(updatedMembers);
      notify('تم إزالة العضو من المجموعة بنجاح.');
    } catch (error: any) {
      console.error('Error removing member from group:', error);
      notify(error.message || 'فشل إزالة العضو من المجموعة.', 'warning');
    }
  };

  const handleBatchMoveMembers = async (memberIds: string[], targetGroupId: string) => {
    try {
      const result = await apiBatchMoveMembers(memberIds, targetGroupId);

      // Refresh members
      const updatedMembers = await firestoreService.listMembers();
      setMembers(updatedMembers);
      notify(`تم نقل ${result.movedCount} عضو بنجاح.`);
    } catch (error: any) {
      console.error('Error batch moving members:', error);
      notify(error.message || 'فشل نقل الأعضاء.', 'warning');
    }
  };

  const handleArchiveGroup = async (groupId: string) => {
    try {
      const result = await apiArchiveGroup(groupId);

      // Refresh groups
      const updatedGroups = await firestoreService.listGroups();
      setGroups(updatedGroups);
      notify('تم أرشفة المجموعة بنجاح.');
    } catch (error: any) {
      console.error('Error archiving group:', error);
      notify(error.message || 'فشل أرشفة المجموعة.', 'warning');
    }
  };

  const handleRestoreGroup = async (groupId: string) => {
    try {
      const result = await apiRestoreGroup(groupId);

      // Refresh groups
      const updatedGroups = await firestoreService.listGroups();
      setGroups(updatedGroups);
      notify('تم استعادة المجموعة بنجاح.');
    } catch (error: any) {
      console.error('Error restoring group:', error);
      notify(error.message || 'فشل استعادة المجموعة.', 'warning');
    }
  };

  const handleDeleteGroup = async (groupId: string) => {
    try {
      const result = await apiDeleteGroup(groupId);

      // Refresh groups
      const updatedGroups = await firestoreService.listGroups();
      setGroups(updatedGroups);
      notify('تم تعطيل المجموعة (حذف ناعم).');
    } catch (error: any) {
      console.error('Error deleting group:', error);
      notify(error.message || 'فشل حذف المجموعة.', 'warning');
    }
  };

  const handleAddYearConfig = async (cfg: YearConfig): Promise<{ ok: boolean; error?: string }> => {
    if (yearConfigs.some((y) => y.year === cfg.year)) {
      return { ok: false, error: `السنة المالية ${cfg.year} موجودة بالفعل.` };
    }

    try {
      await firestoreService.createYearConfig(cfg);
    } catch (error) {
      console.error('Error adding year config:', error);
      return { ok: false, error: 'فشل إضافة السنة المالية. يرجى المحاولة مرة أخرى.' };
    }

    const nextConfigs = [...yearConfigs, cfg].sort((a, b) => a.year - b.year);
    const newSubs: MemberYearSubscription[] = members.map((m) =>
      createDefaultSubscription(m.id, cfg.year)
    );

    const nextSubs = [...subscriptions, ...newSubs];
    setYearConfigs(nextConfigs);
    setSubscriptions(nextSubs);
    syncMembersStatus(nextSubs, nextConfigs);
    notify(`تمت إضافة السنة المالية ${cfg.year} وإعداد رسومها بشكل مستقل.`);
    return { ok: true };
  };

  const handleUpdateYearConfig = (cfg: YearConfig) => {
    firestoreService.updateYearConfig(cfg)
      .then(async () => {
        // Update dues in Firestore to match new config
        await firestoreService.updateDuesForYearConfig(cfg.year, cfg);
        
        // Refresh dues from Firestore
        const updatedDues = await firestoreService.listDues({ year: cfg.year });
        setDues(prev => prev.filter(d => d.year !== cfg.year).concat(updatedDues));
        
        // Update local subscriptions to reflect new config (derives cell statuses)
        setSubscriptions(prevSubs => prevSubs.map((sub) =>
          sub.year === cfg.year ? deriveSubscriptionCellStatuses(sub, cfg) : sub
        ));
        // Mark successful manual save timestamp
        setLastManualYearConfigSave();
        notify(`تم تحديث رسوم السنة المالية ${cfg.year} وتحديث مستحقاتها.`, 'success');
      })
      .catch(error => {
        console.error('Error updating year config:', error);
        notify('فشل تحديث السنة المالية.', 'warning');
      });
  };

  const handleToggleMonthStatus = (memberId: string, year: number, monthIndex: number) => {
    const cfg = yearConfigs.find((y) => y.year === year);
    if (!cfg) return;
    const order: MonthCellStatus[] = ['paid', 'partial', 'overdue', 'upcoming'];
    const hasExisting = subscriptions.some((s) => s.memberId === memberId && s.year === year);
    const baseSubs = hasExisting
      ? subscriptions
      : [...subscriptions, createDefaultSubscription(memberId, year)];

    const nextSubs = baseSubs.map((sub) => {
      if (sub.memberId !== memberId || sub.year !== year) return sub;
      const nextMonths = [...sub.months];
      const nextAmounts = [...(sub.monthPaidAmounts ?? Array(12).fill(0))];
      const curr = nextMonths[monthIndex] ?? 'upcoming';
      const next = order[(order.indexOf(curr) + 1) % order.length];
      nextMonths[monthIndex] = next;
      nextAmounts[monthIndex] =
        next === 'paid'
          ? cfg.monthlyFee
          : next === 'partial'
            ? roundCurrency(cfg.monthlyFee / 2)
            : 0;
      return deriveSubscriptionCellStatuses(
        { ...sub, months: nextMonths, monthPaidAmounts: nextAmounts },
        cfg
      );
    });
    setSubscriptions(nextSubs);
    syncMembersStatus(nextSubs);
    notify('تم تحديث حالة اشتراك الشهر.');
  };

  const handleUpdateSubscriptionDetails = (
    memberId: string,
    year: number,
    foundingPaidAmount: number,
    monthPaidAmounts: number[]
  ) => {
    const cfg = yearConfigs.find((y) => y.year === year);
    if (!cfg) return;
    const hasExisting = subscriptions.some((s) => s.memberId === memberId && s.year === year);
    const baseSubs = hasExisting
      ? subscriptions
      : [...subscriptions, createDefaultSubscription(memberId, year)];

    const nextSubs = baseSubs.map((sub) => {
      if (sub.memberId !== memberId || sub.year !== year) return sub;
      return deriveSubscriptionCellStatuses(
        {
          ...sub,
          foundingPaidAmount,
          monthPaidAmounts,
        },
        cfg
      );
    });
    setSubscriptions(nextSubs);
    syncMembersStatus(nextSubs);
    notify(`تم تحديث تفاصيل اشتراك سنة ${year}.`);
  };

  const handleAddPayment = (
    record: Omit<PaymentRecord, 'id'>
  ): { ok: boolean; error?: string } => {
    const cfg = yearConfigs.find((y) => y.year === record.year);
    if (!cfg) return { ok: false, error: 'السنة المالية غير موجودة.' };

    const foundSub = subscriptions.find(
      (s) => s.memberId === record.memberId && s.year === record.year
    );
    const existingSub = foundSub ?? createDefaultSubscription(record.memberId, record.year);
    const baseSubs = foundSub ? subscriptions : [...subscriptions, existingSub];

    const currentTotals = computeMemberYearTotals(existingSub, cfg);
    if (toHalalas(record.amount) <= 0) {
      return { ok: false, error: 'يجب أن يكون المبلغ المدفوع أكبر من صفر.' };
    }
    if (toHalalas(record.amount) > toHalalas(currentTotals.remaining)) {
      return {
        ok: false,
        error: `المبلغ المدفوع (${formatCurrency(record.amount)}) يتجاوز المتبقي على العضو (${formatCurrency(currentTotals.remaining)}).`,
      };
    }

    const updatedSub = applyPaymentToSubscription(existingSub, cfg, record.amount, {
      allocatedToFounding: record.allocatedToFounding,
      allocatedMonthIndices: record.allocatedMonthIndices,
    });
    const afterTotals = computeMemberYearTotals(updatedSub, cfg);

    const newRec: PaymentRecord = {
      ...record,
      id: crypto.randomUUID(),
      dueAmount: currentTotals.remaining,
      remainingAmount: afterTotals.remaining,
      status: afterTotals.remaining > 0 ? 'مدفوع جزئياً' : 'مكتمل',
    };

    const nextPayments = [newRec, ...payments];
    const nextSubs = baseSubs.map((s) =>
      s.memberId === record.memberId && s.year === record.year ? updatedSub : s
    );

    const nextTotalRevenue = fromHalalas(
      nextPayments.reduce((acc, p) => acc + toHalalas(p.amount), 0)
    );

    firestoreService.createPayment(newRec).catch(error => {
      console.error('Error adding payment:', error);
      notify('فشل تسجيل السداد. يرجى المحاولة مرة أخرى.', 'warning');
    });
    setPayments(nextPayments);
    setSubscriptions(nextSubs);
    syncMembersStatus(nextSubs);
    setExpenses((prev) => recalculateExpensesRunningBalance(prev, nextTotalRevenue));

    // Notify payment recorded
    notifyPaymentRecorded(newRec, true);

    if (newRec.status === 'مدفوع جزئياً') {
      notify(
        `تم تسجيل دفعة جزئية بمبلغ ${formatCurrency(newRec.amount)} (المتبقي السنوي ${formatCurrency(newRec.remainingAmount)}).`,
        'warning'
      );
    } else {
      notify(`تم تسجيل سداد مكتمل بمبلغ ${formatCurrency(newRec.amount)} للعضو ${newRec.memberName}.`);
    }
    return { ok: true };
  };

  const handleUpdatePayment = (
    updated: PaymentRecord
  ): { ok: boolean; error?: string } => {
    const oldRec = payments.find((p) => p.id === updated.id);
    if (!oldRec) return { ok: false, error: 'عملية السداد غير موجودة.' };

    const oldCfg = yearConfigs.find((y) => y.year === oldRec.year);
    const newCfg = yearConfigs.find((y) => y.year === updated.year);
    if (!oldCfg || !newCfg) return { ok: false, error: 'السنة المالية غير صالحة.' };

    if (toHalalas(updated.amount) <= 0) {
      return { ok: false, error: 'يجب أن يكون المبلغ المدفوع أكبر من صفر.' };
    }

    let nextSubs = subscriptions.map((s) => {
      if (s.memberId === oldRec.memberId && s.year === oldRec.year) {
        return reversePaymentFromSubscription(s, oldCfg, oldRec.amount, {
          allocatedToFounding: oldRec.allocatedToFounding,
          allocatedMonthIndices: oldRec.allocatedMonthIndices,
        });
      }
      return s;
    });

    let targetSub = nextSubs.find(
      (s) => s.memberId === updated.memberId && s.year === updated.year
    );
    if (!targetSub) {
      targetSub = createDefaultSubscription(updated.memberId, updated.year);
      nextSubs = [...nextSubs, targetSub];
    }
    const beforeTargetTotals = computeMemberYearTotals(targetSub, newCfg);
    if (toHalalas(updated.amount) > toHalalas(beforeTargetTotals.remaining)) {
      return {
        ok: false,
        error: `المبلغ المعدّل (${formatCurrency(updated.amount)}) يتجاوز المتاح للسداد (${formatCurrency(beforeTargetTotals.remaining)}).`,
      };
    }

    const appliedSub = applyPaymentToSubscription(targetSub, newCfg, updated.amount, {
      allocatedToFounding: updated.allocatedToFounding,
      allocatedMonthIndices: updated.allocatedMonthIndices,
    });
    const afterTargetTotals = computeMemberYearTotals(appliedSub, newCfg);

    nextSubs = nextSubs.map((s) =>
      s.memberId === updated.memberId && s.year === updated.year ? appliedSub : s
    );

    const normalizedPayment: PaymentRecord = {
      ...updated,
      dueAmount: beforeTargetTotals.remaining,
      remainingAmount: afterTargetTotals.remaining,
      status: afterTargetTotals.remaining > 0 ? 'مدفوع جزئياً' : 'مكتمل',
    };

    const nextPayments = payments.map((p) => (p.id === updated.id ? normalizedPayment : p));
    const nextTotalRevenue = fromHalalas(
      nextPayments.reduce((acc, p) => acc + toHalalas(p.amount), 0)
    );

    firestoreService.updatePayment(normalizedPayment).catch(error => {
      console.error('Error updating payment:', error);
      notify('فشل تحديث السداد. يرجى المحاولة مرة أخرى.', 'warning');
    });
    setPayments(nextPayments);
    setSubscriptions(nextSubs);
    syncMembersStatus(nextSubs);
    setExpenses((prev) => recalculateExpensesRunningBalance(prev, nextTotalRevenue));
    
    // Notify payment updated
    notifyPaymentRecorded(normalizedPayment, false);
    
    notify(`تم تحديث عملية السداد للعضو "${updated.memberName}" وإعادة احتساب الأرصدة.`);
    return { ok: true };
  };

  const handleCreateQitta = async (qitta: Omit<Qitta, 'id'>) => {
    try {
      const created = await firestoreService.createQitta(qitta);
      setQittat((prev) => [created, ...prev]);
      notify(`تم إنشاء "${qitta.name}" بنجاح.`);
      // Notify qitta created
      notifyQittaCreated(created);
    } catch (error) {
      console.error('Error creating qitta:', error);
      notify('فشل إنشاء القطة. يرجى المحاولة مرة أخرى.', 'warning');
    }
  };

  const handleRecordParticipantPayment = async (
    qittaId: string,
    memberId: string,
    amountPaidNow: number
  ): Promise<{ ok: boolean; error?: string }> => {
    if (toHalalas(amountPaidNow) <= 0) return { ok: false, error: 'المبلغ يجب أن يكون أكبر من صفر' };
    try {
      await firestoreService.recordQittaPayment(qittaId, memberId, amountPaidNow);
      
      // Get updated qitta and participant for notification
      const updatedQitta = qittat.find(q => q.id === qittaId);
      const participant = updatedQitta?.participants.find(p => p.memberId === memberId);
      
      setQittat((prev) =>
        prev.map((q) => {
          if (q.id !== qittaId) return q;
          const nextParticipants = q.participants.map((p) => {
            if (p.memberId !== memberId) return p;
            const totalPaid = Math.min(p.shareAmount, addCurrency(p.paidAmount, amountPaidNow));
            const status: QittaParticipantStatus =
              toHalalas(totalPaid) >= toHalalas(p.shareAmount)
                ? 'سدد كامل المبلغ'
                : toHalalas(totalPaid) > 0
                  ? 'دفع جزئياً'
                  : 'لم يدفع';
            return { ...p, paidAmount: totalPaid, status };
          });
          const allPaid = nextParticipants.every(
            (p) => toHalalas(p.paidAmount) >= toHalalas(p.shareAmount)
          );
          return {
            ...q,
            participants: nextParticipants,
            status: allPaid ? ('مكتملة' as const) : ('قيد التحصيل' as const),
          };
        })
      );
      notify('تم تسجيل دفعة المشارك في القطة بنجاح.');
      
      // Notify qitta payment
      if (updatedQitta && participant) {
        notifyQittaPayment(updatedQitta, { ...participant, paidAmount: participant.paidAmount + amountPaidNow });
        
        // Check if qitta is now completed
        const nextParticipants = updatedQitta.participants.map(p => {
          if (p.memberId !== memberId) return p;
          const totalPaid = Math.min(p.shareAmount, addCurrency(p.paidAmount, amountPaidNow));
          return { ...p, paidAmount: totalPaid };
        });
        const allPaid = nextParticipants.every(p => toHalalas(p.paidAmount) >= toHalalas(p.shareAmount));
        if (allPaid) {
          notifyQittaCompleted({ ...updatedQitta, status: 'مكتملة' });
        }
      }
      
      return { ok: true };
    } catch (error) {
      console.error('Error recording qitta payment:', error);
      notify('فشل تسجيل الدفعة. يرجى المحاولة مرة أخرى.', 'warning');
      return { ok: false, error: 'فشل تسجيل الدفعة' };
    }
  };

  const handleAddMarriageAid = async (aid: Omit<MarriageAid, 'id'>) => {
    const cashTxData = aid.status === 'تم الصرف' ? {
      direction: 'expense' as const,
      category: 'marriage_aid' as const,
      amount: aid.amount,
      amountHalalas: Math.round(aid.amount * 100),
      date: aid.disbursementDate || aid.dueDate,
      year: Number((aid.disbursementDate || aid.dueDate).split('-')[0]),
      memberId: aid.memberId,
      memberName: aid.memberName,
      sourceType: 'marriage_aid' as const,
      description: `صرف معونة زواج: ${aid.memberName}`,
      recordedBy: user?.name ?? 'النظام',
      idempotencyKey: `marriage_aid_disbursed_${crypto.randomUUID()}`,
    } : undefined;

    try {
      const result = await firestoreService.createMarriageAidWithCashTransaction(aid, cashTxData);
      const newAid = result.marriageAid;
      setMarriageAids((prev) => [newAid, ...prev]);
      notify(`تم تسجيل معونة زواج للعضو "${aid.memberName}".`);
      // Notify marriage aid created
      notifyMarriageAidCreated(newAid);
      
      // If status is disbursed, also notify disbursed
      if (newAid.status === 'تم الصرف') {
        notifyMarriageAidDisbursed(newAid);
      }
    } catch (error) {
      console.error('Error creating marriage aid:', error);
      notify('فشل تسجيل معونة الزواج.', 'warning');
    }
  };

  const handleDisburseAid = async (aidId: string) => {
    const today = getTodayIsoDate();
    // Find the aid first before state update
    const aidToDisburse = marriageAids.find(a => a.id === aidId && a.status !== 'تم الصرف');
    if (!aidToDisburse) return;

    const cashTxData = {
      direction: 'expense' as const,
      category: 'marriage_aid' as const,
      amount: aidToDisburse.amount,
      amountHalalas: Math.round(aidToDisburse.amount * 100),
      date: today,
      year: Number(today.split('-')[0]),
      memberId: aidToDisburse.memberId,
      memberName: aidToDisburse.memberName,
      sourceType: 'marriage_aid' as const,
      description: `صرف معونة زواج: ${aidToDisburse.memberName}`,
      recordedBy: user?.name ?? 'النظام',
      idempotencyKey: `marriage_aid_disbursed_${aidToDisburse.id}`,
    };

    try {
      await firestoreService.disburseMarriageAidWithCashTransaction(aidId, today, cashTxData);
      const updatedAid = { ...aidToDisburse, status: 'تم الصرف' as MarriageAidStatus, disbursementDate: today };
      setMarriageAids((prev) =>
        prev.map((a) =>
          a.id === aidId && a.status !== 'تم الصرف' ? { ...a, status: 'تم الصرف' as MarriageAidStatus, disbursementDate: today, cashTransactionId: cashTxData.idempotencyKey.replace('marriage_aid_disbursed_', '') } : a
        )
      );
      notify('تم اعتماد صرف معونة الزواج وتحديث السجل.');
      // Notify marriage aid disbursed
      notifyMarriageAidDisbursed(updatedAid);
    } catch (error) {
      console.error('Error disbursing marriage aid:', error);
      notify('فشل اعتماد صرف معونة الزواج.', 'warning');
    }
  };

  const totalFundRevenue = fromHalalas(
    payments.reduce((acc, p) => acc + toHalalas(p.amount), 0)
  );

  const handleAddExpense = async (exp: Omit<Expense, 'id' | 'operationNumber' | 'balanceBefore' | 'balanceAfter' | 'recordedBy'>) => {
    const nextSeq =
      expenses.reduce((max, e) => {
        const parts = e.operationNumber.split('-');
        const num = Number(parts[parts.length - 1]);
        return Number.isFinite(num) ? Math.max(max, num) : max;
      }, 41) + 1;

    const newExp: Expense = {
      ...exp,
      id: crypto.randomUUID(),
      operationNumber: `EXP-${exp.year}-${String(nextSeq).padStart(4, '0')}`,
      balanceBefore: 0,
      balanceAfter: 0,
      recordedBy: user?.name ?? 'النظام',
    };

    const cashTxData = {
      direction: 'expense' as const,
      category: 'general_expense' as const,
      amount: newExp.amount,
      amountHalalas: Math.round(newExp.amount * 100),
      date: newExp.date,
      year: newExp.year,
      sourceType: 'general_expense' as const,
      description: `مصروف: ${newExp.title} - ${newExp.reason}`,
      recordedBy: user?.name ?? 'النظام',
      idempotencyKey: `expense_${newExp.id}`,
    };

    try {
      const result = await firestoreService.createExpenseWithCashTransaction(
        {
          year: newExp.year,
          title: newExp.title,
          reason: newExp.reason,
          category: newExp.category,
          amount: newExp.amount,
          date: newExp.date,
          notes: newExp.notes,
          recordedBy: newExp.recordedBy,
        },
        cashTxData
      );
      const savedExpense = result.expense;
      const nextExpenses = recalculateExpensesRunningBalance(
        [savedExpense, ...expenses],
        totalFundRevenue
      );
      setExpenses(nextExpenses);
      notify(`تم تسجيل المصروف "${exp.title}" وتحديث رصيد الصندوق.`);
      // Notify expense recorded
      notifyExpenseRecorded(savedExpense);
    } catch (error) {
      console.error('Error creating expense:', error);
      notify('فشل تسجيل المصروف.', 'warning');
    }
  };

  const handleUpdateExpense = async (updated: Expense) => {
    const oldExp = expenses.find(e => e.id === updated.id);
    const nextExpenses = recalculateExpensesRunningBalance(
      expenses.map((e) => (e.id === updated.id ? updated : e)),
      totalFundRevenue
    );
    setExpenses(nextExpenses);
    notify(`تم تحديث بيانات المصروف "${updated.title}" وإعادة احتساب الأرصدة.`);
    
    // Notify expense updated if amount changed
    if (oldExp && oldExp.amount !== updated.amount) {
      notifyExpenseRecorded(updated);
    }

    // Update cash transaction if amount changed
    if (oldExp && oldExp.amount !== updated.amount) {
      const idempotencyKey = `expense_${updated.id}`;
      const amountHalalas = Math.round(updated.amount * 100);
      try {
        await firestoreService.createCashTransactionAtomic({
          direction: 'expense',
          category: 'general_expense',
          amount: updated.amount,
          amountHalalas,
          date: updated.date,
          year: updated.year,
          sourceType: 'general_expense',
          sourceId: updated.id,
          description: `مصروف: ${updated.title} - ${updated.reason}`,
          recordedBy: user?.name ?? 'النظام',
          idempotencyKey,
        });
      } catch (error) {
        console.error('Error updating cash transaction for expense:', error);
        notify('تم تحديث المصروف لكن فشل تحديث الحركة النقدية.', 'warning');
      }
    }
  };

  // User Management - Direct Firebase Client SDK
  const handleAddUser = async (u: Omit<SystemUser, 'id' | 'createdAt'>): Promise<{ ok: boolean; error?: string }> => {
    try {
      // Validate password
      if (!u.password || u.password.length < 6) {
        return { ok: false, error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' };
      }

      // Check if username already exists
      const existing = await firestoreService.getUserByUsername(u.username);
      if (existing) {
        return { ok: false, error: 'اسم المستخدم مستخدم بالفعل' };
      }

      // Create user with password hashing via firestoreService
      await firestoreService.createUser({
        name: u.name,
        username: u.username.toLowerCase().trim(),
        role: u.role,
        groupId: u.groupId || undefined,
        groupName: u.groupName || '',
        permissions: u.permissions || [],
        status: u.status || 'نشط',
        password: u.password,
      });

      notify(`تم إنشاء حساب المستخدم "${u.name}" بنجاح.`, 'success');
      return { ok: true };
    } catch (error: any) {
      console.error('Error creating user:', error);
      let errorMsg = 'فشل إنشاء المستخدم. يرجى المحاولة مرة أخرى.';
      
      if (error.code === 'permission-denied') {
        errorMsg = 'لا يوجد صلاحية لإنشاء مستخدمين';
      } else if (error.message) {
        errorMsg = error.message;
      }
      
      notify(errorMsg, 'warning');
      return { ok: false, error: errorMsg };
    }
  };

  const handleUpdateUser = async (updated: SystemUser): Promise<{ ok: boolean; error?: string }> => {
    try {
      const userData = {
        name: updated.name,
        username: updated.username.toLowerCase().trim(),
        role: updated.role,
        group_id: updated.groupId || null,
        group_name: updated.groupName || '',
        permissions: updated.permissions || [],
        status: updated.status || 'نشط',
        updated_at: serverTimestamp(),
      };
      
      await setDoc(doc(db, 'system_users', updated.id), userData, { merge: true });
      
      notify(`تم تحديث حساب وصلاحيات "${updated.name}".`, 'success');
      return { ok: true };
    } catch (error: any) {
      console.error('Error updating user:', error);
      const errorMsg = error.message || 'فشل تحديث المستخدم. يرجى المحاولة مرة أخرى.';
      notify(errorMsg, 'warning');
      return { ok: false, error: errorMsg };
    }
  };

  const handleToggleUserStatus = async (userId: string): Promise<void> => {
    if (userId === user?.id) {
      notify('لا يمكنك تعطيل حسابك الشخصي أثناء تسجيل الدخول.', 'warning');
      return;
    }
    try {
      // Get current user data
      const userDoc = await getDoc(doc(db, 'system_users', userId));
      if (!userDoc.exists()) {
        notify('المستخدم غير موجود.', 'warning');
        return;
      }
      
      const currentStatus = userDoc.data().status;
      const newStatus = currentStatus === 'نشط' ? 'معطل' : 'نشط';
      
      await setDoc(doc(db, 'system_users', userId), { 
        status: newStatus, 
        updated_at: serverTimestamp() 
      }, { merge: true });
      
      notify(`تم ${newStatus === 'نشط' ? 'تفعيل' : 'تعطيل'} حساب المستخدم.`, 'success');
    } catch (error: any) {
      console.error('Error toggling user status:', error);
      notify(error.message || 'فشل تحديث حالة المستخدم.', 'warning');
    }
  };

  const handleImportOfficialMembers = async (importData?: Omit<Member, 'id' | 'serial'>[]): Promise<{ ok: boolean; error?: string }> => {
    try {
      const membersData = importData || (await import('./data/mockData')).INITIAL_MEMBERS.map(({ id, ...rest }) => rest);
      const result = await firestoreService.importOfficialMembers(membersData);
      if (result.imported > 0) {
        notify(`تم استيراد ${result.imported} عضواً رسمياً بنجاح.`);
        // Refresh members list
        firestoreService.listMembers().then(setMembers);
        
        // Auto-initialize passwords for new users after import
        try {
          const pwdResult = await firestoreService.initializeUserPasswords('password123');
          if (pwdResult.ok && pwdResult.updated > 0) {
            notify(`تم تهيئة كلمات المرور لـ ${pwdResult.updated} مستخدم(ين) جديد(ين).`, 'info');
          }
        } catch (pwdError) {
          console.warn('Auto password initialization failed:', pwdError);
        }
      }
      if (result.skipped > 0) {
        notify(`تم تخطي ${result.skipped} أعضاء مكررين (موجودين مسبقاً).`, 'info');
      }
      if (result.errors.length > 0) {
        notify(`أخطاء: ${result.errors.join('، ')}`, 'warning');
      }
      return { ok: true };
    } catch (error) {
      console.error('Error importing official members:', error);
      notify('فشل استيراد الأعضاء الرسميين.', 'warning');
      return { ok: false, error: 'فشل الاستيراد' };
    }
  };

  // Seed admin user (محسن - مدير الصندوق) if not exists
  const seedAdminIfNeeded = async (adminUsername: string, adminPassword: string, adminName: string = 'محسن'): Promise<{ ok: boolean; created?: boolean; error?: string }> => {
    try {
      // Check if admin already exists
      const existingAdmin = await firestoreService.getUserByUsername(adminUsername);
      if (existingAdmin) {
        return { ok: true, created: false };
      }

      // Create admin user with password hashing
      const result = await firestoreService.createUser({
        name: adminName,
        username: adminUsername,
        role: 'مدير الصندوق',
        groupId: undefined,
        groupName: '',
        permissions: [
          'dashboard', 'members', 'groups', 'subscriptions', 'payments', 'overdue',
          'qittat', 'marriage-aid', 'expenses', 'reports', 'users', 'settings',
          'audit-logs', 'cash-transactions'
        ],
        status: 'نشط',
        password: adminPassword,
      });

      notify(`تم إنشاء حساب مدير الصندوق "${adminName}" بنجاح.`, 'success');
      return { ok: true, created: true };
    } catch (error: any) {
      console.error('Error seeding admin:', error);
      return { ok: false, error: error.message || 'فشل إنشاء مدير الصندوق' };
    }
  };

  // ==================== FINANCIAL ENGINE HANDLERS ====================

  const handleCreateDuesForYear = async (year: number): Promise<{ ok: boolean; error?: string; created?: number }> => {
    const cfg = yearConfigs.find(y => y.year === year);
    if (!cfg) return { ok: false, error: 'إعدادات السنة المالية غير موجودة.' };

    const activeMembers = members.filter(m => m.memberStatus === 'نشط');
    if (activeMembers.length === 0) return { ok: false, error: 'لا يوجد أعضاء نشطون لإنشاء مستحقات لهم.' };

    notify(`جاري إنشاء مستحقات ${activeMembers.length} عضو للسنة ${year}...`, 'info');

    try {
      const result = await firestoreService.createDuesForYear(year, cfg, activeMembers);
      notify(`تم إنشاء ${result.created} مستحق بنجاح للسنة ${year}.`, 'success');
      // Refresh dues from Firestore
      const allDues = await firestoreService.listDues({ year });
      setDues(allDues);
      // Also create/update local subscriptions for these members/year
      const newSubs = activeMembers.map(m => createDefaultSubscription(m.id, year));
      setSubscriptions(prev => {
        const filtered = prev.filter(s => s.year !== year);
        return [...filtered, ...newSubs];
      });
      return { ok: true, created: result.created };
    } catch (error) {
      console.error('Error creating dues:', error);
      notify('فشل إنشاء المستحقات. يرجى المحاولة مرة أخرى.', 'warning');
      return { ok: false, error: 'فشل إنشاء المستحقات.' };
    }
  };

  const handleRecordPaymentAtomic = async (data: {
    memberId: string;
    memberName: string;
    nationalId: string;
    groupId: string;
    groupName: string;
    year: number;
    amount: number;
    paymentMethod: 'تحويل بنكي' | 'نقدي' | 'شيك';
    date: string;
    notes: string;
    allocatedToFounding?: number;
    allocatedMonthIndices?: number[];
    duesToPay: { dueId: string; amount: number }[];
  }): Promise<{ ok: boolean; error?: string }> => {
    const cfg = yearConfigs.find(y => y.year === data.year);
    if (!cfg) return { ok: false, error: 'إعدادات السنة المالية غير موجودة.' };

    // Validate total amount matches sum of dues to pay
    const totalDuesAmount = data.duesToPay.reduce((sum, d) => sum + d.amount, 0);
    if (Math.abs(totalDuesAmount - data.amount) > 0.01) {
      return { ok: false, error: 'مجموع المبالغ المخصصة لا يطابق مبلغ الدفعة.' };
    }

    // Validate each due has enough remaining
    for (const duePay of data.duesToPay) {
      const due = dues.find(d => d.id === duePay.dueId);
      if (!due) return { ok: false, error: `المستحق ${duePay.dueId} غير موجود.` };
      if (duePay.amount > due.amountRemaining + 0.01) {
        return { ok: false, error: `المبلغ المخصص للمستحق ${duePay.dueId} يتجاوز المتبقي (${formatCurrency(due.amountRemaining)}).` };
      }
    }

    // Prepare dues to update for transaction
    const duesToUpdate = data.duesToPay.map(dp => ({
      dueId: dp.dueId,
      paidAmount: dp.amount,
    }));

    const paymentRecord: Omit<PaymentRecord, 'id'> = {
      memberId: data.memberId,
      memberName: data.memberName,
      nationalId: data.nationalId,
      groupId: data.groupId,
      groupName: data.groupName,
      year: data.year,
      monthsLabel: data.duesToPay.map(dp => {
        const due = dues.find(d => d.id === dp.dueId);
        if (!due) return '';
        return due.type === 'founding' ? 'رسوم التأسيس' : `شهر ${(due.monthKey ?? 0) + 1}`;
      }).filter(Boolean).join(' + '),
      allocatedToFounding: data.allocatedToFounding,
      allocatedMonthIndices: data.allocatedMonthIndices,
      dueAmount: totalDuesAmount,
      amount: data.amount,
      remainingAmount: 0,
      paymentMethod: data.paymentMethod,
      date: data.date,
      status: 'مكتمل',
      notes: data.notes,
    };

    const cashTransaction = {
      direction: 'income' as const,
      category: 'subscription' as CashTransactionCategory,
      amount: data.amount,
      amountHalalas: Math.round(data.amount * 100),
      date: data.date,
      year: data.year,
      memberId: data.memberId,
      memberName: data.memberName,
      groupId: data.groupId,
      groupName: data.groupName,
      sourceType: 'subscription' as CashTransactionCategory,
      sourceId: '',
      notes: data.notes,
      idempotencyKey: `payment_${data.memberId}_${data.year}_${data.date}_${data.amount}_${data.duesToPay.map(d => d.dueId).sort().join('_')}`,
    };

    try {
      const result = await firestoreService.recordPaymentAtomic({
        payment: paymentRecord,
        duesToUpdate,
        cashTransaction,
      });

      // Update cash transaction with payment ID as sourceId
      // This is handled in the transaction

      // Refresh local state from Firestore
      const [updatedDues, updatedPayments] = await Promise.all([
        firestoreService.listDues({ year: data.year }),
        firestoreService.listPayments(),
      ]);
      setDues(updatedDues);
      setPayments(updatedPayments);

      notify(`تم تسجيل سداد بمبلغ ${formatCurrency(data.amount)} للعضو ${data.memberName}.`, 'success');
      return { ok: true };
    } catch (error: any) {
      console.error('Error recording payment:', error);
      const errorMsg = error?.message || 'فشل تسجيل السداد. يرجى المحاولة مرة أخرى.';
      notify(errorMsg, 'warning');
      return { ok: false, error: errorMsg };
    }
  };

  const handleRefreshDues = async (year?: number) => {
    try {
      const allDues = await firestoreService.listDues(year ? { year } : undefined);
      setDues(allDues);
      notify('تم تحديث المستحقات من قاعدة البيانات.', 'success');
    } catch (error) {
      console.error('Error refreshing dues:', error);
      notify('فشل تحديث المستحقات.', 'warning');
    }
  };

  const handleRefreshPayments = async () => {
    try {
      const allPayments = await firestoreService.listPayments();
      setPayments(allPayments);
    } catch (error) {
      console.error('Error refreshing payments:', error);
    }
  };

  const handleLoadAuditLogs = async () => {
    try {
      setIsLoading(true);
      const logs = await firestoreService.listAuditLogs({ limit: 1000 });
      setAuditLogs(logs);
    } catch (error) {
      console.error('Error loading audit logs:', error);
      notify('فشل تحميل سجل التدقيق', 'warning');
    } finally {
      setIsLoading(false);
    }
  };

  const handleRefreshAuditLogs = async () => {
    try {
      const logs = await firestoreService.listAuditLogs({ limit: 1000 });
      setAuditLogs(logs);
      notify('تم تحديث سجل التدقيق', 'success');
    } catch (error) {
      console.error('Error refreshing audit logs:', error);
      notify('فشل تحديث سجل التدقيق', 'warning');
    }
  };

  return {
    handleAddMember,
    handleUpdateMember,
    handleToggleArchiveMember,
    handleCreateGroup,
    handleUpdateGroup,
    handleChangeGroupLeader,
    handleAssignMemberToGroup,
    handleRemoveMemberFromGroup,
    handleBatchMoveMembers,
    handleArchiveGroup,
    handleRestoreGroup,
    handleDeleteGroup,
    handleAddYearConfig,
    handleUpdateYearConfig,
    handleToggleMonthStatus,
    handleUpdateSubscriptionDetails,
    handleAddPayment,
    handleUpdatePayment,
    handleCreateDuesForYear,
    handleRecordPaymentAtomic,
    handleRefreshDues,
    handleRefreshPayments,
    handleCreateQitta,
    handleRecordParticipantPayment,
    handleAddMarriageAid,
    handleDisburseAid,
    handleAddExpense,
    handleUpdateExpense,
    handleAddUser,
    handleUpdateUser,
    handleToggleUserStatus,
    handleImportOfficialMembers,
    handleLoadAuditLogs,
    handleRefreshAuditLogs,
    isAuditLoading,
  };
}