import path from 'path';
import { buildView } from '../src/page/html';
import { runViewerScripts } from './helpers/viewer-harness';

// P14-I6: relative zoom clamp of the camera, run in the shared fake DOM / canvas harness (TR-5 b363: was a private copy).

// ---------- camera relative zoom tests ----------

interface TreeNode { scale?: number; children?: TreeNode[] }
interface CamApi {
  MAX_S: number;
  maxS: () => number;
  focusNode: () => unknown;
  zoomAt: (px: number, py: number, k: number, animate: boolean) => void;
}
interface StateApi { map: { cam: { s: number; tx: number; ty: number } } }

function loadPage(): { cam: CamApi; state: StateApi; root: TreeNode } {
  const { html } = buildView({ repo: path.join(__dirname, 'fixtures/sample') });
  const { sandbox } = runViewerScripts(html);
  const cam = sandbox.C4PM_CAM as CamApi;
  const state = sandbox.C4PM_STATE as StateApi;
  const data = sandbox.C4PM_DATA as { root: TreeNode };
  return { cam, state, root: data.root };
}

function setScaleOnAll(n: TreeNode, scale: number): void {
  n.scale = scale;
  for (const c of n.children ?? []) setScaleOnAll(c, scale);
}

function deleteScaleOnAll(n: TreeNode): void {
  delete n.scale;
  for (const c of n.children ?? []) deleteScaleOnAll(c);
}

describe('viewer-camera-rel: relative zoom clamp (P14-I6)', () => {
  test('tree without scale: maxS is MAX_S and zoom-in clamps to 14', () => {
    // layoutView now sets node.scale on every node, so remove it to test the no-scale path.
    const { cam, state, root } = loadPage();
    deleteScaleOnAll(root);
    expect(cam.focusNode()).not.toBeNull();
    expect(cam.maxS()).toBe(14);
    cam.zoomAt(600, 400, 1000, false);
    expect(state.map.cam.s).toBe(14);
  });

  test('deep focus with scale 0.001: maxS is 14000 and zoom-in passes 14', () => {
    const { cam, state, root } = loadPage();
    setScaleOnAll(root, 0.001);
    expect(cam.focusNode()).not.toBeNull();
    expect(cam.maxS()).toBeCloseTo(14000, 6);
    cam.zoomAt(600, 400, 1000, false);
    expect(state.map.cam.s).toBeGreaterThan(14);
  });

  test('no node in focus: maxS is 14 even when scale is set', () => {
    const { cam, state, root } = loadPage();
    setScaleOnAll(root, 0.001);
    state.map.cam = { s: 1, tx: -1e9, ty: 0 };
    expect(cam.focusNode()).toBeNull();
    expect(cam.maxS()).toBe(14);
  });
});
