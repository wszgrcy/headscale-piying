import { expect, test } from '@playwright/test';
import { SEED_POLICY } from '../global-setup';
import {
  api,
  badgeItems,
  checkBtn,
  closeBtn,
  columnBox,
  customAddBtn,
  customInput,
  expectVisible,
  fieldRow,
  fieldset,
  getPolicy,
  login,
  overlay,
  pickerCategories,
  pickerCategory,
  pickerItem,
  pickerTrigger,
  pickInto,
  portAddBtn,
  portInput,
  portPreview,
  resetPolicyToSeed,
  rowAddBtn,
  toastError,
  toastSuccess,
} from '../helpers';

test.beforeEach(async ({ page }) => {
  await resetPolicyToSeed();
  await login(page);
  await page.goto('/dashboard/acl');
  // 默认标签是 Graph(union 首项), 本文件全部面向 View 表单, 显式切换
  await page.getByRole('tab', { name: 'View' }).click();
  await expectVisible(fieldset(page, 'acls'));
});

test.afterEach(async () => {
  await resetPolicyToSeed();
});

/** 通过 monaco API 写编辑器内容, 再 focus+blur 回写表单模型 */
async function setEditorValue(page: import('@playwright/test').Page, value: string) {
  await page.evaluate((v) => {
    (window as any).monaco.editor.getModels()[0].setValue(v);
  }, value);
  await page.locator('.monaco-editor .view-lines').click();
}

test.describe('ACL 页面', () => {
  test('view tab 加载后端策略', async ({ page }) => {
    const acls = fieldset(page, 'acls');
    await expect(columnBox(acls, 'src')).toContainText('*');
    await expect(columnBox(acls, 'dst')).toContainText('*:*');
    await expectVisible(fieldset(page, 'tagOwners').getByText('tag:test'));
    await expect(columnBox(fieldset(page, 'tagOwners'), 'owners').first()).toContainText('alice@');
  });

  test('src picker 选择 User', async ({ page }) => {
    const src = columnBox(fieldset(page, 'acls'), 'src');
    await pickInto(page, src, { category: 'User', item: 'alice' });
    await expect(src).toContainText('alice@');
  });

  test('dst picker Any 自动补端口为 *:*', async ({ page }) => {
    const dst = columnBox(fieldset(page, 'acls'), 'dst');
    await pickerTrigger(dst).click();
    await pickerCategory(page, 'Any').click();
    await expect(portPreview(page)).toHaveText('*:*');
    await portAddBtn(page).click();
    await expect(badgeItems(dst).filter({ hasText: '*:*' })).toHaveCount(2);
  });

  test('dst picker 自定义 IP + 端口, 非法端口被拦截', async ({ page }) => {
    const dst = columnBox(fieldset(page, 'acls'), 'dst');
    await pickerTrigger(dst).click();
    await pickerCategory(page, 'Ip').click();
    await customInput(page).fill('10.0.0.1');
    await customAddBtn(page).click();
    await portInput(page).fill('22');
    await expect(portPreview(page)).toHaveText('10.0.0.1:22');
    await portAddBtn(page).click();
    await expect(dst).toContainText('10.0.0.1:22');

    // 再来一次, 非法端口: 提示 + add 禁用
    await pickerTrigger(dst).click();
    await pickerCategory(page, 'Ip').click();
    await customInput(page).fill('10.0.0.2');
    await customAddBtn(page).click();
    await portInput(page).fill('99999');
    await expectVisible(overlay(page).getByText('invalid port'));
    await expect(portAddBtn(page)).toBeDisabled();
    await page.keyboard.press('Escape');
  });

  test('badge 关闭按钮删除条目', async ({ page }) => {
    const dst = columnBox(fieldset(page, 'acls'), 'dst');
    await closeBtn(badgeItems(dst).first()).click();
    await expect(dst).not.toContainText('*:*');
  });

  test('dst 删除后重选同值可再次加入(picker 路径回归)', async ({ page }) => {
    const dst = columnBox(fieldset(page, 'acls'), 'dst');
    await closeBtn(badgeItems(dst).first()).click();
    await expect(badgeItems(dst).filter({ hasText: '*:*' })).toHaveCount(0);
    await pickerTrigger(dst).click();
    await pickerCategory(page, 'Any').click();
    await portAddBtn(page).click();
    await expect(badgeItems(dst).filter({ hasText: '*:*' })).toHaveCount(1);
  });

  test('groups 红叉删除后重选同一用户可再次加入(回归)', async ({ page }) => {
    const groups = fieldset(page, 'groups');
    await groups.locator('input[placeholder="name"]').fill('dev');
    const chips = groups.locator('button.btn-xs.btn-ghost'); // 红叉
    const addBtn = groups.locator('button.btn-circle:not(.btn-xs)').last();
    const pickAlice = async () => {
      await groups.locator('.cdk-menu-trigger').last().click();
      await overlay(page).locator('li button').filter({ hasText: 'alice' }).first().click();
    };

    await pickAlice();
    await expect(chips).toHaveCount(1);
    await chips.last().click();
    await expect(chips).toHaveCount(0);

    // 重选同一个值: 旧实现里 select 内部值残留导致不再触发加入, + 永远置灰
    await pickAlice();
    await expect(chips).toHaveCount(1);
    await expect(addBtn).toBeEnabled();
  });

  test('check 通过 (合法策略)', async ({ page }) => {
    const src = columnBox(fieldset(page, 'acls'), 'src');
    await pickInto(page, src, { category: 'User', item: 'alice' });
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
  });

  test('check 透传后端错误 (未定义 tag)', async ({ page }) => {
    const dst = columnBox(fieldset(page, 'acls'), 'dst');
    await pickInto(page, dst, { category: 'Tag', custom: 'ghost' });
    await checkBtn(page).click();
    await expectVisible(toastError(page, /tag not found/i));
  });

  test('submit 保存到后端并可被 API 读回', async ({ page }) => {
    const src = columnBox(fieldset(page, 'acls'), 'src');
    await pickInto(page, src, { category: 'User', item: 'alice' });
    await page.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'update ACL success'));
    const policy = await getPolicy();
    expect(JSON.parse(policy).acls[0].src).toContain('alice@');
  });

  test('reset 丢弃本地未保存修改', async ({ page }) => {
    const src = columnBox(fieldset(page, 'acls'), 'src');
    await pickInto(page, src, { category: 'User', item: 'alice' });
    await expect(src).toContainText('alice@');
    await page.locator('input[type=reset]').click();
    // reset 会把 union tab 落回首项(Graph), 且直接点 View 无效(库 tabs 与原生 reset 的怪癖),
    // 需先点一次 Graph 再回 View
    await page.waitForTimeout(300);
    await page.getByRole('tab', { name: 'Graph' }).click();
    await page.getByRole('tab', { name: 'View' }).click();
    await expectVisible(fieldset(page, 'acls'));
    await expect(src).not.toContainText('alice@');
  });

  test('hosts 新增条目并可在 dst Host 分类中选择', async ({ page }) => {
    const hosts = fieldset(page, 'hosts');
    await hosts.locator('input[placeholder="host"]').fill('pc1');
    // 值是 editable-select: 打开 cdk-menu, 搜索框输入 + add 确认
    await hosts.locator('.cdk-menu-trigger').click();
    const menu = overlay(page);
    await menu.locator('input[placeholder="Search..."]').fill('192.168.1.10');
    await menu.locator('button.btn-ghost').click();
    await rowAddBtn(hosts).click();
    await expectVisible(hosts.getByText('pc1'));

    const dst = columnBox(fieldset(page, 'acls'), 'dst');
    await pickInto(page, dst, { category: 'Host', item: 'pc1', port: '80' });
    await expect(dst).toContainText('pc1:80');
  });

  test('tagOwners 新增 tag 与 owner', async ({ page }) => {
    const tagOwners = fieldset(page, 'tagOwners');
    await tagOwners.locator('input[placeholder="tag"]').fill('web');
    // 新条目区域的 owners column-group (最后一个)
    const newOwners = columnBox(tagOwners, 'owners').last();
    await pickerTrigger(newOwners).click();
    await pickerCategory(page, 'User').click();
    await page
      .locator('.cdk-overlay-pane')
      .locator('ul.menu')
      .nth(1)
      .locator('li button')
      .filter({ hasText: 'alice' })
      .click();
    await expect(newOwners).toContainText('alice@');
    await rowAddBtn(tagOwners).click();
    await expectVisible(tagOwners.getByText('tag:web'));
  });

  test('ssh: action 可选 accept/check, dst 分类无 Host', async ({ page }) => {
    const ssh = fieldset(page, 'ssh');
    await rowAddBtn(ssh).click();
    const action = fieldRow(ssh, 'action').first().locator('select');
    await action.selectOption('check');
    await expect(action).toHaveValue(/check/);

    await pickerTrigger(columnBox(ssh, 'dst').first()).click();
    const cats = pickerCategories(page);
    await expectVisible(cats.getByText('Autogroup'));
    await expect(cats.getByText('Host', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  test('ssh checkPeriod 前端拦截超限, always 合法', async ({ page }) => {
    const ssh = fieldset(page, 'ssh');
    await rowAddBtn(ssh).click();
    await fieldRow(ssh, 'action').first().locator('select').selectOption('check');
    await pickInto(page, columnBox(ssh, 'src').first(), { category: 'User', item: 'alice' });
    await pickInto(page, columnBox(ssh, 'dst').first(), {
      category: 'Autogroup',
      item: 'autogroup:member',
    });
    await pickInto(page, columnBox(ssh, 'users').first(), { category: 'User', item: 'alice' });
    const period = fieldRow(ssh, 'checkPeriod').first().locator('input');

    await period.fill('999h');
    await expectVisible(ssh.getByText(/Go duration \(e\.g\. 24h, up to 168h\)/));

    await period.fill('always');
    await expect(ssh.getByText(/Go duration \(e\.g\. 24h, up to 168h\)/)).toHaveCount(0);
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
  });

  test('Editor tab 展示 JSON 且 legacy 键给出可读提示', async ({ page }) => {
    await page.locator('label[role=tab]').filter({ hasText: 'Editor' }).click();
    const editor = page.locator('.monaco-editor');
    await expectVisible(editor);
    await expect(editor.locator('.view-lines')).toContainText('acls');

    await setEditorValue(page, '{"routes": []}');
    await checkBtn(page).click();
    await expectVisible(toastError(page, /legacy key\(s\) routes/));
  });

  test('grants: 新增条目 src/dst/ip 并 check+submit 落库 (headscale v0.29 grants)', async ({ page }) => {
    const grants = fieldset(page, 'grants');
    await rowAddBtn(grants).click();
    const src = columnBox(grants, 'src').first();
    const dst = columnBox(grants, 'dst').first();
    await pickInto(page, src, { category: 'User', item: 'alice' });
    await pickInto(page, dst, { category: 'User', item: 'bob' });
    // ip 是 editable-select (CDK menu), 从菜单选 tcp:22
    await grants.locator('div[role=button]').filter({ hasText: '[Select]' }).first().click();
    const menu = page.locator('.cdk-overlay-pane').last();
    await menu.locator('button, [role=menuitem]').filter({ hasText: 'tcp:22' }).first().click();
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'update ACL success'));
    const policy = JSON.parse(await getPolicy());
    expect(policy.grants[0].src).toEqual(['alice@']);
    expect(policy.grants[0].dst).toEqual(['bob@']);
    expect(policy.grants[0].ip).toEqual(['tcp:22']);
  });

  test('grants: 空 ip 且空 app 时 check 被后端拒绝 (ErrGrantMissingIPOrApp 透传)', async ({ page }) => {
    await page.locator('label[role=tab]').filter({ hasText: 'Editor' }).click();
    const editor = page.locator('.monaco-editor');
    await expectVisible(editor);
    await setEditorValue(
      page,
      '{"grants":[{"src":["alice@"],"dst":["*"],"ip":[],"app":{}}]}',
    );
    await checkBtn(page).click();
    await expectVisible(toastError(page, /ip and app can not both be empty/));
  });

  test('grants: app 搭配 autogroup:internet 目标被后端拒绝 (ErrGrantAppWithAutogroupInternet 透传)', async ({
    page,
  }) => {
    await page.locator('label[role=tab]').filter({ hasText: 'Editor' }).click();
    const editor = page.locator('.monaco-editor');
    await expectVisible(editor);
    await setEditorValue(
      page,
      '{"grants":[{"src":["alice@"],"dst":["autogroup:internet"],"ip":["tcp:22"],"app":{"tailscale.com/cap/drive":[{}]}}]}',
    );
    await checkBtn(page).click();
    await expectVisible(toastError(page, /cannot use app grants with autogroup:internet/));
  });

  test('Editor tab 的后端校验错误透传', async ({ page }) => {
    await page.locator('label[role=tab]').filter({ hasText: 'Editor' }).click();
    const editor = page.locator('.monaco-editor');
    await expectVisible(editor);

    await setEditorValue(page, '{"acls":[{"action":"accept","src":["tag:ghost"],"dst":["*:*"]}]}');
    await checkBtn(page).click();
    await expectVisible(toastError(page, /tag not found/i));
  });
});

test.describe('ACL 状态循环(反复增/删/改/同步)', () => {
  test.beforeEach(async ({ page }) => {
    await resetPolicyToSeed();
    await login(page);
    await page.goto('/dashboard/acl');
    // 默认标签是 Graph(union 首项), 本文件全部面向 View 表单, 显式切换
    await page.getByRole('tab', { name: 'View' }).click();
    await expectVisible(fieldset(page, 'acls'));
  });

  test.afterEach(async () => {
    await resetPolicyToSeed();
  });

  test('src 同一用户反复 添加→删除 三轮后仍可加入并 check 通过', async ({ page }) => {
    const src = columnBox(fieldset(page, 'acls'), 'src');
    const aliceBadges = badgeItems(src).filter({ hasText: 'alice@' });
    for (let round = 0; round < 3; round++) {
      await pickInto(page, src, { category: 'User', item: 'alice' });
      await expect(aliceBadges).toHaveCount(1);
      await closeBtn(aliceBadges).click();
      await expect(aliceBadges).toHaveCount(0);
    }
    await pickInto(page, src, { category: 'User', item: 'alice' });
    await expect(aliceBadges).toHaveCount(1);
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
  });

  test('src 删除中间条目后剩余顺序正确且可补回', async ({ page }) => {
    const src = columnBox(fieldset(page, 'acls'), 'src');
    await pickInto(page, src, { category: 'User', item: 'alice' });
    await pickInto(page, src, { category: 'User', item: 'bob' });
    const items = badgeItems(src);
    await expect(items).toHaveCount(3); // seed '*' + alice + bob

    await closeBtn(items.nth(1)).click(); // 删中间的 alice
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText('*');
    await expect(items.nth(1)).toContainText('bob@');

    await pickInto(page, src, { category: 'User', item: 'alice' });
    await expect(items).toHaveCount(3);
    await expect(items.nth(2)).toContainText('alice@');
  });

  test('reset 丢弃修改后可再次选择同一用户', async ({ page }) => {
    const src = columnBox(fieldset(page, 'acls'), 'src');
    await pickInto(page, src, { category: 'User', item: 'alice' });
    await expect(src).toContainText('alice@');
    await page.locator('input[type=reset]').click();
    // reset 会把 union tab 落回首项(Graph), 且直接点 View 无效(库 tabs 与原生 reset 的怪癖),
    // 需先点一次 Graph 再回 View
    await page.waitForTimeout(300);
    await page.getByRole('tab', { name: 'Graph' }).click();
    await page.getByRole('tab', { name: 'View' }).click();
    await expectVisible(fieldset(page, 'acls'));
    await expect(src).not.toContainText('alice@');

    // reset 后控件同样存在「残留旧值」陷阱, 重选同值必须能再加
    await pickInto(page, src, { category: 'User', item: 'alice' });
    await expect(src).toContainText('alice@');
  });

  test('groups 成员不删除、直接用下拉改选另一用户', async ({ page }) => {
    const groups = fieldset(page, 'groups');
    await groups.locator('input[placeholder="name"]').fill('dev');
    const pick = async (name: string, trigger: 'last' | 'first') => {
      const t = groups.locator('.cdk-menu-trigger');
      await (trigger === 'last' ? t.last() : t.first()).click();
      await overlay(page).locator('li button').filter({ hasText: name }).first().click();
    };
    await pick('alice', 'last');
    const member = groups.locator('.cdk-menu-trigger').first();
    await expect(member).toContainText('alice');

    await pick('bob', 'first'); // 直接改选成员
    await expect(member).toContainText('bob');
    await expect(groups.locator('.cdk-menu-trigger').filter({ hasText: 'alice' })).toHaveCount(0);

    await rowAddBtn(groups).click();
    await expectVisible(groups.getByText('group:dev'));
  });

  test('groups 反复增删后提交, 落库成员与页面一致', async ({ page }) => {
    const groups = fieldset(page, 'groups');
    await groups.locator('input[placeholder="name"]').fill('dev');
    const chips = groups.locator('button.btn-xs.btn-ghost');
    const pick = async (name: string) => {
      await groups.locator('.cdk-menu-trigger').last().click();
      await overlay(page).locator('li button').filter({ hasText: name }).first().click();
    };

    await pick('alice'); // 加
    await chips.last().click(); // 删
    await pick('alice'); // 同值重加
    await pick('bob'); // 再加一个
    await expect(chips).toHaveCount(2);

    await rowAddBtn(groups).click(); // 提交成行
    await expectVisible(groups.getByText('group:dev'));
    await page.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'update ACL success'));

    const policy = JSON.parse(await getPolicy());
    expect(policy.groups['group:dev']).toEqual(['alice@', 'bob@']);
  });

  test('View 编辑↔Editor JSON 双向同步', async ({ page }) => {
    // View 加条目 → Editor 可见
    const src = columnBox(fieldset(page, 'acls'), 'src');
    await pickInto(page, src, { category: 'User', item: 'bob' });
    await page.locator('label[role=tab]').filter({ hasText: 'Editor' }).click();
    await expect(page.locator('.monaco-editor .view-lines')).toContainText('bob@');

    // Editor 改 JSON → 切回 View, 控件同步
    await setEditorValue(page, '{"acls":[{"action":"accept","src":["tag:app"],"dst":["*:*"]}]}');
    await page.locator('label[role=tab]').filter({ hasText: 'View' }).click();
    await expectVisible(fieldset(page, 'acls'));
    await expect(columnBox(fieldset(page, 'acls'), 'src')).toContainText('tag:app');
    await expect(columnBox(fieldset(page, 'acls'), 'src')).not.toContainText('bob@');
  });

  test('randomizeClientPort 勾选后 check 与 submit 落库', async ({ page }) => {
    const rcp = page
      .locator('label.label')
      .filter({ hasText: /^randomizeClientPort/ })
      .locator('xpath=following-sibling::input[@type="checkbox"]');
    await expect(rcp).not.toBeChecked();
    await rcp.check();
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'update ACL success'));
    expect(JSON.parse(await getPolicy()).randomizeClientPort).toBe(true);
  });

  test('randomizeClientPort 从后端策略加载为勾选', async ({ page }) => {
    const ctx = await api();
    await ctx.put('/api/v1/policy', {
      data: { policy: JSON.stringify({ ...JSON.parse(SEED_POLICY), randomizeClientPort: true }) },
    });
    await ctx.dispose();
    await page.reload();
    await page.getByRole('tab', { name: 'View' }).click();
    await expectVisible(fieldset(page, 'acls'));
    const rcp = page
      .locator('label.label')
      .filter({ hasText: /^randomizeClientPort/ })
      .locator('xpath=following-sibling::input[@type="checkbox"]');
    await expect(rcp).toBeChecked();
  });

  test('nodeAttrs 新增条目 target/attr 并 check+submit 落库', async ({ page }) => {
    const na = fieldset(page, 'nodeAttrs');
    await rowAddBtn(na).click();

    const target = columnBox(na, 'target');
    await pickerTrigger(target).click();
    await pickerCategory(page, 'Any').click();
    await expect(target).toContainText('*');

    const attr = columnBox(na, 'attr');
    await pickerTrigger(attr).click();
    await pickerCategory(page, 'Cap').click();
    await pickerItem(page, 'randomize-client-port').click();
    await expect(attr).toContainText('randomize-client-port');
    // 自定义 cap (静态列表外的 nextdns:<profile> 类)
    await pickerTrigger(attr).click();
    await pickerCategory(page, 'Cap').click();
    await customInput(page).fill('nextdns:abc123');
    await customAddBtn(page).click();
    await expect(attr).toContainText('nextdns:abc123');

    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'update ACL success'));
    const policy = JSON.parse(await getPolicy());
    expect(policy.nodeAttrs[0].target).toContain('*');
    expect(policy.nodeAttrs[0].attr).toEqual(['randomize-client-port', 'nextdns:abc123']);
  });

  test('nodeAttrs target 的 Autogroup 分类不含 danger-all (后端会拒绝)', async ({ page }) => {
    const na = fieldset(page, 'nodeAttrs');
    await rowAddBtn(na).click();
    await pickerTrigger(columnBox(na, 'target')).click();
    await pickerCategory(page, 'Autogroup').click();
    await expect(pickerItem(page, 'autogroup:member')).toBeVisible();
    await expect(pickerItem(page, 'autogroup:danger-all')).toHaveCount(0);
  });
});

test.describe('ACL 补充覆盖(行删除 / View proto / View autoApprovers)', () => {
  test.beforeEach(async ({ page }) => {
    await resetPolicyToSeed();
    await login(page);
    await page.goto('/dashboard/acl');
    await page.getByRole('tab', { name: 'View' }).click();
    await expectVisible(fieldset(page, 'acls'));
  });

  test.afterEach(async () => {
    await resetPolicyToSeed();
  });

  test('acls 整行删除(红色 delete 圆按钮)后 check+submit 落库为空数组', async ({ page }) => {
    const acls = fieldset(page, 'acls');
    // 行删除是 btn-circle btn-error(无 btn-xs); badge 的红叉是 btn-xs，必须排除
    const rowDelete = acls.locator('button.btn-circle.btn-error:not(.btn-xs)');
    await expect(rowDelete).toHaveCount(1);
    await rowDelete.first().click();
    await expect(rowDelete).toHaveCount(0);

    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'update ACL success'));
    const policy = JSON.parse(await getPolicy());
    expect(policy.acls ?? []).toHaveLength(0);
    // 种子里的 tagOwners 不受行删除影响
    expect(policy.tagOwners['tag:test']).toEqual(['alice@']);
  });

  test('View proto editable-select 选 tcp 后 check+submit 落库', async ({ page }) => {
    const acls = fieldset(page, 'acls');
    const protoRow = fieldRow(acls, 'proto').first();
    await protoRow.locator('.cdk-menu-trigger').click();
    await expectVisible(overlay(page));
    await overlay(page).locator('li button').filter({ hasText: 'tcp' }).first().click();

    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'update ACL success'));
    const policy = JSON.parse(await getPolicy());
    expect(policy.acls[0].proto).toBe('tcp');
  });

  test('View autoApprovers: 新增 route cidr + 审批人, exitNode 审批人, check+submit 落库', async ({
    page,
  }) => {
    const aa = fieldset(page, 'autoApprovers');
    // routes: 填 cidr -> 选审批人 -> 行 + 提交
    await aa.locator('input[placeholder="cidr"]').fill('10.9.0.0/16');
    await pickInto(page, columnBox(aa, 'approvers'), { category: 'User', item: 'alice' });
    await rowAddBtn(aa.locator('fieldset:has(> legend:text-is("routes"))')).click();

    // exitNode: 独立的 badge 列
    await pickInto(page, columnBox(aa, 'exitNode'), { category: 'User', item: 'bob' });

    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'update ACL success'));
    const policy = JSON.parse(await getPolicy());
    expect(policy.autoApprovers.routes['10.9.0.0/16']).toEqual(['alice@']);
    expect(policy.autoApprovers.exitNode).toEqual(['bob@']);
  });

  test('Editor 独有段落: tests 通过 check 并随 submit 落库', async ({ page }) => {
    await page.locator('label[role=tab]').filter({ hasText: 'Editor' }).click();
    await expectVisible(page.locator('.monaco-editor'));
    await setEditorValue(
      page,
      JSON.stringify({
        acls: [{ action: 'accept', src: ['alice@'], dst: ['bob@:22'] }],
        tests: [{ src: 'alice@', accept: ['bob@:22'], deny: ['bob@:443'] }],
      }),
    );
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'update ACL success'));
    const policy = JSON.parse(await getPolicy());
    expect(policy.tests[0].accept).toEqual(['bob@:22']);
    expect(policy.tests[0].deny).toEqual(['bob@:443']);
  });

  test('Editor 独有: nodeAttrs ipPool 被后端拒绝 (透传)', async ({ page }) => {
    await page.locator('label[role=tab]').filter({ hasText: 'Editor' }).click();
    await expectVisible(page.locator('.monaco-editor'));
    await setEditorValue(
      page,
      JSON.stringify({ nodeAttrs: [{ target: ['*'], attr: ['drive:share'], ipPool: '100.80.0.0/16' }] }),
    );
    await checkBtn(page).click();
    await expectVisible(toastError(page, /ipPool/i));
  });

  test('Editor 独有: ssh acceptEnv 通过 check (0.29.7 起入线)', async ({ page }) => {
    await page.locator('label[role=tab]').filter({ hasText: 'Editor' }).click();
    await expectVisible(page.locator('.monaco-editor'));
    await setEditorValue(
      page,
      JSON.stringify({
        ssh: [{ action: 'accept', src: ['alice@'], dst: ['alice@'], users: ['alice@'], acceptEnv: ['SSH_USER'] }],
      }),
    );
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
  });

  test('Editor: 非法 JSON 失焦给出 toast 且不抛异常, 表单模型保留上一个合法值', async ({ page }) => {
    await page.locator('label[role=tab]').filter({ hasText: 'Editor' }).click();
    await expectVisible(page.locator('.monaco-editor'));
    // 先写入合法 JSON 并失焦回写 (用原始 mouse 点击制造 blur, body locator 会被 html 拦截)
    await setEditorValue(page, '{"acls":[{"action":"accept","src":["*"],"dst":["*:*"]}]}');
    await page.mouse.click(700, 950);
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    // 再写入残缺 JSON 失焦: 必须给 toast, 模型仍是上一份合法值
    await page.evaluate(() => window.monaco.editor.getModels()[0].setValue('{ "acls": ['));
    await page.locator('.monaco-editor .view-lines').click(); // 聚焦后 blur 才触发回写
    await page.mouse.click(700, 950);
    await expectVisible(toastError(page, /not valid JSON/));
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
  });

  test('Editor 独有: # 元数据成员被 headscale 剥离后 check 通过', async ({ page }) => {
    await page.locator('label[role=tab]').filter({ hasText: 'Editor' }).click();
    await expectVisible(page.locator('.monaco-editor'));
    await setEditorValue(
      page,
      JSON.stringify({
        '#editor-note': 'keep me out of the wire policy',
        acls: [{ action: 'accept', src: ['*'], dst: ['*:*'] }],
      }),
    );
    await checkBtn(page).click();
    await expectVisible(toastSuccess(page, 'Policy check passed'));
    await page.locator('input[type=submit]').click();
    await expectVisible(toastSuccess(page, 'update ACL success'));
    // headscale 只在解析时剥离 # 成员(stripMetadataMembers)，存储的策略原样保留，可再次编辑
    const policy = JSON.parse(await getPolicy());
    expect(policy['#editor-note']).toBe('keep me out of the wire policy');
    expect(policy.acls[0].src).toEqual(['*']);
  });
});
