'use client';

import { Button } from '@/components/ui/Button';
import React, { useEffect } from 'react';
import { WarningIcon as AlertTriangle } from '@/components/ui/icons';
import { isStaleBuildError, reloadOnceForStaleBuild } from '@/lib/staleBuildError';
import { reportCrash } from '@/lib/issueReports/capture';
import { isProblemReportShowing, openProblemReport, whenProblemReportClosed } from '@/lib/issueReports/open';

// What every error page shows: plain words, a retry, and a way home. Used by app/error.tsx and
// app/(dashboard)/error.tsx so a crash in one screen never leaves a blank page.
export function ErrorPanel({ error, onRetry, fullScreen = false }: { error: Error & { digest?: string }; onRetry: () => void; fullScreen?: boolean }) {
  useEffect(() => {
    console.error('[app error]', error);
    const sent = reportCrash(error, fullScreen ? 'app' : 'dashboard'); // HR sees what crashed, on whose device, without the person having to explain
    // Only load the page again once the report is sent or kept on the device (its own time limits end that wait), or it is lost.
    let left = false; // they opened another page meanwhile: leave it alone
    const recover = async (): Promise<void> => {
      await whenProblemReportClosed();
      if (left) return;
      const reloading = await reloadOnceForStaleBuild(error, () => left || isProblemReportShowing());
      // The popup opened while the server was being asked: try again when it closes.
      if (!reloading && !left && isProblemReportShowing()) await recover();
    };
    void sent.then(recover);
    return () => { left = true; };
  }, [error, fullScreen]);

  // After a new release, re-rendering cannot fetch the old script files again: reload the page instead.
  return (
    <div role="alert" className={`${fullScreen ? 'min-h-screen' : 'min-h-[60vh]'} flex items-center justify-center bg-slate-50 p-6`}>
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 text-center shadow-sm">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600">
          <AlertTriangle weight="duotone" className="h-6 w-6" aria-hidden="true" />
        </div>
        <h1 className="text-lg font-bold text-slate-900">Something went wrong</h1>
        <p className="mt-1 text-sm text-slate-600">
          This screen could not load. Your data is safe. Try again, and if it keeps happening tell HR or Admin what you were doing.
        </p>
        {error.digest && <p className="mt-2 text-caption text-slate-400">Reference: {error.digest}</p>}
        <div className="mt-5 flex flex-col sm:flex-row gap-2 justify-center">
          <Button type="button" size="lg" onClick={() => (isStaleBuildError(error) ? window.location.reload() : onRetry())}>Try again</Button>
          {/* A full page load on purpose: if the router itself is what broke, this still works. */}
          <Button type="button" variant="outline" size="lg" onClick={() => window.location.assign('/')}>Go to the start page</Button>
        </div>
        <p className="mt-4 text-caption text-slate-500">The details of this problem are sent to HR automatically when your connection allows. <button type="button" onClick={openProblemReport} className="font-semibold text-orange-700 underline">Add a note</button></p>
      </div>
    </div>
  );
}
