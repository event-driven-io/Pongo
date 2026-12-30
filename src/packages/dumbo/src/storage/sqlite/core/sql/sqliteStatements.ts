const tokens =
  /'[^']*'?|"[^"]*"?|`[^`]*`?|\[[^\]]*\]?|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\s+|[\w$]+|[\s\S]/g;

const spaceOrComment = /^(?:\s|--|\/\*)/;

const createsTrigger = ([first, second, third]: string[]): boolean =>
  first === 'CREATE' &&
  (second === 'TRIGGER' ||
    ((second === 'TEMP' || second === 'TEMPORARY') && third === 'TRIGGER'));

const isComplete = (statement: string[]): boolean =>
  statement.at(-1) === ';' &&
  (!createsTrigger(statement) ||
    (statement.at(-2) === 'END' && statement.at(-3) === ';'));

export const sqliteStatements = (query: string): string[] => {
  const statements: string[] = [];
  let text = '';
  let statement: string[] = [];

  for (const [token] of query.matchAll(tokens)) {
    text += token;
    if (spaceOrComment.test(token)) continue;

    statement.push(token.toUpperCase());
    if (!isComplete(statement)) continue;

    if (statement.length > 1) statements.push(text);
    text = '';
    statement = [];
  }

  return statement.length > 0 ? [...statements, text] : statements;
};
