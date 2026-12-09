import { SQL, SQLImmutableTimestampFunctions } from '../../sql';
import { sqlMigration } from '../sqlMigration';

export const immutableTimestampFunctionsMigration = () =>
  sqlMigration('dmb:system:immutable_timestamps', [
    SQL`${SQLImmutableTimestampFunctions.from()}`,
  ]);
