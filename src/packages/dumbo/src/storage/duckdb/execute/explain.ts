import {
  formatQueryPlan,
  type QueryResultRow,
  type SQLExplain,
  type SQLQueryPlan,
  type SQLQueryPlanNode,
} from '../../../core';

export type DuckDBRawQueryPlanNode = {
  name: string;
  children: DuckDBRawQueryPlanNode[];
  extra_info: Record<string, string | string[]>;
};

export type DuckDBQueryPlan = SQLQueryPlan<'DuckDB'> & {
  raw: DuckDBRawQueryPlanNode[];
};

export type DuckDBExplain = SQLExplain<DuckDBQueryPlan, undefined>;

const tableNameOf = (qualifiedName: string): string | undefined => {
  const match = /(?:"((?:[^"]|"")*)"|([^."]+))$/.exec(qualifiedName);
  return match?.[1]?.replaceAll('""', '"') ?? match?.[2];
};

const mapNode = ({
  name,
  children,
  extra_info: { Table: table },
}: DuckDBRawQueryPlanNode): SQLQueryPlanNode => ({
  operation: name.trim(),
  ...(typeof table === 'string' ? { relation: tableNameOf(table) } : {}),
  ...(children.length > 0 ? { plans: children.map(mapNode) } : {}),
});

export const parseDuckDBQueryPlan = (
  rows: QueryResultRow[],
): DuckDBQueryPlan => {
  const raw = JSON.parse(
    rows[0]!.explain_value as string,
  ) as DuckDBRawQueryPlanNode[];
  const plan: DuckDBQueryPlan = {
    dialect: 'DuckDB',
    lines: [],
    nodes: raw.map(mapNode),
    raw,
  };

  return { ...plan, lines: [formatQueryPlan(plan)] };
};
