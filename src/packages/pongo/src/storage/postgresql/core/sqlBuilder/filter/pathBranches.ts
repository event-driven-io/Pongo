import { SQL } from '@event-driven-io/dumbo';
import { isPosition } from '../../../../../core/collection/fieldPaths';

type PathSegment = Readonly<{
  name: string;
  positions: readonly number[];
  holdsObject?: boolean;
}>;

export const pathBranches = (
  path: string,
  { numericFieldsInArrays }: { numericFieldsInArrays: boolean } = {
    numericFieldsInArrays: true,
  },
): PathSegment[][] =>
  SQL.json.pathParts(path).reduce<PathSegment[][]>(
    (branches, part, index) =>
      branches.flatMap((segments) => {
        const byName = [...segments, { name: part, positions: [] }];
        if (index === 0 || !isPosition(part)) return [byName];
        const last = segments.at(-1)!;
        const parents = segments.slice(0, -1);
        return [
          numericFieldsInArrays
            ? byName
            : [
                ...parents,
                { ...last, holdsObject: true },
                { name: part, positions: [] },
              ],
          [
            ...parents,
            { ...last, positions: [...last.positions, Number(part)] },
          ],
        ];
      }),
    [[]],
  );

export const accessor = (
  { name, positions }: PathSegment,
  count = positions.length,
): string =>
  `.${JSON.stringify(name)}${positions
    .slice(0, count)
    .map((position) => `[${position}]`)
    .join('')}`;

export const segmentFilter = (
  segment: PathSegment,
  { onRoot, leaf }: { onRoot: boolean; leaf?: (target: string) => string },
): string =>
  [
    ...(onRoot ? [] : ['@.type() == "object"']),
    ...segment.positions.map(
      (_, count) => `@${accessor(segment, count)}.type() == "array"`,
    ),
    ...(segment.holdsObject
      ? [`@${accessor(segment)}.type() == "object"`]
      : []),
    ...(leaf ? [`(${leaf(`@${accessor(segment)}`)})`] : []),
  ].join(' && ');

export const segmentPath = (segment: PathSegment, index: number): string =>
  segment.positions.length || segment.holdsObject
    ? ` ? (${segmentFilter(segment, { onRoot: index === 0 })})${accessor(segment)}`
    : accessor(segment);

export const branchPath = (segments: readonly PathSegment[]): string =>
  `$${segments.map(segmentPath).join('')}`;

export const expandsLeafArrays = (segments: readonly PathSegment[]): boolean =>
  segments.at(-1)!.positions.length === 0;
