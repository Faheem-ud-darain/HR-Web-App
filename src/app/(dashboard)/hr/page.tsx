'use client';

import React, { useState, useEffect } from 'react';
import { StatCard } from '@/components/ui/StatCard';
import { SectionCard } from '@/components/ui/SectionCard';
import { EmptyState } from '@/components/ui/EmptyState';
import { StaffDashboardHeader } from '@/components/dashboard/StaffDashboardHeader';
import { Badge } from '@/components/ui/Badge';
import { OrgCalendar, TaskModal, MaintenanceNoticeManager, ScheduleMeetModal } from '@/components/ui/lazy';
import { UsersIcon as Users, ClockIcon as Clock } from '@/components/ui/icons';
import { useRouter } from 'next/navigation';
import { Profile, useProfiles, useLeaves, useTasks, useTimesheets, displayName } from '@/lib/hrData';
import { ActiveEmployeesCard } from '@/components/ui/ActiveEmployeesCard';
import { AvgHoursWorkedCard } from '@/components/ui/AvgHoursWorkedCard';
import { ButtonLink } from '@/components/ui/Button';
import { ListSkeleton } from '@/components/ui/Skeleton';
import { DashboardGrid } from '@/components/dashboard/DashboardGrid';
import { OpenTicketsStat, TasksDueCard } from '@/components/dashboard/widgets';
import { AnnouncementsSection } from '@/components/ui/AnnouncementsSection';
import { useAttendanceSweep } from '@/hooks/useAttendanceSweep';

export default function HRDashboard() {
  const router = useRouter();

  // Data
  const { data: employees = [], isLoading: isEmployeesLoading, isLoadingError: employeesFailed } = useProfiles();
  const { data: leaves = [], isLoading: isLeavesLoading, isLoadingError: leavesFailed } = useLeaves();
  const { data: tasks = [], refetch: refetchTasks } = useTasks();
  const { data: timesheets = [], isLoading: isTimesheetsLoading } = useTimesheets({ days: 10 });


  // LeaveApplication only snapshots a fullName, not a live Profile reference.
  const nameFor = (employeeName: string): string => {
    const emp = employees.find((e: Profile) => e.fullName === employeeName);
    return emp ? displayName(emp, 'hr') : employeeName;
  };
  const [, setSearchQuery] = useState('');

  // Modals
  const [isTaskOpen, setIsTaskOpen] = useState(false);
  const [isScheduleMeetOpen, setIsScheduleMeetOpen] = useState(false);
  const [isAnnounceOpen, setIsAnnounceOpen] = useState(false);


  // Team Lead assignment form
  // Onboard form
  useEffect(() => {

    const handleSearch = (e: Event) => setSearchQuery((e as CustomEvent).detail || '');
    window.addEventListener('globalSearch', handleSearch);
    return () => window.removeEventListener('globalSearch', handleSearch);
  }, []);

  // The no-call-no-show / inactivity absence sweep (closes stuck shifts, then records new absences, which feed payroll deductions).
  useAttendanceSweep({ employees, timesheets, leaves, loading: isEmployeesLoading || isTimesheetsLoading || isLeavesLoading });
  // Stats
  const pendingLeaves = leaves.filter(l => l.status === 'pending').length;

  return (
    <div className="space-y-6 md:space-y-8">
      <StaffDashboardHeader title="HR Dashboard" subtitle="Overview, scheduling calendar, and team operations." onMeet={() => setIsScheduleMeetOpen(true)} onAnnounce={() => setIsAnnounceOpen(true)} onTask={() => setIsTaskOpen(true)} />

      <DashboardGrid cards={[
        { id: 'employees', title: 'Total Employees', sizes: ['s', 'm'], size: 's', content: <StatCard label="Total Employees" value={isEmployeesLoading || employeesFailed ? '—' : employees.length} size="xl" chip={{ icon: Users, tone: 'indigo' }} onClick={() => router.push('/hr/teams')} /> },
        { id: 'pending-leaves-count', title: 'Pending Leaves', sizes: ['s', 'm'], size: 's', tone: 'orange', content: <StatCard label="Pending Leaves" value={isLeavesLoading || leavesFailed ? '—' : pendingLeaves} size="xl" chip={{ icon: Clock, tone: 'amber' }} onClick={() => router.push('/hr/leaves')} /> },
        { id: 'avg-hours', title: 'Average Hours Worked', sizes: ['s', 'm'], size: 's', content: <AvgHoursWorkedCard employees={employees} timesheets={timesheets} viewerRole="hr" /> },
        { id: 'active-now', title: 'Active Employees', sizes: ['s', 'm'], size: 's', tone: 'ink', content: <ActiveEmployeesCard employees={employees} timesheets={timesheets} viewerRole="hr" /> },
        { id: 'leave-requests', title: 'Pending Leave Requests', sizes: ['l', 'xl'], size: 'l', content: (
          <SectionCard title="Pending Leave Requests" subtitle="Requests awaiting your decision." count={pendingLeaves} action={<ButtonLink href="/hr/leaves" variant="ghost" size="sm">Full Kanban board →</ButtonLink>}>
            <div className="divide-y divide-slate-100">
              {isLeavesLoading && <div className="p-4"><ListSkeleton rows={3} /></div>}
              {!isLeavesLoading && leaves.filter(l => l.status === 'pending').slice(0, 5).map(l => (
                <div key={l.id} className="px-4 md:px-6 py-3.5 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-semibold text-slate-900 text-sm">{nameFor(l.employeeName)}</div>
                    <div className="text-xs text-slate-500 mt-0.5">{l.type} · {l.duration}</div>
                  </div>
                  <Badge variant="warning">Pending</Badge>
                </div>
              ))}
              {leavesFailed && <EmptyState py={6} size="xs">Could not load leave requests.</EmptyState>}
              {!isLeavesLoading && !leavesFailed && pendingLeaves === 0 && <EmptyState py={6} size="xs">No pending leave requests.</EmptyState>}
            </div>
          </SectionCard>
        ) },
        { id: 'announcements', title: 'Recent Announcements', sizes: ['l', 'xl'], size: 'l', keepMounted: true, content: <AnnouncementsSection role="hr" isCreateOpen={isAnnounceOpen} onCreateClose={() => setIsAnnounceOpen(false)} /> },
        { id: 'calendar', title: 'Organisation Calendar', sizes: ['xl', 'xxl'], size: 'xxl', content: (
          <SectionCard title="Organisation Calendar" subtitle="Leaves, task deadlines, and schedule conflicts — all teams in one view.">
            <div className="p-3 md:p-6"><OrgCalendar leaves={leaves} tasks={tasks} employees={employees} /></div>
          </SectionCard>
        ) },
        { id: 'tasks-due', title: 'Tasks Due', sizes: ['l', 'xl'], size: 'l', content: <TasksDueCard tasks={tasks} root="/hr" /> },
        { id: 'open-tickets', title: 'Open Tickets', sizes: ['s', 'm'], size: 's', content: <OpenTicketsStat root="/hr" /> },
        { id: 'maintenance', title: 'System Maintenance Notices', sizes: ['l', 'xl'], size: 'l', content: <MaintenanceNoticeManager createdBy="HR Manager" /> },
      ]} />

      {/* --- MODALS --- */}


      {/* Task Assignment Modal */}
      <TaskModal
        isOpen={isTaskOpen}
        onClose={() => setIsTaskOpen(false)}
        employees={employees.filter((e: Profile) => e.role === 'employee' || e.isTeamLead)}
        createdBy="hr"
        onTaskAdded={() => refetchTasks()}
      />

      {/* Schedule Google Meet Modal */}
      <ScheduleMeetModal
        isOpen={isScheduleMeetOpen}
        onClose={() => setIsScheduleMeetOpen(false)}
      />

    </div>
  );
}
