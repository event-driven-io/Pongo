import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';

export type BaseCheckout = Readonly<{
  commit: string;
  sourceDirectory: string;
  remove: () => void;
}>;

const git = (cwd: string, args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const isInside = (directory: string, path: string) => {
  const fromDirectory = relative(directory, path);
  return !fromDirectory.startsWith('..') && !isAbsolute(fromDirectory);
};

const linkModules = (
  installed: string,
  linked: string,
  targetOf: (module: string) => string,
) => {
  mkdirSync(linked, { recursive: true });
  for (const entry of readdirSync(installed, { withFileTypes: true })) {
    const module = join(installed, entry.name);
    if (entry.isDirectory() && entry.name.startsWith('@'))
      linkModules(module, join(linked, entry.name), targetOf);
    else symlinkSync(targetOf(module), join(linked, entry.name));
  }
};

const linkDependencies = (sourceDirectory: string, baseDirectory: string) => {
  const targetOf = (module: string) => {
    if (!lstatSync(module).isSymbolicLink()) return module;
    const target = realpathSync(module);
    return isInside(sourceDirectory, target)
      ? join(baseDirectory, relative(sourceDirectory, target))
      : target;
  };
  linkModules(
    join(sourceDirectory, 'node_modules'),
    join(baseDirectory, 'node_modules'),
    targetOf,
  );

  const { workspaces } = JSON.parse(
    readFileSync(join(sourceDirectory, 'package.json'), 'utf8'),
  ) as { workspaces: string[] };
  for (const workspace of workspaces) {
    const modules = join(sourceDirectory, workspace, 'node_modules');
    if (existsSync(modules) && existsSync(join(baseDirectory, workspace)))
      linkModules(
        modules,
        join(baseDirectory, workspace, 'node_modules'),
        targetOf,
      );
  }
};

const installDependencies = (
  sourceDirectory: string,
  baseDirectory: string,
  commit: string,
) => {
  const sameLockfile =
    spawnSync('git', ['diff', '--quiet', commit, '--', 'package-lock.json'], {
      cwd: sourceDirectory,
    }).status === 0;
  if (sameLockfile) linkDependencies(sourceDirectory, baseDirectory);
  else execFileSync('npm', ['ci'], { cwd: baseDirectory, stdio: 'inherit' });
};

export const checkOutBase = ({
  sourceDirectory,
  ref,
  benchmarkDirectories,
}: {
  sourceDirectory: string;
  ref: string;
  benchmarkDirectories: readonly string[];
}): BaseCheckout => {
  const repository = git(sourceDirectory, ['rev-parse', '--show-toplevel']);
  const commit = git(sourceDirectory, [
    'rev-parse',
    '--verify',
    `${ref}^{commit}`,
  ]);
  const parent = mkdtempSync(join(tmpdir(), 'pongo-benchmark-base-'));
  const worktree = join(parent, 'checkout');
  git(repository, ['worktree', 'add', '--detach', worktree, commit]);
  const baseDirectory = join(worktree, relative(repository, sourceDirectory));
  const remove = () => {
    git(repository, ['worktree', 'remove', '--force', worktree]);
    rmSync(parent, { recursive: true, force: true });
  };

  try {
    installDependencies(sourceDirectory, baseDirectory, commit);
    for (const directory of benchmarkDirectories) {
      rmSync(join(baseDirectory, directory), { recursive: true, force: true });
      cpSync(join(sourceDirectory, directory), join(baseDirectory, directory), {
        recursive: true,
      });
    }
    return { commit, sourceDirectory: baseDirectory, remove };
  } catch (error) {
    remove();
    throw error;
  }
};
