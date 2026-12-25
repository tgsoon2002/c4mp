import type { ImportRule } from './kit';

/** The `#include` rule shared by the C-family packs: `"a/b.h"` gives `a/b.h`, `<vector>` keeps its angle brackets. */
export const INCLUDE_RULES: Record<string, ImportRule> = {
  preproc_include: {
    hits(node) {
      const pathNode = node.childForFieldName('path');
      if (pathNode?.type === 'string_literal') return [{ spec: pathNode.text.slice(1, -1) }];
      if (pathNode?.type === 'system_lib_string') return [{ spec: pathNode.text }];
      return [];
    },
  },
};
