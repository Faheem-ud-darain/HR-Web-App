'use client';

import React from 'react';
import type { Team } from '@/lib/hrData';
import { Button } from '@/components/ui/Button';

interface ChannelSelectorProps {
  teams: Team[];
  activeTeamId: string | null;
  onSelect: (teamId: string) => void;
  // Admin's oversight view shows every team, with its member count.
  oversight: boolean;
}


// Which channel is open, on a tablet or desktop (a phone picks from its floating header, see ChatGlassHeader).
// Rendered only when there is more than one to pick from.
export function ChannelSelector({ teams, activeTeamId, onSelect, oversight }: ChannelSelectorProps) {
  return (
      <div className="hidden md:flex md:w-56 shrink-0 flex-col gap-2">
        {teams.map(t => (
          <Button
            key={t.id}
            variant={activeTeamId === t.id ? 'primary' : 'secondary'}
            onClick={() => onSelect(t.id)}
            aria-current={activeTeamId === t.id ? 'true' : undefined}
            className="shrink-0 justify-start text-left whitespace-nowrap md:whitespace-normal"
          >
            <span>
              {t.name}
              {oversight && <span className={`hidden md:block text-caption font-semibold mt-0.5 ${activeTeamId === t.id ? 'text-orange-100' : 'text-slate-500'}`}>{t.members.length} members</span>}
            </span>
          </Button>
        ))}
      </div>

  );
}
