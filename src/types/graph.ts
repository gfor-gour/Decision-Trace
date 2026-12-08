export type GraphObjectType =
  | 'JiraWorkItem'
  | 'ConfluencePage'
  | 'AtlassianUser'
  | 'AtlassianTeam';

export interface GraphNodeRef {
  ari: string;
  type: GraphObjectType;
  id?: string;
  title?: string;
  url?: string;
  detail?: string;
}

export type GraphDataSource = 'TEAMWORK_GRAPH' | 'HYBRID' | 'REST_FALLBACK';

export interface TeamworkGraphSummary {
  available: boolean;
  source: GraphDataSource;
  echoOk: boolean;
  relatedPages: GraphNodeRef[];
  relatedIssues: GraphNodeRef[];
  teams: GraphNodeRef[];
  pageOwners: GraphNodeRef[];
  pageContributors?: GraphNodeRef[];
  escalationPathCount?: number;
  queriedAt: string;
  diagnosticNote?: string;
}
