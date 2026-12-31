'use client';

import { useRouter } from 'next/navigation';
import { StatCard } from '@/components/ui/StatCard';
import { SectionCard } from '@/components/ui/SectionCard';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { QuestionIcon } from '@/components/ui/icons';
import { useTickets, type Task } from '@/lib/hrData';

const SHOWN = 50;

export function OpenTicketsStat({ root }: { root: '/hr' | '/admin' }) {
  const router = useRouter();
  const { data, isError } = useTickets(SHOWN, 'open', { strict: true });
  const count = data?.length ?? 0;
  return <StatCard label="Open Tickets" value={!data || isError ? '—' : count >= SHOWN ? `${SHOWN}+` : count} size="xl" chip={{ icon: QuestionIcon, tone: 'orange' }} onClick={() => router.push(`${root}/tickets`)} />;
}

/** Unfinished tasks, the soonest deadline first. */
export function TasksDueCard({ tasks, root }: { tasks: Task[]; root: '/hr' | '/admin' }) {
  const open = tasks.filter(t => t.status !== 'done').sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));
  return (
    <SectionCard title="Tasks Due" count={open.length} action={<ButtonLink href={`${root}/tasks`} variant="ghost" size="sm">All tasks →</ButtonLink>}>
      <ul className="divide-y divide-slate-100">
        {open.slice(0, 8).map(t => (
          <li key={t.id} className="px-4 md:px-6 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-slate-900">{t.title}</p>
              <p className="truncate text-xs text-slate-500">{t.assignedTo}{t.dueDate ? ` · due ${t.dueDate}` : ''}</p>
            </div>
            <Badge variant={t.priority === 'high' ? 'danger' : t.priority === 'medium' ? 'warning' : 'default'}>{t.priority}</Badge>
          </li>
        ))}
      </ul>
      {open.length === 0 && <EmptyState py={6} size="xs">No unfinished tasks.</EmptyState>}
    </SectionCard>
  );
}
