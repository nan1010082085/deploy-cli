import { describe, it, expect, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { mkdtempSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { h, nextTick, type Component } from 'vue';
import { createApp } from '@vue-tui/runtime';
import { createTestHostBridge } from '@vue-tui/runtime/internal/testing';
import { useWizard, type CreateInput, type CreateResult } from '../../src/tui/composables/useWizard';
import WizardPanel from '../../src/tui/components/WizardPanel.vue';
import type { DeployYaml } from '../../src/core/types';

// ---------- 公共测试夹具 ----------

function typeChars(w: ReturnType<typeof useWizard>, text: string): void {
  for (const ch of text) w.handleKey(ch);
}

/** 从类型步走到表单步（selOffset：TYPE_OPTIONS 下移次数） */
function enterForm(w: ReturnType<typeof useWizard>, selOffset = 0): void {
  for (let i = 0; i < selOffset; i++) w.handleKey('down');
  w.handleKey('enter');
}

/** 逐字段输入：每段后 tab 切下一字段 */
function fillFields(w: ReturnType<typeof useWizard>, texts: string[]): void {
  for (const text of texts) {
    typeChars(w, text);
    w.handleKey('tab');
  }
}

function fakeCreate(result?: CreateResult) {
  const calls: CreateInput[] = [];
  const create = (input: CreateInput): CreateResult => {
    calls.push(input);
    return (
      result ?? {
        dir: `/managed/${input.name}`,
        config: { name: input.name, type: input.type } as DeployYaml,
      }
    );
  };
  return { calls, create };
}

/** 以包装根组件带 props 挂载（test-host-bridge 真实输入管道），返回 bridge 写入器与最近一帧 */
async function mountWithProps(root: Component, props: Record<string, unknown>) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let frame = '';
  const bridge = createTestHostBridge({ onFrame: (f) => (frame = f.dynamic) });
  const app = createApp({ setup: () => () => h(root, props) });
  bridge.mount(app, { stdin, stdout, color: false });
  await app.waitUntilRenderFlush();
  await nextTick();
  return {
    app,
    write: (data: string) => bridge.writeInput(data),
    frame: () => frame,
  };
}

// ---------- useWizard 状态机（三类输入流 / 非法输入拒绝 / 预览内容 / compose 引导闸） ----------

describe('tui/useWizard 三类输入流', () => {
  it('image 型：选类型→填输入→预览→确认落盘；create 收到逐字 input（端口/卷/环境变量解析 + nginx）', () => {
    const { calls, create } = fakeCreate();
    const w = useWizard({ create, composeExists: () => true });

    enterForm(w, 1); // compose → image
    expect(w.step.value).toBe('form');
    fillFields(w, [
      'deploy-cli-test', // name
      'nginx:alpine', // image
      '127.0.0.1:18080:80, 127.0.0.1:15432:5432', // ports
      './data:/data', // volumes
      'FOO=bar, BAZ=qux', // env
      'deploy-cli-test.example.com', // domain
      '127.0.0.1:18080', // upstream
      'none', // ssl
    ]);
    w.handleKey('enter');
    expect(w.step.value).toBe('preview');

    w.handleKey('enter'); // 打开落盘确认
    expect(w.confirmOpen.value).toBe(true);
    w.confirm();

    expect(calls).toEqual([
      {
        name: 'deploy-cli-test',
        type: 'image',
        image: 'nginx:alpine',
        ports: ['127.0.0.1:18080:80', '127.0.0.1:15432:5432'],
        volumes: ['./data:/data'],
        env: { FOO: 'bar', BAZ: 'qux' },
        nginx: { domain: 'deploy-cli-test.example.com', upstream: '127.0.0.1:18080', ssl: 'none' },
      },
    ]);
    expect(w.created.value?.dir).toBe('/managed/deploy-cli-test');
  });

  it('compose 型：services 逗号拆分透传；compose 文件就位后可完成落盘', () => {
    const { calls, create } = fakeCreate();
    const w = useWizard({ create, composeExists: () => true });

    enterForm(w, 0); // compose
    fillFields(w, ['deploy-cli-test-web', 'web, worker', 'deploy-cli-test.example.com', '127.0.0.1:3000', 'acme']);
    w.handleKey('enter');
    expect(w.step.value).toBe('preview');
    w.handleKey('enter');
    expect(w.confirmOpen.value).toBe(true);
    w.cancelConfirm();
    expect(w.confirmOpen.value).toBe(false);
    w.handleKey('enter');
    w.confirm();

    expect(calls).toEqual([
      {
        name: 'deploy-cli-test-web',
        type: 'compose',
        services: ['web', 'worker'],
        nginx: { domain: 'deploy-cli-test.example.com', upstream: '127.0.0.1:3000', ssl: 'acme' },
      },
    ]);
  });

  it('static 型：root 必填、无 upstream 字段；nginx 省略（域名留空）时 create 不带 nginx', () => {
    const { calls, create } = fakeCreate();
    const w = useWizard({ create, composeExists: () => true });

    enterForm(w, 2); // static
    const labels = w.fields.value.map((f) => f.key);
    expect(labels).toEqual(['name', 'root', 'domain', 'ssl']); // static 无 upstream
    fillFields(w, ['deploy-cli-test-site', '/var/www/deploy-cli-test-site', '', '']);
    w.handleKey('enter');
    w.handleKey('enter');
    w.confirm();

    expect(calls).toEqual([{ name: 'deploy-cli-test-site', type: 'static', root: '/var/www/deploy-cli-test-site' }]);
  });
});

describe('tui/useWizard R19 评审修复锚', () => {
  it('services 跨类型不泄漏：compose 填 services→切 image→create 不带 services、预览无 services', () => {
    const { calls, create } = fakeCreate();
    const w = useWizard({ create, composeExists: () => true });

    enterForm(w, 0); // compose
    fillFields(w, ['my-app', 'web, worker', '', '', '']); // name + services
    w.handleKey('escape'); // → 类型步
    w.handleKey('down'); // → image
    w.handleKey('enter'); // → image 表单（services 残留在 values，但表单无该字段清不掉）
    w.handleKey('tab'); // name 已有值 → 切到 image
    typeChars(w, 'nginx:alpine');
    w.handleKey('enter');
    expect(w.previewYaml.value).not.toContain('services');

    w.handleKey('enter');
    w.confirm();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ name: 'my-app', type: 'image', image: 'nginx:alpine' });
    expect(calls[0]!.services).toBeUndefined(); // 不得静默带 services（R14/F10 静默错滤）
  });
});

describe('tui/useWizard 非法输入拒绝（即时提示）', () => {
  it('非法字段即时提示 + enter 不得进预览：name 大写 / 缺 image / env 格式错', () => {
    const { calls, create } = fakeCreate();
    const w = useWizard({ create, composeExists: () => true });

    enterForm(w, 1); // image
    fillFields(w, ['MyApp', '', '', '', 'FOO']); // name 非法、image 空、env 缺 =
    const byKey = Object.fromEntries(w.fields.value.map((f) => [f.key, f.error]));
    expect(byKey['name']).toContain('小写字母');
    expect(byKey['image']).toContain('不能为空');
    expect(byKey['ports']).toBeUndefined();
    expect(byKey['env']).toContain('KEY=VALUE');

    w.handleKey('enter');
    expect(w.step.value).toBe('form'); // 拒绝步进
    expect(w.message.value).toContain('非法输入');
    expect(calls).toEqual([]); // 零落盘
  });

  it('修正后放行（拒绝不误伤）：合法输入可进预览并落盘', () => {
    const { calls, create } = fakeCreate();
    const w = useWizard({ create, composeExists: () => true });

    enterForm(w, 1);
    fillFields(w, ['my-app', 'nginx:alpine', '', '', 'FOO=bar', '', '', '']);
    expect(w.fields.value.every((f) => f.error === undefined)).toBe(true);
    w.handleKey('enter');
    expect(w.step.value).toBe('preview');
    w.handleKey('enter');
    w.confirm();
    expect(calls).toHaveLength(1);
  });

  it('upstream 必填校验只在配 nginx 的 compose/image 型生效；ssl 只认 none/acme', () => {
    const { create } = fakeCreate();
    const w = useWizard({ create, composeExists: () => true });

    enterForm(w, 1); // image
    fillFields(w, ['my-app', 'nginx:alpine', '', '', '', 'app.example.com', '', 'letsencrypt']);
    const byKey = Object.fromEntries(w.fields.value.map((f) => [f.key, f.error]));
    expect(byKey['upstream']).toContain('不能为空');
    expect(byKey['ssl']).toContain('none');

    // static 型：无 upstream 字段，域名留空时 ssl 空=缺省 none 合法
    const w2 = useWizard({ create, composeExists: () => true });
    enterForm(w2, 2);
    fillFields(w2, ['my-site', '/var/www/site', '', '']);
    expect(w2.fields.value.every((f) => f.error === undefined)).toBe(true);
    w2.handleKey('enter');
    expect(w2.step.value).toBe('preview');
  });

  it('落盘失败（create 抛错）降级 message、不标记 created', () => {
    const w = useWizard({
      create: () => {
        throw new Error('项目已注册: my-app（/managed/my-app），请先 remove 再 add');
      },
      composeExists: () => true,
    });
    enterForm(w, 1);
    fillFields(w, ['my-app', 'nginx:alpine', '', '', '', '', '', '']);
    w.handleKey('enter');
    w.handleKey('enter');
    w.confirm();

    expect(w.created.value).toBeUndefined();
    expect(w.confirmOpen.value).toBe(false);
    expect(w.message.value).toContain('项目已注册');
    expect(w.step.value).toBe('preview'); // 留在预览步可重试
  });
});

describe('tui/useWizard 预览内容', () => {
  it('previewYaml 含 name/type/image/ports/env/nginx 全字段与 composeFile 缺省（compose 型）；image 型 previewCompose 带 marker+归属 label', () => {
    const { create } = fakeCreate();
    const w = useWizard({ create, composeExists: () => true });

    enterForm(w, 1); // image
    fillFields(w, ['deploy-cli-test', 'nginx:alpine', '18080:80', '', 'FOO=bar', 'app.example.com', '127.0.0.1:18080', 'none']);
    w.handleKey('enter');

    expect(w.targetDir.value).toContain('/.deploy-cli/projects/deploy-cli-test');
    expect(w.previewYaml.value).toContain('name: deploy-cli-test');
    expect(w.previewYaml.value).toContain('type: image');
    expect(w.previewYaml.value).toContain('image: nginx:alpine');
    expect(w.previewYaml.value).toContain('18080:80');
    expect(w.previewYaml.value).toContain('FOO: bar');
    expect(w.previewYaml.value).toContain('domain: app.example.com');
    expect(w.previewCompose.value).toContain('# generated by deploy-cli');
    expect(w.previewCompose.value).toContain('deploy-cli.project: deploy-cli-test');
    expect(w.previewCompose.value).toContain('image: nginx:alpine');

    // compose 型：composeFile 缺省写入预览、无自动生成 compose
    const w2 = useWizard({ create, composeExists: () => true });
    enterForm(w2, 0);
    fillFields(w2, ['deploy-cli-test-web', '', '', '', '']);
    w2.handleKey('enter');
    expect(w2.previewYaml.value).toContain('composeFile: docker-compose.yml');
    expect(w2.previewCompose.value).toBeUndefined();
  });

  it('预览文本与落盘 deploy.yaml 逐字一致（真实 createManagedProject，HOME 隔离）', async () => {
    const home = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-home-'));
    vi.stubEnv('HOME', home);
    vi.resetModules();
    try {
      const { useWizard: freshWizard } = await import('../../src/tui/composables/useWizard');
      const w = freshWizard({});
      enterForm(w, 1);
      fillFields(w, [
        'deploy-cli-test',
        'nginx:alpine',
        '127.0.0.1:18080:80',
        '',
        'FOO=bar',
        'deploy-cli-test.example.com',
        '127.0.0.1:18080',
        'none',
      ]);
      w.handleKey('enter');
      const preview = w.previewYaml.value;
      w.handleKey('enter');
      w.confirm();

      expect(w.created.value).toBeDefined();
      const written = readFileSync(resolve(w.created.value!.dir, 'deploy.yaml'), 'utf-8');
      expect(written).toBe(preview);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('T6#2 逐字 parity 补型：compose 型与 static 型预览文本同落盘 deploy.yaml 逐字一致', async () => {
    const home = mkdtempSync(resolve(tmpdir(), 'deploy-cli-test-home-'));
    vi.stubEnv('HOME', home);
    vi.resetModules();
    try {
      const { useWizard: freshWizard } = await import('../../src/tui/composables/useWizard');

      // compose 型（compose 闸注入就位：parity 只验预览↔落盘，就位语义另有锚）
      const w1 = freshWizard({ composeExists: () => true });
      enterForm(w1, 0); // TYPE_OPTIONS[0] = compose
      fillFields(w1, ['deploy-cli-test-web', 'web, worker', '', '', 'none']);
      w1.handleKey('enter');
      const preview1 = w1.previewYaml.value;
      w1.handleKey('enter');
      w1.confirm();
      expect(w1.created.value).toBeDefined();
      expect(readFileSync(resolve(w1.created.value!.dir, 'deploy.yaml'), 'utf-8')).toBe(preview1);

      // static 型
      const w2 = freshWizard({});
      enterForm(w2, 2); // TYPE_OPTIONS[2] = static
      fillFields(w2, ['deploy-cli-test-site', '/var/www/deploy-cli-test-site', '', 'none']);
      w2.handleKey('enter');
      const preview2 = w2.previewYaml.value;
      w2.handleKey('enter');
      w2.confirm();
      expect(w2.created.value).toBeDefined();
      expect(readFileSync(resolve(w2.created.value!.dir, 'deploy.yaml'), 'utf-8')).toBe(preview2);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe('tui/useWizard compose 引导闸（concern④）', () => {
  it('缺 compose 文件不允许完成：enter 不开确认 + 二选一引导文案；就位后按 c 重检可完成', () => {
    const { calls, create } = fakeCreate();
    let ready = false;
    const w = useWizard({ create, composeExists: () => ready });

    enterForm(w, 0);
    fillFields(w, ['deploy-cli-test-web', '', '', '', '']);
    w.handleKey('enter');
    expect(w.step.value).toBe('preview');

    // 缺 compose 文件：引导 + 拒绝完成
    expect(w.composeReady.value).toBe(false);
    const guide = w.guidance.value.join('\n');
    expect(guide).toContain('二选一');
    expect(guide).toContain('docker-compose.yml');
    expect(guide).toContain('image 型');
    expect(guide).toContain('未就位');

    w.handleKey('enter');
    expect(w.confirmOpen.value).toBe(false);
    expect(w.message.value).toContain('compose 文件未就位');
    expect(calls).toEqual([]); // 零落盘

    // 就位后 c 重检 → 可完成
    ready = true;
    w.handleKey('c');
    expect(w.composeReady.value).toBe(true);
    w.handleKey('enter');
    expect(w.confirmOpen.value).toBe(true);
    w.confirm();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.type).toBe('compose');
  });

  it('image 型无 compose 闸（自动生成 compose），enter 直接开确认', () => {
    let checked = 0;
    const { create } = fakeCreate();
    const w = useWizard({
      create,
      composeExists: () => {
        checked++;
        return false;
      },
    });
    enterForm(w, 1);
    fillFields(w, ['deploy-cli-test', 'nginx:alpine', '', '', '', '', '', '']);
    w.handleKey('enter');
    w.handleKey('enter');
    expect(w.confirmOpen.value).toBe(true);
    expect(checked).toBe(0); // image 型不查 compose 文件
  });

  it('compose 闸 TOCTOU（R19）：预览就位后文件被删，confirm 不落盘并提示重检；重检后可落盘', () => {
    const { calls, create } = fakeCreate();
    let ready = true;
    const w = useWizard({ create, composeExists: () => ready });

    enterForm(w, 0);
    fillFields(w, ['deploy-cli-test-web', '', '', '', '']);
    w.handleKey('enter');
    expect(w.composeReady.value).toBe(true);
    w.handleKey('enter');
    expect(w.confirmOpen.value).toBe(true);

    ready = false; // 按 y 前文件被删（TOCTOU）
    w.confirm();
    expect(calls).toEqual([]); // 不得落盘
    expect(w.created.value).toBeUndefined();
    expect(w.composeReady.value).toBe(false);
    expect(w.message.value).toContain('重检');

    // 重新放入后 c 重检 → 可完成
    ready = true;
    w.handleKey('c');
    w.handleKey('enter');
    w.confirm();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.type).toBe('compose');
  });

  it('返回路径：preview esc→form、form esc→type、type esc→close；created 后 enter/esc 关闭', () => {
    const { create } = fakeCreate();
    const closed: number[] = [];
    const created: CreateResult[] = [];
    const w = useWizard({
      create,
      composeExists: () => true,
      onClose: () => closed.push(1),
      onCreated: (r) => created.push(r),
    });

    enterForm(w, 1);
    fillFields(w, ['deploy-cli-test', 'nginx:alpine', '', '', '', '', '', '']);
    w.handleKey('enter');
    w.handleKey('escape');
    expect(w.step.value).toBe('form');
    w.handleKey('escape');
    expect(w.step.value).toBe('type');
    w.handleKey('escape');
    expect(closed).toEqual([1]);

    // 完成后关闭
    enterForm(w, 1);
    fillFields(w, ['deploy-cli-test', 'nginx:alpine', '', '', '', '', '', '']);
    w.handleKey('enter');
    w.handleKey('enter');
    w.confirm();
    expect(created).toHaveLength(1);
    w.handleKey('enter');
    expect(closed).toEqual([1, 1]);
  });
});

// ---------- WizardPanel（三步 UI + 确认弹窗落盘） ----------

describe('tui/WizardPanel', () => {
  it('三步渲染与键盘走完 image 型：选类型→输入→预览→y 确认落盘→created 事件', async () => {
    const created: CreateResult[] = [];
    const { create } = fakeCreate();
    const { write, frame } = await mountWithProps(WizardPanel, {
      create,
      composeExists: () => true,
      onCreated: (r: CreateResult) => created.push(r),
    });

    expect(frame()).toContain('第 1 步');
    expect(frame()).toContain('image');

    await write('j'); // → image
    await write('\r'); // enter → form
    expect(frame()).toContain('第 2 步');
    for (const ch of 'deploy-cli-test') await write(ch);
    await write('\t');
    for (const ch of 'nginx:alpine') await write(ch);
    await write('\r'); // enter → 预览（其余字段可空）
    expect(frame()).toContain('第 3 步');
    expect(frame()).toContain('deploy.yaml');
    expect(frame()).toContain('deploy-cli-test');

    await write('\r'); // enter → 落盘确认弹窗
    expect(frame()).toContain('确认创建托管项目 deploy-cli-test');
    await write('y');
    expect(created).toHaveLength(1);
    expect(created[0]!.config.name).toBe('deploy-cli-test');
    expect(frame()).toContain('创建成功');
  });

  it('确认弹窗期间输入不进表单（弹窗独占）；n 取消后留在预览步', async () => {
    const created: CreateResult[] = [];
    const { create } = fakeCreate();
    const { write, frame } = await mountWithProps(WizardPanel, {
      create,
      composeExists: () => true,
      onCreated: (r: CreateResult) => created.push(r),
    });

    await write('\r'); // compose 类型
    for (const ch of 'web-app') await write(ch);
    await write('\r');
    expect(frame()).toContain('第 3 步');
    await write('\r'); // 打开确认弹窗
    expect(frame()).toContain('确认创建托管项目');

    for (const ch of 'xxx') await write(ch); // 弹窗期间不得改预览/表单
    await write('n'); // 取消
    expect(created).toEqual([]);
    expect(frame()).toContain('第 3 步');
    expect(frame()).not.toContain('确认创建托管项目');
  });

  it('compose 型缺文件：预览步显示二选一引导，enter 弹「未就位」且不落盘', async () => {
    const created: CreateResult[] = [];
    const { create } = fakeCreate();
    const { write, frame } = await mountWithProps(WizardPanel, {
      create,
      composeExists: () => false,
      onCreated: (r: CreateResult) => created.push(r),
    });

    await write('\r'); // compose
    for (const ch of 'web-app') await write(ch);
    await write('\r');
    expect(frame()).toContain('二选一');
    expect(frame()).toContain('image 型');
    await write('\r');
    expect(frame()).toContain('compose 文件未就位');
    expect(created).toEqual([]);
    expect(existsSync('/managed/web-app')).toBe(false); // 零落盘
  });

  it('空值表单：name 空 enter 被拒 + 标红提示可见', async () => {
    const { write, frame } = await mountWithProps(WizardPanel, {
      create: fakeCreate().create,
      composeExists: () => true,
    });
    await write('j'); // image
    await write('\r');
    await write('\r'); // 空表单直接 enter
    expect(frame()).toContain('第 2 步');
    expect(frame()).toContain('不能为空');
  });
});
