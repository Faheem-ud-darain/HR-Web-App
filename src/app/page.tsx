'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Capacitor } from '@capacitor/core';
import { CareersView } from '@/components/ui/CareersView';
import { ButtonLink } from '@/components/ui/Button';
import { ArrowDownIcon as ArrowDown } from '@/components/ui/icons';
import { CAREERS_HERO, DEPARTMENTS } from '@/components/ui/careers/careerOptions';
import { LandingNav } from '@/components/landing/LandingNav';
import { LandingFooter } from '@/components/landing/LandingFooter';
import { PhotoStrip } from './_landing/PhotoStrip';
import { RoleTicker } from './_landing/RoleTicker';
import {
  getSessionEmail,
  getSessionRole,
  hydrateSessionFromNativeStorage,
  isValidRole,
  dashboardSectionForRole,
  clearSession,
} from '@/lib/session';
import { PageLoader } from '@/components/ui/Spinner';
import { useResolvedTheme } from '@/lib/theme';

// The hero video for each theme: the same ribbon on black, or on pale grey.
// The poster is what paints first (it is the page's largest element); the video loads after it. Phones get a 640px encode
// (~190KB) instead of the 1280px one (~2.4MB).
const HERO_MEDIA = {
  dark: { video: '/delcargo_hero.mp4', mobileVideo: '/delcargo_hero_mobile.mp4', poster: '/delcargo_hero_poster.webp' },
  light: { video: '/delcargo_hero_light.mp4', mobileVideo: '/delcargo_hero_light_mobile.mp4', poster: '/delcargo_hero_light_poster.webp' },
};

// Both posters are asked for from the document head right away. The poster is chosen by theme in JS, so without this the
// browser only finds it after the bundle has run, and the page's largest element is late.
const HeroPosterPreloads = () => (
  <>
    <link rel="preload" as="image" href={HERO_MEDIA.light.poster} fetchPriority="high" />
    <link rel="preload" as="image" href={HERO_MEDIA.dark.poster} fetchPriority="high" />
  </>
);


export default function Home() {
  const router = useRouter();
  const hero = HERO_MEDIA[useResolvedTheme()];
  // On a Capacitor cold start (app fully killed, not just backgrounded),
  // the WebView always reloads at "/" first — this page — regardless of
  // where the user was before closing the app. Previously this page never
  // looked at the session at all, so a logged-in user landed back on the
  // public Careers page and had to sign in again even though their session
  // token was still valid in storage; that's what read as "logged out on
  // restart." This check runs once at boot and, if a valid session is
  // found, redirects straight into the dashboard instead. `checked` gates
  // rendering the public page so there's no flash of it before the
  // redirect takes over.
  const [checked, setChecked] = useState(false);
  // The video starts only after the page has loaded and gone quiet, so its megabytes never compete with the poster, the
  // scripts or the styles. Skipped on Data Saver.
  const [videoReady, setVideoReady] = useState(false);
  const [smallScreen, setSmallScreen] = useState(false);
  useEffect(() => {
    // Someone with a saved sign-in is being sent to the dashboard: no video for them.
    if (!checked && document.documentElement.hasAttribute('data-signed-in')) return;
    if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    let timer: number | undefined;
    const start = () => {
      setSmallScreen(window.matchMedia('(max-width: 767px)').matches);
      setVideoReady(true);
    };
    const whenIdle = () => { timer = window.setTimeout(start, 400); };
    if (document.readyState === 'complete') whenIdle();
    else window.addEventListener('load', whenIdle, { once: true });
    return () => {
      window.removeEventListener('load', whenIdle);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [checked]);

  useEffect(() => {
    let cancelled = false;
    // In the app the saved sign-in may only be in native storage at first (the WebView's own copy can be empty), which the boot
    // script cannot see. Hold the page behind the loader until the restore has finished and the session has been looked at.
    if (Capacitor.isNativePlatform()) document.documentElement.setAttribute('data-signed-in', '1');
    (async () => {
      await hydrateSessionFromNativeStorage();
      if (cancelled) return;

      const savedRole = getSessionRole();
      const savedEmail = getSessionEmail();

      if (savedRole && savedEmail) {
        if (isValidRole(savedRole)) {
          router.replace(`/${dashboardSectionForRole(savedRole)}`);
          return; // stay on the loading state — navigation is taking over
        }
        // Unknown/corrupted role value — don't route somewhere that may
        // not exist. Clear it and fall through to the public page.
        clearSession();
      }
      if (!cancelled) {
        document.documentElement.removeAttribute('data-signed-in');
        setChecked(true);
      }
    })();
    return () => { cancelled = true; };
  }, [router]);

  return (
    <div className="landing-root landing-home min-h-screen bg-paper flex flex-col font-sans">
      <HeroPosterPreloads />
      {/* The page paints for visitors straight away. If a saved sign-in is found, the boot script hides it (see globals.css) and
          this loader shows until the redirect to the dashboard takes over. */}
      {!checked && (
        <div className="visible fixed inset-0 z-50 hidden bg-paper [html[data-signed-in]_&]:block">
          <PageLoader />
        </div>
      )}
      {/* The hero: centred words over a looping video, then the warehouse in five crops drifting past. The nav is a white pill. pt-safe
          keeps it clear of the status bar on notched phones (layout.tsx draws the WebView under it). */}
      <section className="relative isolate overflow-hidden text-ink pb-12 sm:pb-24">
        {/* The video is the hero's backdrop; people who ask for less motion get its first frame instead. */}
        <div aria-hidden="true" className="absolute inset-0 -z-20 bg-cover bg-center" style={{ backgroundImage: `url(${hero.poster})` }}>
          {videoReady && (
            <video
              key={smallScreen ? hero.mobileVideo : hero.video}
              src={smallScreen ? hero.mobileVideo : hero.video}
              poster={hero.poster}
              autoPlay
              muted
              loop
              playsInline
              preload="metadata"
              className="h-full w-full object-cover motion-reduce:hidden"
            />
          )}
        </div>
        <div aria-hidden="true" className="landing-blur -z-10"><i /><i /><i /></div>
        <div aria-hidden="true" className="absolute inset-0 -z-10 bg-gradient-to-b from-paper/40 via-paper/5 via-60% to-paper" />

        <LandingNav />

        <div className="mx-auto flex max-w-4xl flex-col items-center gap-6 px-4 sm:px-8 pt-10 sm:pt-16 pb-12 sm:pb-20 text-center">
          <h1 className="font-display font-black [font-size:clamp(2.5rem,5.6vw,4.75rem)] leading-[1] tracking-[-0.03em] text-balance break-words">
            Work with <span className="text-brand">DelCargo</span>
          </h1>
          <p className="max-w-xl text-sm sm:text-base leading-relaxed text-ink/70">{CAREERS_HERO.text}</p>
          <ButtonLink href="#open-positions" variant="ink" size="md" className="rounded-full bg-ink! text-paper! hover:bg-ink/85!">
            Open Positions <ArrowDown className="ml-2 h-4 w-4" aria-hidden="true" />
          </ButtonLink>
        </div>

        <PhotoStrip src="/delcargo_warehouse_hightech.webp" />
      </section>

      <RoleTicker items={['Open Positions', ...DEPARTMENTS]} href="#open-positions" />

      {/* Who We Are, Life at DelCargo and the open positions, on the dark page (the careers view; its own opening words are
          the hero above). */}
      <main className="flex-1 w-full min-w-0 bg-paper text-ink">
        <div className="py-16 sm:py-28 px-4 sm:px-8 max-w-6xl mx-auto">
          <CareersView role="public" hero={false} />
        </div>
      </main>

      <LandingFooter />
    </div>
  );
}
