import React from 'react';
import type { ChangelogPreviewKind } from '@/lib/core/changelog';

// The small looping animation at the top of a What's New card, drawn with the app's own colours (so it follows dark mode and never
// goes stale like a screenshot). Keyframes live in globals.css.
const LOOP = '3.6s ease-in-out infinite';

function Stack() {
  const card = 'absolute inset-x-6 h-14 rounded-xl border border-slate-200 bg-card p-3 shadow-sm';
  return (
    <div className="relative h-24 w-full max-w-56">
      <div className={`${card} top-9 opacity-60`} style={{ animation: `cl-stack-next ${LOOP}` }} />
      <div className={`${card} top-6`} style={{ animation: `cl-stack-top ${LOOP}` }}>
        <div className="h-2 w-16 rounded bg-slate-300" /><div className="mt-2 h-2 w-24 rounded bg-slate-200" />
      </div>
    </div>
  );
}

function Dates() {
  return (
    <div className="w-full max-w-56 space-y-2">
      <div className="grid grid-cols-5 gap-1.5">
        {[0, 1, 2, 3, 4].map(i => <div key={i} className="h-9 rounded-lg border border-slate-200 bg-card" />)}
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        <div className="col-span-2 h-3 rounded-full bg-orange-500" style={{ animation: `cl-dates-move ${LOOP}` }} />
      </div>
    </div>
  );
}

function ReadMore() {
  return (
    <div className="relative h-24 w-full max-w-56 overflow-hidden rounded-xl border border-slate-200 bg-card p-3">
      <div className="h-2 w-24 rounded bg-slate-300" />
      <div className="mt-2 h-2 w-full rounded bg-slate-200" />
      <div className="mt-1.5 h-2 w-3/4 rounded bg-slate-200" />
      <div className="mt-2 h-2 w-14 rounded bg-orange-400" />
      <div className="absolute inset-x-0 bottom-0 h-16 rounded-t-xl border-t border-slate-200 bg-slate-50 p-3" style={{ animation: `cl-sheet-up ${LOOP}` }}>
        <div className="h-2 w-full rounded bg-slate-300" /><div className="mt-1.5 h-2 w-full rounded bg-slate-300" />
      </div>
    </div>
  );
}

// A sidebar and a few blocks that pop in one after another.
function Layout() {
  const block = (delay: number, cls: string) => <div className={`rounded-lg border border-slate-200 bg-card ${cls}`} style={{ animation: `cl-pop ${LOOP}`, animationDelay: `${delay}s` }} />;
  return (
    <div className="flex h-24 w-full max-w-56 gap-2">
      {block(0, 'w-7')}
      <div className="flex flex-1 flex-col gap-2">{block(0.2, 'h-5')}<div className="flex flex-1 gap-2">{block(0.4, 'flex-1')}{block(0.6, 'flex-1')}</div></div>
    </div>
  );
}

function Dashboard() {
  return (
    <div className="grid h-24 w-full max-w-56 grid-cols-2 gap-2">
      {[0, 0.25, 0.5, 0.75].map(d => <div key={d} className="rounded-xl border border-slate-200 bg-card p-2" style={{ animation: `cl-pop ${LOOP}`, animationDelay: `${d}s` }}><div className="h-1.5 w-8 rounded bg-slate-300" /><div className="mt-2 h-3 w-12 rounded bg-slate-200" /></div>)}
    </div>
  );
}

function Profile() {
  return (
    <div className="w-full max-w-56 space-y-2">
      <div className="flex items-center gap-2"><div className="h-9 w-9 rounded-full bg-slate-300" /><div className="space-y-1.5"><div className="h-2 w-20 rounded bg-slate-300" /><div className="h-2 w-14 rounded bg-slate-200" /></div></div>
      <div className="grid grid-cols-3 gap-1.5">{[0, 1, 2].map(i => <div key={i} className="h-6 rounded-lg border border-slate-200 bg-card" />)}</div>
      <div className="grid grid-cols-3 gap-1.5"><div className="h-1 rounded-full bg-orange-500" style={{ animation: `cl-tab ${LOOP}` }} /></div>
    </div>
  );
}

// A strip of photo cards drifting past, as on the landing page.
function Landing() {
  return (
    <div className="w-full max-w-56 overflow-hidden">
      <div className="mb-2 h-3 w-28 rounded bg-slate-300" />
      <div className="flex w-[200%] gap-2" style={{ animation: `cl-slide 6s linear infinite` }}>
        {Array.from({ length: 10 }, (_, i) => <div key={i} className={`h-14 flex-1 rounded-lg ${i % 2 ? 'bg-slate-300' : 'bg-orange-300'}`} />)}
      </div>
    </div>
  );
}

// A light card that a dark one wipes across, as when the theme switches. Both are always truly white and black (not the theme's
// colours, which would turn the light one grey in dark mode).
function Theme() {
  const lines = <><div className="h-2 w-20 rounded bg-current opacity-30" /><div className="mt-2 h-2 w-32 rounded bg-current opacity-20" /><div className="mt-2 h-5 w-12 rounded-md bg-orange-500" /></>;
  return (
    <div className="relative h-24 w-full max-w-56 overflow-hidden rounded-xl border border-slate-300">
      <div className="absolute inset-0 bg-[white] p-3 text-[black]">{lines}</div>
      <div className="absolute inset-0 bg-[black] p-3 text-[white]" style={{ animation: `cl-wipe ${LOOP}` }}>{lines}</div>
    </div>
  );
}

// A ball that rises and settles with an eased curve, with its shadow.
function Motion() {
  return (
    <div className="flex h-24 w-full max-w-56 flex-col items-center justify-end gap-1 pb-2">
      <div className="h-8 w-8 rounded-full bg-orange-500" style={{ animation: `cl-bounce 1.6s cubic-bezier(0.34, 1.56, 0.64, 1) infinite` }} />
      <div className="h-1.5 w-10 rounded-full bg-slate-300" />
    </div>
  );
}

// A phone outline with cards popping in one after another.
function Phone() {
  return (
    <div className="flex h-28 w-16 flex-col gap-1.5 rounded-xl border-2 border-slate-400 bg-card p-1.5">
      <div className="mx-auto h-1 w-5 rounded-full bg-slate-300" />
      {[0, 0.3, 0.6].map(d => <div key={d} className="flex-1 rounded-md bg-slate-200" style={{ animation: `cl-pop ${LOOP}`, animationDelay: `${d}s` }} />)}
      <div className="mx-auto h-1.5 w-8 rounded-full bg-orange-500" />
    </div>
  );
}

// Dashboard cards trading places, with the Cancel and Save buttons under them.
function Arrange() {
  return (
    <div className="w-full max-w-56 space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <div className="h-12 rounded-xl bg-orange-500 ring-2 ring-orange-300" style={{ animation: `cl-swap-right ${LOOP}` }} />
        <div className="h-12 rounded-xl bg-[black] ring-1 ring-slate-300" style={{ animation: `cl-swap-left ${LOOP}` }} />
        <div className="col-span-2 h-6 rounded-lg border border-slate-200 bg-card" />
      </div>
      <div className="mx-auto flex w-32 gap-1.5 rounded-full border border-slate-200 bg-card p-1">
        <div className="h-3 flex-1 rounded-full bg-slate-200" /><div className="h-3 flex-1 rounded-full bg-orange-500" style={{ animation: `cl-pop ${LOOP}` }} />
      </div>
    </div>
  );
}

// A phone whose menu slides in from the left over the dimmed page.
function Menu() {
  return (
    <div className="relative h-32 w-20 overflow-hidden rounded-xl border-2 border-slate-400 bg-card">
      <div className="space-y-1.5 p-2"><div className="h-2 w-2 rounded-full bg-slate-400" /><div className="h-8 rounded-md bg-slate-200" /><div className="h-8 rounded-md bg-slate-200" /></div>
      <div className="absolute inset-0 bg-slate-900/25" style={{ animation: `cl-fade ${LOOP}` }} />
      <div className="absolute inset-y-0 left-0 flex w-14 flex-col gap-1.5 bg-card p-1.5 shadow-lg" style={{ animation: `cl-drawer ${LOOP}` }}>
        <div className="h-3 rounded bg-orange-500" /><div className="h-3 rounded bg-slate-200" /><div className="h-3 rounded bg-slate-200" /><div className="mt-auto h-3 rounded-full bg-slate-300" />
      </div>
    </div>
  );
}

// Messages rising under a floating header and message box.
function Chat() {
  return (
    <div className="relative h-32 w-full max-w-56 overflow-hidden rounded-xl border border-slate-200 bg-card">
      <div className="space-y-2 px-3 pt-9" style={{ animation: `cl-rise ${LOOP}` }}>
        <div className="h-5 w-24 rounded-xl bg-slate-200" /><div className="ml-auto h-5 w-28 rounded-xl bg-orange-500" /><div className="h-5 w-32 rounded-xl bg-slate-200" /><div className="ml-auto h-5 w-20 rounded-xl bg-orange-500" />
      </div>
      <div className="absolute inset-x-2 top-2 flex justify-between">
        <div className="h-5 w-5 rounded-full border border-slate-300 bg-card shadow-sm" /><div className="h-5 w-24 rounded-full border border-slate-300 bg-card shadow-sm" /><div className="h-5 w-5 rounded-full border border-slate-300 bg-card shadow-sm" />
      </div>
      <div className="absolute inset-x-2 bottom-2 flex gap-1.5">
        <div className="h-5 w-5 rounded-full border border-slate-300 bg-card shadow-sm" /><div className="h-5 flex-1 rounded-full border border-slate-300 bg-card shadow-sm" /><div className="h-5 w-5 rounded-full bg-orange-500" />
      </div>
    </div>
  );
}

// A popup that Back closes, leaving the page where it was.
function Back() {
  return (
    <div className="relative h-28 w-full max-w-56 overflow-hidden rounded-xl border border-slate-200 bg-card p-3">
      <div className="flex h-6 w-6 items-center justify-center rounded-full bg-orange-500 text-sm font-black text-[white]" style={{ animation: `cl-press ${LOOP}` }}>&larr;</div>
      <div className="mt-2 h-2 w-3/4 rounded bg-slate-200" /><div className="mt-1.5 h-2 w-1/2 rounded bg-slate-200" />
      <div className="absolute inset-x-6 bottom-0 h-16 space-y-1.5 rounded-t-xl border border-slate-300 bg-slate-50 p-3 shadow-lg" style={{ animation: `cl-dismiss ${LOOP}` }}>
        <div className="h-2 w-full rounded bg-slate-300" /><div className="h-2 w-2/3 rounded bg-slate-300" />
      </div>
    </div>
  );
}

// Three documents; only the marked one is sent again, and it turns green.
function Resubmit() {
  const tick = <span className="ml-auto flex h-4 w-4 items-center justify-center rounded-full bg-green-600 text-[10px] font-black text-[white]">&#10003;</span>;
  const row = 'flex h-7 items-center gap-2 rounded-lg border border-slate-200 bg-card px-2';
  return (
    <div className="w-full max-w-56 space-y-1.5">
      <div className={row}><div className="h-2 w-20 rounded bg-slate-300" />{tick}</div>
      <div className={`relative ${row}`}>
        <div className="h-2 w-24 rounded bg-slate-300" />{tick}
        <div className="absolute -inset-px flex items-center gap-2 rounded-lg border-2 border-orange-500 bg-card px-2" style={{ animation: `cl-fix ${LOOP}` }}>
          <div className="h-2 w-24 rounded bg-orange-400" /><span className="ml-auto text-sm font-black text-orange-600">!</span>
        </div>
      </div>
      <div className={row}><div className="h-2 w-16 rounded bg-slate-300" />{tick}</div>
    </div>
  );
}

const PREVIEWS: Record<ChangelogPreviewKind, () => React.JSX.Element> = { stack: Stack, dates: Dates, readmore: ReadMore, layout: Layout, dashboard: Dashboard, profile: Profile, landing: Landing, theme: Theme, motion: Motion, phone: Phone, arrange: Arrange, menu: Menu, chat: Chat, back: Back, resubmit: Resubmit };

export function ChangelogPreview({ kind, badge = true }: { kind: ChangelogPreviewKind; badge?: boolean }) {
  const Preview = PREVIEWS[kind];
  return (
    <div className="relative flex h-40 items-center justify-center overflow-hidden bg-slate-100 px-4">
      {badge && <span className="whats-new-badge absolute left-3 top-3 rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase leading-tight tracking-wide">What&apos;s new !</span>}
      <div aria-hidden="true" className="cl-preview flex w-full justify-center"><Preview /></div>
    </div>
  );
}
