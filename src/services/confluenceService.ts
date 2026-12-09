import api, { assumeTrustedRoute, route } from '@forge/api';
import { isValidConfluencePageId } from '../storage/decisionStore';

export interface ConfluencePageSummary {
  id: string;
  title: string;
  spaceId?: string;
  status?: string;
  webUrl?: string;
}

export interface ConfluencePageDetail extends ConfluencePageSummary {
  storageHtml: string;
  authorId?: string;
  ownerAccountId?: string;
  versionAuthorId?: string;
  versionNumber?: number;
}

interface RawConfluencePage {
  id: string;
  title: string;
  spaceId?: string;
  status?: string;
  authorId?: string;
  ownerId?: string;
  version?: {
    number?: number;
    authorId?: string;
  };
  body?: {
    storage?: {
      value?: string;
    };
  };
  _links?: {
    webui?: string;
    base?: string;
  };
}

interface RawConfluenceSpace {
  id: string;
  key: string;
  name: string;
}

function buildWebUrl(page: RawConfluencePage, baseUrl?: string): string | undefined {
  const webui = page._links?.webui;
  const base = page._links?.base ?? baseUrl;
  if (!base) return undefined;
  try {
    const origin = new URL(base);
    const path = webui ? `/${webui.replace(/^\/+/, '')}` : `/pages/viewpage.action?pageId=${page.id}`;
    const url = new URL(path.startsWith('/wiki/') ? path : `/wiki${path}`, origin);
    return url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export async function canViewConfluencePage(pageId: string): Promise<boolean> {
  if (!isValidConfluencePageId(pageId)) return false;
  let status: number;
  try {
    const response = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId.trim()}`, {
      headers: { Accept: 'application/json' },
    });
    if (response.ok) return true;
    status = response.status;
  } catch {
    console.error('[confluenceService] Page visibility check unavailable');
    throw new Error('Confluence policy visibility could not be verified.');
  }
  if (status === 403 || status === 404) return false;
  console.error(`[confluenceService] Page visibility check returned HTTP ${status}`);
  throw new Error('Confluence policy visibility could not be verified.');
}

export interface ConfluenceVisibilityResult {
  visibleIds: Set<string>;
  restricted: boolean;
  reason?: string;
}

class ConfluenceAuthorizationError extends Error {}

export async function listVisibleConfluencePageIdsDetailed(
  pageIds: string[]
): Promise<ConfluenceVisibilityResult> {
  const requested = [...new Set(pageIds.filter(isValidConfluencePageId).map((id) => id.trim()))];
  const visibleIds = new Set<string>();
  if (requested.length === 0) {
    return { visibleIds, restricted: false };
  }
  const batchSize = 25;

  try {
    for (let offset = 0; offset < requested.length; offset += batchSize) {
      const batchIds = requested.slice(offset, offset + batchSize);
      const batch = new Set(batchIds);
      let cursor: string | undefined;

      const cursors = new Set<string>();
      for (;;) {
        const cursorQuery = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
        const path = assumeTrustedRoute(
          `/wiki/api/v2/pages?limit=${batchSize}&id=${batchIds.join(',')}${cursorQuery}`
        );
        const response = await api.asUser().requestConfluence(path, {
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) {
          if (response.status === 401) {
            console.error(
              '[confluenceService] Confluence visibility check returned HTTP 401; Confluence re-authorization required.'
            );
            throw new ConfluenceAuthorizationError(
              'Confluence authorization failed (HTTP 401). Re-authorize Confluence access before relying on policy checks.'
            );
          }
          if (response.status === 403 || response.status === 404) {
            console.warn(
              `[confluenceService] Confluence visibility check returned HTTP ${response.status}; hiding Confluence-linked policies for this viewer.`
            );
            return {
              visibleIds: new Set<string>(),
              restricted: true,
              reason: `Confluence returned HTTP ${response.status}; Confluence-linked policies were excluded for this viewer.`,
            };
          }
          throw new Error(`Confluence returned HTTP ${response.status}`);
        }
        const data = (await response.json()) as { results?: RawConfluencePage[]; _links?: { next?: string } };
        if (!Array.isArray(data.results)) throw new Error('Confluence returned an invalid page list');
        for (const page of data.results) {
          const id = String(page.id);
          if (batch.has(id)) visibleIds.add(id);
        }

        const next = data._links?.next ?? /<([^>]+)>\s*;\s*rel="next"/i.exec(response.headers.get('Link') ?? '')?.[1];
        if (!next || batchIds.every((id) => visibleIds.has(id))) break;
        const nextCursor = new URL(next, 'https://localhost').searchParams.get('cursor');
        if (!nextCursor || cursors.has(nextCursor) || cursors.size >= batchSize) {
          throw new Error('Confluence returned incomplete pagination');
        }
        cursors.add(nextCursor);
        cursor = nextCursor;
      }
    }
    return { visibleIds, restricted: visibleIds.size < requested.length };
  } catch (error) {
    if (error instanceof ConfluenceAuthorizationError) {
      throw error;
    }
    console.error('[confluenceService] Bulk policy visibility check unavailable', error);
    throw new Error('Confluence policy visibility could not be verified.');
  }
}

export async function listVisibleConfluencePageIds(pageIds: string[]): Promise<Set<string>> {
  return (await listVisibleConfluencePageIdsDetailed(pageIds)).visibleIds;
}

export async function fetchConfluencePageById(
  pageId: string,
  authMode: 'user' | 'app' = 'user'
): Promise<ConfluencePageDetail | undefined> {
  if (!isValidConfluencePageId(pageId)) {
    console.error(`[confluenceService] Invalid numeric Confluence pageId rejected: "${pageId}"`);
    return undefined;
  }
  const cleanId = pageId.trim();

  try {
    const client = authMode === 'app' ? api.asApp() : api.asUser();
    const res = await client.requestConfluence(
      route`/wiki/api/v2/pages/${cleanId}?body-format=storage&include-version=true`,
      { headers: { Accept: 'application/json' } }
    );

    if (!res.ok) {
      console.error(`[confluenceService] Failed to fetch page ${cleanId} (${res.status})`);
      return undefined;
    }

    const raw = (await res.json()) as RawConfluencePage;
    const versionAuthorId = raw.version?.authorId;
    const authorId = raw.authorId ?? versionAuthorId;
    const ownerAccountId = raw.ownerId ?? authorId;
    return {
      id: raw.id,
      title: raw.title,
      spaceId: raw.spaceId,
      status: raw.status,
      authorId,
      ownerAccountId,
      versionAuthorId,
      versionNumber: raw.version?.number,
      storageHtml: raw.body?.storage?.value ?? '',
      webUrl: buildWebUrl(raw),
    };
  } catch {
    console.error(`[confluenceService] Error fetching page ${cleanId}`);
    return undefined;
  }
}

export interface ConfluencePageMetadata {
  id: string;
  title: string;
  versionNumber?: number;
  webUrl?: string;
}

export type ConfluencePageLookupResult<T> =
  | { status: 'OK'; page: T }
  | { status: 'RESTRICTED' }
  | { status: 'UNAVAILABLE' };

export async function fetchConfluencePageMetadata(
  pageId: string
): Promise<ConfluencePageLookupResult<ConfluencePageMetadata>> {
  if (!isValidConfluencePageId(pageId)) {
    return { status: 'RESTRICTED' };
  }
  const cleanId = pageId.trim();

  try {
    const res = await api.asUser().requestConfluence(
      route`/wiki/api/v2/pages/${cleanId}?include-version=true`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) {
      if (res.status === 403 || res.status === 404) {
        return { status: 'RESTRICTED' };
      }
      console.error(`[confluenceService] Failed to fetch page metadata ${cleanId} (${res.status})`);
      return { status: 'UNAVAILABLE' };
    }
    const raw = (await res.json()) as RawConfluencePage;
    if (!raw?.id) {
      return { status: 'UNAVAILABLE' };
    }
    return {
      status: 'OK',
      page: {
        id: String(raw.id),
        title: raw.title ?? '',
        versionNumber: raw.version?.number,
        webUrl: buildWebUrl(raw),
      },
    };
  } catch {
    console.error(`[confluenceService] Error fetching page metadata ${cleanId}`);
    return { status: 'UNAVAILABLE' };
  }
}

export async function fetchConfluencePageWithStatus(
  pageId: string
): Promise<ConfluencePageLookupResult<ConfluencePageDetail>> {
  if (!isValidConfluencePageId(pageId)) {
    return { status: 'RESTRICTED' };
  }
  const cleanId = pageId.trim();

  try {
    const res = await api.asUser().requestConfluence(
      route`/wiki/api/v2/pages/${cleanId}?body-format=storage&include-version=true`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) {
      if (res.status === 403 || res.status === 404) {
        return { status: 'RESTRICTED' };
      }
      console.error(`[confluenceService] Failed to fetch page ${cleanId} (${res.status})`);
      return { status: 'UNAVAILABLE' };
    }
    const raw = (await res.json()) as RawConfluencePage;
    if (!raw?.id) {
      return { status: 'UNAVAILABLE' };
    }
    const versionAuthorId = raw.version?.authorId;
    const authorId = raw.authorId ?? versionAuthorId;
    const ownerAccountId = raw.ownerId ?? authorId;
    return {
      status: 'OK',
      page: {
        id: String(raw.id),
        title: raw.title ?? '',
        spaceId: raw.spaceId,
        status: raw.status,
        authorId,
        ownerAccountId,
        versionAuthorId,
        versionNumber: raw.version?.number,
        storageHtml: raw.body?.storage?.value ?? '',
        webUrl: buildWebUrl(raw),
      },
    };
  } catch {
    console.error(`[confluenceService] Error fetching page ${cleanId}`);
    return { status: 'UNAVAILABLE' };
  }
}

export async function listRecentConfluencePages(
  limit = 20,
  spaceKey?: string
): Promise<ConfluencePageSummary[]> {
  const boundedLimit = Math.max(1, Math.min(50, Math.floor(limit)));

  try {
    let spaceId: string | undefined;
    const trimmedSpace = spaceKey?.trim();

    if (trimmedSpace && trimmedSpace.length > 0) {
      const spaceRes = await api
        .asUser()
        .requestConfluence(route`/wiki/api/v2/spaces?keys=${trimmedSpace}`, {
          headers: { Accept: 'application/json' },
        });
      if (!spaceRes.ok) {
        console.error(`[confluenceService] Space lookup failed (${spaceRes.status})`);
        return [];
      }
      const spaceData = (await spaceRes.json()) as { results?: RawConfluenceSpace[] };
      spaceId = spaceData.results?.[0]?.id;
      // Do not silently dump all spaces when user explicitly filtered by a nonexistent spaceKey
      if (!spaceId) {
        return [];
      }
    }

    const endpoint = spaceId
      ? route`/wiki/api/v2/spaces/${spaceId}/pages?limit=${boundedLimit}&sort=-modified-date`
      : route`/wiki/api/v2/pages?limit=${boundedLimit}&sort=-modified-date`;

    const res = await api.asUser().requestConfluence(endpoint, {
      headers: { Accept: 'application/json' },
    });

    if (!res.ok) {
      console.error(`[confluenceService] Failed to list pages (${res.status})`);
      return [];
    }

    const data = (await res.json()) as {
      results?: RawConfluencePage[];
      _links?: { base?: string };
    };

    const baseUrl = data._links?.base;
    return (data.results ?? []).map((p) => ({
      id: p.id,
      title: p.title,
      spaceId: p.spaceId,
      status: p.status,
      webUrl: buildWebUrl(p, baseUrl),
    }));
  } catch (error) {
    console.error('[confluenceService] Error listing Confluence pages:', error);
    return [];
  }
}
