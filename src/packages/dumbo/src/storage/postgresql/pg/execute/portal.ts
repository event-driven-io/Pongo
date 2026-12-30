import pg from 'pg';
import type { QueryResultRow } from '../../../../core';
import type { PgClientOrPoolClient } from '../connections';

type PgWithUtils = {
  utils: { prepareValue: (value: unknown) => string | Buffer | null };
};

export type PgPortalBatch<Row> = { rows: Row[]; hasMore: boolean };

export const pgPortal = <Row extends QueryResultRow>(
  client: PgClientOrPoolClient,
  options: { name: string; batchSize: number },
) => {
  const { name, batchSize } = options;

  const send = (submit: (connection: pg.Connection) => void) =>
    new Promise<PgPortalBatch<Row>>((resolve, reject) => {
      let hasMore = false;
      const query = new pg.Query<Row>({ text: '' }, (error, result) =>
        error ? reject(error) : resolve({ rows: result.rows, hasMore }),
      );
      client.query(
        Object.assign(query, {
          submit: (connection: pg.Connection) => {
            submit(connection);
            connection.sync();
          },
          handlePortalSuspended: () => {
            hasMore = true;
          },
        }),
      );
    });

  const readBatch = (connection: pg.Connection) => {
    connection.describe({ type: 'P', name }, true);
    connection.execute(
      { portal: name, rows: batchSize as unknown as string },
      true,
    );
  };

  return {
    open: (text: string, params: unknown[]) => {
      const { prepareValue } = (pg as unknown as PgWithUtils).utils;
      const values = params.map((value) => prepareValue(value));
      return send((connection) => {
        connection.parse({ name: '', text, types: [] }, true);
        connection.bind({ portal: name, values }, true);
        readBatch(connection);
      });
    },
    next: () => send(readBatch),
    close: () =>
      send((connection) => connection.close({ type: 'P', name }, true)),
  };
};
