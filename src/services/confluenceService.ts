import api, { route } from '@forge/api';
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
  versionNumber?: number;
}

interface RawConfluencePage {
  id: string;
  title: string;
  spaceId?: string;
  status?: string;
  authorId?: string;
  version?: { number?: number };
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
  if (!webui) return undefined;
  const base = page._links?.base ?? baseUrl;
  if (base) {
    const cleanBase = base.replace(/\/$/, '');
    const cleanWebui = webui.startsWith('/') ? webui : `/${webui}`;
    return `${cleanBase}${cleanWebui}`;
  }
  return webui.startsWith('/wiki') ? webui : `/wiki${webui}`;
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
      route`/wiki/api/v2/pages/${cleanId}?body-format=storage`,
      { headers: { Accept: 'application/json' } }
    );

    if (!res.ok) {
      const text = await res.text();
      console.error(`[confluenceService] Failed to fetch page ${cleanId} (${res.status}): ${text}`);
      return undefined;
    }

    const raw = (await res.json()) as RawConfluencePage;
    return {
      id: raw.id,
      title: raw.title,
      spaceId: raw.spaceId,
      status: raw.status,
      authorId: raw.authorId,
      versionNumber: raw.version?.number,
      storageHtml: raw.body?.storage?.value ?? '',
      webUrl: buildWebUrl(raw),
    };
  } catch (error) {
    console.error(`[confluenceService] Error fetching page ${cleanId}:`, error);
    return undefined;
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
      const body = await res.text();
      console.error(`[confluenceService] Failed to list pages (${res.status}): ${body}`);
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
