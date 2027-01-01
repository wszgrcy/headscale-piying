import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  api,
  checkBtn,
  columnBox,
  expectVisible,
  fieldset,
  getPolicy,
  login,
  overlay,
  pickInto,
  resetPolicyToSeed,
  toastSuccess,
} from '../helpers';

/** Tests for the Graph tab (graph editing) on the ACL page */

const graph = (page: Page) => page.locator('div[type="acl-graph"]');
const tabButton = (page: Page, name: string) => page.getByText(name, { exact: true }).first();
/** Context menu items: located via stable data-ctx action markers (e2e does not assert menu copy, which changes often) */
const ctxMenuItem = (page: Page, action: string) =>
  overlay(page).locator(`button[data-ctx="${action}"]`);

/** option labels of every select inside the dialog overlay (index prefix stripped), in DOM order */
const selOptions = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.cdk-overlay-pane select')].map((s) =>
      [...(s as HTMLSelectElement).options].map((o) =>
        o.textContent!.replace(/^\d+:\s*/, '').trim(),
      ),
    ),
  );

type Point = { x: number; y: number };

/**
 * Screen point on an edge hit path, sampled along the stroke via getPointAtLength + getScreenCTM.
 * `unoccluded` = the point is covered by the hit path itself (no node card on top). Returns null when
 * the path is missing, and when `unoccluded` and every sample is covered by a card.
 */
function edgePathPoint(page: Page, edgeId: string, unoccluded: boolean): Promise<Point | null> {
  return page.evaluate(
    ({ id, free }) => {
      const p = document.querySelector(`path.xy-edge-hit[data-xy-edge-id="${id}"]`);
      if (!(p instanceof SVGPathElement)) return null;
      const len = p.getTotalLength();
      const at = (t: number): Point => {
        const q = p.getPointAtLength(len * t);
        const m = p.getScreenCTM()!;
        return { x: m.a * q.x + m.c * q.y + m.e, y: m.b * q.x + m.d * q.y + m.f };
      };
      const ts = [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7, 0.25, 0.75];
      if (free) {
        for (const t of ts) {
          const pt = at(t);
          if (document.elementFromPoint(pt.x, pt.y)?.classList.contains('xy-edge-hit')) return pt;
        }
        return null;
      }
      return at(ts[0]);
    },
    { id: edgeId, free: unoccluded },
  );
}

/**
 * Right-click an edge to open its menu, then assert one menu item is visible.
 *
 * The layout (and so which card covers the stroke) depends on the seeded tailnet, so a real
 * right-click is attempted at an unoccluded point on the stroke, retried while the graph settles.
 * If every sample stays covered, the contextmenu event is dispatched on the hit path itself: the
 * app handler only reads clientX/Y from the event, so the menu opens at a point on the stroke even
 * when a card sits on top of it. (The fallback also covers the case where a real click lands on a
 * node card and opens the wrong menu.)
 */
async function openEdgeMenuAt(page: Page, edgeId: string, wantItem: string) {
  const path = graph(page).locator(`path.xy-edge-hit[data-xy-edge-id="${edgeId}"]`);
  // after a tab switch measured is transiently 0, so edges briefly vanish: wait for the path to render back
  await expect(path).toBeAttached({ timeout: 5000 });
  // an open menu's transparent backdrop covers the whole viewport, so a right-click for the next menu
  // lands on the backdrop: close whatever is open before scanning
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  let pt: Point | null = null;
  for (let i = 0; i < 15 && !pt; i++) {
    pt = await edgePathPoint(page, edgeId, true);
    if (!pt) await page.waitForTimeout(200);
  }
  if (pt) {
    await page.mouse.click(pt.x, pt.y, { button: 'right' });
    if (await ctxMenuItem(page, wantItem).isVisible().catch(() => false)) return;
    // the click landed on a card that covers the stroke: the menu that opened is the wrong one
    await page.keyboard.press('Escape');
  }
  const mid = (await edgePathPoint(page, edgeId, false))!;
  expect(mid, `edge ${edgeId} has no path to open a menu on`).toBeTruthy();
  await path.dispatchEvent('contextmenu', { clientX: mid.x, clientY: mid.y });
  await expectVisible(ctxMenuItem(page, wantItem));
}

/** Right-click the seed rule's dst edge (* -> *:* , id d:0:*) and assert its Set ports item */
async function openDstEdgeMenu(page: Page) {
  await openEdgeMenuAt(page, 'd:0:*', 'edge-port');
}

/** Find blank points on the canvas that hit the pane directly (not covered by any node/edge), for triggering the canvas right-click menu.
 * Call again after creating a node to exclude the just-placed card */
async function blankPanePoints(page: Page, count = 1): Promise<{ x: number; y: number }[]> {
  return page.evaluate((n) => {
    const pane = document
      .querySelector('div[type="acl-graph"] .xy-pane')!
      .getBoundingClientRect();
    const out: { x: number; y: number }[] = [];
    for (let dy = 20; dy < pane.height - 20 && out.length < n; dy += 40) {
      for (let dx = 20; dx < pane.width - 20 && out.length < n; dx += 40) {
        const x = pane.left + dx;
        const y = pane.top + dy;
        if (document.elementFromPoint(x, y)?.classList.contains('xy-pane')) out.push({ x, y });
      }
    }
    return out;
  }, count);
}

/**
 * Open a pane-context menu at a blank spot and click one of its items. A node can slide onto the chosen
 * spot while the fit animation settles, so the spot is re-scanned and the right-click retried; the last
 * attempt dispatches contextmenu on the pane itself (the pane handler only reads the event coordinates).
 */
async function paneMenu(page: Page, action: string) {
  await page.waitForTimeout(600); // initial fit must settle before scanning
  const item = ctxMenuItem(page, action);
  for (let i = 0; i < 4; i++) {
    const [spot] = await blankPanePoints(page);
    expect(spot, 'need a blank pane spot').toBeTruthy();
    await page.mouse.click(spot!.x, spot!.y, { button: 'right' });
    if (await item.isVisible().catch(() => false)) {
      await item.click();
      return;
    }
    await page.waitForTimeout(300);
  }
  const [spot] = await blankPanePoints(page);
  expect(spot, 'need a blank pane spot').toBeTruthy();
  await graph(page)
    .locator('.xy-pane')
    .dispatchEvent('contextmenu', { clientX: spot!.x, clientY: spot!.y });
  await expectVisible(item);
  await item.click();
}

async function openGraphTab(page: Page) {
  await tabButton(page, 'Graph').click();
  await expectVisible(graph(page).locator('[data-xy-node-id="rule:0"]'));
}

async function rightClickRule(page: Page, index = 0) {
  await graph(page).locator(`[data-xy-node-id="rule:${index}"]`).click({ button: 'right' });
  await expectVisible(ctxMenuItem(page, 'rule-delete'));
}

/** Open the overlay-select panel to read the current suggestions, then Esc to close (replaces the old datalist assertion on the list attribute) */
async function comboOptions(page: Page, add: Locator): Promise<string[]> {
  await add.click();
  await expectVisible(overlay(page).locator('[data-overlay-option]').first());
  const opts = (await overlay(page).locator('[data-overlay-option]').allInnerTexts()).map((s) =>
    s.trim(),
  );
  await page.keyboard.press('Escape');
  return opts;
}

test.beforeEach(async ({ page }) => {
  await resetPolicyToSeed();
  await login(page);
  await page.goto('/dashboard/acl');
  // Graph is the union's first option -> selected by default; View form assertions in this suite need to switch back to View first
  await tabButton(page, 'View').click();
  await expectVisible(fieldset(page, 'acls'));
});

test.afterEach(async () => {
  await resetPolicyToSeed();
});

/** Drag a connection from node a's right handle to node b's left handle (real mouse path) */
async function dragConnect(page: Page, from: Locator, to: Locator) {
  const a = (await from.locator('.xy-handle--right').boundingBox())!;
  const b = (await to.locator('.xy-handle--left').boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  for (const f of [0.3, 0.6, 0.9]) {
    await page.mouse.move(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, { steps: 6 });
  }
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(250);
}

test.describe('ACL Graph tab', () => {
  test('Graph tab renders the current policy', async ({ page }) => {
    await openGraphTab(page);
    await expectVisible(graph(page).getByText('Rule #1'));
    // seed policy * -> *:* : alias ANY node (overlaps the edge-label * text, take first)
    await expectVisible(graph(page).getByText('*', { exact: true }).first());
    expect(await graph(page).locator('[data-xy-node-id^="al:"]').count()).toBeGreaterThanOrEqual(1);
  });

  test('protocols: any placeholder / single-protocol limit (delete then add) / custom proto number -> check/submit', async ({ page }) => {
    await openGraphTab(page);
    await page.waitForTimeout(350);
    const node = graph(page).locator('[data-xy-node-id="rule:0"]');
    const add = node.locator('overlay-select input');
    // unconfigured: any is only a visual placeholder badge (no ❌); the storage default is any
    await expect(node.locator('[data-proto="any"]')).toBeVisible();
    // suggestion list holds all protocol names (custom proto numbers go through free input)
    const full = await comboOptions(page, add);
    expect(full).toContain('tcp');
    expect(full).toContain('icmp');
    // wheel over the input: must not zoom the canvas
    const vp = graph(page).locator('.xy-viewport');
    const style0 = await vp.getAttribute('style');
    await add.hover();
    await page.mouse.wheel(0, 240);
    expect(await vp.getAttribute('style')).toBe(style0);

    // wheel over the expanded dropdown: the panel lives in a body-level CDK overlay (the canvas pane is not an ancestor), must not zoom the canvas
    await add.click();
    await expectVisible(overlay(page).locator('[data-overlay-option]').first());
    await overlay(page).locator('[data-overlay-option]').first().hover();
    await page.mouse.wheel(0, 240);
    expect(await vp.getAttribute('style')).toBe(style0);
    await page.keyboard.press('Escape');

    // add tcp: placeholder disappears and the input collapses (single protocol: delete first, then add)
    await add.fill('tcp');
    await add.press('Enter');
    await expectVisible(node.locator('[data-proto="tcp"]'));
    await expect(node.locator('[data-proto="any"]')).toHaveCount(0);
    await expect(node.locator('overlay-select')).toHaveCount(0);

    // storage is still the original acl entry with a proto field added (no split); View row count unchanged
    await tabButton(page, 'View').click();
    await expect(columnBox(fieldset(page, 'acls'), 'src')).toHaveCount(1);
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expect.poll(() => getPolicy(), { timeout: 10_000 }).toContain('"proto":"tcp"');
    await tabButton(page, 'Graph').click();

    // chip ❌: back to unconfigured (placeholder + input return); only after removal can icmp be added
    await node.locator('[data-proto="tcp"] button').click();
    await expect(node.locator('[data-proto="any"]')).toBeVisible();
    await add.fill('icmp');
    await add.press('Enter');
    await expectVisible(node.locator('[data-proto="icmp"]'));
  });


  test('right-click copy rule: storage +1 while the graph still merges into one node, edges kept', async ({ page }) => {
    await openGraphTab(page);
    await page.waitForTimeout(350);
    await rightClickRule(page);
    await ctxMenuItem(page, 'rule-copy').click();
    // same-content merge: still 1 rule node on the graph, storage now has 2 entries
    await expect(graph(page).locator('[data-xy-node-id^=\"rule:\"]')).toHaveCount(1);
    await expect(graph(page).locator('path[data-xy-edge-id="s:0:*"]')).toHaveCount(1);
    await tabButton(page, 'View').click();
    await expect(columnBox(fieldset(page, 'acls'), 'src')).toHaveCount(2);
  });

  test('right-click alias: new host then delete definition: node appears first, then disappears', async ({ page }) => {
    await openGraphTab(page);
    await page.waitForTimeout(400);
    const name = 'e2e-host-' + Date.now().toString(36);
    // create host from the canvas menu (with a definition -> only then does the alias menu show the delete-definition item)
    // top-left blank area (after fitView nodes are centered; the center would hit the rule node)
    await graph(page)
      .locator('.xy-pane')
      .click({ button: 'right', position: { x: 30, y: 30 } });
    await ctxMenuItem(page, 'new-host').click();
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill(name);
    await dlg.locator('input:not([type=submit])').nth(1).fill('192.168.99.99');
    await dlg.locator('input[type=submit]').click();
    await expectVisible(graph(page).locator(`[data-xy-node-id="al:${name}"]`));

    // right-click the alias header (the ip editor row stops pointerdown, so aim at the name span) -> delete definition
    await graph(page).locator(`[data-xy-node-id="al:${name}"]`).locator(`span[title="${name}"]`).click({ button: 'right' });
    await ctxMenuItem(page, 'alias-delete-def').click();
    await expect(graph(page).locator(`[data-xy-node-id="al:${name}"]`)).toHaveCount(0);
    expect(await getPolicy()).not.toContain(name);
  });

  test('after right-click delete rule the View form syncs to empty', async ({ page }) => {
    await openGraphTab(page);
    await rightClickRule(page);
    await ctxMenuItem(page, 'rule-delete').click();
    await expect(graph(page).locator('[data-xy-node-id^="rule:"]')).toHaveCount(0);

    // note: Editor no longer overwrites local unsaved values (backend fetch only on first load), but View is still the fastest way to verify here
    await tabButton(page, 'View').click();
    await expect(columnBox(fieldset(page, 'acls'), 'src')).toHaveCount(0);
  });

  test('mode switch: auto-fit keeps every node inside the visible pane', async ({ page }) => {
    await openGraphTab(page);
    const inPane = () =>
      page.evaluate(() => {
        const pane = document
          .querySelector('div[type="acl-graph"] .xy-pane')!
          .getBoundingClientRect();
        const nodes = [...document.querySelectorAll('div[type="acl-graph"] .xy-node')];
        // devices view: every tailnet device is either its own card (dev:x) or a member of a clique
        // (cl:a|b|c) — fully-connected devices merge, so "covered" counts clique members, not cards
        const covered = nodes.reduce((sum, n) => {
          const id = n.getAttribute('data-xy-node-id') ?? '';
          if (id.startsWith('dev:')) return sum + 1;
          if (id.startsWith('cl:')) return sum + id.slice(3).split('|').length;
          return sum;
        }, 0);
        return {
          total: nodes.length,
          covered,
          visible: nodes.filter((n) => {
            const r = n.getBoundingClientRect();
            return r.right > pane.left && r.left < pane.right && r.bottom > pane.top && r.top < pane.bottom;
          }).length,
        };
      });
    // Devices view renders the tailnet. e2e/seed-tailnet.sh registers real tailscale
    // clients, so the seeded count is known and the canvas must cover every device
    // (clique merging is allowed: a fully-connected group collapses into one clique card).
    const ctx = await api();
    const nodeRes = await ctx.get('/api/v1/node');
    const tailnet = ((await nodeRes.json()) as { nodes?: unknown[] }).nodes ?? [];
    await ctx.dispose();
    expect(tailnet.length, 'tailnet must be seeded (see e2e/seed-tailnet.sh)').toBeGreaterThanOrEqual(2);
    const cases: { label: string; min: number; exact?: number }[] = [
      { label: '📱 Devices', min: 2, exact: tailnet.length },
      { label: '🌐 Config', min: 1 },
      { label: '📱 Devices', min: 2, exact: tailnet.length },
    ];
    await page.waitForTimeout(600); // initial fit animation
    for (const { label, min, exact } of cases) {
      await tabButton(page, label).click();
      await page.waitForTimeout(800); // rebuild + fit (200ms animation) must settle
      const s = await inPane();
      // devices view: `min` counts tailnet devices covered (cards + clique members), not card count —
      // a fully-connected tailnet legitimately collapses into one clique card
      if (exact !== undefined) {
        expect(s.covered, `${label}: ${s.covered} devices covered, tailnet has ${tailnet.length}`).toBe(exact);
      } else {
        expect(s.total, `${label}: ${s.total} nodes`).toBeGreaterThanOrEqual(min);
      }
      expect(s.visible, `${label}: ${s.visible}/${s.total} nodes visible`).toBe(s.total);
    }
  });

  test('devices view: read-only and switchable back', async ({ page }) => {
    await openGraphTab(page);
    const devTab = tabButton(page, '📱 Devices');
    await devTab.click();
    await expect(devTab).toHaveClass(/tab-active/);
    // read-only: handles stay in the DOM (edges need handle bounds) but are hidden and inert
    const hidden = graph(page).locator('.xy-handle.xy-handle--hidden');
    await expect(hidden.first()).toBeInViewport(); // handle DOM kept (edges need bounds) but opacity 0
    await expect(hidden.first()).toHaveCSS('opacity', '0');
    const cfgTab = tabButton(page, '🌐 Config');
    await cfgTab.click();
    await expect(cfgTab).toHaveClass(/tab-active/);
    await expectVisible(graph(page).locator('[data-xy-node-id="rule:0"]'));
  });

  test('View form change -> switch to Graph shows the new structure', async ({ page }) => {
    // View: add alice@ via the src picker
    await pickInto(page, columnBox(fieldset(page, 'acls'), 'src'), {
      category: 'User',
      item: 'alice@',
    });
    await tabButton(page, 'Graph').click();
    // policy references do not materialise user cards: alice's card only exists once placed from the pane menu
    await expect(graph(page).locator('[data-xy-node-id="al:alice@"]')).toHaveCount(0);
    await placeUserCard(page, 1);
    await expectVisible(graph(page).locator('[data-xy-node-id="al:alice@"]'));
    // structural assertion: alice@ gains a src edge pointing to rule 0 (rule card copy not asserted)
    await expectVisible(graph(page).locator('path[data-xy-edge-id="s:0:alice@"]'));
  });

  test('right-click the dst edge to set ports', async ({ page }) => {
    await openGraphTab(page);
    await openDstEdgeMenu(page);
    await ctxMenuItem(page, 'edge-port').click();

    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill('80,443');
    await dlg.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'ports updated'));

    // View form syncs + backend check accepts *:80,443
    await tabButton(page, 'View').click();
    await expectVisible(columnBox(fieldset(page, 'acls'), 'dst').first().getByText('*:80,443'));
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
  });

  test('non-port protocols: auto-normalize ports / lock editing / delete-then-add custom numbers', async ({ page }) => {
    await openGraphTab(page);
    await page.waitForTimeout(350);
    const node = graph(page).locator('[data-xy-node-id="rule:0"]');
    const add = node.locator('overlay-select input');
    // first set port 80 on dst while port-capable (no protocol configured)
    const openPortDlg = async () => {
      await openDstEdgeMenu(page);
      await ctxMenuItem(page, 'edge-port').click();
    };
    await openPortDlg();
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill('80');
    await dlg.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'ports updated'));

    // first protocol gre: group ports auto-normalize to *
    await add.fill('gre');
    await add.press('Enter');
    await expectVisible(node.locator('[data-proto="gre"]'));
    await expect(page.getByText("protocol gre doesn't support ports")).toBeVisible();
    await tabButton(page, 'View').click();
    await expect(columnBox(fieldset(page, 'acls'), 'dst').first()).not.toContainText(':80');
    await tabButton(page, 'Graph').click();

    // port editing disabled: menu item greyed out and no dialog
    await openDstEdgeMenu(page);
    await expect(ctxMenuItem(page, 'edge-port')).toBeDisabled();
    await expect(page.locator('cdk-dialog-container')).toHaveCount(0);
    await page.keyboard.press('Escape'); // close the menu before clicking check, otherwise the click is intercepted by the menu backdrop

    // gre + no ports = valid combination
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));

    // delete then add: after removing gre the input reappears, freely type custom proto number 47
    await node.locator('[data-proto="gre"] button').click();
    await expectVisible(node.locator('[data-proto="any"]'));
    await add.fill('47');
    await add.press('Enter');
    await expectVisible(node.locator('[data-proto="47"]'));
  });


  test('right-click canvas to create host -> dashed unreferenced node appears in the graph', async ({ page }) => {
    await openGraphTab(page);
    await graph(page)
      .locator('.xy-pane')
      .click({ button: 'right', position: { x: 30, y: 30 } });
    await ctxMenuItem(page, 'new-host').click();
    const dlg = overlay(page);
    const name = 'e2e-host-' + Date.now().toString(36);
    await dlg.locator('input:not([type=submit])').first().fill(name);
    await dlg.locator('input:not([type=submit])').nth(1).fill('192.168.99.99');
    await dlg.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'host created'));
  });

  test('right-click create: new node lands at the click point instead of the fixed column layout', async ({ page }) => {
    await openGraphTab(page);
    await page.waitForTimeout(600); // let the initial fit settle, so positions are stable
    // blank pane point (no node/edge on it): the menu only opens on a pane hit; host lands on the first point
    const [p1] = await blankPanePoints(page);
    expect(p1, 'need a blank pane spot').toBeTruthy();

    // host created at the click point: the node card's top-left lands on the click
    await page.mouse.click(p1!.x, p1!.y, { button: 'right' });
    await ctxMenuItem(page, 'new-host').click();
    const name = 'e2e-pos-' + Date.now().toString(36);
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill(name);
    await dlg.locator('input:not([type=submit])').nth(1).fill('192.168.98.8');
    await dlg.locator('input[type=submit]').click();
    await expectVisible(graph(page).locator(`[data-xy-node-id="al:${name}"]`));
    const hb = (await graph(page).locator(`[data-xy-node-id="al:${name}"]`).boundingBox())!;
    expect(Math.abs(hb.x - p1!.x), 'host node x at the click point').toBeLessThanOrEqual(4);
    expect(Math.abs(hb.y - p1!.y), 'host node y at the click point').toBeLessThanOrEqual(4);

    // new rule node lands on the second point (rescan: the host card now covers its spot)
    const [p2] = await blankPanePoints(page);
    expect(p2, 'need a second blank pane spot').toBeTruthy();
    await page.mouse.click(p2!.x, p2!.y, { button: 'right' });
    await ctxMenuItem(page, 'new-rule').click();
    const rule1 = graph(page).locator('[data-xy-node-id="rule:1"]');
    await expectVisible(rule1);
    const rb = (await rule1.boundingBox())!;
    expect(Math.abs(rb.x - p2!.x), 'rule node x at the click point').toBeLessThanOrEqual(4);
    expect(Math.abs(rb.y - p2!.y), 'rule node y at the click point').toBeLessThanOrEqual(4);
  });

  test('drag dst edge: default port *:* auto-filled and check passes', async ({ page }) => {
    await openGraphTab(page);
    await page.waitForTimeout(600); // fit must settle before scanning blank spots, or a settling node can slide onto the chosen point
    // create a host alias as dst (otherwise it merges into the seed *->*:* and the new edge is invisible)
    let [spot] = await blankPanePoints(page);
    await page.mouse.click(spot!.x, spot!.y, { button: 'right' });
    await ctxMenuItem(page, 'new-host').click();
    const hname = 'e2e-dst-' + Date.now().toString(36);
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill(hname);
    await dlg.locator('input:not([type=submit])').nth(1).fill('192.168.77.7');
    await dlg.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'host created'));

    // rescan: the host card now occupies the previous spot, the rule must land elsewhere
    ;[spot] = await blankPanePoints(page);
    await page.mouse.click(spot!.x, spot!.y, { button: 'right' });
    await ctxMenuItem(page, 'new-rule').click();
    const rule1 = graph(page).locator('[data-xy-node-id="rule:1"]');
    await expectVisible(rule1);
    const star = graph(page).locator('[data-xy-node-id="al:*"]');
    const host = graph(page).locator(`[data-xy-node-id="al:${hname}"]`);

    // src: al:* -> rule:1
    await dragConnect(page, star, rule1);
    await expectVisible(graph(page).locator('path[data-xy-edge-id="s:1:*"]'));
    // dst: rule:1 -> al:host (no port chosen, storage auto-fills *:*)
    await dragConnect(page, rule1, host);
    await expectVisible(graph(page).locator(`path[data-xy-edge-id="d:1:${hname}"]`));

    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));

    // defaults are already written to the model: the second View row's dst starts with host:*
    await tabButton(page, 'View').click();
    await expect(columnBox(fieldset(page, 'acls'), 'dst').nth(1)).toContainText(`${hname}:*`);
  });

  test('connection preview rubber band follows the cursor exactly (not offset by the viewport transform)', async ({ page }) => {
    await openGraphTab(page);
    await page.waitForTimeout(500); // let the fit settle: the offset only appears when zoom/pan are non-identity
    const star = graph(page).locator('[data-xy-node-id="al:*"]');
    const rule0 = graph(page).locator('[data-xy-node-id="rule:0"]');
    const a = (await star.locator('.xy-handle--right').boundingBox())!;
    const b = (await rule0.locator('.xy-handle--left').boundingBox())!;
    const sx = a.x + a.width / 2;
    const sy = a.y + a.height / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    // midway between the columns, outside every handle's snap radius
    const mx = (sx + b.x) / 2;
    const my = (sy + b.y) / 2 - 40;
    await page.mouse.move(mx, my, { steps: 8 });
    await expectVisible(graph(page).locator('path.xy-ghost'));
    // ghost path endpoint (flow coords) mapped to screen via its CTM: must land under the cursor
    const end = await page.evaluate(() => {
      const p = document.querySelector('div[type="acl-graph"] path.xy-ghost');
      if (!(p instanceof SVGPathElement)) return null;
      const q = p.getPointAtLength(p.getTotalLength());
      const m = p.getScreenCTM()!;
      return { x: m.a * q.x + m.c * q.y + m.e, y: m.b * q.x + m.d * q.y + m.f };
    });
    await page.mouse.up(); // drop on empty canvas: invalid, connection cancels cleanly
    await expect(graph(page).locator('path.xy-ghost')).toHaveCount(0);
    expect(end, 'ghost endpoint under the cursor').toBeTruthy();
    expect(Math.abs(end!.x - mx), 'ghost endpoint x tracks the cursor').toBeLessThanOrEqual(3);
    expect(Math.abs(end!.y - my), 'ghost endpoint y tracks the cursor').toBeLessThanOrEqual(3);
  });

  test('port change in a merged group applies to all members: the node stays intact', async ({ page }) => {
    await openGraphTab(page);
    await page.waitForTimeout(350);
    await rightClickRule(page);
    await ctxMenuItem(page, 'rule-copy').click();
    await expect(graph(page).locator('[data-xy-node-id^="rule:"]')).toHaveCount(1);

    await openDstEdgeMenu(page);
    await ctxMenuItem(page, 'edge-port').click();
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill('80');
    await dlg.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'ports updated'));

    // group members change together, the graph node does not split
    await expect(graph(page).locator('[data-xy-node-id^="rule:"]')).toHaveCount(1);
    await tabButton(page, 'View').click();
    const dsts = columnBox(fieldset(page, 'acls'), 'dst');
    await expect(dsts.first()).toContainText('*:80');
    await expect(dsts.nth(1)).toContainText('*:80');
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
  });

  test('empty port dialog = *: can revert to all ports and check passes', async ({ page }) => {
    await openGraphTab(page);
    await page.waitForTimeout(350);
    const setPort = async (v: string) => {
      await openDstEdgeMenu(page);
      await ctxMenuItem(page, 'edge-port').click();
      const dlg = overlay(page);
      await dlg.locator('input:not([type=submit])').first().fill(v);
      await dlg.locator('input[type=submit]').click();
      await expectVisible(toastSuccess(page, 'ports updated'));
    };
    await setPort('80');
    await setPort('');
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await tabButton(page, 'View').click();
    await expect(columnBox(fieldset(page, 'acls'), 'dst').first()).toContainText('*:*');
  });

  test('invalid ports (>65535 / reversed ranges) blocked by the frontend', async ({ page }) => {
    await openGraphTab(page);
    await page.waitForTimeout(350);
    await openDstEdgeMenu(page);
    await ctxMenuItem(page, 'edge-port').click();
    const dlg = overlay(page);
    const input = dlg.locator('input:not([type=submit])').first();
    const submit = dlg.locator('input[type=submit]');
    await input.fill('99999');
    await expect(submit).toBeDisabled();
    await input.fill('9000-80');
    await expect(submit).toBeDisabled();
    await input.fill('80,443');
    await expect(submit).toBeEnabled();
    await page.keyboard.press('Escape');
  });

  test('unsaved graph edits survive switching to Editor (not overwritten by backend policy)', async ({ page }) => {
    await openGraphTab(page);
    await page.waitForTimeout(300);
    await rightClickRule(page);
    await ctxMenuItem(page, 'rule-copy').click(); // 2 entries locally (backend still has 1, no submit)
    await tabButton(page, 'Editor').click();
    await expectVisible(page.locator('.monaco-editor'));
    await page.waitForTimeout(600);
    // back to View: still the 2 unsaved local entries (not overwritten by stale backend values)
    await tabButton(page, 'View').click();
    await expect(columnBox(fieldset(page, 'acls'), 'src')).toHaveCount(2);
  });

  test('click the alias card to expand the device list', async ({ page }) => {
    await openGraphTab(page);
    const star = graph(page).locator('[data-xy-node-id="al:*"]');
    const row = star.getByText(/devices/);
    // no such row when the environment has no devices; skip gracefully
    if (await row.isVisible().catch(() => false)) {
      await row.click();
      await expectVisible(star.locator('ul li').first());
      // wheel over the expanded list: the list scrolls itself, must not zoom the canvas (wait for the auto-fit to settle)
      await page.waitForTimeout(400);
      const vp = graph(page).locator('.xy-viewport');
      const style0 = await vp.getAttribute('style');
      await star.locator('ul').first().hover();
      await page.mouse.wheel(0, 240);
      expect(await vp.getAttribute('style')).toBe(style0);
    }
  });

  /** Generic edge menu opener (edge-delete is the item every edge menu carries) */
  async function openEdgeMenu(page: Page, edgeId: string) {
    await openEdgeMenuAt(page, edgeId, 'edge-delete');
  }

  /** Place a tailnet user card from the pane menu (option index in the user select, 1-based: 1 = alice@) */
  async function placeUserCard(page: Page, index: number) {
    await paneMenu(page, 'new-user-ref');
    const dlg = overlay(page);
    await dlg.locator('select').nth(0).selectOption({ index });
    await dlg.locator('input[type=submit]').click();
    await page.waitForTimeout(400);
  }

  /** Scan a clickable point on an edge hit path (display lines have no menu, so no ctx assertion) */
  async function edgePoint(page: Page, edgeId: string) {
    await expect(graph(page).locator(`path.xy-edge-hit[data-xy-edge-id="${edgeId}"]`)).toBeAttached({
      timeout: 5000,
    });
    for (let i = 0; i < 20; i++) {
      const pt = await edgePathPoint(page, edgeId, true);
      if (pt) return pt;
      await page.waitForTimeout(200);
    }
    throw new Error(`edge ${edgeId} has no hittable point`);
  }

  test('pane menu Place user card: card lands on the canvas, drag connects it to a rule, submit lands', async ({
    page,
  }) => {
    await openGraphTab(page);
    // users are tailnet identities; the graph entry drops the user's card on the canvas (no policy write),
    // the connection is built with the graph's own drag mechanism
    await paneMenu(page, 'new-user-ref');
    const dlg = overlay(page);
    const selects = dlg.locator('select');
    // one select of tailnet users (option values carry an index prefix, so selection is by index)
    await expect.poll(() => selOptions(page), { timeout: 10_000 }).toEqual([
      ['------', 'alice@', 'bob@'],
    ]);
    await selects.nth(0).selectOption({ index: 2 });
    await dlg.locator('input[type=submit]').click();
    // placed card on the canvas: no edge yet (nothing written to the policy)
    const card = graph(page).locator('[data-xy-node-id="al:bob@"]');
    await expectVisible(card);
    await expect(graph(page).locator('path[data-xy-edge-id^="d:0:bob@"]')).toHaveCount(0);
    // graph-native connection: drag the card onto rule #0 (alias -> rule = src)
    await dragConnect(page, card, graph(page).locator('[data-xy-node-id="rule:0"]'));
    await expectVisible(graph(page).locator('path[data-xy-edge-id="s:0:bob@"]'));
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expect.poll(() => getPolicy(), { timeout: 10_000 }).toContain('bob@');
    const policy = JSON.parse(await getPolicy());
    expect(policy.acls[0].src).toContain('bob@');
    expect(policy.acls[0].dst).toEqual(['*:*']);
  });

  test('ssh rule via canvas menu: users chip, action switch, checkPeriod, edges, check+submit lands ssh', async ({
    page,
  }) => {
    await openGraphTab(page);
    await paneMenu(page, 'new-ssh-rule');
    const node = graph(page).locator('[data-xy-node-id="ssh:0"]');
    await expectVisible(node);
    await expectVisible(node.getByText('SSH #1'));

    // users overlay-select is the second select on the card (the first is the action picker)
    const users = node.locator('overlay-select input').nth(1);
    await users.fill('alice@');
    await users.press('Enter');
    await expectVisible(node.locator('[data-chip="alice@"]'));

    // action switch accept -> check
    const action = node.locator('overlay-select input').first();
    await action.fill('check');
    await action.press('Enter');
    await expectVisible(node.locator('[data-rule-action]').filter({ hasText: 'check' }));

    // checkPeriod dialog
    await node.locator('[data-ssh-period]').click();
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill('24h');
    await dlg.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'checkPeriod updated'));

    // src/dst edges: headscale ssh src/dst only accept usernames (not `*`), so wire alice@ both ways
    // (the user card comes from the pane menu, not from the ssh reference)
    await placeUserCard(page, 1);
    const alice = graph(page).locator('[data-xy-node-id="al:alice@"]');
    await dragConnect(page, alice, node);
    await expectVisible(graph(page).locator('path[data-xy-edge-id="s:ssh:0:alice@"]'));
    await dragConnect(page, node, alice);
    await expectVisible(graph(page).locator('path[data-xy-edge-id="d:ssh:0:alice@"]'));

    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expect.poll(() => getPolicy(), { timeout: 10_000 }).toContain('"ssh"');
    const policy = JSON.parse(await getPolicy());
    expect(policy.ssh[0].action).toBe('check');
    expect(policy.ssh[0].checkPeriod).toBe('24h');
    expect(policy.ssh[0].users).toEqual(['alice@']);
    expect(policy.ssh[0].src).toEqual(['alice@']);
    expect(policy.ssh[0].dst).toEqual(['alice@']);
  });

  test('grant via canvas menu: default ip chip, app cap chip, edges; deleting all chips blocks check (ip or app required)', async ({
    page,
  }) => {
    await openGraphTab(page);
    await paneMenu(page, 'new-grant');
    const node = graph(page).locator('[data-xy-node-id="gr:0"]');
    await expectVisible(node);
    await expectVisible(node.getByText('Grant #1'));
    // new grant carries a default "*" ip chip (headscale rejects ip+app both empty)
    await expectVisible(node.locator('[data-chip="*"]'));

    const add = node.locator('overlay-select input');
    await add.fill('drive:share');
    await add.press('Enter');
    await expectVisible(node.locator('[data-app="drive:share"]'));

    const star = graph(page).locator('[data-xy-node-id="al:*"]');
    await dragConnect(page, star, node);
    await expectVisible(graph(page).locator('path[data-xy-edge-id="s:grant:0:*"]'));
    await dragConnect(page, node, star);
    await expectVisible(graph(page).locator('path[data-xy-edge-id="d:grant:0:*"]'));

    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expect.poll(() => getPolicy(), { timeout: 10_000 }).toContain('"grants"');
    const policy = JSON.parse(await getPolicy());
    expect(policy.grants[0].app['drive:share']).toEqual([]);
    expect(policy.grants[0].src).toEqual(['*']);

    // chip deletion: remove both chips -> card shows the ip-or-app warning, check is rejected
    await node.locator('[data-app="drive:share"] button').click();
    await node.locator('[data-chip="*"] button').click();
    await expectVisible(node.getByText('grant needs ip or app'));
    await checkBtn(page).click();
    await expectVisible(page.locator('.alert-error', { hasText: 'ip and app can not both be empty' }));
  });

  test('nodeAttrs via canvas menu: cap chip + target edge, check+submit lands nodeAttrs and shows badges on devices', async ({
    page,
  }) => {
    await openGraphTab(page);
    await paneMenu(page, 'new-nodeattr');
    const node = graph(page).locator('[data-xy-node-id="na:0"]');
    await expectVisible(node);
    const add = node.locator('overlay-select input');
    await add.fill('randomize-client-port');
    await add.press('Enter');
    await expectVisible(node.locator('[data-chip="randomize-client-port"]'));

    // nodeAttr targets are src-side only: alias -> card works, card -> alias is refused
    const star = graph(page).locator('[data-xy-node-id="al:*"]');
    await dragConnect(page, star, node);
    await expectVisible(graph(page).locator('path[data-xy-edge-id="s:nodeattr:0:*"]'));
    await dragConnect(page, node, star);
    await expect(graph(page).locator('path[data-xy-edge-id^="d:nodeattr:"]')).toHaveCount(0);

    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expect.poll(() => getPolicy(), { timeout: 10_000 }).toContain('nodeAttrs');
    const policy = JSON.parse(await getPolicy());
    expect(policy.nodeAttrs[0].target).toEqual(['*']);
    expect(policy.nodeAttrs[0].attr).toEqual(['randomize-client-port']);

    // devices view: the granted capability shows as a badge on every device card
    await tabButton(page, '📱 Devices').click();
    await page.waitForTimeout(900);
    const badge = graph(page).locator('[data-cap="⚡randomize-client-port"]');
    await expect(badge.first()).toBeVisible();
  });

  test('route auto-approval dialog: node per cidr, approver edge, check+submit lands autoApprovers', async ({
    page,
  }) => {
    await openGraphTab(page);
    await paneMenu(page, 'new-route-approval');
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill('10.0.0.0/24');
    const approvers = columnBox(dlg, '👥 Members');
    await pickInto(page, approvers, { category: 'User', item: 'alice@' });
    await dlg.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'route approval set'));
    const node = graph(page).locator('[data-xy-node-id="aa:10.0.0.0/24"]');
    await expectVisible(node);
    await expectVisible(graph(page).locator('[data-xy-node-id="al:10.0.0.0/24"]'));
    // the approver is a tailnet user: its card comes from the pane menu, the edge renders once the card is on the canvas
    await placeUserCard(page, 1);
    await expectVisible(graph(page).locator('path[data-xy-edge-id="s:aa:10.0.0.0/24:alice@"]'));

    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expect.poll(() => getPolicy(), { timeout: 10_000 }).toContain('autoApprovers');
    const policy = JSON.parse(await getPolicy());
    expect(policy.autoApprovers.routes['10.0.0.0/24']).toEqual(['alice@']);
  });

  test('exit node auto-approval dialog: node + approver edge lands exitNode', async ({ page }) => {
    await openGraphTab(page);
    await paneMenu(page, 'new-exit-approval');
    const dlg = overlay(page);
    const approvers = columnBox(dlg, '👥 Members');
    await pickInto(page, approvers, { category: 'User', item: 'bob@' });
    await dlg.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'exit node approval set'));
    const node = graph(page).locator('[data-xy-node-id="aa:exitNode"]');
    await expectVisible(node);
    // bob's card comes from the pane menu; the approver edge renders once the card exists
    await placeUserCard(page, 2);
    await expectVisible(graph(page).locator('path[data-xy-edge-id="s:aa:exitNode:bob@"]'));

    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expect.poll(() => getPolicy(), { timeout: 10_000 }).toContain('exitNode');
    const policy = JSON.parse(await getPolicy());
    expect(policy.autoApprovers.exitNode).toEqual(['bob@']);
  });

  test('tag ownership lives in the tag card; the dashed line is pure display, drawn only while the user card is on the canvas', async ({
    page,
  }) => {
    await openGraphTab(page);
    // seed policy: tagOwners {tag:test: [alice@]}; the owner chip is the real data
    const tag = graph(page).locator('[data-xy-node-id="al:tag:test"]');
    await expectVisible(tag);
    await expectVisible(tag.locator('[data-chip="alice@"]'));
    // policy references do not materialise user cards: no card, no ownership line
    await expect(graph(page).locator('[data-xy-node-id="al:alice@"]')).toHaveCount(0);
    await expect(graph(page).locator('path[data-xy-edge-id="own:tag:test:alice@"]')).toHaveCount(0);

    // placing alice's card draws the display line (dashed, below the solid rule edges)
    await placeUserCard(page, 1);
    const card = graph(page).locator('[data-xy-node-id="al:alice@"]');
    await expectVisible(card);
    await expectVisible(graph(page).locator('path[data-xy-edge-id="own:tag:test:alice@"]'));
    // user cards render solid; the ownership line is dashed
    await expect(card.locator('div').first()).not.toHaveClass(/border-dashed/);
    const dashed = await page.evaluate(() => {
      const svg = document.querySelector('div[type="acl-graph"] .xy-edge-layer');
      return [...svg!.querySelectorAll('path.xy-edge')].filter((p) =>
        p.classList.contains('xy-edge--dashed'),
      ).length;
    });
    expect(dashed).toBeGreaterThanOrEqual(1);

    // the display line has no context menu (nothing to do on it)
    const pt = await edgePoint(page, 'own:tag:test:alice@');
    await page.mouse.click(pt.x, pt.y, { button: 'right' });
    await expect(overlay(page).locator('button[data-ctx]')).toHaveCount(0);

    // the data is controlled by the chip inside the tag card: removing it drops the line, keeps the card
    await tag.locator('[data-chip="alice@"] button').click();
    await expect(graph(page).locator('path[data-xy-edge-id="own:tag:test:alice@"]')).toHaveCount(0);
    await expectVisible(card);
    // graph edits land in the form model; submit pushes them to the backend
    await page.locator('input[type=submit]').click();
    await expect.poll(() => getPolicy(), { timeout: 10_000 }).toContain('"tagOwners":{}');
  });

  test('group membership: chip data on the group card, display line only while the user card is placed', async ({
    page,
  }) => {
    await openGraphTab(page);
    const name = 'e2egrp-' + Date.now().toString(36);
    await paneMenu(page, 'new-group');
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill(name);
    await pickInto(page, columnBox(dlg, '👥 Members'), { category: 'User', item: 'alice@' });
    await dlg.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'group created'));
    const group = graph(page).locator(`[data-xy-node-id="al:group:${name}"]`);
    await expectVisible(group.locator('[data-chip="alice@"]'));
    // member data is on the card, no user card on the canvas -> no display line
    await expect(graph(page).locator(`path[data-xy-edge-id="mem:group:${name}:alice@"]`)).toHaveCount(0);
    // placing the user card draws the display line
    await placeUserCard(page, 1);
    await expectVisible(graph(page).locator(`path[data-xy-edge-id="mem:group:${name}:alice@"]`));
    // removing the member chip drops the line and the data
    await group.locator('[data-chip="alice@"] button').click();
    await expect(graph(page).locator(`path[data-xy-edge-id="mem:group:${name}:alice@"]`)).toHaveCount(0);
    await page.locator('input[type=submit]').click();
    await expect.poll(() => getPolicy(), { timeout: 10_000 }).toContain('"groups":{}');
  });

  /** Click an overlay-select input and pick one suggestion from the open panel */
  async function pickOption(page: Page, input: Locator, text: string) {
    await input.click();
    const opt = overlay(page).locator('[data-overlay-option]').filter({ hasText: text }).first();
    await expectVisible(opt);
    await opt.click();
    await page.waitForTimeout(250);
  }

  test('approval card edits: add/remove approver chips land routes', async ({ page }) => {
    await openGraphTab(page);
    await paneMenu(page, 'new-route-approval');
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill('10.0.0.0/24');
    await pickInto(page, columnBox(dlg, '👥 Members'), { category: 'User', item: 'alice@' });
    await dlg.locator('input[type=submit]').click();
    const node = graph(page).locator('[data-xy-node-id="aa:10.0.0.0/24"]');
    await expectVisible(node.locator('[data-chip="alice@"]'));

    // the card picker adds a second approver; submit lands it in the routes record
    const add = node.locator('overlay-select input').last();
    await pickOption(page, add, 'bob@');
    await expectVisible(node.locator('[data-chip="bob@"]'));
    await page.locator('input[type=submit]').click();
    await expect
      .poll(async () => JSON.parse(await getPolicy()).autoApprovers?.routes?.['10.0.0.0/24'], { timeout: 10_000 })
      .toEqual(['alice@', 'bob@']);

    // chip ❌ removes the approver from the record
    await node.locator('[data-chip="bob@"] button').click();
    await page.locator('input[type=submit]').click();
    await expect
      .poll(async () => JSON.parse(await getPolicy()).autoApprovers?.routes?.['10.0.0.0/24'], { timeout: 10_000 })
      .toEqual(['alice@']);
  });

  test('route card cidr editor renames the key; header keeps a plain Route label', async ({ page }) => {
    await openGraphTab(page);
    await paneMenu(page, 'new-route-approval');
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill('10.0.0.0/24');
    await pickInto(page, columnBox(dlg, '👥 Members'), { category: 'User', item: 'alice@' });
    await dlg.locator('input[type=submit]').click();
    const node = graph(page).locator('[data-xy-node-id="aa:10.0.0.0/24"]');
    await expectVisible(node.getByText('✅ Route'));
    // the header carries no cidr: the editor row shows it exactly once
    await expect(node.getByText('Route 10.0.0.0/24')).toHaveCount(0);

    const cidr = node.locator('overlay-select input').first();
    await cidr.click();
    await cidr.fill('10.1.0.0/24');
    await cidr.press('Enter');
    await expectVisible(graph(page).locator('[data-xy-node-id="aa:10.1.0.0/24"]'));
    await expect(graph(page).locator('[data-xy-node-id="aa:10.0.0.0/24"]')).toHaveCount(0);
    // the approver card is placed from the pane menu (the edge renders once the card is on the canvas)
    await placeUserCard(page, 1);
    await expectVisible(graph(page).locator('path[data-xy-edge-id="s:aa:10.1.0.0/24:alice@"]'));

    await page.locator('input[type=submit]').click();
    await expect
      .poll(async () => JSON.parse(await getPolicy()).autoApprovers?.routes?.['10.1.0.0/24'], { timeout: 10_000 })
      .toEqual(['alice@']);
    expect(JSON.parse(await getPolicy()).autoApprovers?.routes?.['10.0.0.0/24']).toBeUndefined();
  });

  test('Set ports shows only on acl dst edges; ssh dst edge menu has delete without ports', async ({ page }) => {
    await openGraphTab(page);
    await paneMenu(page, 'new-ssh-rule');
    const node = graph(page).locator('[data-xy-node-id="ssh:0"]');
    const users = node.locator('overlay-select input').nth(1);
    await users.fill('alice@');
    await users.press('Enter');
    await placeUserCard(page, 1);
    const alice = graph(page).locator('[data-xy-node-id="al:alice@"]');
    await dragConnect(page, alice, node);
    await dragConnect(page, node, alice);
    await expectVisible(graph(page).locator('path[data-xy-edge-id="d:ssh:0:alice@"]'));

    // ssh dst edge: Delete present, Set ports absent (ports only exist on acl destinations)
    await openEdgeMenu(page, 'd:ssh:0:alice@');
    await expect(ctxMenuItem(page, 'edge-delete')).toBeVisible();
    await expect(ctxMenuItem(page, 'edge-port')).toHaveCount(0);

    // acl dst edge (seed rule * -> *:*) keeps Set ports
    await openDstEdgeMenu(page);
    await page.keyboard.press('Escape');
  });

  test('grant port-list chip renders as one badge, not per-character badges', async ({ page }) => {
    await openGraphTab(page);
    await paneMenu(page, 'new-grant');
    const node = graph(page).locator('[data-xy-node-id="gr:0"]');
    const add = node.locator('overlay-select input');
    await add.fill('tcp:443,8080');
    await add.press('Enter');
    await expectVisible(node.locator('[data-chip="tcp:443,8080"]'));
    // default "*" + tcp:443,8080: exactly two chips, no single-character splits
    await expect(node.locator('[data-chip]')).toHaveCount(2);
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
  });

  test('alias nodes display the stripped name with the full alias as title', async ({ page }) => {
    await openGraphTab(page);
    const node = graph(page).locator('[data-xy-node-id="al:tag:test"]');
    await expectVisible(node.locator('span[title="tag:test"]'));
    await expect(node.locator('span[title="tag:test"]')).toHaveText('test');
    await expectVisible(node.getByText('TAG'));
  });

  test('duplicate list values render without NG0955 track collisions', async ({ page }) => {
    const msgs: string[] = [];
    page.on('console', (m) => msgs.push(m.text()));
    const ctx = await api();
    const policy = JSON.stringify({
      acls: [{ action: 'accept', src: ['*'], dst: ['*:*'] }],
      tagOwners: { 'tag:test': ['alice@'] },
      nodeAttrs: [{ target: ['*'], attr: ['cap-a', 'cap-a'] }],
      autoApprovers: { routes: { '10.0.0.0/24': ['alice@', 'alice@'] } },
    });
    const put = await ctx.put('/api/v1/policy', { data: { policy } });
    expect(put.status(), await put.text()).toBe(200);
    await ctx.dispose();
    await page.reload();
    await openGraphTab(page);
    await tabButton(page, 'View').click();
    await page.waitForTimeout(800);
    expect(msgs.filter((m) => m.includes('NG0955'))).toEqual([]);
  });

  test('group card edits: add/remove member chips land groups', async ({ page }) => {
    await openGraphTab(page);
    const name = 'e2egrp-' + Date.now().toString(36);
    await paneMenu(page, 'new-group');
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill(name);
    await pickInto(page, columnBox(dlg, '👥 Members'), { category: 'User', item: 'alice@' });
    await dlg.locator('input[type=submit]').click();
    const node = graph(page).locator(`[data-xy-node-id="al:group:${name}"]`);
    await expectVisible(node.locator('[data-chip="alice@"]'));

    // card picker adds a member; submit lands it in groups[name]
    const add = node.locator('overlay-select input');
    await add.fill('bob@');
    await add.press('Enter');
    await expectVisible(node.locator('[data-chip="bob@"]'));
    await page.locator('input[type=submit]').click();
    await expect
      .poll(async () => JSON.parse(await getPolicy()).groups?.[`group:${name}`], { timeout: 10_000 })
      .toEqual(['alice@', 'bob@']);

    // chip ❌ removes the member
    await node.locator('[data-chip="bob@"] button').click();
    await page.locator('input[type=submit]').click();
    await expect
      .poll(async () => JSON.parse(await getPolicy()).groups?.[`group:${name}`], { timeout: 10_000 })
      .toEqual(['alice@']);
  });

  test('host card ip editor lands hosts', async ({ page }) => {
    await openGraphTab(page);
    const name = 'e2ehost-' + Date.now().toString(36);
    await paneMenu(page, 'new-host');
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill(name);
    await dlg.locator('input:not([type=submit])').nth(1).fill('192.168.99.99');
    await dlg.locator('input[type=submit]').click();
    const node = graph(page).locator(`[data-xy-node-id="al:${name}"]`);
    // the card shows the ip in its overlay-select editor (the old ➡️ text row was removed),
    // so read the editor's value rather than a rendered string
    const ip = node.locator('overlay-select input');
    await expect(ip).toHaveValue('192.168.99.99');
    await ip.click();
    await ip.fill('10.9.9.9');
    await ip.press('Enter');
    await expect(ip).toHaveValue('10.9.9.9');
    await page.locator('input[type=submit]').click();
    await expect
      .poll(async () => JSON.parse(await getPolicy()).hosts?.[name], { timeout: 10_000 })
      .toBe('10.9.9.9');
  });

  test('tag card adds owners (users/groups/tags all accepted)', async ({ page }) => {
    // seed a group so the card offers group: owners
    const ctx = await api();
    const policy = JSON.stringify({
      acls: [{ action: 'accept', src: ['*'], dst: ['*:*'] }],
      tagOwners: { 'tag:test': ['alice@'] },
      groups: { 'group:dev': ['alice@'] },
    });
    const put = await ctx.put('/api/v1/policy', { data: { policy } });
    expect(put.status(), await put.text()).toBe(200);
    await ctx.dispose();
    await page.reload();
    await openGraphTab(page);
    await paneMenu(page, 'new-tag-owner');
    const dlg = overlay(page);
    await dlg.locator('input:not([type=submit])').first().fill('tag:e2etag');
    await pickInto(page, columnBox(dlg, '👥 Members'), { category: 'User', item: 'alice@' });
    await dlg.locator('input[type=submit]').click();
    const node = graph(page).locator('[data-xy-node-id="al:tag:e2etag"]');
    await expectVisible(node.locator('[data-chip="alice@"]'));

    // owner suggestions include groups, and the card accepts group: values
    const add = node.locator('overlay-select input');
    await add.click();
    const opt = overlay(page).locator('[data-overlay-option]').filter({ hasText: 'group:dev' }).first();
    await expect(opt, 'group owner suggestion').toHaveCount(1);
    await opt.click();
    await expectVisible(node.locator('[data-chip="group:dev"]'));
    await page.locator('input[type=submit]').click();
    await expect
      .poll(async () => JSON.parse(await getPolicy()).tagOwners?.['tag:e2etag'], { timeout: 10_000 })
      .toEqual(['alice@', 'group:dev']);
  });
});

test.describe('ACL Graph 补充覆盖(复制设备 / focus / fit view / 删除整条规则)', () => {
  test.beforeEach(async ({ page }) => {
    await resetPolicyToSeed();
    await login(page);
    await page.goto('/dashboard/acl');
  });

  test.afterEach(async () => {
    await resetPolicyToSeed();
  });

  test('alias 卡片右键复制展开的设备列表(剪贴板 + toast)', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    // seed 没有 tag:web 定义; 先写入 tagOwners 让 al:tag:web alias 卡片出现 (tailnet 有 web1/web2)
    const ctx = await api();
    await ctx.put('/api/v1/policy', {
      data: {
        policy: JSON.stringify({
          acls: [{ action: 'accept', src: ['*'], dst: ['*:*'] }],
          tagOwners: { 'tag:web': ['alice@'] },
        }),
      },
    });
    await ctx.dispose();
    await page.reload();
    await openGraphTab(page);
    const header = graph(page).locator('[data-xy-node-id="al:tag:web"]').locator('span').first();
    const box = (await header.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
    await expectVisible(ctxMenuItem(page, 'alias-copy-devices'));
    await ctxMenuItem(page, 'alias-copy-devices').click();
    await expectVisible(
      page.locator('.alert-success').filter({ hasText: 'copied 2 devices expanded from tag:web' }),
    );
    // clipboard writes land as CRLF in chromium; split on \r?\n
    const clip = await page.evaluate(async () => await navigator.clipboard.readText());
    expect(clip.split(/\r?\n/).filter(Boolean).sort()).toEqual(['web1', 'web2']);
  });

  test('fit view 菜单项把拖走的节点收回到可视区', async ({ page }) => {
    await openGraphTab(page);
    // 把第一张规则卡拖到远处，破坏 fit 后的视野
    const card = graph(page).locator('[data-xy-node-id="rule:0"]');
    const a = (await card.locator('.xy-handle--left').boundingBox())!;
    await page.mouse.move(a.x + 5, a.y + 5);
    await page.mouse.down();
    await page.mouse.move(1300, 850, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(200);

    await paneMenu(page, 'fit-view');
    await page.waitForTimeout(900); // fit 动画

    const allVisible = await page.evaluate(() => {
      const pane = document.querySelector('div[type="acl-graph"] .xy-pane')!.getBoundingClientRect();
      const nodes = [...document.querySelectorAll('div[type="acl-graph"] .xy-node')];
      return nodes.filter((n) => {
        const r = n.getBoundingClientRect();
        return r.right > pane.left && r.left < pane.right && r.bottom > pane.top && r.top < pane.bottom;
      }).length;
    });
    const total = await graph(page).locator('.xy-node').count();
    expect(allVisible).toBe(total);
  });

  test('dst 边右键菜单的 Delete [rule #n] 删除整条规则(合并组全部成员)', async ({ page }) => {
    await openGraphTab(page);
    await openDstEdgeMenu(page);
    await expectVisible(ctxMenuItem(page, 'edge-delete-rule'));
    await ctxMenuItem(page, 'edge-delete-rule').click();
    await expect(graph(page).locator('[data-xy-node-id="rule:0"]')).toHaveCount(0);
    // 图形删除同步到 View 表单: acls 行清空
    await tabButton(page, 'View').click();
    await expectVisible(fieldset(page, 'acls'));
    await expect(fieldset(page, 'acls').locator('button.btn-circle.btn-error:not(.btn-xs)')).toHaveCount(0);
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expect
      .poll(async () => JSON.parse(await getPolicy()).acls?.length ?? 0, { timeout: 10_000 })
      .toBe(0);
  });

  test('设备视图 focus: 聚焦一张设备卡后其余淡出, 清除 focus 恢复', async ({ page }) => {
    // 单向规则: 设备之间不是完全互达, 不会触发 clique 合并, 每张设备都是独立卡片
    const ctx = await api();
    await ctx.put('/api/v1/policy', {
      data: { policy: JSON.stringify({ acls: [{ action: 'accept', src: ['alice@'], dst: ['bob@:22'] }] }) },
    });
    await ctx.dispose();
    await page.reload();
    await tabButton(page, '📱 Devices').click();
    await page.waitForTimeout(1200);

    const focused = graph(page).locator('[data-xy-node-id="dev:laptop-alice"]');
    await expectVisible(focused);
    const box = (await focused.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + 10, { button: 'right' });
    await ctxMenuItem(page, 'device-focus').click();
    await page.waitForTimeout(300);
    // xy-node 的直接子元素是组件宿主(acl-device-node), 卡片根 div 在其内
    await expect(focused.locator('div').first()).toHaveClass(/ring-primary/);
    await expect(graph(page).locator('[data-xy-node-id="dev:bob-laptop"]').locator('div').first()).toHaveClass(/opacity-25/);
    // edges 只剩与 focus 相关的边
    await expect(graph(page).locator('path[data-xy-edge-id^="e:"]')).toHaveCount(1);

    const box2 = (await focused.boundingBox())!;
    await page.mouse.click(box2.x + box2.width / 2, box2.y + 10, { button: 'right' });
    await ctxMenuItem(page, 'focus-clear').click();
    await page.waitForTimeout(300);
    await expect(graph(page).locator('[data-xy-node-id="dev:bob-laptop"]').locator('div').first()).not.toHaveClass(/opacity-25/);
  });
});
