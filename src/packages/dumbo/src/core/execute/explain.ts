import type { SQLQueryOptions } from './execute';
import type { SQLTimeouts } from './timeouts';

export type SQLQueryPlanNode = {
  operation: string;
  detail?: string | undefined;
  relation?: string | undefined;
  indexName?: string | undefined;
  scanDirection?: string | undefined;
  plans?: SQLQueryPlanNode[] | undefined;
};

export type SQLQueryPlan<Dialect extends string = string> = {
  dialect: Dialect;
  lines: string[];
  nodes: SQLQueryPlanNode[];
};

export type SQLExplain<
  QueryPlan extends SQLQueryPlan = SQLQueryPlan,
  ExplainOptions = unknown,
> = {
  plan: QueryPlan;
  options: ExplainOptions;
};

export type SQLExplainOptions<
  Timeouts extends SQLTimeouts = never,
  ExplainOptions = unknown,
> = Omit<SQLQueryOptions<Timeouts>, 'mapping'> &
  ([ExplainOptions] extends [never]
    ? unknown
    : [ExplainOptions] extends [object]
      ? ExplainOptions
      : unknown);

export type SQLExecutorCapabilities<
  Timeouts extends SQLTimeouts = SQLTimeouts,
  Explain extends SQLExplain = SQLExplain,
> = {
  timeouts: Timeouts;
  explain: Explain;
};

export const emptySQLQueryPlan = (dialect = 'unknown'): SQLQueryPlan => ({
  dialect,
  lines: [],
  nodes: [],
});

export const flattenQueryPlanNodes = (
  nodes: readonly SQLQueryPlanNode[],
): SQLQueryPlanNode[] =>
  nodes.flatMap((node) => [
    node,
    ...(node.plans ? flattenQueryPlanNodes(node.plans) : []),
  ]);

const formatNodeLabel = (node: SQLQueryPlanNode): string => {
  if (node.indexName) return `${node.operation} (${node.indexName})`;
  if (node.detail) return node.detail;
  if (node.relation) return `${node.operation} on ${node.relation}`;
  return node.operation;
};

export const formatQueryPlan = (plan: SQLQueryPlan): string =>
  flattenQueryPlanNodes(plan.nodes).map(formatNodeLabel).join(' > ');
