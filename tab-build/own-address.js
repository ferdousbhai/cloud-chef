import { parseAst } from '@rolldown/browser/parseAst';

export function folderOf(file) {
  return file.slice(0, file.lastIndexOf('/')) || '/';
}

/** Gives each module its own address in the project, which bundling takes away, and `import()` of a computed name. */
export const ownAddress = {
  name: 'tab-build:own-address',
  transform: {
    order: 'pre',
    handler(code, id) {
      const file = id.replace(/\?.*$/, '');
      if (!/\.[cm]?[jt]sx?$/.test(file) || !/import\.meta|__dirname|__filename|\bimport\s*\(/.test(code)) {
        return null;
      }
      const address = JSON.stringify(`file://${file}`);
      const values = { dirname: JSON.stringify(folderOf(file)), filename: JSON.stringify(file), url: address };
      // Functions whose text goes into what is built, as Vite's preload does: `import.meta` there is the site's.
      const asText = new Set([...code.matchAll(/([\w$]+)\.toString\(\)/g)].map(([, name]) => name));
      const edits = [];
      const declared = new Set();
      const mentioned = [];
      const walk = (node, parent, key) => {
        if (Array.isArray(node)) {
          node.forEach((child) => walk(child, parent, key));
          return;
        }
        if (!node?.type) {
          return;
        }
        if (node.type === 'FunctionDeclaration' && asText.has(node.id?.name)) {
          return;
        }
        if (node.type === 'MemberExpression' && node.object.type === 'MetaProperty' && !node.computed) {
          const value =
            node.property.name === 'resolve'
              ? `globalThis.tabBuild.resolveFrom(${address})`
              : values[node.property.name];
          if (value) {
            edits.push([node.start, node.end, value]);
          }
          return;
        }
        if (node.type === 'ImportExpression' && node.source.type !== 'Literal') {
          edits.push([node.start, node.source.start, `globalThis.tabBuild.importFrom(${address})(`]);
        }
        if (node.type === 'Identifier' && (node.name === '__dirname' || node.name === '__filename')) {
          if ((parent.type === 'VariableDeclarator' && key === 'id') || key === 'params') {
            declared.add(node.name);
          } else if (!['MemberExpression', 'Property'].includes(parent.type) || key === 'value' || key === 'object') {
            mentioned.push(node);
          }
        }
        for (const [name, child] of Object.entries(node)) {
          walk(child, node, name);
        }
      };
      walk(parseAst(code, { lang: /\.[cm]?tsx?$/.test(file) ? 'tsx' : 'jsx' }, file), {}, '');
      for (const { end, name, start } of mentioned) {
        if (!declared.has(name)) {
          edits.push([start, end, values[name.replaceAll('_', '')]]);
        }
      }
      edits.sort(([left], [right]) => right - left);
      return edits.reduce((text, [start, end, value]) => text.slice(0, start) + value + text.slice(end), code);
    },
  },
};
