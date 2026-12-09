import Resolver from '@forge/resolver';
import {
  getConfluenceBylineDetails,
  resolveBylineDynamicProperties,
} from '../services/confluenceBylineService';
import { emptyTeamworkGraphContext } from '../services/teamworkGraphService';
import type {
  BylineDynamicProperties,
  ConfluenceBylineDetailsResponse,
} from '../types';

export interface BylineDynamicPayload {
  extension?: {
    content?: {
      id?: string | number;
      type?: string;
    };
  };
}

export interface BylineDynamicContext {
  cloudId?: string;
  installContext?: string;
  extension?: {
    content?: {
      id?: string | number;
      type?: string;
    };
  };
}

interface BylineResolverContext {
  cloudId?: string;
  installContext?: string;
  extension?: {
    content?: {
      id?: string | number;
      type?: string;
    };
  };
}

const FALLBACK_DYNAMIC_PROPERTIES: BylineDynamicProperties = {
  title: 'DecisionTrace',
  tooltip: 'View DecisionTrace policy status for this Confluence page',
};

function normalizeContentId(rawId?: string | number): string | undefined {
  if (typeof rawId === 'string') return rawId;
  if (typeof rawId === 'number' && Number.isSafeInteger(rawId)) return String(rawId);
  return undefined;
}

export const getDynamicProperties = async (
  payload?: BylineDynamicPayload,
  context?: BylineDynamicContext
): Promise<BylineDynamicProperties> => {
  try {
    const contentId = normalizeContentId(
      payload?.extension?.content?.id ?? context?.extension?.content?.id
    );
    const contentType =
      payload?.extension?.content?.type ?? context?.extension?.content?.type;
    return await resolveBylineDynamicProperties(contentId, contentType);
  } catch (error) {
    console.error('[confluenceBylineResolver] Failed to resolve dynamic byline properties:', error);
    return FALLBACK_DYNAMIC_PROPERTIES;
  }
};

const resolver = new Resolver();

resolver.define('getBylineDetails', async (req): Promise<ConfluenceBylineDetailsResponse> => {
  const ctx = (req.context ?? {}) as BylineResolverContext;
  const pageId = normalizeContentId(ctx.extension?.content?.id);
  const contentType = ctx.extension?.content?.type;

  try {
    return await getConfluenceBylineDetails({
      pageId,
      contentType,
      cloudId: ctx.cloudId,
      installContext: ctx.installContext,
    });
  } catch (error) {
    console.error('[confluenceBylineResolver] Failed to load byline details:', error);
    return {
      ok: false,
      state: 'UNAVAILABLE',
      ...(pageId ? { pageId } : {}),
      evaluatedJiraIssueCount: 0,
      conflictingIssueCount: 0,
      pendingExceptionCount: 0,
      approvedExceptionCount: 0,
      staleIssueCount: 0,
      impactedIssues: [],
      graphContext: emptyTeamworkGraphContext('DecisionTrace could not load policy details right now.'),
      error: 'DecisionTrace could not load policy status right now. Retry in a moment.',
    };
  }
});

export const handler = resolver.getDefinitions();
