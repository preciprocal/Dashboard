'use client';
// components/outreach/ViewBeacon.tsx
//
// Tells app/api/r/[token]/view that a person is looking at the resume page.
// Sent once, after the page has been visible for two seconds in a row: mail
// security scanners fetch links without running scripts, and a tab opened in
// the background is not someone reading. The server dedupes and filters bots.
import { useEffect } from 'react';

const VISIBLE_MS = 2000;

export default function ViewBeacon({ token }: { token: string }) {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let sent = false;

    const send = () => {
      if (sent) return;
      sent = true;
      fetch(`/api/r/${encodeURIComponent(token)}/view`, { method: 'POST', keepalive: true, credentials: 'same-origin' }).catch(() => {});
    };
    const arm = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (!sent && document.visibilityState === 'visible') timer = setTimeout(send, VISIBLE_MS);
    };

    arm();
    document.addEventListener('visibilitychange', arm);
    return () => { document.removeEventListener('visibilitychange', arm); if (timer) clearTimeout(timer); };
  }, [token]);

  return null;
}
