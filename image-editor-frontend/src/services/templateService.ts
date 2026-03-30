import { Template, Workflow } from '../types/workflow';
import { supabase } from '@/lib/supabaseClient';

// Helper for auth headers
async function ensureAuthToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    if (data?.session?.access_token) return data.session.access_token;
  } catch {}
  return null;
}

async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  let token = await ensureAuthToken();
  const headers = new Headers(init.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return fetch(input, { ...init, headers });
}

async function publicFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  return fetch(input, init);
}

export async function listTemplates(): Promise<Template[]> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await publicFetch(`${API_BASE}/v1/templates`, {
    method: 'GET',
  });
  
  if (!resp.ok) {
    throw new Error(`Failed to list templates: ${resp.status}`);
  }
  
  return resp.json();
}

export async function getTemplate(templateId: string): Promise<any> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await publicFetch(`${API_BASE}/v1/templates/${encodeURIComponent(templateId)}`, {
    method: 'GET',
  });
  
  if (!resp.ok) {
    throw new Error(`Failed to get template: ${resp.status}`);
  }
  
  return resp.json();
}

export async function updateTemplate(templateId: string, payload: any): Promise<void> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await authFetch(`${API_BASE}/v1/templates/${encodeURIComponent(templateId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Failed to update template: ${resp.status} ${text}`);
  }
}
