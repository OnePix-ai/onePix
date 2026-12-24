import { parse as parseJavaScript } from "@babel/parser";

const RENDERER_SENSITIVE_NAMES = new Set([
  "authorization",
  "credentialref",
  "graph",
  "nodeinfolist",
  "remoteworkflowref",
]);

function normalizedName(value) {
  return typeof value === "string"
    ? value.replaceAll(/[_-]/gu, "").toLowerCase()
    : undefined;
}

const STATIC_BINDING_BUDGET = 8;
const STATIC_VALUE_LIMIT = 16;
const VAR_WRITE_LIMIT = 256;

function bindingNames(pattern, names = []) {
  if (pattern === null || typeof pattern !== "object") return names;
  if (pattern.type === "Identifier") names.push(pattern.name);
  else if (pattern.type === "RestElement") bindingNames(pattern.argument, names);
  else if (pattern.type === "AssignmentPattern") bindingNames(pattern.left, names);
  else if (pattern.type === "ArrayPattern") {
    for (const element of pattern.elements) bindingNames(element, names);
  } else if (pattern.type === "ObjectPattern") {
    for (const property of pattern.properties) {
      bindingNames(property.type === "RestElement" ? property.argument : property.value, names);
    }
  }
  return names;
}

function createScope(parent, functionBoundary = false) {
  const scope = {
    bindings: new Map(),
    functionScope: functionBoundary ? undefined : parent?.functionScope,
    parent,
  };
  if (functionBoundary) scope.functionScope = scope;
  return scope;
}

function createBinding(kind) {
  return {
    events: [],
    kind,
    overflow: false,
  };
}

function declareBinding(scope, name, kind) {
  const existing = scope.bindings.get(name);
  if (existing !== undefined) {
    if (kind === "var" && existing.kind === "parameter") existing.kind = "var";
    return existing;
  }
  const binding = createBinding(kind);
  scope.bindings.set(name, binding);
  return binding;
}

function appendBindingEvent(
  binding,
  expression,
  scope,
  operator = "=",
  propertyName,
  namespaceRest = false,
) {
  if (expression === null || expression === undefined) return;
  if (binding.events.length >= VAR_WRITE_LIMIT) binding.overflow = true;
  else binding.events.push({ expression, namespaceRest, operator, propertyName, scope });
}

function resolveBinding(scope, name) {
  for (let current = scope; current !== undefined; current = current.parent) {
    if (current.bindings.has(name)) {
      return { found: true, value: current.bindings.get(name) };
    }
  }
  return { found: false, value: undefined };
}

function staticResult(values = [], overflow = false) {
  return { overflow, values: new Set(values) };
}

function mergeStaticResults(results) {
  const merged = staticResult();
  for (const result of results) {
    if (result.overflow) merged.overflow = true;
    for (const value of result.values) {
      if (merged.values.size >= STATIC_VALUE_LIMIT) merged.overflow = true;
      else merged.values.add(value);
    }
  }
  return merged;
}

function logicalRightMayRun(operator, left) {
  if (left.overflow || left.values.size === 0) return true;
  if (operator === "||" || operator === "||=") {
    return [...left.values].some((value) => value.length === 0);
  }
  if (operator === "&&" || operator === "&&=") {
    return [...left.values].some((value) => value.length > 0);
  }
  return false;
}

function staticPropertyValues(node, scope, budget = STATIC_BINDING_BUDGET, seen = new Set()) {
  if (budget < 1) return staticResult([], true);
  if (node === null || typeof node !== "object") return staticResult();
  if (node.type === "StringLiteral") return staticResult([node.value]);
  if (node.type === "Identifier") {
    const binding = resolveBinding(scope, node.name);
    if (!binding.found || binding.value === undefined) return staticResult();
    if (seen.has(binding.value)) return staticResult();
    const nextSeen = new Set(seen);
    nextSeen.add(binding.value);
    if (Array.isArray(binding.value?.events)) {
      let result = staticResult([], binding.value.overflow);
      for (const event of binding.value.events) {
        const eventValue = staticPropertyValues(
          event.expression,
          event.scope,
          budget - 1,
          nextSeen,
        );
        if (event.operator === "+=") {
          const combined = [];
          for (const prefix of result.values) {
            for (const suffix of eventValue.values) {
              if (combined.length >= STATIC_VALUE_LIMIT) break;
              combined.push(`${prefix}${suffix}`);
            }
          }
          result = mergeStaticResults([
            result,
            staticResult(
              combined,
              eventValue.overflow ||
                result.values.size * eventValue.values.size > STATIC_VALUE_LIMIT,
            ),
          ]);
        } else if (["&&=", "??=", "||="].includes(event.operator)) {
          if (logicalRightMayRun(event.operator, result)) {
            result = mergeStaticResults([result, eventValue]);
          }
        } else {
          result = mergeStaticResults([result, eventValue]);
        }
      }
      return result;
    }
    return staticPropertyValues(binding.value, scope, budget - 1, nextSeen);
  }
  if (node.type === "TemplateLiteral") {
    let candidates = staticResult([""]);
    for (let index = 0; index < node.quasis.length; index += 1) {
      const quasi = node.quasis[index].value.cooked ?? node.quasis[index].value.raw;
      candidates = staticResult(
        [...candidates.values].map((value) => `${value}${quasi}`),
        candidates.overflow,
      );
      if (index < node.expressions.length) {
        const expression = staticPropertyValues(
          node.expressions[index],
          scope,
          budget - 1,
          seen,
        );
        if (expression.values.size === 0) return staticResult([], expression.overflow);
        const values = [];
        for (const prefix of candidates.values) {
          for (const suffix of expression.values) {
            if (values.length >= STATIC_VALUE_LIMIT) break;
            values.push(`${prefix}${suffix}`);
          }
        }
        candidates = staticResult(
          values,
          candidates.overflow || expression.overflow ||
            candidates.values.size * expression.values.size > STATIC_VALUE_LIMIT,
        );
      }
    }
    return candidates;
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = staticPropertyValues(node.left, scope, budget - 1, seen);
    const right = staticPropertyValues(node.right, scope, budget - 1, seen);
    const values = [];
    for (const leftValue of left.values) {
      for (const rightValue of right.values) {
        if (values.length >= STATIC_VALUE_LIMIT) break;
        values.push(`${leftValue}${rightValue}`);
      }
    }
    return staticResult(
      values,
      left.overflow || right.overflow || left.values.size * right.values.size > STATIC_VALUE_LIMIT,
    );
  }
  if (node.type === "ConditionalExpression") {
    return mergeStaticResults([
      staticPropertyValues(node.consequent, scope, budget - 1, seen),
      staticPropertyValues(node.alternate, scope, budget - 1, seen),
    ]);
  }
  if (node.type === "LogicalExpression") {
    const left = staticPropertyValues(node.left, scope, budget - 1, seen);
    return logicalRightMayRun(node.operator, left)
      ? mergeStaticResults([
        left,
        staticPropertyValues(node.right, scope, budget - 1, seen),
      ])
      : left;
  }
  if (node.type === "SequenceExpression") {
    const last = node.expressions.at(-1);
    return last === undefined
      ? staticResult()
      : staticPropertyValues(last, scope, budget - 1, seen);
  }
  if ([
    "ParenthesizedExpression",
    "TSAsExpression",
    "TSInstantiationExpression",
    "TSNonNullExpression",
    "TSSatisfiesExpression",
    "TSTypeAssertion",
    "TypeCastExpression",
  ].includes(node.type)) {
    return staticPropertyValues(node.expression, scope, budget - 1, seen);
  }
  return staticResult();
}

function staticValuesAreSensitive(result) {
  return result.overflow || [...result.values]
    .some((name) => RENDERER_SENSITIVE_NAMES.has(normalizedName(name)));
}

function destructuredPropertyName(property, scope) {
  if (property.type !== "ObjectProperty") return undefined;
  if (!property.computed && property.key.type === "Identifier") return property.key.name;
  if (!property.computed && property.key.type === "StringLiteral") return property.key.value;
  const values = staticPropertyValues(property.key, scope);
  if (values.overflow) return PROPERTY_API_OVERFLOW;
  return values.values.size === 1 ? [...values.values][0] : undefined;
}

function sensitiveProperty(node, scope) {
  if (
    node?.type !== "MemberExpression" &&
    node?.type !== "OptionalMemberExpression" &&
    node?.type !== "ObjectMethod" &&
    node?.type !== "ObjectProperty" &&
    node?.type !== "ClassMethod" &&
    node?.type !== "ClassProperty" &&
    node?.type !== "ClassAccessorProperty"
  ) return false;
  const key = node.key ?? node.property;
  if (!node.computed && key?.type === "Identifier") {
    return RENDERER_SENSITIVE_NAMES.has(normalizedName(key.name));
  }
  return staticValuesAreSensitive(staticPropertyValues(key, scope));
}

const FUNCTION_NODES = new Set([
  "ArrowFunctionExpression",
  "ClassMethod",
  "ClassPrivateMethod",
  "FunctionDeclaration",
  "FunctionExpression",
  "ObjectMethod",
]);

function childNodes(node) {
  const children = [];
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      children.push(...value.filter((child) => child !== null && typeof child === "object"));
    } else if (value !== null && typeof value === "object" && typeof value.type === "string") {
      children.push(value);
    }
  }
  return children;
}

function predeclareVariable(scope, declaration) {
  const target = declaration.kind === "var" ? scope.functionScope : scope;
  for (const declarator of declaration.declarations) {
    for (const name of bindingNames(declarator.id)) {
      declareBinding(target, name, declaration.kind);
    }
  }
}

function predeclareStatement(scope, statement) {
  const node = statement?.type === "ExportNamedDeclaration"
    ? statement.declaration
    : statement;
  if (node?.type === "VariableDeclaration") {
    predeclareVariable(scope, node);
  } else if (
    (node?.type === "FunctionDeclaration" || node?.type === "ClassDeclaration") &&
    node.id?.type === "Identifier"
  ) {
    declareBinding(scope, node.id.name, "declaration");
  } else if (node?.type === "ImportDeclaration") {
    for (const specifier of node.specifiers) {
      if (specifier.local?.type === "Identifier") {
        declareBinding(scope, specifier.local.name, "import");
      }
    }
  }
}

function predeclareStatements(scope, statements) {
  for (const statement of statements) predeclareStatement(scope, statement);
}

function predeclareFunctionVars(scope, root) {
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === null || typeof node !== "object") continue;
    if (node.type === "VariableDeclaration" && node.kind === "var") {
      predeclareVariable(scope, node);
    }
    for (const child of childNodes(node)) {
      if (!FUNCTION_NODES.has(child.type)) pending.push(child);
    }
  }
}

function buildLexicalAnalysis(program) {
  const nodeScopes = new WeakMap();
  const programScope = createScope(undefined, true);
  predeclareStatements(programScope, program.body);
  predeclareFunctionVars(programScope, program);

  const visit = (node, scope) => {
    if (node === null || typeof node !== "object") return;
    nodeScopes.set(node, scope);

    if (FUNCTION_NODES.has(node.type)) {
      const functionScope = createScope(scope, true);
      if (node.id?.type === "Identifier") {
        declareBinding(functionScope, node.id.name, "declaration");
      }
      for (const parameter of node.params) {
        for (const name of bindingNames(parameter)) {
          declareBinding(functionScope, name, "parameter");
        }
      }
      predeclareFunctionVars(functionScope, node.body);
      for (const child of childNodes(node)) {
        const childScope = child === node.body || child === node.id || node.params.includes(child)
          ? functionScope
          : scope;
        visit(child, childScope);
      }
      return;
    }

    if (node.type === "Program") {
      for (const statement of node.body) visit(statement, programScope);
      return;
    }

    if (node.type === "BlockStatement") {
      const blockScope = createScope(scope);
      predeclareStatements(blockScope, node.body);
      for (const statement of node.body) visit(statement, blockScope);
      return;
    }

    if (["ForInStatement", "ForOfStatement", "ForStatement"].includes(node.type)) {
      const loopScope = createScope(scope);
      predeclareStatement(loopScope, node.init ?? node.left);
      for (const child of childNodes(node)) visit(child, loopScope);
      return;
    }

    if (node.type === "SwitchStatement") {
      const switchScope = createScope(scope);
      predeclareStatements(
        switchScope,
        node.cases.flatMap((switchCase) => switchCase.consequent),
      );
      visit(node.discriminant, scope);
      for (const switchCase of node.cases) visit(switchCase, switchScope);
      return;
    }

    if (node.type === "CatchClause") {
      const catchScope = createScope(scope);
      for (const name of bindingNames(node.param)) {
        declareBinding(catchScope, name, "parameter");
      }
      if (node.param !== null) visit(node.param, catchScope);
      visit(node.body, catchScope);
      return;
    }

    if (node.type === "VariableDeclaration") {
      predeclareVariable(scope, node);
      const target = node.kind === "var" ? scope.functionScope : scope;
      for (const declarator of node.declarations) {
        nodeScopes.set(declarator, scope);
        visit(declarator.id, scope);
        if (declarator.init !== null) {
          if (declarator.id.type === "Identifier") {
            appendBindingEvent(
              target.bindings.get(declarator.id.name),
              declarator.init,
              scope,
            );
          } else if (declarator.id.type === "ObjectPattern") {
            for (const property of declarator.id.properties) {
              if (property.type === "RestElement") {
                for (const name of bindingNames(property.argument)) {
                  appendBindingEvent(
                    target.bindings.get(name),
                    declarator.init,
                    scope,
                    "=",
                    undefined,
                    true,
                  );
                }
                continue;
              }
              const propertyName = destructuredPropertyName(property, scope);
              if (propertyName === undefined) continue;
              for (const name of bindingNames(property.value)) {
                appendBindingEvent(
                  target.bindings.get(name),
                  declarator.init,
                  scope,
                  "=",
                  propertyName,
                );
              }
            }
          }
          visit(declarator.init, scope);
        }
      }
      return;
    }

    if (
      node.type === "AssignmentExpression" &&
      node.left.type === "Identifier" &&
      ["&&=", "=", "+=", "??=", "||="].includes(node.operator)
    ) {
      const binding = resolveBinding(scope, node.left.name);
      if (
        binding.found &&
        (binding.value.kind === "let" || binding.value.kind === "var")
      ) {
        appendBindingEvent(binding.value, node.right, scope, node.operator);
      }
    } else if (
      node.type === "AssignmentExpression" &&
      node.left.type === "ObjectPattern" &&
      node.operator === "="
    ) {
      for (const property of node.left.properties) {
        const names = bindingNames(
          property.type === "RestElement" ? property.argument : property.value,
        );
        const propertyName = property.type === "RestElement"
          ? undefined
          : destructuredPropertyName(property, scope);
        if (property.type !== "RestElement" && propertyName === undefined) continue;
        for (const name of names) {
          const binding = resolveBinding(scope, name);
          if (
            binding.found &&
            (binding.value.kind === "let" || binding.value.kind === "var")
          ) {
            appendBindingEvent(
              binding.value,
              node.right,
              scope,
              "=",
              propertyName,
              property.type === "RestElement",
            );
          }
        }
      }
    }

    for (const child of childNodes(node)) visit(child, scope);
  };

  visit(program, programScope);
  return { nodeScopes, programScope };
}

const PROPERTY_API_ARGUMENT = Object.freeze({
  Object: new Map([
    ["defineProperty", 1],
    ["getOwnPropertyDescriptor", 1],
    ["hasOwn", 1],
  ]),
  Reflect: new Map([
    ["defineProperty", 1],
    ["deleteProperty", 1],
    ["get", 1],
    ["getOwnPropertyDescriptor", 1],
    ["has", 1],
    ["set", 1],
  ]),
});
const PROPERTY_API_METHODS = new Set([
  ...PROPERTY_API_ARGUMENT.Object.keys(),
  ...PROPERTY_API_ARGUMENT.Reflect.keys(),
]);
const PROPERTY_API_OVERFLOW = Symbol("property-api-overflow");
const PROPERTY_API_ADAPTER_LIMIT = 8;
const PROPERTY_API_ARGUMENT_LIMIT = 16;

function directPropertyApi(propertyArgument) {
  return { kind: "direct", propertyArgument };
}

function propertyApiIdentity(api) {
  if (api?.kind === "direct") return `direct:${api.propertyArgument}`;
  if (api?.kind === "array") {
    return `array:${api.arrayArgument}:${api.propertyArgument}`;
  }
  if (["bind", "bound", "bound-array", "bound-call"].includes(api?.kind)) {
    const argumentsIdentity = (api.boundArgs ?? [])
      .map(({ node }) => `${node?.type}:${node?.start}:${node?.end}`)
      .join(",");
    return [
      api.kind,
      propertyApiIdentity(api.api),
      api.adapterDepth,
      api.arrayArgument,
      api.overflow,
      argumentsIdentity,
    ].join(":");
  }
  return api?.kind;
}

function mergePropertyApis(apis) {
  let resolved;
  for (const candidate of apis) {
    if (candidate === PROPERTY_API_OVERFLOW) return candidate;
    if (candidate === undefined) continue;
    if (
      resolved !== undefined &&
      propertyApiIdentity(resolved) !== propertyApiIdentity(candidate)
    ) return PROPERTY_API_OVERFLOW;
    resolved = candidate;
  }
  return resolved;
}

function staticBindingEvents(binding) {
  return binding?.kind === "const" || binding?.kind === "let" || binding?.kind === "var"
    ? binding.events
    : undefined;
}

function memberName(node, scope) {
  if (node?.type !== "MemberExpression" && node?.type !== "OptionalMemberExpression") {
    return undefined;
  }
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  const values = staticPropertyValues(node.property, scope);
  if (values.overflow) return PROPERTY_API_OVERFLOW;
  return values.values.size !== 1 ? undefined : [...values.values][0];
}

function trustedGlobalName(node, scope, budget = STATIC_BINDING_BUDGET, seen = new Set()) {
  if (budget < 1) return PROPERTY_API_OVERFLOW;
  if (node === null || typeof node !== "object") return undefined;
  if (node.type === "Identifier") {
    const binding = resolveBinding(scope, node.name);
    if (
      !binding.found &&
      (node.name === "Object" || node.name === "Reflect" || node.name === "globalThis")
    ) return node.name;
    if (!binding.found || binding.value === undefined) return undefined;
    if (seen.has(binding.value)) return undefined;
    const events = staticBindingEvents(binding.value);
    if (events === undefined || events.length === 0) return undefined;
    if (binding.value.overflow) return PROPERTY_API_OVERFLOW;
    const nextSeen = new Set(seen);
    nextSeen.add(binding.value);
    const roots = new Set();
    for (const event of events) {
      if (event.propertyName !== undefined && !event.namespaceRest) continue;
      const root = trustedGlobalName(event.expression, event.scope, budget - 1, nextSeen);
      if (root === PROPERTY_API_OVERFLOW) return root;
      if (root !== undefined) roots.add(root);
    }
    return roots.size > 1
      ? PROPERTY_API_OVERFLOW
      : [...roots][0];
  }
  if (node.type === "SequenceExpression") {
    const last = node.expressions.at(-1);
    return last === undefined
      ? undefined
      : trustedGlobalName(last, scope, budget - 1, seen);
  }
  if (node.type === "ConditionalExpression" || node.type === "LogicalExpression") {
    const branches = node.type === "ConditionalExpression"
      ? [node.consequent, node.alternate]
      : [node.left, node.right];
    const roots = new Set();
    for (const branch of branches) {
      const root = trustedGlobalName(branch, scope, budget - 1, seen);
      if (root === PROPERTY_API_OVERFLOW) return root;
      if (root !== undefined) roots.add(root);
    }
    return roots.size > 1 ? PROPERTY_API_OVERFLOW : [...roots][0];
  }
  if (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") {
    const root = trustedGlobalName(node.object, scope, budget - 1, seen);
    if (root === PROPERTY_API_OVERFLOW) return root;
    const name = memberName(node, scope);
    if (root === "globalThis" && (name === "Object" || name === "Reflect")) return name;
  }
  if ([
    "ParenthesizedExpression",
    "TSAsExpression",
    "TSNonNullExpression",
    "TSSatisfiesExpression",
    "TSTypeAssertion",
  ].includes(node.type)) {
    return trustedGlobalName(node.expression, scope, budget - 1, seen);
  }
  return undefined;
}

function propertyApi(node, scope, budget = STATIC_BINDING_BUDGET, seen = new Set()) {
  if (budget < 1) return PROPERTY_API_OVERFLOW;
  if (node === null || typeof node !== "object") return undefined;
  if (node.type === "CallExpression" || node.type === "OptionalCallExpression") {
    const factory = propertyApi(node.callee, scope, budget, seen);
    if (factory === PROPERTY_API_OVERFLOW) return factory;
    if (factory?.kind !== "bind") return undefined;
    const boundNodes = node.arguments.slice(1);
    const boundArgs = [
      ...factory.boundArgs,
      ...boundNodes.map((argument) => ({ node: argument, scope })),
    ];
    return {
      api: factory.api,
      adapterDepth: factory.adapterDepth,
      boundArgs,
      kind: "bound",
      overflow: factory.overflow || boundArgs.length > PROPERTY_API_ARGUMENT_LIMIT,
    };
  }
  if (node.type === "Identifier") {
    const binding = resolveBinding(scope, node.name);
    if (!binding.found || binding.value === undefined) return undefined;
    if (seen.has(binding.value)) return undefined;
    const events = staticBindingEvents(binding.value);
    if (events === undefined || events.length === 0) return undefined;
    if (binding.value.overflow) return PROPERTY_API_OVERFLOW;
    const nextSeen = new Set(seen);
    nextSeen.add(binding.value);
    const candidates = [];
    for (const event of events) {
      let candidate;
      if (event.propertyName !== undefined) {
        if (event.propertyName === PROPERTY_API_OVERFLOW) return PROPERTY_API_OVERFLOW;
        const root = trustedGlobalName(
          event.expression,
          event.scope,
          budget - 1,
          nextSeen,
        );
        if (root === PROPERTY_API_OVERFLOW) return root;
        const propertyArgument = PROPERTY_API_ARGUMENT[root]?.get(event.propertyName);
        candidate = propertyArgument === undefined
          ? undefined
          : directPropertyApi(propertyArgument);
      } else {
        candidate = propertyApi(event.expression, event.scope, budget - 1, nextSeen);
      }
      candidates.push(candidate);
    }
    return mergePropertyApis(candidates);
  }
  if (node.type === "SequenceExpression") {
    const last = node.expressions.at(-1);
    return last === undefined
      ? undefined
      : propertyApi(last, scope, budget - 1, seen);
  }
  if (node.type === "ConditionalExpression" || node.type === "LogicalExpression") {
    const branches = node.type === "ConditionalExpression"
      ? [node.consequent, node.alternate]
      : [node.left, node.right];
    return mergePropertyApis(
      branches.map((branch) => propertyApi(branch, scope, budget - 1, seen)),
    );
  }
  if ([
    "ParenthesizedExpression",
    "TSAsExpression",
    "TSNonNullExpression",
    "TSSatisfiesExpression",
    "TSTypeAssertion",
  ].includes(node.type)) {
    return propertyApi(node.expression, scope, budget - 1, seen);
  }
  if (node.type !== "MemberExpression" && node.type !== "OptionalMemberExpression") {
    return undefined;
  }
  const method = memberName(node, scope);
  if (method === PROPERTY_API_OVERFLOW) return method;
  if (method === "propertyIsEnumerable") {
    return directPropertyApi(0);
  }
  if (method === "call" || method === "bind" || method === "apply") {
    const target = propertyApi(node.object, scope, budget, seen);
    if (target === PROPERTY_API_OVERFLOW) return target;
    if (target?.kind === "direct" || target?.kind === "bound") {
      const api = target.kind === "direct" ? target : target.api;
      const boundArgs = target.kind === "direct" ? [] : target.boundArgs;
      const adapterDepth = (target.kind === "direct" ? 0 : target.adapterDepth) + 1;
      const overflow = (target.kind === "bound" && target.overflow) ||
        adapterDepth > PROPERTY_API_ADAPTER_LIMIT;
      if (method === "bind") {
        return { adapterDepth, api, boundArgs, kind: "bind", overflow };
      }
      if (target.kind === "bound") {
        return method === "apply"
          ? {
            adapterDepth,
            api,
            arrayArgument: 1,
            boundArgs,
            kind: "bound-array",
            overflow,
          }
          : { adapterDepth, api, boundArgs, kind: "bound-call", overflow };
      }
      return method === "apply"
        ? { arrayArgument: 1, kind: "array", propertyArgument: target.propertyArgument }
        : directPropertyApi(target.propertyArgument + 1);
    }
  }
  if (method === "hasOwnProperty") {
    const prototype = node.object;
    const prototypeName = memberName(prototype, scope);
    if (prototypeName === PROPERTY_API_OVERFLOW) return prototypeName;
    if (
      prototypeName === "prototype" &&
      trustedGlobalName(prototype.object, scope, budget - 1, seen) === "Object"
    ) return directPropertyApi(0);
  }
  if (!PROPERTY_API_METHODS.has(method) && method !== "apply") return undefined;
  const root = trustedGlobalName(node.object, scope, budget - 1, seen);
  if (root === PROPERTY_API_OVERFLOW) {
    return method === "apply" ? undefined : root;
  }
  if (root === "Reflect" && method === "apply") return { kind: "reflect-apply" };
  const propertyArgument = PROPERTY_API_ARGUMENT[root]?.get(method);
  return propertyArgument === undefined ? undefined : directPropertyApi(propertyArgument);
}

function staticArrayArguments(
  node,
  scope,
  budget = STATIC_BINDING_BUDGET,
  seen = new Set(),
) {
  if (budget < 1) return { arrays: [], overflow: true };
  if (node === null || typeof node !== "object") return { arrays: [], overflow: false };
  if (node.type === "ArrayExpression") {
    return { arrays: [{ elements: node.elements, scope }], overflow: false };
  }
  if (node.type === "Identifier") {
    const binding = resolveBinding(scope, node.name);
    if (!binding.found || binding.value === undefined || seen.has(binding.value)) {
      return { arrays: [], overflow: false };
    }
    const events = staticBindingEvents(binding.value);
    if (events === undefined || events.length === 0) return { arrays: [], overflow: false };
    const nextSeen = new Set(seen);
    nextSeen.add(binding.value);
    const arrays = [];
    let overflow = binding.value.overflow;
    for (const event of events) {
      if (event.propertyName !== undefined || event.namespaceRest || event.operator !== "=") {
        continue;
      }
      const result = staticArrayArguments(
        event.expression,
        event.scope,
        budget - 1,
        nextSeen,
      );
      overflow ||= result.overflow;
      for (const array of result.arrays) {
        if (arrays.length >= STATIC_VALUE_LIMIT) overflow = true;
        else arrays.push(array);
      }
    }
    return { arrays, overflow };
  }
  if (node.type === "ConditionalExpression" || node.type === "LogicalExpression") {
    const branches = node.type === "ConditionalExpression"
      ? [node.consequent, node.alternate]
      : [node.left, node.right];
    const arrays = [];
    let overflow = false;
    for (const branch of branches) {
      const result = staticArrayArguments(branch, scope, budget - 1, seen);
      overflow ||= result.overflow;
      for (const array of result.arrays) {
        if (arrays.length >= STATIC_VALUE_LIMIT) overflow = true;
        else arrays.push(array);
      }
    }
    return { arrays, overflow };
  }
  if (node.type === "SequenceExpression") {
    const last = node.expressions.at(-1);
    return last === undefined
      ? { arrays: [], overflow: false }
      : staticArrayArguments(last, scope, budget - 1, seen);
  }
  if ([
    "ParenthesizedExpression",
    "TSAsExpression",
    "TSNonNullExpression",
    "TSSatisfiesExpression",
    "TSTypeAssertion",
  ].includes(node.type)) {
    return staticArrayArguments(node.expression, scope, budget - 1, seen);
  }
  return { arrays: [], overflow: false };
}

function staticArrayPropertyIsSensitive(node, scope, propertyArgument) {
  const result = staticArrayArguments(node, scope);
  if (result.overflow) return true;
  for (const array of result.arrays) {
    const prefix = array.elements.slice(0, propertyArgument + 1);
    if (prefix.some((element) => element?.type === "SpreadElement")) continue;
    const argument = array.elements[propertyArgument];
    if (
      argument !== null &&
      argument !== undefined &&
      argument.type !== "ArgumentPlaceholder" &&
      staticValuesAreSensitive(staticPropertyValues(argument, array.scope))
    ) return true;
  }
  return false;
}

function propertyArgumentListIsSensitive(argumentsList, propertyArgument) {
  if (argumentsList.length > PROPERTY_API_ARGUMENT_LIMIT) return true;
  const prefix = argumentsList.slice(0, propertyArgument + 1);
  if (prefix.some(({ node }) => node?.type === "SpreadElement")) return false;
  const argument = argumentsList[propertyArgument];
  return argument !== undefined &&
    argument.node?.type !== "ArgumentPlaceholder" &&
    staticValuesAreSensitive(staticPropertyValues(argument.node, argument.scope));
}

function combinedPropertyArgumentIsSensitive(boundArgs, callArguments, scope, propertyArgument) {
  return propertyArgumentListIsSensitive([
    ...boundArgs,
    ...callArguments.map((node) => ({ node, scope })),
  ], propertyArgument);
}

function boundStaticArrayPropertyIsSensitive(boundArgs, node, scope, propertyArgument) {
  const result = staticArrayArguments(node, scope);
  if (result.overflow) return true;
  for (const array of result.arrays) {
    if (propertyArgumentListIsSensitive([
      ...boundArgs,
      ...array.elements.map((element) => ({ node: element, scope: array.scope })),
    ], propertyArgument)) return true;
  }
  return false;
}

function sensitivePropertyApiCall(node, scope) {
  if (node?.type !== "CallExpression" && node?.type !== "OptionalCallExpression") return false;
  const api = propertyApi(node.callee, scope);
  if (api === PROPERTY_API_OVERFLOW) return true;
  if (api === undefined) return false;
  if (api.kind === "bind") return false;
  if (api.kind === "bound") {
    if (api.overflow) return true;
    return combinedPropertyArgumentIsSensitive(
      api.boundArgs,
      node.arguments,
      scope,
      api.api.propertyArgument,
    );
  }
  if (api.kind === "bound-call") {
    if (api.overflow) return true;
    return combinedPropertyArgumentIsSensitive(
      api.boundArgs,
      node.arguments.slice(1),
      scope,
      api.api.propertyArgument,
    );
  }
  if (api.kind === "bound-array") {
    if (api.overflow) return true;
    const argumentsNode = node.arguments[api.arrayArgument];
    return argumentsNode !== undefined &&
      argumentsNode.type !== "SpreadElement" &&
      boundStaticArrayPropertyIsSensitive(
        api.boundArgs,
        argumentsNode,
        scope,
        api.api.propertyArgument,
      );
  }
  if (api.kind === "reflect-apply") {
    const targetNode = node.arguments[0];
    const argumentsNode = node.arguments[2];
    if (
      targetNode === undefined ||
      argumentsNode === undefined ||
      targetNode.type === "SpreadElement" ||
      argumentsNode.type === "SpreadElement"
    ) return false;
    const target = propertyApi(targetNode, scope);
    if (target === PROPERTY_API_OVERFLOW) return true;
    if (target?.kind === "bound") {
      return target.overflow || boundStaticArrayPropertyIsSensitive(
        target.boundArgs,
        argumentsNode,
        scope,
        target.api.propertyArgument,
      );
    }
    return target?.kind === "direct" &&
      staticArrayPropertyIsSensitive(argumentsNode, scope, target.propertyArgument);
  }
  if (api.kind === "array") {
    const argumentsNode = node.arguments[api.arrayArgument];
    return argumentsNode !== undefined &&
      argumentsNode.type !== "SpreadElement" &&
      staticArrayPropertyIsSensitive(argumentsNode, scope, api.propertyArgument);
  }
  if (api.kind !== "direct" || api.propertyArgument >= node.arguments.length) return false;
  const argument = node.arguments[api.propertyArgument];
  if (argument?.type === "SpreadElement" || argument?.type === "ArgumentPlaceholder") {
    return false;
  }
  return staticValuesAreSensitive(staticPropertyValues(argument, scope));
}

// The conversation UI's regexp converter indexes this literal to translate
// POSIX [:graph:] and [:print:]. Only skip the two immutable ASCII ranges;
// the lookup expression and the rest of the module must still be scanned.
function isPosixAsciiTable(node, parent) {
  if (node.type !== "ObjectExpression" || node.properties.length !== 2 ||
      parent?.type !== "MemberExpression" || parent.object !== node ||
      !parent.computed || parent.property.type !== "Identifier") return false;
  return node.properties.every((property, index) =>
    property.type === "ObjectProperty" && !property.computed && !property.shorthand &&
    property.key.type === "Identifier" && property.key.name === (index === 0 ? "graph" : "print") &&
    property.value.type === "TemplateLiteral" && property.value.expressions.length === 0 &&
    property.value.quasis[0].value.raw === (index === 0 ? "!-~" : " -~")
  );
}

function rendererContainsWorkflowMaterial(source) {
  const tree = parseJavaScript(source, {
    plugins: ["typescript", "jsx"],
    sourceType: "unambiguous",
  });
  const { nodeScopes, programScope } = buildLexicalAnalysis(tree.program);
  const pending = [{ node: tree.program, parent: undefined }];
  while (pending.length > 0) {
    const { node, parent } = pending.pop();
    if (node === null || typeof node !== "object") continue;
    if (isPosixAsciiTable(node, parent)) continue;
    const scope = nodeScopes.get(node) ?? programScope;
    if (
      node.type === "Identifier" &&
      RENDERER_SENSITIVE_NAMES.has(normalizedName(node.name))
    ) return true;
    if (sensitiveProperty(node, scope)) return true;
    if (sensitivePropertyApiCall(node, scope)) return true;
    if (
      node.type === "StringLiteral" &&
      (
        ([
          "ClassAccessorProperty",
          "ClassMethod",
          "ClassProperty",
          "ObjectMethod",
          "ObjectProperty",
        ].includes(parent?.type) && parent.key === node) ||
        (["MemberExpression", "OptionalMemberExpression"].includes(parent?.type) &&
          parent.property === node)
      ) &&
      RENDERER_SENSITIVE_NAMES.has(normalizedName(node.value))
    ) return true;

    for (const child of childNodes(node)) {
      pending.push({ node: child, parent: node });
    }
  }
  return false;
}

export function assertNoWorkflowProviderPackageMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  const source = Buffer.from(bytes).toString("utf8");
  if (/^out\/renderer\/.*\.(?:c|m)?js$/iu.test(normalizedPath)) {
    if (rendererContainsWorkflowMaterial(source)) {
      throw new Error(`${normalizedPath}: forbidden Renderer workflow material`);
    }
  } else if (
    /^out\/renderer\/.*\.html$/iu.test(normalizedPath) &&
    /(?:credential[_-]?ref|node[_-]?info[_-]?list|remote[_-]?workflow[_-]?ref|\bgraph\b)/iu.test(source)
  ) {
    throw new Error(`${normalizedPath}: forbidden Renderer workflow material`);
  }
}
