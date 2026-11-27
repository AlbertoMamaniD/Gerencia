import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { reconcileReadings } from './reading.ts';

export interface SavedReading {
  model: string;
  reading: ReturnType<typeof reconcileReadings>;
  analysis_version?: number;
}

export interface CacheEntry {
  payload: SavedReading | null;
  confirmed_kwh: number | string | null;
}

const CACHE_TABLE = 'ocr_reading_cache';
const RESULT_COLUMNS = 'payload, confirmed_kwh';

export async function hashImage(image: string): Promise<string> {
  const decoded = atob(image);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function createReadingCache(db: SupabaseClient, ownerId: string) {
  return {
    async claim(imageHash: string, leaseId: string): Promise<CacheEntry | { claimed: true } | null> {
      const { data, error } = await db.rpc('claim_ocr_reading', {
        p_owner_id: ownerId, p_image_hash: imageHash, p_lease_id: leaseId,
      });
      if (error) throw error;
      return data;
    },

    async read(imageHash: string): Promise<CacheEntry | null> {
      const { data, error } = await db.from(CACHE_TABLE).select(RESULT_COLUMNS)
        .eq('owner_id', ownerId).eq('image_hash', imageHash).maybeSingle();
      if (error) throw error;
      return data;
    },

    async retryIncomplete(imageHash: string, leaseId: string): Promise<boolean> {
      const { data, error } = await db.from(CACHE_TABLE)
        .update({ payload: null, lease_id: leaseId, lease_until: new Date(Date.now() + 45_000).toISOString() })
        .eq('owner_id', ownerId).eq('image_hash', imageHash).not('payload', 'is', null)
        .is('confirmed_kwh', null).is('payload->>analysis_version', null).is('payload->reading->>kwh', null)
        .select('lease_id').maybeSingle();
      if (error) throw error;
      return data?.lease_id === leaseId;
    },

    async complete(imageHash: string, leaseId: string, payload: SavedReading): Promise<CacheEntry | null> {
      const { data, error } = await db.from(CACHE_TABLE).update({ payload, lease_id: null, lease_until: null })
        .eq('owner_id', ownerId).eq('image_hash', imageHash).eq('lease_id', leaseId)
        .select(RESULT_COLUMNS).maybeSingle();
      if (error) throw error;
      return data;
    },

    async release(imageHash: string, leaseId: string) {
      const { error } = await db.from(CACHE_TABLE).delete()
        .eq('owner_id', ownerId).eq('image_hash', imageHash).eq('lease_id', leaseId);
      if (error) throw error;
    },

    async confirm(imageHash: string, kwh: number): Promise<boolean> {
      const { data, error } = await db.rpc('confirm_ocr_reading', {
        p_owner_id: ownerId, p_image_hash: imageHash, p_kwh: kwh,
      });
      if (error) throw error;
      return data === true;
    },
  };
}
