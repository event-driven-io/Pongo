import { SQL } from '@event-driven-io/dumbo';

export const isPosition = (segment: string): boolean =>
  /^[0-9]+$/.test(segment);

export const hasPosition = (path: string): boolean =>
  SQL.json.pathParts(path).slice(1).some(isPosition);
