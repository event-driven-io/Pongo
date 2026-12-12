import type {
  QueryResultRow,
  SQLExplain,
  SQLQueryPlan,
  SQLQueryPlanNode,
} from '../../../../core';

export type SQLiteExplainOptions = undefined;

export type SQLiteQueryPlanRow = {
  id: number;
  parent: number;
  notused?: number | undefined;
  detail: string;
};

export type SQLiteQueryPlan = SQLQueryPlan<'SQLite'> & {
  rows: SQLiteQueryPlanRow[];
};

export type SQLiteExplain = SQLExplain<SQLiteQueryPlan, SQLiteExplainOptions>;

export const isSQLiteQueryPlan = (
  plan: SQLQueryPlan,
): plan is SQLiteQueryPlan => plan.dialect === 'SQLite';

const parseSQLiteDetail = (
  detail: string,
): Pick<SQLQueryPlanNode, 'operation' | 'relation' | 'indexName'> => {
  const trimmed = detail.trim();
  const operationMatch =
    /^(SEARCH|SCAN|CO-ROUTINE|USE TEMP B-TREE|MATERIALIZE|COMPOUND QUERY|MERGE|MULTI-INDEX OR|LIST SUBQUERY|SCALAR SUBQUERY|CORRELATED SCALAR SUBQUERY|BLOOM FILTER ON)\b/.exec(
      trimmed,
    );
  const operation = operationMatch?.[1] ?? trimmed.split(/\s+/)[0] ?? trimmed;

  const relationMatch =
    /^(?:SEARCH|SCAN)\s+(?:TABLE\s+)?(?:"([^"]+)"|([^\s]+))/.exec(trimmed);
  const relation = relationMatch?.[1] ?? relationMatch?.[2];

  const indexMatch =
    /USING\s+(?:COVERING\s+)?INDEX\s+(?:"([^"]+)"|([^\s(]+))/.exec(trimmed);
  const indexName = indexMatch?.[1] ?? indexMatch?.[2];

  const parsed: Pick<SQLQueryPlanNode, 'operation' | 'relation' | 'indexName'> =
    { operation };
  if (relation !== undefined) parsed.relation = relation;
  if (indexName !== undefined) parsed.indexName = indexName;

  return parsed;
};

export const parseSQLiteQueryPlan = (
  rawRows: QueryResultRow[],
): SQLiteQueryPlan => {
  const rows: SQLiteQueryPlanRow[] = rawRows.map((row) => ({
    id: Number(row.id ?? 0),
    parent: Number(row.parent ?? 0),
    notused: row.notused !== undefined ? Number(row.notused) : undefined,
    detail: String(row.detail ?? ''),
  }));

  const nodesById = new Map<number, SQLQueryPlanNode>();
  const roots: SQLQueryPlanNode[] = [];

  for (const row of rows) {
    const parsed = parseSQLiteDetail(row.detail);
    const node: SQLQueryPlanNode = {
      ...parsed,
      detail: row.detail,
    };
    nodesById.set(row.id, node);

    const parentNode = row.parent !== 0 ? nodesById.get(row.parent) : undefined;
    if (parentNode) {
      parentNode.plans = [...(parentNode.plans ?? []), node];
    } else {
      roots.push(node);
    }
  }

  return {
    dialect: 'SQLite',
    lines: rows.map((row) => row.detail),
    nodes: roots,
    rows,
  };
};
