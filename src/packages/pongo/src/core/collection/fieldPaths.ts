export const isPosition = (segment: string): boolean =>
  /^[0-9]+$/.test(segment);

export const hasPosition = (path: string): boolean =>
  path.split('.').slice(1).some(isPosition);
