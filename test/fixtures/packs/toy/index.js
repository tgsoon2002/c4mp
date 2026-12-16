'use strict';
// Test pack (LP-4a b1056, test/pack-loader.test.ts): the language 'toy' (.toy files), parsed with the python grammar
// and outlined with the rules of the built-in python outline (src/languages/python/outline.ts) for classes, methods,
// functions, decorated definitions, module values and nested functions; stubs and @overload are left out (the test
// files have none). Like every pack it requires nothing from c4mp: it gets the kit from the host.

function nestedName(node) {
  const def = node.type === 'decorated_definition' ? node.childForFieldName('definition') : node;
  return def && def.type === 'function_definition' ? (def.childForFieldName('name') && def.childForFieldName('name').text) || null : null;
}

function outline(tree, file, code, host) {
  const out = host.createOutlineBuilder('toy-outline', tree, file, code);

  function method(node, def, className) {
    const name = def.childForFieldName('name');
    if (name && name.text) out.add(`${className}.${name.text}`, 'method', node);
  }

  function classBody(classNode, className) {
    const body = classNode.childForFieldName('body');
    if (!body) return;
    for (const child of body.children) {
      if (child.type === 'decorated_definition') {
        const def = child.childForFieldName('definition');
        if (def && def.type === 'function_definition') method(child, def, className);
      } else if (child.type === 'function_definition') {
        method(child, child, className);
      }
    }
  }

  function addClass(node, def) {
    const name = def.childForFieldName('name');
    if (name && name.text) {
      out.add(name.text, 'class', node);
      classBody(def, name.text);
    }
  }

  function addFunction(def) {
    const name = def.childForFieldName('name');
    if (name && name.text) out.add(name.text, 'function', def);
  }

  for (const child of tree.rootNode.children) {
    if (child.type === 'decorated_definition') {
      const def = child.childForFieldName('definition');
      if (def && def.type === 'class_definition') addClass(child, def);
      else if (def && def.type === 'function_definition') addFunction(def);
    } else if (child.type === 'class_definition') {
      addClass(child, child);
    } else if (child.type === 'function_definition') {
      addFunction(child);
    } else if (child.type === 'expression_statement') {
      const a = child.namedChild(0);
      if (a && a.type === 'assignment') {
        const left = a.childForFieldName('left');
        if (left && left.type === 'identifier' && a.childForFieldName('right')) out.addValue(left.text, child);
      }
    }
  }
  return out.finish({ scopes: ['function_definition', 'lambda'], skip: ['class_definition'], nameOf: nestedName });
}

module.exports = {
  apiVersion: 1,
  create(host) {
    return [{
      id: 'toy',
      extensions: ['.toy'],
      lineComment: ['#'],
      grammar: host.grammar('python'),
      smoke: [{ grammar: 'python', want: ['function_definition', 'class_definition'],
        snippet: 'def add(x, y):\n    return x + y\n\nclass Box:\n    def size(self):\n        return 1\n' }],
      outline: (tree, file, code) => outline(tree, file, code, host),
      outlineTypes: false,
    }];
  },
};
