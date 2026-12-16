import * as fs from 'fs';
import * as path from 'path';
import { tmpDir } from './tmp';

// b902b: a copy of the layers-claim fixture whose plan claims FOLDERS: Orders claims api/src/, Store claims api/src/data/.
// `docs/` exists and nothing claims it; `api/src/deep/more/` sits under the api/src/ claim.
const PLAN = `specification {
  element system
  element container
  element component
}

model {
  shop = system 'Shop' {
    api = container 'Api' {
      orders = component 'Orders' {
        link ../api/src/ 'api sources'
      }
      store = component 'Store' {
        link ../api/src/data/ 'price storage'
      }
    }
    web = container 'Web' {
      pages = component 'Pages' {
        link ../web/src/page.ts#renderPage 'Page renderer'
      }
    }
  }

  shop.web.pages -> shop.api.orders 'places orders'
}
`;

/** Returns the repo folder: a temp copy under tmpDir (TR-7), removed after the test file, so callers do no cleanup. */
export function folderClaimRepo(): { repo: string } {
  const tmp = tmpDir('c4pm-folderclaim-');
  const repo = path.join(tmp, 'layers-claim');
  fs.cpSync(path.join(__dirname, '..', 'fixtures', 'layers-claim'), repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'c4', 'plan.c4'), PLAN);
  fs.mkdirSync(path.join(repo, 'api/src/data'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'api/src/data/prices.ts'), 'export const prices = 1;\n');
  fs.mkdirSync(path.join(repo, 'api/src/deep/more'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'docs'));
  return { repo };
}
