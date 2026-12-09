import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { dumboSchema } from '../../dumboSchema';
import type { TableIndexes } from '../table';
import { jsonDocumentIndexOf } from './indexLookup';
import { jsonDocumentIndexTarget, jsonPathIndexTarget } from './indexTarget';

const documents = (indexes: TableIndexes) =>
  dumboSchema.table('documents', { indexes });

describe('finding JSON document indexes of a table', () => {
  it('finds the index that searches inside the documents of a column', () => {
    const table = documents({
      byEmail: dumboSchema.index('documents_email', ['data'], {
        target: jsonPathIndexTarget('data', 'email'),
      }),
      search: dumboSchema.index('documents_search', ['data'], {
        target: jsonDocumentIndexTarget('data'),
      }),
    });

    assert.strictEqual(
      jsonDocumentIndexOf(table, 'data')?.indexName,
      'documents_search',
    );
  });

  it('ignores indexes on documents of other columns', () => {
    const table = documents({
      search: dumboSchema.index('documents_search', ['metadata'], {
        target: jsonDocumentIndexTarget('metadata'),
      }),
    });

    assert.strictEqual(jsonDocumentIndexOf(table, 'data'), undefined);
  });

  it('ignores unique document indexes, as they only keep documents distinct', () => {
    const table = documents({
      distinct: dumboSchema.index('documents_distinct', ['data'], {
        target: jsonDocumentIndexTarget('data'),
        unique: true,
      }),
    });

    assert.strictEqual(jsonDocumentIndexOf(table, 'data'), undefined);
  });

  it('finds nothing in a table without indexes', () => {
    assert.strictEqual(
      jsonDocumentIndexOf(dumboSchema.table('documents'), 'data'),
      undefined,
    );
  });
});
