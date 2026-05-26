import { CreatorMarketplaceAnalytics, MarketplacePublishPayload, MarketplaceTemplateDetail, Template } from '../types/workflow';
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
  const token = await ensureAuthToken();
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

export async function listMarketplaceTemplates(): Promise<Template[]> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await publicFetch(`${API_BASE}/v1/marketplace/templates`, {
    method: 'GET',
  });

  if (!resp.ok) {
    throw new Error(`Failed to load creator workflows: ${resp.status}`);
  }

  return resp.json();
}

export async function getMarketplaceTemplate(templateId: string): Promise<MarketplaceTemplateDetail> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await publicFetch(`${API_BASE}/v1/marketplace/templates/${encodeURIComponent(templateId)}`, {
    method: 'GET',
  });

  const text = await resp.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = { message: text }; }

  if (!resp.ok) {
    throw new Error(data?.detail || data?.message || `Failed to load creator workflow: ${resp.status}`);
  }

  return data as MarketplaceTemplateDetail;
}

export async function listMyMarketplaceTemplates(): Promise<Template[]> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await authFetch(`${API_BASE}/v1/marketplace/templates/mine`, {
    method: 'GET',
  });

  const text = await resp.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = { message: text }; }

  if (!resp.ok) {
    throw new Error(data?.detail || data?.message || `Failed to load your creator workflows: ${resp.status}`);
  }

  return Array.isArray(data) ? data as Template[] : [];
}

export async function recreateMarketplaceTemplate(templateId: string): Promise<any> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await authFetch(`${API_BASE}/v1/marketplace/templates/${encodeURIComponent(templateId)}/recreate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });

  const text = await resp.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = { message: text }; }

  if (!resp.ok) {
    throw new Error(data?.detail || data?.message || `Failed to recreate creator workflow: ${resp.status}`);
  }

  return data;
}

export async function publishMarketplaceTemplate(payload: MarketplacePublishPayload): Promise<Template> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await authFetch(`${API_BASE}/v1/marketplace/templates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const text = await resp.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = { message: text }; }

  if (!resp.ok) {
    throw new Error(data?.detail || data?.message || `Failed to publish workflow: ${resp.status}`);
  }

  return data as Template;
}

export async function getCreatorMarketplaceAnalytics(): Promise<CreatorMarketplaceAnalytics> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await authFetch(`${API_BASE}/v1/marketplace/creator/analytics`, {
    method: 'GET',
  });

  const text = await resp.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = { message: text }; }

  if (!resp.ok) {
    throw new Error(data?.detail || data?.message || `Failed to load creator earnings: ${resp.status}`);
  }

  return data as CreatorMarketplaceAnalytics;
}
