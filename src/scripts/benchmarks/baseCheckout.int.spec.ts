import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkOutBase, type BaseCheckout } from './baseCheckout.ts';

const sourceDirectory = resolve(import.meta.dirname, '../..');
const benchmarks = 'packages/pongo/src/benchmarks';

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: sourceDirectory, encoding: 'utf8' }).trim();

const filesOf = (directory: string) =>
  readdirSync(directory)
    .sort()
    .map((file) => [file, readFileSync(join(directory, file), 'utf8')]);

describe('checkOutBase', () => {
  let base: BaseCheckout;

  beforeAll(() => {
    base = checkOutBase({
      sourceDirectory,
      ref: 'HEAD',
      benchmarkDirectories: [benchmarks],
    });
  });

  afterAll(() => {
    if (existsSync(base.sourceDirectory)) base.remove();
  });

  it('checks out the commit the ref points to', () => {
    expect(base.commit).toBe(git('rev-parse', 'HEAD'));
    expect(
      execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: base.sourceDirectory,
        encoding: 'utf8',
      }).trim(),
    ).toBe(base.commit);
  });

  it('resolves the workspace packages from the base checkout', () => {
    for (const workspace of ['dumbo', 'pongo'])
      expect(
        realpathSync(
          join(
            base.sourceDirectory,
            'node_modules/@event-driven-io',
            workspace,
          ),
        ),
      ).toBe(realpathSync(join(base.sourceDirectory, 'packages', workspace)));
  });

  it('resolves other packages from the installed dependencies', () => {
    expect(
      realpathSync(join(base.sourceDirectory, 'node_modules/mitata')),
    ).toBe(realpathSync(join(sourceDirectory, 'node_modules/mitata')));
  });

  it('runs the benchmark definitions of the current checkout', () => {
    expect(filesOf(join(base.sourceDirectory, benchmarks))).toEqual(
      filesOf(join(sourceDirectory, benchmarks)),
    );
  });

  it('removes the checkout and its worktree', () => {
    const { sourceDirectory: checkedOut } = base;

    base.remove();

    expect(existsSync(checkedOut)).toBe(false);
    expect(git('worktree', 'list')).not.toContain(checkedOut);
  });
});
