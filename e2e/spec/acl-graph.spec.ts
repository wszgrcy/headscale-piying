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

/** Right-click the dst edge to open the menu: first wait for the edge path to render back (after a tab switch measured is transiently 0, so edges briefly vanish),
 * then retry scanning along the path for a point not covered by a node card that hits .xy-edge-hit (seed: edge * -> *:* with id d:0:*) */
async function openDstEdgeMenu(page: Page) {
  const scan = () =>
    page.evaluate(() => {
      const p = document.querySelector('path.xy-edge-hit[data-xy-edge-id="d:0:*"]');
      if (!p || !(p instanceof SVGPathElement)) return null;
      const len = p.getTotalLength();
      for (const t of [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7, 0.25, 0.75]) {
        const q = p.getPointAtLength(len * t);
        const m = p.getScreenCTM();
        if (!m) return null;
        const x = m.a * q.x + m.c * q.y + m.e;
        const y = m.b * q.x + m.d * q.y + m.f;
        if (document.elementFromPoint(x, y)?.classList.contains('xy-edge-hit')) return { x, y };
      }
      return null;
    });
  await expect(graph(page).locator('path.xy-edge-hit[data-xy-edge-id="d:0:*"]')).toBeAttached({
    timeout: 5000,
  });
  let pt = await scan();
  for (let i = 0; i < 15 && !pt; i++) {
    await page.waitForTimeout(200);
    pt = await scan();
  }
  expect(pt).not.toBeNull();
  await page.mouse.click(pt!.x, pt!.y, { button: 'right' });
  await expectVisible(ctxMenuItem(page, 'edge-port'));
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

    // right-click the alias -> delete definition -> node and policy definition disappear in sync
    await graph(page).locator(`[data-xy-node-id="al:${name}"]`).click({ button: 'right' });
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
        return {
          total: nodes.length,
          visible: nodes.filter((n) => {
            const r = n.getBoundingClientRect();
            return r.right > pane.left && r.left < pane.right && r.bottom > pane.top && r.top < pane.bottom;
          }).length,
        };
      });
    // Devices view renders the tailnet. e2e/seed-tailnet.sh registers real tailscale
    // clients, so the seeded count is known and the canvas must render every device
    // (2 devices < 3, so no clique merging: one graph node per tailnet device).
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
      expect(s.total, `${label}: ${s.total} nodes, tailnet has ${tailnet.length}`).toBeGreaterThanOrEqual(min);
      if (exact !== undefined) {
        expect(s.total, `${label} must render every seeded device`).toBe(exact);
      }
      expect(s.visible, `${label}: ${s.visible}/${s.total} nodes visible`).toBe(s.total);
    }
  });

  test('devices view: read-only and switchable back', async ({ page }) => {
    await openGraphTab(page);
    const devTab = tabButton(page, '📱 Devices');
    await devTab.click();
    await expect(devTab).toHaveClass(/tab-active/);
    // read-only: no connection handles regardless of whether the tailnet has devices
    await expect(graph(page).locator('.xy-handle')).toHaveCount(0);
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
    await expectVisible(graph(page).locator(`[data-xy-node-id="al:${name}"]`).getByText('unreferenced'));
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
});
