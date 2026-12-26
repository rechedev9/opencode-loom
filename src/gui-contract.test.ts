import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const guiDir = path.join(repoRoot, "gui");
const dtsPath = path.join(
  repoRoot,
  "node_modules",
  "@opencode",
  "plugin",
  "gui-experimental",
  "opencode.d.ts",
);
const rpcPath = path.join(repoRoot, "src", "rpc.ts");
const srcDir = path.join(repoRoot, "src");

interface GuiSourceFile {
  relPath: string;
  source: string;
  sf: ts.SourceFile;
}

interface RpcMethodSpec {
  inputProps: Set<string>;
  required: string[];
  additionalProperties: boolean;
}

interface RpcImportBinding {
  readonly filePath: string;
  readonly importedName: string;
}

function getLine(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function getPropertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  if (ts.isNumericLiteral(name)) return name.text;
  return null;
}

function loadGuiSources(): GuiSourceFile[] {
  const entries = fs
    .readdirSync(guiDir)
    .filter((name) => name.endsWith(".ts"))
    .sort();
  return entries.map((name) => {
    const fullPath = path.join(guiDir, name);
    const source = fs.readFileSync(fullPath, "utf8");
    const sf = ts.createSourceFile(fullPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    return { relPath: `gui/${name}`, source, sf };
  });
}

function loadBuiltinIconNames(): Set<string> {
  const dtsSource = fs.readFileSync(dtsPath, "utf8");
  const dtsSf = ts.createSourceFile(dtsPath, dtsSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const icons = new Set<string>();

  function visit(node: ts.Node): void {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === "BuiltinIconName") {
      function collectLiterals(inner: ts.Node): void {
        if (ts.isLiteralTypeNode(inner) && ts.isStringLiteral(inner.literal)) {
          icons.add(inner.literal.text);
        }
        ts.forEachChild(inner, collectLiterals);
      }
      collectLiterals(node.type);
      return;
    }
    ts.forEachChild(node, visit);
  }

  visit(dtsSf);
  return icons;
}

function parseTsFile(fullPath: string): ts.SourceFile {
  const source = fs.readFileSync(fullPath, "utf8");
  return ts.createSourceFile(fullPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function collectRpcImportBindings(
  sf: ts.SourceFile,
  fromDir: string,
): Map<string, RpcImportBinding> {
  const bindings = new Map<string, RpcImportBinding>();
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith(".")) continue;
    const clause = statement.importClause;
    if (!clause) continue;
    const named = clause.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    const filePath = path.resolve(fromDir, specifier);
    for (const element of named.elements) {
      const importedName = element.propertyName ? element.propertyName.text : element.name.text;
      bindings.set(element.name.text, { filePath, importedName });
    }
  }
  return bindings;
}

function findExportedVariableInitializer(
  sf: ts.SourceFile,
  name: string,
): ts.Expression | undefined {
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const exported =
      statement.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword) ?? false;
    if (!exported) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
        return declaration.initializer;
      }
    }
  }
  return undefined;
}

function unwrapSchemaObjectLiteral(expr: ts.Expression): ts.ObjectLiteralExpression | undefined {
  if (ts.isObjectLiteralExpression(expr)) return expr;
  if (ts.isParenthesizedExpression(expr)) return unwrapSchemaObjectLiteral(expr.expression);
  if (ts.isCallExpression(expr) && expr.arguments.length > 0) {
    const first = expr.arguments[0];
    if (first && ts.isObjectLiteralExpression(first)) return first;
  }
  return undefined;
}

function parseRpcMethodSpec(obj: ts.ObjectLiteralExpression): RpcMethodSpec {
  const inputProps = new Set<string>();
  const required: string[] = [];
  let additionalProperties = true;

  for (const field of obj.properties) {
    if (!ts.isPropertyAssignment(field) || getPropertyNameText(field.name) !== "input") {
      continue;
    }
    if (ts.isIdentifier(field.initializer) && field.initializer.text === "emptyInputSchema") {
      additionalProperties = false;
      continue;
    }
    if (!ts.isObjectLiteralExpression(field.initializer)) continue;
    for (const schemaProp of field.initializer.properties) {
      if (!ts.isPropertyAssignment(schemaProp)) continue;
      const schemaKey = getPropertyNameText(schemaProp.name);
      if (schemaKey === "properties" && ts.isObjectLiteralExpression(schemaProp.initializer)) {
        for (const propDef of schemaProp.initializer.properties) {
          if (ts.isPropertyAssignment(propDef)) {
            const key = getPropertyNameText(propDef.name);
            if (key) inputProps.add(key);
          }
        }
      } else if (schemaKey === "required" && ts.isArrayLiteralExpression(schemaProp.initializer)) {
        for (const elem of schemaProp.initializer.elements) {
          if (ts.isStringLiteral(elem)) {
            required.push(elem.text);
          }
        }
      } else if (schemaKey === "additionalProperties") {
        if (schemaProp.initializer.kind === ts.SyntaxKind.FalseKeyword) {
          additionalProperties = false;
        }
      }
    }
  }

  return { inputProps, required, additionalProperties };
}

function collectMethodsFromObjectLiteral(
  obj: ts.ObjectLiteralExpression,
  importBindings: Map<string, RpcImportBinding>,
  methods: Map<string, RpcMethodSpec>,
  sourceCache: Map<string, ts.SourceFile>,
): void {
  for (const methodProp of obj.properties) {
    if (ts.isPropertyAssignment(methodProp) && ts.isObjectLiteralExpression(methodProp.initializer)) {
      const methodName = getPropertyNameText(methodProp.name);
      if (!methodName) continue;
      methods.set(methodName, parseRpcMethodSpec(methodProp.initializer));
      continue;
    }
    if (!ts.isSpreadAssignment(methodProp)) continue;
    const expr = methodProp.expression;
    if (!ts.isIdentifier(expr)) continue;
    const binding = importBindings.get(expr.text);
    if (!binding) continue;
    let moduleSf = sourceCache.get(binding.filePath);
    if (!moduleSf) {
      moduleSf = parseTsFile(binding.filePath);
      sourceCache.set(binding.filePath, moduleSf);
    }
    const initializer = findExportedVariableInitializer(moduleSf, binding.importedName);
    if (!initializer) continue;
    const nestedObject = unwrapSchemaObjectLiteral(initializer);
    if (!nestedObject) continue;
    const nestedBindings = collectRpcImportBindings(moduleSf, path.dirname(binding.filePath));
    collectMethodsFromObjectLiteral(nestedObject, nestedBindings, methods, sourceCache);
  }
}

function loadRpcMethodSpecs(): Map<string, RpcMethodSpec> {
  const rpcSf = parseTsFile(rpcPath);
  const importBindings = collectRpcImportBindings(rpcSf, srcDir);
  const methods = new Map<string, RpcMethodSpec>();
  const sourceCache = new Map<string, ts.SourceFile>();

  function visit(node: ts.Node): void {
    if (
      ts.isPropertyAssignment(node) &&
      getPropertyNameText(node.name) === "methods" &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      collectMethodsFromObjectLiteral(node.initializer, importBindings, methods, sourceCache);
      return;
    }
    ts.forEachChild(node, visit);
  }

  visit(rpcSf);
  return methods;
}

function collectStringLiteralsFromExpr(expr: ts.Expression): string[] {
  const found: string[] = [];
  function walk(node: ts.Node): void {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      found.push(node.text);
      return;
    }
    if (ts.isConditionalExpression(node)) {
      walk(node.whenTrue);
      walk(node.whenFalse);
      return;
    }
    if (ts.isParenthesizedExpression(node)) {
      walk(node.expression);
      return;
    }
    if (ts.isBinaryExpression(node)) {
      walk(node.left);
      walk(node.right);
    }
  }
  walk(expr);
  return found;
}

function isStringLikeSizeExpr(expr: ts.Expression): boolean {
  if (
    ts.isStringLiteral(expr) ||
    ts.isNoSubstitutionTemplateLiteral(expr) ||
    ts.isTemplateExpression(expr)
  ) {
    return true;
  }
  if (ts.isParenthesizedExpression(expr)) {
    return isStringLikeSizeExpr(expr.expression);
  }
  if (ts.isConditionalExpression(expr)) {
    return isStringLikeSizeExpr(expr.whenTrue) || isStringLikeSizeExpr(expr.whenFalse);
  }
  return false;
}

function expressionCanBeLiteralUndefined(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr) && expr.text === "undefined") {
    return true;
  }
  if (ts.isParenthesizedExpression(expr)) {
    return expressionCanBeLiteralUndefined(expr.expression);
  }
  if (ts.isConditionalExpression(expr)) {
    return (
      expressionCanBeLiteralUndefined(expr.whenTrue) ||
      expressionCanBeLiteralUndefined(expr.whenFalse)
    );
  }
  if (
    ts.isBinaryExpression(expr) &&
    (expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  ) {
    return expressionCanBeLiteralUndefined(expr.right);
  }
  return false;
}

function collectObjectLiteralKeys(
  obj: ts.ObjectLiteralExpression,
): { keys: string[]; unconditionalKeys: Set<string>; undefinedProps: string[] } {
  const keys: string[] = [];
  const unconditionalKeys = new Set<string>();
  const undefinedProps: string[] = [];

  function extractSpreadKeys(expr: ts.Expression): void {
    if (ts.isParenthesizedExpression(expr)) {
      extractSpreadKeys(expr.expression);
      return;
    }
    if (ts.isObjectLiteralExpression(expr)) {
      for (const prop of expr.properties) {
        if (ts.isPropertyAssignment(prop)) {
          const key = getPropertyNameText(prop.name);
          if (key) keys.push(key);
        } else if (ts.isShorthandPropertyAssignment(prop)) {
          keys.push(prop.name.text);
        }
      }
      return;
    }
    if (ts.isConditionalExpression(expr)) {
      extractSpreadKeys(expr.whenTrue);
      extractSpreadKeys(expr.whenFalse);
    }
  }

  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop)) {
      const key = getPropertyNameText(prop.name);
      if (key) {
        keys.push(key);
        unconditionalKeys.add(key);
        if (expressionCanBeLiteralUndefined(prop.initializer)) {
          undefinedProps.push(key);
        }
      }
    } else if (ts.isShorthandPropertyAssignment(prop)) {
      keys.push(prop.name.text);
      unconditionalKeys.add(prop.name.text);
    } else if (ts.isSpreadAssignment(prop)) {
      extractSpreadKeys(prop.expression);
    }
  }

  return { keys, unconditionalKeys, undefinedProps };
}

const guiFiles = loadGuiSources();
const builtinIcons = loadBuiltinIconNames();
const rpcMethods = loadRpcMethodSpecs();

test("gui contract: opencode.d.ts BuiltinIconName and src/rpc.ts schemas are loaded", () => {
  assert.ok(guiFiles.length > 0, "Expected at least one gui/*.ts file");
  assert.ok(builtinIcons.size > 100, `Expected BuiltinIconName entries, got ${builtinIcons.size}`);
  assert.ok(rpcMethods.size > 20, `Expected RPC methods in src/rpc.ts, got ${rpcMethods.size}`);
});

test("gui contract: ui.field and ui.markdown never pass string size (Rune 2.6.7 crash guard)", () => {
  const violations: string[] = [];

  for (const { relPath, sf } of guiFiles) {
    function walk(node: ts.Node): void {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "ui"
      ) {
        const component = node.expression.name.text;
        if (component === "field" || component === "markdown") {
          for (const arg of node.arguments) {
            if (!ts.isObjectLiteralExpression(arg)) continue;
            for (const prop of arg.properties) {
              if (!ts.isPropertyAssignment(prop)) continue;
              if (getPropertyNameText(prop.name) !== "size") continue;
              if (component === "field") {
                violations.push(
                  `${relPath}:${getLine(sf, prop)} ui.field must not pass size (${prop.getText(sf)})`,
                );
              } else if (isStringLikeSizeExpr(prop.initializer)) {
                violations.push(
                  `${relPath}:${getLine(sf, prop)} ui.markdown must use numeric size, got ${prop.getText(sf)}`,
                );
              }
            }
          }
        }
      }
      ts.forEachChild(node, walk);
    }
    walk(sf);
  }

  assert.deepEqual(violations, [], `Invalid ui.field/ui.markdown size props:\n${violations.join("\n")}`);
});

test("gui contract: Psychoscript compatibility (no Reflect, Proxy, Symbol, #private, or static blocks)", () => {
  const forbiddenGlobals = new Set(["Reflect", "Proxy", "Symbol"]);
  const violations: string[] = [];

  for (const { relPath, sf } of guiFiles) {
    function walk(node: ts.Node): void {
      if (ts.isPrivateIdentifier(node)) {
        violations.push(`${relPath}:${getLine(sf, node)} private field "${node.text}" is unsupported in Psychoscript`);
      } else if (ts.isClassStaticBlockDeclaration(node)) {
        violations.push(`${relPath}:${getLine(sf, node)} class static block is unsupported in Psychoscript`);
      } else if (ts.isIdentifier(node) && forbiddenGlobals.has(node.text)) {
        const parent = node.parent;
        const isPropertyKey =
          (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          (ts.isPropertyAssignment(parent) && parent.name === node) ||
          (ts.isPropertySignature(parent) && parent.name === node) ||
          (ts.isMethodDeclaration(parent) && parent.name === node) ||
          (ts.isMethodSignature(parent) && parent.name === node);
        if (!isPropertyKey) {
          violations.push(`${relPath}:${getLine(sf, node)} forbidden Psychoscript global "${node.text}"`);
        }
      }
      ts.forEachChild(node, walk);
    }
    walk(sf);
  }

  assert.deepEqual(violations, [], `Psychoscript runtime incompatibilities:\n${violations.join("\n")}`);
});

test("gui contract: all icon names exist in BuiltinIconName from opencode.d.ts", () => {
  const violations: string[] = [];

  for (const { relPath, sf } of guiFiles) {
    function checkIconExpr(expr: ts.Expression, contextLabel: string): void {
      const candidates = collectStringLiteralsFromExpr(expr);
      for (const name of candidates) {
        if (!builtinIcons.has(name)) {
          violations.push(
            `${relPath}:${getLine(sf, expr)} unknown icon "${name}" in ${contextLabel}`,
          );
        }
      }
    }

    function walk(node: ts.Node): void {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "ui" &&
        node.expression.name.text === "icon" &&
        node.arguments.length >= 1
      ) {
        const firstArg = node.arguments[0];
        if (firstArg) {
          checkIconExpr(firstArg, "ui.icon(...)");
        }
      }

      if (ts.isPropertyAssignment(node)) {
        const propName = getPropertyNameText(node.name);
        if (propName === "icon" || propName === "actionIcon") {
          checkIconExpr(node.initializer, `${propName} property`);
        }
      }

      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left) &&
        node.left.text === "icon"
      ) {
        checkIconExpr(node.right, "icon assignment");
      }

      if (
        ts.isFunctionDeclaration(node) &&
        node.type &&
        node.type.getText(sf).trim() === "IconName"
      ) {
        const fnName = node.name?.text ?? "fn";
        function walkReturns(inner: ts.Node): void {
          if (ts.isReturnStatement(inner) && inner.expression) {
            checkIconExpr(inner.expression, `IconName return in ${fnName}`);
          }
          ts.forEachChild(inner, walkReturns);
        }
        walkReturns(node);
      }

      ts.forEachChild(node, walk);
    }

    walk(sf);
  }

  assert.deepEqual(violations, [], `Invalid icon names found:\n${violations.join("\n")}`);
});

test("gui contract: all Server.RpcAsync('projects', ...) calls match src/rpc.ts methods and schemas", () => {
  const violations: string[] = [];
  let checkedCallCount = 0;

  for (const { relPath, sf } of guiFiles) {
    function walk(node: ts.Node): void {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "RpcAsync" &&
        node.arguments.length >= 2
      ) {
        const nsArg = node.arguments[0];
        const methodArg = node.arguments[1];
        const payloadArg = node.arguments[2];

        if (nsArg && ts.isStringLiteral(nsArg) && nsArg.text === "projects") {
          checkedCallCount += 1;
          if (!methodArg || !ts.isStringLiteral(methodArg)) {
            violations.push(
              `${relPath}:${getLine(sf, node)} Server.RpcAsync("projects", ...) must use a literal method name`,
            );
          } else {
            const methodName = methodArg.text;
            const spec = rpcMethods.get(methodName);
            if (!spec) {
              violations.push(
                `${relPath}:${getLine(sf, node)} unknown RPC method "projects.${methodName}" (not defined in src/rpc.ts)`,
              );
            } else if (payloadArg && ts.isObjectLiteralExpression(payloadArg)) {
              const { keys, unconditionalKeys, undefinedProps } =
                collectObjectLiteralKeys(payloadArg);

              if (!spec.additionalProperties) {
                for (const key of keys) {
                  if (!spec.inputProps.has(key)) {
                    violations.push(
                      `${relPath}:${getLine(sf, node)} RPC "projects.${methodName}" passes unknown property "${key}" (allowed: ${Array.from(spec.inputProps).join(", ")})`,
                    );
                  }
                }
              }

              for (const reqKey of spec.required) {
                if (!unconditionalKeys.has(reqKey) && !keys.includes(reqKey)) {
                  violations.push(
                    `${relPath}:${getLine(sf, node)} RPC "projects.${methodName}" is missing required property "${reqKey}"`,
                  );
                }
              }

              for (const undefKey of undefinedProps) {
                violations.push(
                  `${relPath}:${getLine(sf, node)} RPC "projects.${methodName}" sets "${undefKey}" to undefined; omit optional keys conditionally instead`,
                );
              }
            }
          }
        }
      }
      ts.forEachChild(node, walk);
    }

    walk(sf);
  }

  assert.ok(checkedCallCount > 0, "Expected to inspect Server.RpcAsync('projects', ...) calls");
  assert.deepEqual(violations, [], `Invalid RPC calls found:\n${violations.join("\n")}`);
});

test("gui contract: zero unsafe casts (as / <T>) and zero non-null assertions (!) in gui/*.ts", () => {
  const violations: string[] = [];

  for (const { relPath, sf } of guiFiles) {
    function walk(node: ts.Node): void {
      if (ts.isAsExpression(node)) {
        violations.push(`${relPath}:${getLine(sf, node)} unsafe "as" cast: ${node.getText(sf)}`);
      } else if (ts.isTypeAssertionExpression(node)) {
        violations.push(
          `${relPath}:${getLine(sf, node)} unsafe angle-bracket cast: ${node.getText(sf)}`,
        );
      } else if (ts.isNonNullExpression(node)) {
        violations.push(
          `${relPath}:${getLine(sf, node)} non-null assertion "!": ${node.getText(sf)}`,
        );
      }
      ts.forEachChild(node, walk);
    }
    walk(sf);
  }

  assert.deepEqual(violations, [], `Unsafe casts or non-null assertions in gui/:\n${violations.join("\n")}`);
});

test("gui contract: every created Editor has its Version() tracked in a view.Memo key", () => {
  const initFile = guiFiles.find((file) => file.relPath === "gui/init.ts");
  assert.ok(initFile, "Expected gui/init.ts");

  const createdEditors: string[] = [];
  function findEditors(node: ts.Node): void {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isPropertyAccessExpression(node.initializer.expression) &&
      node.initializer.expression.name.text === "CreateEditor"
    ) {
      createdEditors.push(node.name.text);
    }
    ts.forEachChild(node, findEditors);
  }
  findEditors(initFile.sf);

  assert.ok(createdEditors.length > 0, "Expected CreateEditor declarations in gui/init.ts");

  const allGuiSource = guiFiles.map((file) => file.source).join("\n");
  const missingVersionChecks: string[] = [];
  for (const editorName of createdEditors) {
    // Either direct `editorName.Version()` or forwarded via options (e.g. maxConcurrentEditor / verifyCommandEditor)
    const directPattern = new RegExp(`\\b${editorName}\\.Version\\(\\)`);
    const forwardedPattern = new RegExp(`:\\s*${editorName}\\b`);
    if (!directPattern.test(allGuiSource) && !forwardedPattern.test(allGuiSource)) {
      missingVersionChecks.push(editorName);
    }
  }

  assert.deepEqual(
    missingVersionChecks,
    [],
    `Editors without Version() tracking in view.Memo: ${missingVersionChecks.join(", ")}`,
  );
});
