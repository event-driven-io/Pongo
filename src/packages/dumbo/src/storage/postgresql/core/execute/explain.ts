import {
  formatQueryPlan,
  SQL,
  type QueryResultRow,
  type SQLExplain,
  type SQLQueryPlan,
  type SQLQueryPlanNode,
} from '../../../../core';

export type PostgreSQLExplainOptions = {
  analyze?: boolean | undefined;
  buffers?: boolean | undefined;
  costs?: boolean | undefined;
  timing?: boolean | undefined;
  verbose?: boolean | undefined;
  summary?: boolean | undefined;
  settings?: boolean | undefined;
  wal?: boolean | undefined;
};

export type PostgreSQLRawQueryPlanNode = {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Index Cond'?: string;
  'Scan Direction'?: string;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  'Shared Dirtied Blocks'?: number;
  'Shared Written Blocks'?: number;
  Plans?: PostgreSQLRawQueryPlanNode[];
  [key: string]: unknown;
};

export type PostgreSQLRawExplainOutput = {
  Plan: PostgreSQLRawQueryPlanNode;
  'Planning Time'?: number;
  'Execution Time'?: number;
  [key: string]: unknown;
};

export type PostgreSQLQueryPlanBuffers = {
  sharedHit: number;
  sharedRead: number;
  sharedDirtied?: number | undefined;
  sharedWritten?: number | undefined;
  total: number;
};

export type PostgreSQLQueryPlan = SQLQueryPlan<'PostgreSQL'> & {
  planningTimeMS?: number | undefined;
  executionTimeMS?: number | undefined;
  buffers?: PostgreSQLQueryPlanBuffers | undefined;
  raw: PostgreSQLRawExplainOutput;
};

export type PostgreSQLExplain = SQLExplain<
  PostgreSQLQueryPlan,
  PostgreSQLExplainOptions
>;

export const isPostgreSQLQueryPlan = (
  plan: SQLQueryPlan,
): plan is PostgreSQLQueryPlan => plan.dialect === 'PostgreSQL';

const booleanExplainOption = (
  name: string,
  value: boolean | undefined,
): string | null =>
  value === undefined ? null : `${name} ${value ? 'TRUE' : 'FALSE'}`;

export const buildPostgreSQLExplainSQL = (
  sql: SQL,
  options?: PostgreSQLExplainOptions,
): SQL => {
  const flags = [
    booleanExplainOption('ANALYZE', options?.analyze ?? false),
    booleanExplainOption('BUFFERS', options?.buffers),
    booleanExplainOption('COSTS', options?.costs),
    booleanExplainOption('TIMING', options?.timing),
    booleanExplainOption('VERBOSE', options?.verbose),
    booleanExplainOption('SUMMARY', options?.summary),
    booleanExplainOption('SETTINGS', options?.settings),
    booleanExplainOption('WAL', options?.wal),
    'FORMAT JSON',
  ].filter((flag): flag is string => flag !== null);

  return SQL`EXPLAIN (${SQL.plain(flags.join(', '))}) ${sql}`;
};

const mapPostgreSQLNode = (
  raw: PostgreSQLRawQueryPlanNode,
): SQLQueryPlanNode => {
  const node: SQLQueryPlanNode = {
    operation: raw['Node Type'],
  };

  if (raw['Relation Name'] !== undefined) node.relation = raw['Relation Name'];
  if (raw['Index Name'] !== undefined) node.indexName = raw['Index Name'];
  if (raw['Scan Direction'] !== undefined)
    node.scanDirection = raw['Scan Direction'];
  if (raw.Plans !== undefined) node.plans = raw.Plans.map(mapPostgreSQLNode);

  return node;
};

const extractPostgreSQLBuffers = (
  plan: PostgreSQLRawQueryPlanNode,
): PostgreSQLQueryPlanBuffers | undefined => {
  const sharedHit = plan['Shared Hit Blocks'];
  const sharedRead = plan['Shared Read Blocks'];
  const sharedDirtied = plan['Shared Dirtied Blocks'];
  const sharedWritten = plan['Shared Written Blocks'];

  if (sharedHit === undefined && sharedRead === undefined) return undefined;

  const buffers: PostgreSQLQueryPlanBuffers = {
    sharedHit: sharedHit ?? 0,
    sharedRead: sharedRead ?? 0,
    total: (sharedHit ?? 0) + (sharedRead ?? 0),
  };

  if (sharedDirtied !== undefined) buffers.sharedDirtied = sharedDirtied;
  if (sharedWritten !== undefined) buffers.sharedWritten = sharedWritten;

  return buffers;
};

export const parsePostgreSQLQueryPlan = (
  rows: QueryResultRow[],
): PostgreSQLQueryPlan => {
  const queryPlan: unknown = rows[0]?.['QUERY PLAN'];
  const rawList: PostgreSQLRawExplainOutput[] =
    typeof queryPlan === 'string'
      ? (JSON.parse(queryPlan) as PostgreSQLRawExplainOutput[])
      : (queryPlan as PostgreSQLRawExplainOutput[]);
  const raw = rawList[0]!;
  const nodes = [mapPostgreSQLNode(raw.Plan)];
  const buffers = extractPostgreSQLBuffers(raw.Plan);

  const plan: PostgreSQLQueryPlan = {
    dialect: 'PostgreSQL',
    lines: [],
    nodes,
    raw,
  };

  if (raw['Planning Time'] !== undefined)
    plan.planningTimeMS = raw['Planning Time'];
  if (raw['Execution Time'] !== undefined)
    plan.executionTimeMS = raw['Execution Time'];
  if (buffers !== undefined) plan.buffers = buffers;

  plan.lines = [formatQueryPlan(plan)];

  return plan;
};
