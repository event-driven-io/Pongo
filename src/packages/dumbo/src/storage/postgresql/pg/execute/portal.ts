import pg from 'pg';
import type { PgClientOrPoolClient } from '../connections';

type PgInternals = {
  Result: new () => {
    addFields: (fields: unknown[]) => void;
    parseRow: (values: unknown[]) => unknown;
  };
  utils: { prepareValue: (value: unknown) => string | Buffer | null };
};

type PgWireConnection = {
  parse: (message: { text: string }) => void;
  bind: (message: { portal: string; values: unknown[] }) => void;
  describe: (message: { type: 'P'; name: string }) => void;
  execute: (message: { portal: string; rows: number }) => void;
  close: (message: { type: 'P'; name: string }) => void;
  sync: () => void;
};

export type PgPortalBatch<Row> = { rows: Row[]; hasMore: boolean };

export const pgPortal = <Row>(
  client: PgClientOrPoolClient,
  options: { name: string; batchSize: number },
) => {
  const { Result, utils } = pg as unknown as PgInternals;
  const { name, batchSize } = options;
  const result = new Result();

  const send = (submit: (connection: PgWireConnection) => void) =>
    new Promise<PgPortalBatch<Row>>((resolve, reject) => {
      const batch: PgPortalBatch<Row> = { rows: [], hasMore: false };
      const request = {
        _result: result,
        callback: (error?: Error) => (error ? reject(error) : resolve(batch)),
        submit: (connection: unknown) => {
          submit(connection as PgWireConnection);
          (connection as PgWireConnection).sync();
        },
        handleRowDescription: ({ fields }: { fields: unknown[] }) =>
          result.addFields(fields),
        handleDataRow: ({ fields }: { fields: unknown[] }) => {
          batch.rows.push(result.parseRow(fields) as Row);
        },
        handlePortalSuspended: () => {
          batch.hasMore = true;
        },
        handleCommandComplete: () => {},
        handleEmptyQuery: () => {},
        handleError: (error: Error) => request.callback(error),
        handleReadyForQuery: () => request.callback(),
      };
      client.query(request);
    });

  return {
    open: (text: string, params: unknown[]) => {
      const values = params.map(utils.prepareValue);
      return send((connection) => {
        connection.parse({ text });
        connection.bind({ portal: name, values });
        connection.describe({ type: 'P', name });
        connection.execute({ portal: name, rows: batchSize });
      });
    },
    next: () =>
      send((connection) =>
        connection.execute({ portal: name, rows: batchSize }),
      ),
    close: () => send((connection) => connection.close({ type: 'P', name })),
  };
};
