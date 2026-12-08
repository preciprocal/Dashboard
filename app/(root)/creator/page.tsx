'use client';
// app/(root)/creator/page.tsx
// The creator affiliate dashboard: link, code, clicks, sign-ups and earnings.
// Only approved creators see anything (app/api/creator returns 404 for
// everyone else). The body lives in components/creator.
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useSupabaseUser } from '@/lib/hooks/useSupabaseUser';
import CreatorView from '@/components/creator/CreatorView';

export default function CreatorPage() {
  const [user, loading] = useSupabaseUser();
  const router = useRouter();

  useEffect(() => { if (!loading && !user) router.push('/sign-in'); }, [user, loading, router]);

  if (loading || !user) return null;
  return <CreatorView />;
}
