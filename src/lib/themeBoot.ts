// Not a client module on purpose: layout.tsx (a server component) reads this string.
export const THEME_KEY = 'dc-theme';

// Also marks the page when a saved sign-in exists (keys as in session.ts), so the public landing page can paint straight away for
// visitors and stay hidden for people about to be sent into the dashboard. Inside the native app the mark is always set: the saved
// sign-in may sit only in native storage until page.tsx has restored it, so the home page stays behind the loader until that check ends.
// Runs in <head> before the first paint, so a dark-mode user never sees a white flash. Keep it
// dependency-free and in step with resolveTheme() in theme.ts.
export const THEME_BOOT_SCRIPT = `(function(){try{var p=localStorage.getItem('${THEME_KEY}');if(p!=='light'&&p!=='dark')p='system';var d=p==='dark'||(p==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.setAttribute('data-theme',d?'dark':'light');}catch(e){}try{var c=window.Capacitor;if(c&&c.isNativePlatform&&c.isNativePlatform())document.documentElement.setAttribute('data-signed-in','1');}catch(e){}try{if((localStorage.getItem('user_email')&&localStorage.getItem('user_role'))||(sessionStorage.getItem('user_email')&&sessionStorage.getItem('user_role')))document.documentElement.setAttribute('data-signed-in','1');}catch(e){}})();`;
