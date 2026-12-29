'use client';

import { useRouter } from 'next/navigation';
import type { DashboardCard } from '@/components/dashboard/DashboardGrid';
import type { CardSize } from '@/lib/core/dashboardLayout';
import { StatCard } from '@/components/ui/StatCard';
import { Badge } from '@/components/ui/Badge';
import { CheckCircleIcon as CheckCircle2, ClockIcon as Clock, WalletIcon as Wallet, WarningIcon as AlertTriangle } from '@/components/ui/icons';
import { netPay } from '@/lib/core/payrollView';
import { formatMoney, getAccruedPTOForDisplay, getPTOAccrualDate, getRemainingPTO, type LeaveApplication, type PayrollSelf, type Profile } from '@/lib/hrData';

// The four numbers an employee checks most: leave left, leave earned so far, tasks that need attention, and this month's
// pay. Each is a card of its own, so each person can keep, size and order them.
export function useEmployeeStatCards({ profile, leaves, tasksNeedingAttention, payroll }: { profile: Profile | null; leaves: LeaveApplication[] | undefined; tasksNeedingAttention: number; payroll: PayrollSelf | null | undefined }): DashboardCard[] {
  const router = useRouter();
  const record = payroll?.payrollRecord;
  const net = record ? netPay(record) : 0;
  const accrual = profile ? getPTOAccrualDate(profile) : null;
  const small = { sizes: ['s', 'm'] as CardSize[], size: 's' as const };
  const cards: DashboardCard[] = [
    { id: 'leave-balance', title: 'Leave Balance', ...small, tone: 'orange', content: (
      <StatCard label="Leave Balance" size="md" chip={{ icon: Clock, tone: 'orange' }} onClick={() => router.push('/employee/leaves')}
        value={leaves === undefined || !profile
          ? <span className="text-slate-400">—</span> // not loaded (yet, or the request failed): never the full allowance, which reads as "no leave taken"
          : <>{accrual ? getRemainingPTO(leaves, profile.fullName, accrual) : 0} <span className="text-sm font-medium">days</span></>} />
    ) },
    { id: 'accrued-pto', title: 'Accrued PTO', ...small, content: (
      <StatCard label="Accrued PTO" size="md" chip={{ icon: CheckCircle2, tone: 'emerald' }}
        value={<>{accrual ? getAccruedPTOForDisplay(accrual) : 0} <span className="text-sm font-medium">days</span></>} />
    ) },
    { id: 'tasks-attention', title: 'Tasks Needing Attention', ...small, content: (
      <StatCard label="Tasks Needing Attention" size="md" chip={{ icon: AlertTriangle, tone: 'amber' }} valueTone={tasksNeedingAttention > 0 ? 'danger' : 'default'}
        value={<>{tasksNeedingAttention} <span className="text-sm font-medium">{tasksNeedingAttention === 1 ? 'task' : 'tasks'}</span></>} />
    ) },
  ];
  if (record && payroll) cards.push({ id: 'net-pay', title: 'Net Payable This Month', sizes: ['s', 'm'], size: 'm', tone: 'ink', content: (
    <StatCard label="Net Payable This Month" size="md" chip={{ icon: Wallet, tone: 'emerald' }} valueTone="success" value={formatMoney(net, payroll.region)} onClick={() => router.push('/employee/salary')}
      labelExtra={<Badge variant={record.processed ? 'success' : 'warning'} size="sm">{record.processed ? 'Paid' : 'Pending'}</Badge>}
      sub={`${record.deductions > 0 ? `Includes ${formatMoney(record.deductions, payroll.region)} in deductions. ` : ''}${record.final ? '' : 'An estimate until HR processes the month.'}`.trim() || undefined} />
  ) });
  return cards;
}
