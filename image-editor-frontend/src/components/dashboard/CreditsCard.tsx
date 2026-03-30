'use client'

import React from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Loader2 } from 'lucide-react';

interface CreditsInfo {
  remaining: number;
  uploads: number;
  limit: number | null;
}

interface UserInfo {
  email?: string | null;
  plan?: string | null;
}

interface CreditsCardProps {
  credits: CreditsInfo | null;
  user: UserInfo | null;
  userLoading: boolean;
  authUser: any;
  buyLoading: boolean;
  onBuyCredits: () => void;
}

export function CreditsCard({
  credits,
  user,
  userLoading,
  authUser,
  buyLoading,
  onBuyCredits,
}: CreditsCardProps) {
  const normalizedPlan = (user?.plan || '').trim().toLowerCase();
  const planLabel = normalizedPlan === 'pro' || (!!user?.email && credits?.limit === null)
    ? 'pro'
    : (normalizedPlan || 'free');

  return (
    <Card>
      <CardHeader>
        <CardTitle>Credits</CardTitle>
        <CardDescription>Your available processing credits</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-end gap-2">
          <div className="text-3xl font-bold">{credits?.remaining ?? '—'}</div>
          <div className="text-gray-500">{planLabel}</div>
        </div>
        <div className="mt-2 text-sm text-gray-600 dark:text-gray-400">
          {userLoading
            ? 'Loading user…'
            : user?.email
              ? `Signed in as ${user.email}`
              : (authUser ? 'Signed in as Anonymous' : 'Not signed in')}
        </div>
        {credits && (
          <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            Uploads: {credits.uploads}{credits.limit ? ` / ${credits.limit}` : ''}
          </div>
        )}
        <div className="mt-4">
          <Button variant="outline" size="sm" onClick={onBuyCredits} disabled={buyLoading}>
            {buyLoading ? <Loader2 className="animate-spin mr-2" /> : null} Buy credits
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
